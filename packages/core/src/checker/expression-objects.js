import { AST_NODE, DATA_TYPE } from "../constants.js";
import { inferArrayElementType } from "./arrays.js";
import { resolveExpressionType } from "./expressions.js";
import { encodeFunctionType } from "./object-shapes.js";
import {
	getFunctionSignatures,
	resolveSignatureReturnType,
} from "./overloads.js";
import { inferFunctionReturnType } from "./return-inference.js";
import { resolveWordDataType } from "./type-resolution.js";
import { isBefore } from "./types.js";
import { SCOPE_NODE_TYPES, walk } from "./walk.js";

export const selfContextStack = [];

// A function with no `return <value>` is a void function; that is a real type,
// not an uninferable one, so it must not trigger the "annotate the return" hint.
const hasValuedReturn = (functionExpression) => {
	let found = false;
	walk(functionExpression.body, {
		enter: (node) => {
			if (found) {
				return false;
			}
			if (node.type === AST_NODE.returnStatement && node.argument) {
				found = true;
				return false;
			}
			return undefined;
		},
	});
	return found;
};

// The return type is optional in e95: when the arrow has no annotation, infer it
// from its `return` statements. Parameters are visible to the inference through
// a resolver that checks the function's own parameter types first.
export const resolveAnonymousFunctionReturnType = (
	functionExpression,
	resolveNameType,
	resolveCallType,
	wordSize,
	ast,
	objectTypes,
	resolveImportedFunction = null,
) => {
	const declared = functionExpression.returnType?.name;
	if (declared) {
		return declared;
	}
	if (!ast) {
		return null;
	}
	const parameterTypes = new Map();
	for (const param of functionExpression.params ?? []) {
		parameterTypes.set(param.name, param.typeAnnotation?.type ?? null);
	}
	const resolveLocalNameType = (name, location) => {
		return parameterTypes.has(name)
			? parameterTypes.get(name)
			: (resolveNameType?.(name, location) ?? null);
	};
	const inferred = inferFunctionReturnType(
		functionExpression,
		resolveLocalNameType,
		resolveCallType,
		wordSize,
		ast,
		objectTypes,
		resolveImportedFunction,
	);
	if (inferred.conflict) {
		return null;
	}
	if (inferred.type) {
		return inferred.type;
	}
	return hasValuedReturn(functionExpression) ? null : DATA_TYPE.void;
};

const buildParameterTypes = (functionExpression) => {
	return (functionExpression.params ?? []).map((param) => {
		return { type: param.typeAnnotation?.type ?? null };
	});
};

const locationContains = (outer, inner) => {
	if (!outer || !inner) {
		return false;
	}
	return !isBefore(inner.start, outer.start) && !isBefore(outer.end, inner.end);
};

const toReferenceBinding = (declaration, declarationKind) => {
	if (declaration.init?.type === AST_NODE.functionExpression) {
		return { functionExpression: declaration.init };
	}
	if (
		declaration.init?.type === AST_NODE.identifier &&
		declarationKind === "const"
	) {
		return {
			aliasName: declaration.init.name,
			aliasLocation: declaration.init.loc,
		};
	}
	return { nonFunction: true };
};

// Lexical scopes that hold bindings: every block-like statement plus the
// function itself (its parameters). Tracking only function scopes would let a
// block-local declaration shadow an import for the whole function body instead
// of just its block.
const REFERENCE_SCOPE_NODE_TYPES = new Set([
	...SCOPE_NODE_TYPES,
	AST_NODE.functionExpression,
]);

// Resolves the binding actually visible at `referenceLocation` by lexical scope:
// the innermost enclosing block (or function, or module) wins over outer scopes,
// so a parameter or local of another function never leaks into a module-level
// reference and a block-local declaration only shadows within its block. A local
// binding still shadows any import of the same name, and an alias is only
// followed when the binding is a `const` identifier (a reassigned `let` is never
// mistaken for a function). Without a location it falls back to the deepest
// declaration, which is enough for callers that only need the arrow.
const collectReferenceBindings = (ast, name, referenceLocation) => {
	const candidates = [];
	const scopeStack = [];
	walk(ast, {
		enter: (node) => {
			if (REFERENCE_SCOPE_NODE_TYPES.has(node.type)) {
				scopeStack.push(node);
			}
			if (node.type === AST_NODE.functionExpression) {
				if (referenceLocation) {
					for (const param of node.params ?? []) {
						if (param.name !== name) {
							continue;
						}
						if (!locationContains(node.loc, referenceLocation)) {
							continue;
						}
						candidates.push({
							depth: scopeStack.length,
							binding: param.typeAnnotation?.functionType
								? { functionType: param.typeAnnotation.functionType }
								: { nonFunction: true },
						});
					}
				}
				return;
			}
			if (node.type === AST_NODE.variableDeclaration) {
				const declaration = node.declarations?.[0];
				if (declaration?.id?.name !== name) {
					return;
				}
				const scopeNode = scopeStack[scopeStack.length - 1] ?? ast;
				if (
					referenceLocation &&
					!locationContains(scopeNode.loc, referenceLocation)
				) {
					return;
				}
				candidates.push({
					depth: scopeStack.length,
					binding: toReferenceBinding(declaration, node.kind),
				});
			}
		},
		exit: (node) => {
			if (REFERENCE_SCOPE_NODE_TYPES.has(node.type)) {
				scopeStack.pop();
			}
		},
	});
	if (candidates.length === 0) {
		return null;
	}
	return candidates.reduce((best, candidate) => {
		return candidate.depth >= best.depth ? candidate : best;
	}).binding;
};

