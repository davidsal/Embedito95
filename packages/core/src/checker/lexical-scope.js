import { AST_NODE } from "../constants.js";
import { getDeclaration } from "./declaration-accessors.js";
import { getImportEffectiveName } from "./imports.js";
import { isBefore } from "./types.js";
import { SCOPE_NODE_TYPES, walk } from "./walk.js";

const WALK_SKIP_KEYS = ["id", "nameIdent"];

export const BINDING_NAMESPACE = {
	value: "value",
	type: "type",
};

const createScope = (parent, location) => {
	return {
		parent,
		location,
		children: [],
		bindings: new Map(),
		typeBindings: new Map(),
	};
};

const locationContains = (outer, inner) => {
	if (!outer?.start || !outer?.end || !inner?.start || !inner?.end) {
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

const createVariableBinding = (statement) => {
	const declaration = getDeclaration(statement);
	const name = declaration?.id?.name;
	if (!name) {
		return null;
	}
	return {
		name,
		kind: "variable",
		statement,
		declaration,
		parameter: null,
		specifier: null,
		location: declaration.id.loc ?? statement.loc,
	};
};

const createParameterBinding = (functionExpression, parameter) => {
	if (!parameter?.name) {
		return null;
	}
	return {
		name: parameter.name,
		kind: "parameter",
		statement: functionExpression,
		declaration: null,
		parameter,
		specifier: null,
		location: parameter.loc ?? functionExpression.loc,
	};
};

const createTypeDeclarationBinding = (statement) => {
	const name = statement.name;
	if (!name) {
		return null;
	}
	return {
		name,
		kind: statement.type === AST_NODE.typeDeclaration ? "type" : "enum",
		statement,
		declaration: null,
		parameter: null,
		specifier: null,
		location: statement.nameIdent?.loc ?? statement.loc,
	};
};

const createImportBinding = (statement, specifier) => {
	const name = getImportEffectiveName(specifier);
	if (!name) {
		return null;
	}
	return {
		name,
		kind: "import",
		statement,
		declaration: null,
		parameter: null,
		specifier,
		location: specifier.loc ?? statement.loc,
	};
};

const isTypeNamespaceBinding = (binding) => {
	return binding.kind === "type" || binding.kind === "enum";
};

const registerBinding = (scope, binding) => {
	if (!binding) {
		return;
	}
	if (isTypeNamespaceBinding(binding)) {
		scope.typeBindings.set(binding.name, binding);
		return;
	}
	scope.bindings.set(binding.name, binding);
	// Imports may name either a value or a type/enum, so they are visible in
	// both namespaces while locals still shadow only their own namespace.
	if (binding.kind === "import") {
		scope.typeBindings.set(binding.name, binding);
	}
};

const getNamespaceBindings = (scope, namespace) => {
	return namespace === BINDING_NAMESPACE.type
		? scope.typeBindings
		: scope.bindings;
};

const currentScope = (scopeStack) => {
	return scopeStack[scopeStack.length - 1];
};

const isFunctionBodyBlock = (node, functionStack) => {
	if (node.type !== AST_NODE.blockStatement) {
		return false;
	}
	const currentFunction = functionStack[functionStack.length - 1];
	return currentFunction?.body === node;
};

const enterFunctionExpression = (state, node) => {
	const scope = createScope(currentScope(state.scopeStack), node.loc);
	currentScope(state.scopeStack).children.push(scope);
	state.scopeStack.push(scope);
	state.openScopes.add(node);
	state.functionStack.push(node);
	for (const parameter of node.params ?? []) {
		registerBinding(scope, createParameterBinding(node, parameter));
	}
};

const exitFunctionExpression = (state, node) => {
	state.functionStack.pop();
	if (state.openScopes.has(node)) {
		state.openScopes.delete(node);
		state.scopeStack.pop();
	}
};

const enterScopeNode = (state, node) => {
	if (isFunctionBodyBlock(node, state.functionStack)) {
		return;
	}
	if (!SCOPE_NODE_TYPES.has(node.type)) {
		return;
	}
	const scope = createScope(currentScope(state.scopeStack), node.loc);
	currentScope(state.scopeStack).children.push(scope);
	state.scopeStack.push(scope);
	state.openScopes.add(node);
};

const exitScopeNode = (state, node) => {
	if (state.openScopes.has(node)) {
		state.openScopes.delete(node);
		state.scopeStack.pop();
	}
};

const enterNode = (state, node) => {
	if (node.type === AST_NODE.functionExpression) {
		enterFunctionExpression(state, node);
		return;
	}
	enterScopeNode(state, node);
	if (node.type === AST_NODE.variableDeclaration) {
		registerBinding(
			currentScope(state.scopeStack),
			createVariableBinding(node),
		);
	}
	if (
		node.type === AST_NODE.typeDeclaration ||
		node.type === AST_NODE.enumDeclaration
	) {
		registerBinding(
			currentScope(state.scopeStack),
			createTypeDeclarationBinding(node),
		);
	}
	if (node.type === AST_NODE.importDeclaration) {
		for (const specifier of node.specifiers ?? []) {
			registerBinding(
				currentScope(state.scopeStack),
				createImportBinding(node, specifier),
			);
		}
	}
};

const exitNode = (state, node) => {
	if (node.type === AST_NODE.functionExpression) {
		exitFunctionExpression(state, node);
		return;
	}
	exitScopeNode(state, node);
};

const buildScopeTree = (ast) => {
	const rootScope = createScope(null, ast.loc ?? null);
	const state = {
		scopeStack: [rootScope],
		functionStack: [],
		openScopes: new Set(),
	};
	walk(ast, {
		skipKeys: WALK_SKIP_KEYS,
		enter: (node) => {
			enterNode(state, node);
		},
		exit: (node) => {
			exitNode(state, node);
		},
	});
	return rootScope;
};

const collectScopeChainBindings = (scope, bindings) => {
	let current = scope;
	while (current) {
		for (const [name, binding] of current.bindings) {
			if (!bindings.has(name)) {
				bindings.set(name, binding);
			}
		}
		for (const [name, binding] of current.typeBindings) {
			if (!bindings.has(name)) {
				bindings.set(name, binding);
			}
		}
		current = current.parent;
	}
	return bindings;
};

// Resolves the bindings visible at `location` by lexical scope: the innermost
// block/function wins over outer scopes and the module, so locals of a sibling
// function or a nested block never leak. Each name is reported once, with the
// binding that actually resolves the name at the cursor.
export const collectVisibleBindings = (ast, location) => {
	const rootScope = buildScopeTree(ast);
	const scope = findInnermostScope(rootScope, location);
	return [...collectScopeChainBindings(scope, new Map()).values()];
};

export const resolveVisibleBinding = (
	ast,
	name,
	location,
	namespace = BINDING_NAMESPACE.value,
) => {
	const rootScope = buildScopeTree(ast);
	const scope = findInnermostScope(rootScope, location);
	let current = scope;
	while (current) {
		const binding = getNamespaceBindings(current, namespace).get(name);
		if (binding) {
			return binding;
		}
		current = current.parent;
	}
	return null;
};
