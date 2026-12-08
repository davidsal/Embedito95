import { getImportEffectiveName } from "../checker/imports.js";
import { AST_NODE } from "../constants.js";
import {
	INLINE_ASYNC_FUNCTION_NAMES,
	INLINE_ASYNC_MODULE_SOURCE,
} from "./async-constants.js";

// Local async function declarations (`const name = async (...) => …`). The
// `source` tag lets callers keep declarations coming from a library apart from
// the entry module.
export const collectAsyncDeclarations = (ast, source) => {
	const declarations = [];

	for (const statement of ast.body) {
		if (statement.type !== AST_NODE.variableDeclaration) {
			continue;
		}
		const declarator = statement.declarations?.[0];
		const init = declarator?.init;

		if (
			!declarator?.id?.name ||
			init?.type !== AST_NODE.functionExpression ||
			init.async !== true
		) {
			continue;
		}

		declarations.push({ declarator, init, name: declarator.id.name, source });
	}

	return declarations;
};

// Resolves, per module, which local timer name refers to a core timer. Only
// imports from `@embedito95/async` whose ORIGINAL name is a known core timer
// contribute; the map key is the local name (the alias, or the name itself) and
// the value is the canonical timer name. A local async declaration of the same
// module always wins: it shadows the import and is never inlined.
export const collectInlineTimers = (ast, localAsyncNames = new Set()) => {
	const inlineTimers = new Map();

	for (const statement of ast.body) {
		if (statement.type !== AST_NODE.importDeclaration) {
			continue;
		}
		if (statement.source !== INLINE_ASYNC_MODULE_SOURCE) {
			continue;
		}
		for (const specifier of statement.specifiers ?? []) {
			if (!INLINE_ASYNC_FUNCTION_NAMES.has(specifier.name)) {
				continue;
			}
			const localName = getImportEffectiveName(specifier);
			if (localAsyncNames.has(localName)) {
				continue;
			}
			inlineTimers.set(localName, specifier.name);
		}
	}

	return inlineTimers;
};

const resolveForwardedTimer = (functionNode, inlineTimers) => {
	const body = functionNode.body?.body;
	if (!Array.isArray(body) || body.length !== 1) {
		return null;
	}
	const statement = body[0];
	if (statement.type !== AST_NODE.expressionStatement) {
		return null;
	}
	const expression = statement.expression;
	if (expression?.type !== AST_NODE.awaitExpression) {
		return null;
	}
	const call = expression.argument;
	if (
		call?.type !== AST_NODE.callExpression ||
		call.callee?.type !== AST_NODE.identifier
	) {
		return null;
	}
	const timer = inlineTimers.get(call.callee.name);
	if (!timer) {
		return null;
	}
	const params = functionNode.params ?? [];
	if (params.length !== 1 || params[0].defaultValue) {
		return null;
	}
	const parameterName = params[0].name;
	const args = call.arguments ?? [];
	if (args.length !== 1) {
		return null;
	}
	const forwarded = args[0];
	if (
		forwarded.type !== AST_NODE.identifier ||
		forwarded.name !== parameterName
	) {
		return null;
	}
	return timer;
};

// Wrappers whose whole body is a single `await sleep(param)` /
// `await sleepMicros(param)` that forwards its only parameter. A call to one of
// them is inlined into the caller's task exactly like a direct timer await, so
// no child task is spawned for the wrapper. Any other shape (more statements, a
// transformed or defaulted parameter, a local `sleep` that is not the core
// timer) keeps the regular child-task lowering.
export const collectInlineWrappers = (ast, inlineTimers) => {
	const wrappers = new Map();

	for (const declaration of collectAsyncDeclarations(ast, "")) {
		// A declaration named like the core timer is a user shadow, never a
		// wrapper of it.
		if (INLINE_ASYNC_FUNCTION_NAMES.has(declaration.name)) {
			continue;
		}
		const timer = resolveForwardedTimer(declaration.init, inlineTimers);
		if (timer) {
			wrappers.set(declaration.name, timer);
		}
	}

	return wrappers;
};
