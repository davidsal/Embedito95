import {
	AST_NODE,
	CONST_KIND,
	DATA_TYPE,
	FLASH_STRING_TYPE,
	QUOTE_DOUBLE,
} from "../constants.js";
import { getDeclaration } from "./declaration-accessors.js";
import { isBefore } from "./types.js";
import { resolveInitializerType } from "./variable-initializers.js";
import { SCOPE_NODE_TYPES, walk } from "./walk.js";

const isTopLevelStatement = (ast, statement) => {
	return Boolean(ast?.body?.includes(statement));
};

const isStringLiteralInitializer = (initializer) => {
	return (
		initializer?.type === AST_NODE.literal &&
		typeof initializer.value === "string" &&
		initializer.quote === QUOTE_DOUBLE
	);
};

export const resolveVariableType = (
	ast,
	statement,
	wordType,
	resolveNameType,
	resolveCallType,
	wordSize,
	objectTypes,
	resolveImportedFunction = null,
	narrowingRegions = null,
) => {
	const declaration = getDeclaration(statement);
	if (!declaration) {
		return null;
	}

	const annotation = declaration.id?.typeAnnotation?.type;
	if (annotation) {
		return annotation;
	}

	const resolved = resolveInitializerType(
		ast,
		declaration.init,
		statement.kind === "let",
		wordType,
		resolveNameType,
		resolveCallType,
		wordSize,
		objectTypes,
		resolveImportedFunction,
		narrowingRegions,
	);
	// A module-level unannotated `const text = "..."` literal is emitted as a
	// `core_string::FlashString` on flash-string platforms. Model that as its
	// own read-only type so mutation is rejected and the LSP only offers the
	// read-only surface. Only a literal initializer lives in flash: a call,
	// expression or identifier (`readLine()`, `text.getSlice(...)`, `copy`) is
	// a RAM-backed mutable String, as is any explicitly annotated `: string`.
	if (
		statement.kind === CONST_KIND &&
		resolved === DATA_TYPE.string &&
		isTopLevelStatement(ast, statement) &&
		isStringLiteralInitializer(declaration.init)
	) {
		return FLASH_STRING_TYPE;
	}
	// Copying a FlashString (`const copy = text`) allocates a mutable
	// RAM-backed String in codegen, so its inferred type is `string`, not the
	// read-only flash type.
	if (resolved === FLASH_STRING_TYPE) {
		return DATA_TYPE.string;
	}
	return resolved;
};

const VARIABLE_SCOPE_NODE_TYPES = new Set([
	...SCOPE_NODE_TYPES,
	AST_NODE.functionExpression,
]);

const createScope = (parent, location) => {
	return { parent, location, types: new Map(), children: [] };
};

const locationContains = (outer, inner) => {
	if (!outer || !inner) {
		return false;
	}
	return !isBefore(inner.start, outer.start) && !isBefore(outer.end, inner.end);
};

const findInnermostScope = (scope, location) => {
	for (const child of scope.children) {
		if (locationContains(child.location, location)) {
			return findInnermostScope(child, location);
		}
	}
	return scope;
};

const resolveTypeInStack = (scopeStack, name) => {
	for (let index = scopeStack.length - 1; index >= 0; index--) {
		const scope = scopeStack[index];
		if (scope.types.has(name)) {
			return scope.types.get(name);
		}
	}
	return undefined;
};

const resolveTypeInChain = (scope, name) => {
	if (!scope) {
		return undefined;
	}
	if (scope.types.has(name)) {
		return scope.types.get(name);
	}
	return resolveTypeInChain(scope.parent, name);
};

const registerScopedType = (state, name, type) => {
	if (!name || !type) {
		return;
	}
	state.flatTypes.set(name, type);
	state.scopeStack[state.scopeStack.length - 1].types.set(name, type);
};

const handleCollectEnter = (state, node) => {
	if (VARIABLE_SCOPE_NODE_TYPES.has(node.type)) {
		const parentScope = state.scopeStack[state.scopeStack.length - 1];
		const scope = createScope(parentScope, node.loc);
		parentScope.children.push(scope);
		state.scopeStack.push(scope);
	}
	if (node.type === AST_NODE.variableDeclaration) {
		const name = node.declarations?.[0]?.id?.name;
		const type = resolveVariableType(
			state.ast,
			node,
			state.wordType,
			(resolvedName) => {
				const scoped = resolveTypeInStack(state.scopeStack, resolvedName);
				if (scoped !== undefined) {
					return scoped;
				}
				return state.resolveImportedType?.(resolvedName);
			},
			state.resolveCallType,
			state.wordSize,
			state.objectTypes,
			state.resolveImportedFunction,
			state.narrowingRegions,
		);
		registerScopedType(state, name, type);
	}
	if (node.type === AST_NODE.functionExpression) {
		for (const param of node.params) {
			if (param?.typeAnnotation?.type) {
				registerScopedType(state, param.name, param.typeAnnotation.type);
			}
		}
	}
};

const handleCollectExit = (state, node) => {
	if (VARIABLE_SCOPE_NODE_TYPES.has(node.type)) {
		state.scopeStack.pop();
	}
};

const resolveScopedType = (state, name, location) => {
	if (location) {
		const innermost = findInnermostScope(state.rootScope, location);
		const scoped = resolveTypeInChain(innermost, name);
		if (scoped !== undefined) {
			return scoped;
		}
	}
	const flat = state.flatTypes.get(name);
	if (flat !== undefined) {
		return flat;
	}
	return state.resolveImportedType?.(name);
};

export const collectVariableTypes = (
	ast,
	wordType,
	resolveCallType,
	wordSize,
	objectTypes,
	resolveImportedFunction = null,
	narrowingRegions = null,
	resolveImportedType = null,
) => {
	const state = {
		ast,
		wordType,
		resolveCallType,
		wordSize,
		objectTypes,
		resolveImportedFunction,
		narrowingRegions,
		resolveImportedType,
		flatTypes: new Map(),
		rootScope: createScope(null, ast.loc ?? null),
		scopeStack: [],
	};
	state.scopeStack.push(state.rootScope);

	walk(ast, {
		enter: (node) => {
			handleCollectEnter(state, node);
		},
		exit: (node) => {
			handleCollectExit(state, node);
		},
	});

	return {
		get: (name) => {
			return state.flatTypes.get(name);
		},
		has: (name) => {
			return state.flatTypes.has(name);
		},
		resolve: (name, location) => {
			return resolveScopedType(state, name, location);
		},
	};
};
