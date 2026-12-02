import { AST_NODE, ERROR_CODE } from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { stripTypeArguments } from "./async-task-type.js";
import { getDeclaration } from "./declaration-accessors.js";
import { selfContextStack } from "./expression-objects.js";
import { getImportEffectiveName } from "./imports.js";
import { isBefore, REQUIRED_FUNCTIONS } from "./types.js";
import { scopeEnter, scopeExit, walk } from "./walk.js";

export const checkUndefinedReferences = (state) => {
	const knownNames = new Set(REQUIRED_FUNCTIONS);
	for (const name of state.defined.keys()) {
		knownNames.add(name);
	}
	for (const statement of state.ast.body) {
		if (statement.type === AST_NODE.importDeclaration && statement.source) {
			for (const specifier of statement.specifiers)
				knownNames.add(getImportEffectiveName(specifier));
		}
	}

	walk(state.ast, {
		enter: (node) => {
			if (node.type === AST_NODE.functionExpression) {
				for (const param of node.params) {
					if (param?.name) knownNames.add(param.name);
				}
			}
		},
	});

	const options = {
		skipKeys: ["callee", "id"],
		enter: (node) => {
			if (node.type === AST_NODE.importDeclaration) return false;
			if (node.type === AST_NODE.enumDeclaration) {
				for (const member of node.members) knownNames.add(member.name);
				return false;
			}
			if (node.type === AST_NODE.typeDeclaration) {
				knownNames.add(node.name);
				return false;
			}
			if (node.type === AST_NODE.variableDeclaration) {
				const declaration = getDeclaration(node);
				if (declaration?.id?.name) knownNames.add(declaration.id.name);
				if (declaration?.init) walk(declaration.init, options);
				return false;
			}
			if (node.type === AST_NODE.objectLiteral) {
				const typeName = state.objectLiteralTypeMap.get(node);
				if (typeName) {
					selfContextStack.push(typeName);
				}
				return;
			}
			if (node.type === AST_NODE.thisExpression) {
				if (selfContextStack.length === 0) {
					state.errors.push(
						makeDiagnostic({
							code: ERROR_CODE.undefinedReference,
							params: { name: "this" },
							location: node.loc,
						}),
					);
				}
				return;
			}
			if (node.type === AST_NODE.callExpression && node.callee) {
				walk(node.callee, options);
				for (const argument of node.arguments) walk(argument, options);
				return false;
			}
			if (node.type === AST_NODE.memberExpression) {
				walk(node.object, options);
				const memberName = node.property?.name;
				if (node.object?.type === AST_NODE.thisExpression) {
					if (selfContextStack.length === 0) {
						state.errors.push(
							makeDiagnostic({
								code: ERROR_CODE.undefinedReference,
								params: { name: "this" },
								location: node.object.loc,
							}),
						);
					} else if (memberName) {
						const typeName = selfContextStack[selfContextStack.length - 1];
						const type = state.objectTypes[typeName];
						if (
							type &&
							!type.fields?.[memberName] &&
							!type.methods?.[memberName] &&
							!type.capturedFieldTypes?.has(memberName)
						) {
							state.errors.push(
								makeDiagnostic({
									code: ERROR_CODE.undefinedReference,
									params: { name: `this.${memberName}` },
									location: node.property.loc ?? node.loc,
								}),
							);
						}
					}
					return false;
				}
				if (node.object?.type === AST_NODE.identifier && memberName) {
					if (
						node.property?.name &&
						state.libEnumTypeNames.has(node.object.name)
					) {
						if (
							!state.libEnumMembersByType[node.object.name]?.has(memberName)
						) {
							state.errors.push(
								makeDiagnostic({
									code: ERROR_CODE.undefinedReference,
									params: {
										name: `${node.object.name}.${memberName}`,
									},
									location: node.property.loc ?? node.loc,
								}),
							);
						}
					}
				}
				return false;
			}
			if (node.type === AST_NODE.identifier && !knownNames.has(node.name)) {
				state.errors.push(
					makeDiagnostic({
						code: ERROR_CODE.undefinedReference,
						params: { name: node.name },
						location: node.loc,
					}),
				);
			}
		},
		exit: (node) => {
			if (node.type === AST_NODE.objectLiteral) {
				const typeName = state.objectLiteralTypeMap.get(node);
				if (typeName) {
					selfContextStack.pop();
				}
			}
		},
	};
	walk(state.ast, options);
};