// Resolves the function a reference property points to, following local aliases
// (`const h = f`) and, when no local binding shadows the name, an imported
// library function. Library signatures come from the injected resolver, which
// resolves an import alias to its `buildLibraryFunctionDefinitions` entry.
const resolveFunctionReference = (
	ast,
	name,
	resolveImportedFunction,
	visited,
	referenceLocation,
) => {
	if (visited.has(name)) {
		return null;
	}
	visited.add(name);
	const local = collectReferenceBindings(ast, name, referenceLocation);
	if (local) {
		if (local.aliasName) {
			return resolveFunctionReference(
				ast,
				local.aliasName,
				resolveImportedFunction,
				visited,
				local.aliasLocation,
			);
		}
		return local.nonFunction ? null : local;
	}
	if (!resolveImportedFunction) {
		return null;
	}
	const definition = resolveImportedFunction(name);
	return definition ? { libraryDefinition: definition } : null;
};

const findReferencedFunction = (
	ast,
	name,
	resolveImportedFunction,
	referenceLocation = null,
) => {
	return resolveFunctionReference(
		ast,
		name,
		resolveImportedFunction,
		new Set(),
		referenceLocation,
	);
};

const signatureFromLibraryDefinition = (definition) => {
	const signature = getFunctionSignatures(definition)[0];
	if (!signature) {
		return null;
	}
	return {
		params: (signature.params ?? []).map((param) => {
			return { type: param.type ?? null };
		}),
		returnType: resolveSignatureReturnType(definition, signature),
	};
};

// An anonymous object may store a function by REFERENCE (`{ fun: anotherFun }`)
// instead of an inline body. The referenced function's signature is read from
// its declaration (a `const` arrow, a function-typed parameter, an alias, or an
// imported library function), so the shape can still carry a real
// function-pointer type.
export const findFunctionReferenceSignature = (
	ast,
	name,
	resolveNameType,
	resolveCallType,
	wordSize,
	objectTypes,
	resolveImportedFunction,
	referenceLocation = null,
) => {
	const referenced = findReferencedFunction(
		ast,
		name,
		resolveImportedFunction,
		referenceLocation,
	);
	if (!referenced) {
		return null;
	}
	if (referenced.functionType) {
		return {
			params: (referenced.functionType.params ?? []).map((functionParam) => {
				return { type: functionParam.type ?? null };
			}),
			returnType: referenced.functionType.returnType ?? null,
		};
	}
	if (referenced.libraryDefinition) {
		return signatureFromLibraryDefinition(referenced.libraryDefinition);
	}
	return {
		params: buildParameterTypes(referenced.functionExpression),
		returnType: resolveAnonymousFunctionReturnType(
			referenced.functionExpression,
			resolveNameType,
			resolveCallType,
			wordSize,
			ast,
			objectTypes,
			resolveImportedFunction,
		),
	};
};

export const findReferencedFunctionExpression = (
	ast,
	name,
	referenceLocation = null,
) => {
	const referenced = findReferencedFunction(ast, name, null, referenceLocation);
	return referenced?.functionExpression ?? null;
};

// The function type (`fn(ret)(params)`) a reference name resolves to, if any.
// Reused by the variable resolver so `const h = someFunction` is stored as a
// real function pointer instead of falling back to the word type.
export const resolveFunctionReferenceType = (
	ast,
	name,
	resolveNameType,
	resolveCallType,
	wordSize,
	objectTypes,
	resolveImportedFunction = null,
	referenceLocation = null,
) => {
	const signature = findFunctionReferenceSignature(
		ast,
		name,
		resolveNameType,
		resolveCallType,
		wordSize,
		objectTypes,
		resolveImportedFunction,
		referenceLocation,
	);
	return signature ? encodeFunctionType(signature) : null;
};

