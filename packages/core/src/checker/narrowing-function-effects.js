import { AST_NODE } from "../constants.js";
import {
	collectCompositeNarrowingKeys,
	LOCATION_PROPERTY,
	WILDCARD_WRITE_KEY,
	writeKeyEscapesPath,
} from "./narrowing.js";
import { addFunctionWriteKey } from "./narrowing-aliases.js";
import {
	collectFunctionAliases,
	collectFunctionBoundNames,
	collectFunctionWriteKeys,
} from "./narrowing-function-scope.js";
import { resolveFunctionReference } from "./narrowing-references.js";
import { unwrapParentheses } from "./types.js";

// A function that returns the receiver (or an ancestor path) hands out an
// alias: `const alias = getReader()` lets writes through `alias` mutate the
// narrowed storage. Only values returned from the module scope are recorded;
// returning a local parameter or the narrowed leaf is a copy of unrelated or
// already-safe storage.
export const collectReturnKeys = (
	node,
	context,
	boundNames,
	keys,
	returnedCallNames,
	aliases,
	parameterNames,
	returnedParams,
) => {
	if (!node || typeof node !== "object") {
		return keys;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectReturnKeys(
				item,
				context,
				boundNames,
				keys,
				returnedCallNames,
				aliases,
				parameterNames,
				returnedParams,
			);
		}
		return keys;
	}
	if (node.type === AST_NODE.functionExpression) {
		return keys;
	}
	if (node.type === AST_NODE.returnStatement) {
		const argumentKeys = collectCompositeNarrowingKeys(node.argument, []);
		for (const key of argumentKeys) {
			addFunctionWriteKey(key, boundNames, keys, aliases);
		}
		const returned = unwrapParentheses(node.argument);
		if (returned?.type === AST_NODE.identifier && returnedParams) {
			const index = parameterNames?.indexOf(returned.name) ?? -1;
			if (index !== -1) {
				returnedParams.add(index);
			}
		}
		if (returned?.type === AST_NODE.callExpression) {
			const reference = resolveFunctionReference(returned.callee, context);
			if (
				reference &&
				!reference.unknown &&
				reference.name &&
				!boundNames.has(reference.name)
			) {
				returnedCallNames.add(reference.name);
			}
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectReturnKeys(
			value,
			context,
			boundNames,
			keys,
			returnedCallNames,
			aliases,
			parameterNames,
			returnedParams,
		);
	}
	return keys;
};

// A function body that calls a function value it cannot identify (a callback
// parameter, a local of function type, or a function-typed field of a parameter)
// may run any captured writer. Fail-closed: the summary records a wildcard write
// so a call to that function inside a narrowing region ends the narrowing,
// unless the concrete value is proven safe.
const collectUnknownFunctionCalls = (node, context, state) => {
	if (!node || typeof node !== "object" || state.unknown) {
		return state;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectUnknownFunctionCalls(item, context, state);
			if (state.unknown) {
				return state;
			}
		}
		return state;
	}
	if (node.type === AST_NODE.functionExpression) {
		return state;
	}
	if (node.type === AST_NODE.callExpression) {
		const reference = resolveFunctionReference(node.callee, context);
		if (reference?.unknown) {
			state.unknown = true;
			return state;
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectUnknownFunctionCalls(value, context, state);
		if (state.unknown) {
			return state;
		}
	}
	return state;
};

export const functionHasUnknownWrites = (functionNode, context) => {
	return collectUnknownFunctionCalls(functionNode.body, context, {
		unknown: false,
	}).unknown;
};

// Captured write keys of an inline closure: the module paths it writes when it
// runs, excluding any path rooted in its own parameters or locals. Used both to
// decide whether a directly invoked inline closure escapes a receiver and to
// fold its writes into the summary of a container function that invokes it.
export const collectInlineFunctionWriteKeys = (functionNode, context) => {
	const boundNames = new Set();
	for (const parameter of functionNode.params ?? []) {
		if (parameter?.name) {
			boundNames.add(parameter.name);
		}
	}
	collectFunctionBoundNames(functionNode.body, boundNames);
	const aliases = collectFunctionAliases(functionNode.body, new Map());
	const keys = collectFunctionWriteKeys(
		functionNode.body,
		boundNames,
		new Set(),
		aliases,
	);
	// A closure that calls a function value it cannot identify may run any
	// captured writer: its writes are unknown, so it widens to a wildcard.
	if (context && functionHasUnknownWrites(functionNode, context)) {
		keys.add(WILDCARD_WRITE_KEY);
	}
	return keys;
};

// A function value that writes a captured path escapes the receiver when it is
// invoked or handed to a callback runner. The call has no receiver argument, so
// only the closure analysis can relate it to the narrowed path.
// An inline closure stored in an object field (`{ run: (value) => {...} }`) is
// analyzed on the spot: it only escapes the receiver when it writes a path it
// captures from the module, not when it writes its own parameter.
export const functionWritesPath = (functionNode, name, context) => {
	const keys = collectInlineFunctionWriteKeys(functionNode, context);
	for (const key of keys) {
		if (writeKeyEscapesPath(key, name)) {
			return true;
		}
	}
	return false;
};
