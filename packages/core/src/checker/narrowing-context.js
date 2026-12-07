import { AST_NODE } from "../constants.js";
import {
	getNarrowingKey,
	getPathRoot,
	getWriteTargetKey,
	LOCATION_PROPERTY,
} from "./narrowing.js";
import { resolveAliasKeys } from "./narrowing-aliases.js";
import {
	collectFunctionAliases,
	collectFunctionTypedBindings,
	collectFunctionTypeMembers,
	collectTypeMemberTypes,
} from "./narrowing-function-scope.js";
import { resolveFunctionReference } from "./narrowing-references.js";

// Assignments a function makes to the fields of one of its parameters:
// `install = (target) => { target.run = clear }` yields `target.run`. Passing a
// container to such a callee mutates the argument's matching field, which makes
// the function value stored there stale for a later call.
const collectParameterWriteKeys = (node, parameterName, keys, aliases) => {
	if (!node || typeof node !== "object") {
		return keys;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectParameterWriteKeys(item, parameterName, keys, aliases);
		}
		return keys;
	}
	if (node.type === AST_NODE.functionExpression) {
		return keys;
	}
	const target =
		node.type === AST_NODE.assignmentExpression
			? node.left
			: node.type === AST_NODE.updateExpression
				? node.argument
				: null;
	if (target) {
		const key = getWriteTargetKey(target);
		if (key) {
			// A local alias of the parameter (`const alias = target`) writes the
			// same storage: resolve it before mapping the write to the argument.
			// If the alias chain cannot be proven, the whole parameter is marked
			// mutated so the call site still treats the argument as escaped.
			const resolved = aliases
				? resolveAliasKeys(key, aliases)
				: { keys: new Set([key]), unknown: false };
			if (resolved.unknown) {
				keys.push(parameterName);
			} else {
				for (const resolvedKey of resolved.keys) {
					if (getPathRoot(resolvedKey) === parameterName) {
						keys.push(resolvedKey);
					}
				}
			}
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectParameterWriteKeys(value, parameterName, keys, aliases);
	}
	return keys;
};

// Effects of a call on its arguments: a callee that assigns `param.field`
// mutates `argument.field` at the call site. Recording the argument path keeps
// a later `argument.field()` from trusting the function value written before
// the call (`install(holder); holder.run()`).
const collectCallArgumentMutations = (node, context, paths) => {
	if (node?.type !== AST_NODE.callExpression || !context?.functionBodies) {
		return paths;
	}
	const reference = resolveFunctionReference(node.callee, context);
	if (!reference?.name) {
		return paths;
	}
	const functionNode = context.functionBodies.get(reference.name);
	if (!functionNode) {
		return paths;
	}
	const parameters = functionNode.params ?? [];
	const aliases = collectFunctionAliases(functionNode.body, new Map());
	for (let index = 0; index < parameters.length; index += 1) {
		const parameterName = parameters[index]?.name;
		if (!parameterName) {
			continue;
		}
		const writeKeys = collectParameterWriteKeys(
			functionNode.body,
			parameterName,
			[],
			aliases,
		);
		if (writeKeys.length === 0) {
			continue;
		}
		const argumentKey = getNarrowingKey(node.arguments?.[index]);
		if (!argumentKey) {
			continue;
		}
		for (const writeKey of writeKeys) {
			const suffix = writeKey.slice(parameterName.length);
			paths.add(`${argumentKey}${suffix}`);
		}
	}
	return paths;
};

// Every path assigned anywhere in the module. A function field resolved from an
// initializer literal (`holder.run`) is stale once the literal itself is
// mutated, so the stored value can no longer be trusted.
const collectMutatedPaths = (node, context) => {
	const paths = context.mutatedPaths;
	if (!node || typeof node !== "object") {
		return paths;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectMutatedPaths(item, context);
		}
		return paths;
	}
	if (node.type === AST_NODE.assignmentExpression) {
		const key = getWriteTargetKey(node.left);
		if (key) {
			paths.add(key);
		}
	}
	if (node.type === AST_NODE.updateExpression) {
		const key = getWriteTargetKey(node.argument);
		if (key) {
			paths.add(key);
		}
	}
	if (node.type === AST_NODE.callExpression) {
		collectCallArgumentMutations(node, context, paths);
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectMutatedPaths(value, context);
	}
	return paths;
};

export const buildNarrowingContext = (ast, declarations) => {
	const context = {
		functionTypeMembers: new Map(),
		typeMemberTypes: new Map(),
		functionTypedBindings: new Set(),
		namedFunctionNames: new Set(),
		variableTypeNames: new Map(),
		bindingInitializers: new Map(),
		functionBodies: new Map(),
		mutatedPaths: new Set(),
	};
	for (const declaration of declarations) {
		context.namedFunctionNames.add(declaration.name);
		context.functionBodies.set(declaration.name, declaration.functionNode);
	}
	collectFunctionTypeMembers(ast, context.functionTypeMembers);
	collectTypeMemberTypes(ast, context.typeMemberTypes);
	collectFunctionTypedBindings(context, ast);
	collectMutatedPaths(ast, context);
	return context;
};