// True when a local binding (a parameter, a local declaration or an alias)
// shadows `name` at `referenceLocation`. The render context uses it to keep the
// local C++ name instead of mapping the identifier to its import namespace.
export const hasVisibleLocalBinding = (ast, name, referenceLocation) => {
	return collectReferenceBindings(ast, name, referenceLocation) !== null;
};

// The binding visible at `referenceLocation` (`functionExpression`, `functionType`,
// `aliasName` or `nonFunction`), or null when the name resolves to an import.
// Codegen uses the kind to tell a local function declaration (which keeps its
// own parameter metadata) from a value binding that shadows an import.
export const resolveVisibleReferenceBinding = (
	ast,
	name,
	referenceLocation,
) => {
	return collectReferenceBindings(ast, name, referenceLocation);
};

export const collectObjectLiteralTypes = (ast, objectTypes) => {
	const typeMap = new Map();
	const typeStack = [];

	walk(ast, {
		enter: (node) => {
			if (node.type === AST_NODE.variableDeclaration) {
				const annotation = node.declarations?.[0]?.id?.typeAnnotation?.type;
				if (annotation && objectTypes?.[annotation]) {
					typeStack.push(annotation);
				}
			}
			if (node.type === AST_NODE.functionExpression) {
				const returnType = node.returnType?.name;
				if (returnType && objectTypes?.[returnType]) {
					typeStack.push(returnType);
				}
			}
			if (node.type === AST_NODE.objectLiteral) {
				const typeName = typeStack[typeStack.length - 1];
				if (typeName) {
					typeMap.set(node, typeName);
				}
			}
		},
		exit: (node) => {
			if (node.type === AST_NODE.variableDeclaration) {
				const annotation = node.declarations?.[0]?.id?.typeAnnotation?.type;
				if (annotation && objectTypes?.[annotation]) {
					typeStack.pop();
				}
			}
			if (node.type === AST_NODE.functionExpression) {
				const returnType = node.returnType?.name;
				if (returnType && objectTypes?.[returnType]) {
					typeStack.pop();
				}
			}
		},
	});
	return typeMap;
};

export const resolveSelfFieldForType = (name, objectTypes) => {
	for (let index = selfContextStack.length - 1; index >= 0; index--) {
		const typeName = selfContextStack[index];
		const fields = objectTypes?.[typeName]?.fields;
		const field = fields?.[name];
		if (field) {
			return field;
		}
		const capturedType = objectTypes?.[typeName]?.capturedFieldTypes?.get(name);
		if (capturedType) {
			return { type: capturedType };
		}
	}
	return null;
};

export const inferObjectFields = (
	objectNode,
	resolveNameType,
	resolveCallType,
	objectTypes,
	wordSize,
	ast = null,
	wordType = null,
	resolveElementType = null,
	widenToWord = true,
	resolveImportedFunction = null,
) => {
	const fields = {};
	for (const property of objectNode.properties ?? []) {
		if (property.value?.type === AST_NODE.functionExpression) {
			const functionExpression = property.value;
			const params = functionExpression.params.map((param) => ({
				name: param.name,
				type: param.typeAnnotation?.type ?? null,
			}));
			const returnType =
				resolveAnonymousFunctionReturnType(
					functionExpression,
					resolveNameType,
					resolveCallType,
					wordSize,
					ast,
					objectTypes,
					resolveImportedFunction,
				) ?? DATA_TYPE.void;
			fields[property.key] = {
				kind: "method",
				type: encodeFunctionType({
					params: buildParameterTypes(functionExpression),
					returnType,
				}),
				params,
				returnType,
			};
			continue;
		}
		if (property.value?.type === AST_NODE.identifier && ast) {
			const signature = findFunctionReferenceSignature(
				ast,
				property.value.name,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				resolveImportedFunction,
				property.value.loc,
			);
			if (signature) {
				fields[property.key] = {
					type: encodeFunctionType(signature),
				};
				continue;
			}
		}
		if (property.value?.type === AST_NODE.arrayLiteral) {
			const elementType = inferArrayElementType(
				ast,
				property.value.elements,
				resolveNameType,
				wordType ?? resolveWordDataType(wordSize),
				resolveElementType,
				widenToWord,
			);
			fields[property.key] = elementType
				? { type: `${elementType}[]` }
				: { type: null };
			continue;
		}
		const fieldType = resolveExpressionType(
			resolveNameType,
			property.value,
			null,
			resolveCallType,
			wordSize,
			objectTypes,
			ast,
			wordType,
			resolveElementType,
			widenToWord,
			resolveImportedFunction,
		);
		fields[property.key] = fieldType ? { type: fieldType } : { type: null };
	}
	return fields;
};