export const checkUsedBeforeDeclaration = (state) => {
	const seen = new Set();
	for (const call of state.calls) {
		const definition = state.defined.get(call.name);
		if (!definition) continue;
		const key = `${call.location.start.line}:${call.location.start.column}:${call.name}`;
		if (seen.has(key)) continue;
		seen.add(key);
		if (isBefore(call.location.start, definition.loc.start)) {
			state.errors.push(
				makeDiagnostic({
					code: ERROR_CODE.usedBeforeDeclaration,
					params: { name: call.name },
					location: call.location,
				}),
			);
		}
	}
};

const reportDuplicateDeclaration = (state, name, location) => {
	state.errors.push(
		makeDiagnostic({
			code: ERROR_CODE.duplicateDeclaration,
			params: { name },
			location,
		}),
	);
};

const unwrapParenthesizedExpression = (node) => {
	let current = node;
	while (current?.type === AST_NODE.parenthesizedExpression) {
		current = current.expression;
	}
	return current ?? null;
};

// e95 has no named function declarations: a function gets its name from the
// `const`/`let` variable that holds it. Map each function expression to the
// declarator identifier so its own name can join its parameter scope. Functions
// without a binding (callbacks, object fields) stay unnamed.
const collectFunctionNamesByExpression = (ast) => {
	const names = new Map();
	walk(ast, {
		enter: (node) => {
			if (node.type !== AST_NODE.variableDeclaration) {
				return;
			}
			for (const declarator of node.declarations ?? []) {
				const initializer = unwrapParenthesizedExpression(declarator?.init);
				if (
					initializer?.type === AST_NODE.functionExpression &&
					declarator?.id?.name
				) {
					names.set(initializer, declarator.id.name);
				}
			}
		},
	});
	return names;
};

// A function's parameters and its body block share one lexical scope: a
// `const`/`let` in the body must not shadow a parameter (that would emit an
// invalid C++ redeclaration), and two parameters with the same name collide.
// The function's own name joins that scope as well, so a parameter or body local
// cannot reuse it; recursion stays legal because references are not declarations.
// The body block is skipped as a new scope by comparing it to `function.body`
// instead of assuming it is the first block encountered.
const enterFunctionScope = (
	state,
	node,
	scopeStack,
	functionStack,
	functionNames,
) => {
	const parameterScope = new Set();
	const functionName = functionNames.get(node);
	if (functionName) {
		parameterScope.add(functionName);
	}
	for (const param of node.params ?? []) {
		const name = param?.name;
		if (!name) {
			continue;
		}
		if (parameterScope.has(name)) {
			reportDuplicateDeclaration(state, name, param.loc ?? node.loc);
		}
		parameterScope.add(name);
	}
	scopeStack.push(parameterScope);
	functionStack.push(node);
};

const isFunctionBodyBlock = (node, functionStack) => {
	if (node.type !== AST_NODE.blockStatement) {
		return false;
	}
	const currentFunction = functionStack[functionStack.length - 1];
	return currentFunction?.body === node;
};

