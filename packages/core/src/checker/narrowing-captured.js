import { AST_NODE } from "../constants.js";
import { LOCATION_PROPERTY, WILDCARD_WRITE_KEY } from "./narrowing.js";
import { addFunctionWriteKey } from "./narrowing-aliases.js";
import { buildNarrowingContext } from "./narrowing-context.js";
import {
	collectInlineFunctionWriteKeys,
	collectReturnKeys,
	functionHasUnknownWrites,
} from "./narrowing-function-effects.js";
import {
	collectFunctionAliases,
	collectFunctionBoundNames,
	collectFunctionWriteKeys,
	collectNamedFunctionDeclarations,
} from "./narrowing-function-scope.js";
import { resolveFunctionReference } from "./narrowing-references.js";

// The named module functions a function body invokes directly or hands as a
// callback. Those callees' captured writes become the caller's writes when the
// caller invokes them, so the fixpoint below propagates `clear`'s keys through
// `step1`, `step2` and any nested named closure.
const collectInvokedFunctionNames = (
	node,
	context,
	boundNames,
	names,
	keys,
) => {
	if (!node || typeof node !== "object") {
		return names;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectInvokedFunctionNames(item, context, boundNames, names, keys);
		}
		return names;
	}
	// A nested function is its own scope and is analyzed as its own entry;
	// invoking it from the caller is what propagates its writes, not its body.
	if (node.type === AST_NODE.functionExpression) {
		return names;
	}
	if (node.type === AST_NODE.callExpression) {
		const candidates = [node.callee, ...(node.arguments ?? [])];
		for (const candidate of candidates) {
			const reference = resolveFunctionReference(candidate, context);
			// An inline closure invoked through a container field is not a named
			// entry: its captured writes are folded into the caller's summary
			// here, so a wrapper that calls it propagates them transitively.
			if (reference?.inlineFunction) {
				for (const key of collectInlineFunctionWriteKeys(
					reference.inlineFunction,
					context,
				)) {
					keys.add(key);
				}
				continue;
			}
			if (
				reference &&
				!reference.unknown &&
				reference.name &&
				!boundNames.has(reference.name)
			) {
				names.add(reference.name);
			}
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectInvokedFunctionNames(value, context, boundNames, names, keys);
	}
	return names;
};

const collectFunctionBoundNamesForDeclaration = (declaration) => {
	const boundNames = new Set();
	for (const parameter of declaration.functionNode.params ?? []) {
		if (parameter?.name) {
			boundNames.add(parameter.name);
		}
	}
	collectFunctionBoundNames(declaration.functionNode.body, boundNames);
	return boundNames;
};

export const collectCapturedWrites = (ast) => {
	const declarations = collectNamedFunctionDeclarations(ast, []);
	const context = buildNarrowingContext(ast, declarations);
	const entries = declarations.map((declaration) => {
		const boundNames = collectFunctionBoundNamesForDeclaration(declaration);
		const returnedCallNames = new Set();
		const returnedParams = new Set();
		const aliases = collectFunctionAliases(
			declaration.functionNode.body,
			new Map(),
		);
		const parameterNames = (declaration.functionNode.params ?? []).map(
			(parameter) => {
				return parameter?.name ?? null;
			},
		);
		const keys = collectFunctionWriteKeys(
			declaration.functionNode.body,
			boundNames,
			new Set(),
			aliases,
		);
		if (functionHasUnknownWrites(declaration.functionNode, context)) {
			keys.add(WILDCARD_WRITE_KEY);
		}
		return {
			name: declaration.name,
			boundNames,
			keys,
			returnedKeys: collectReturnKeys(
				declaration.functionNode.body,
				context,
				boundNames,
				new Set(),
				returnedCallNames,
				aliases,
				parameterNames,
				returnedParams,
			),
			returnedCallNames,
			returnedParams,
			invokedNames: collectInvokedFunctionNames(
				declaration.functionNode.body,
				context,
				boundNames,
				new Set(),
				keys,
			),
		};
	});
	// Transitive closure: a function that invokes a writer inherits its keys.
	// Iterate until no set grows; the guard stops a pathological cycle.
	const writeKeys = new Map(
		entries.map((entry) => {
			return [entry.name, entry.keys];
		}),
	);
	const returnKeys = new Map(
		entries.map((entry) => {
			return [entry.name, entry.returnedKeys];
		}),
	);
	const returnedParams = new Map(
		entries
			.filter((entry) => {
				return entry.returnedParams.size > 0;
			})
			.map((entry) => {
				return [entry.name, entry.returnedParams];
			}),
	);
	const remainingReturnPasses = entries.length + 1;
	let returnsChanged = entries.length > 0;
	let returnPasses = remainingReturnPasses;
	while (returnsChanged && returnPasses > 0) {
		returnsChanged = false;
		returnPasses -= 1;
		for (const entry of entries) {
			const keys = returnKeys.get(entry.name);
			for (const returnedCallName of entry.returnedCallNames) {
				const returnedKeys = returnKeys.get(returnedCallName);
				if (!returnedKeys) {
					continue;
				}
				for (const key of returnedKeys) {
					const before = keys.size;
					addFunctionWriteKey(key, entry.boundNames, keys);
					if (keys.size > before) {
						returnsChanged = true;
					}
				}
			}
		}
	}
	let changed = entries.length > 0;
	let remainingPasses = entries.length + 1;
	while (changed && remainingPasses > 0) {
		changed = false;
		remainingPasses -= 1;
		for (const entry of entries) {
			const keys = writeKeys.get(entry.name);
			for (const invokedName of entry.invokedNames) {
				const invokedKeys = writeKeys.get(invokedName);
				if (!invokedKeys) {
					continue;
				}
				for (const key of invokedKeys) {
					const before = keys.size;
					addFunctionWriteKey(key, entry.boundNames, keys);
					if (keys.size > before) {
						changed = true;
					}
				}
			}
		}
	}
	const writes = new Map();
	for (const [name, keys] of writeKeys) {
		if (keys.size > 0) {
			writes.set(name, keys);
		}
	}
	const returns = new Map();
	for (const [name, keys] of returnKeys) {
		if (keys.size > 0) {
			returns.set(name, keys);
		}
	}
	return {
		capturedWrites: writes,
		context,
		returnedKeys: returns,
		returnedParams,
	};
};