export const checkScopeDuplicates = (state) => {
	const scopeStack = [];
	const functionStack = [];
	const functionNames = collectFunctionNamesByExpression(state.ast);

	const allNames = new Set(REQUIRED_FUNCTIONS);

	for (const name of state.defined.keys()) {
		allNames.add(name);
	}
	// Imports are module-level bindings: they only conflict with another
	// declaration in the module scope, which `declarations.js` already validates.
	// A block-local (`let`/`const`) or parameter with the same name shadows the
	// import instead of colliding with it, so it must not be added here.
	scopeStack.push(allNames);

	walk(state.ast, {
		enter: (node) => {
			if (node.type === AST_NODE.functionExpression) {
				enterFunctionScope(
					state,
					node,
					scopeStack,
					functionStack,
					functionNames,
				);
				return;
			}
			if (isFunctionBodyBlock(node, functionStack)) {
				return;
			}
			scopeEnter(node, scopeStack);
			if (
				node.type === AST_NODE.variableDeclaration &&
				!state.topLevelSet.has(node)
			) {
				const declaration = getDeclaration(node);
				const name = declaration?.id?.name;
				if (name) {
					// Only a declaration in the same scope is a duplicate; a nested
					// block may shadow an outer local or an imported function, and a
					// function body shares its parameter scope.
					const currentScope = scopeStack[scopeStack.length - 1];
					if (currentScope.has(name)) {
						reportDuplicateDeclaration(
							state,
							name,
							declaration.id?.loc ?? node.loc,
						);
					}
					currentScope.add(name);
				}
			}
		},
		exit: (node) => {
			if (node.type === AST_NODE.functionExpression) {
				functionStack.pop();
				scopeStack.pop();
				return;
			}
			if (isFunctionBodyBlock(node, functionStack)) {
				return;
			}
			scopeExit(node, scopeStack);
		},
	});
};

const collectTypeAnnotationName = (names, annotation) => {
	const addName = (name) => {
		if (!name) {
			return;
		}
		names.add(name);
		const baseName = stripTypeArguments(name);
		if (baseName !== name) {
			names.add(baseName);
		}
	};
	if (typeof annotation === "string") {
		addName(annotation);
		return;
	}
	if (!annotation || typeof annotation !== "object") {
		return;
	}
	if (typeof annotation.type === "string" && annotation.type) {
		addName(annotation.type);
	}
	if (typeof annotation.name === "string" && annotation.name) {
		addName(annotation.name);
	}
	for (const member of annotation.members ?? []) {
		if (typeof member === "string") {
			addName(member);
		} else if (member && typeof member.name === "string") {
			addName(member.name);
		}
	}
};

// Names a function binds in its own scope: its parameters plus every variable it
// declares (including nested functions). Identifiers NOT in this set are free
// references to the enclosing/module scope. Shared by the checker (to reject an
// inline callback method that captures local state) and the closure codegen (to
// rewrite captures into `this.<name>`).
export const collectBoundNames = (functionExpression) => {
	const bound = new Set();
	for (const param of functionExpression?.params ?? []) {
		if (param?.name) {
			bound.add(param.name);
		}
	}
	walk(functionExpression, {
		enter: (node) => {
			if (node.type === AST_NODE.variableDeclaration) {
				for (const declaration of node.declarations ?? []) {
					if (declaration?.id?.name) {
						bound.add(declaration.id.name);
					}
				}
			}
		},
	});
	return bound;
};

export const collectReferencedNames = (ast) => {
	const names = new Set();

	const options = {
		enter: (node) => {
			if (node.type === AST_NODE.importDeclaration) {
				return false;
			}
			if (node.type === AST_NODE.variableDeclaration) {
				const declaration = getDeclaration(node);
				collectTypeAnnotationName(names, declaration?.id?.typeAnnotation);
				if (declaration?.init) walk(declaration.init, options);
				return false;
			}
			if (node.type === AST_NODE.functionExpression) {
				for (const param of node.params) {
					collectTypeAnnotationName(names, param?.typeAnnotation);
				}
				collectTypeAnnotationName(names, node.returnType);
				return;
			}
			if (node.type === AST_NODE.typeDeclaration) {
				for (const member of node.members ?? []) {
					collectTypeAnnotationName(names, member?.typeAnnotation);
					collectTypeAnnotationName(names, member?.returnType);
				}
				return false;
			}
			if (node.type === AST_NODE.asExpression && node.targetType?.name) {
				names.add(node.targetType.name);
			}
			if (node.type === AST_NODE.identifier) {
				names.add(node.name);
			}
		},
	};

	walk(ast, options);

	return names;
};

export const collectReferences = (state) => {
	for (const call of state.calls) {
		state.referenced.add(call.name);
	}
	for (const name of collectReferencedNames(state.ast)) {
		state.referenced.add(name);
	}
};
