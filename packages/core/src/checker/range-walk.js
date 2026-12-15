import { evaluateConstant } from "../const-eval.js";
import {
	AST_NODE,
	DATA_TYPE,
	ERROR_CODE,
	FLOAT_TYPES,
	UNRESOLVED_TYPE,
} from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { parseArrayType } from "./arrays.js";
import { getDeclaration } from "./declaration-accessors.js";
import {
	findFunctionReferenceSignature,
	resolveAnonymousFunctionReturnType,
	selfContextStack,
} from "./expression-objects.js";
import {
	compareSignatures,
	describeSignature,
	NOT_A_FUNCTION_DETAIL,
} from "./function-signature.js";
import { getNarrowingKey } from "./narrowing.js";
import { isNarrowedAt } from "./narrowing-regions.js";
import {
	decodeFunctionType,
	isObjectShapeType,
	resolveObjectFieldDefinition,
	resolveObjectFieldType,
} from "./object-shapes.js";
import {
	checkCastTargetType,
	handleBinaryExpression,
	handleConditionalExpression,
	handleUnaryExpression,
} from "./range-expressions.js";
import {
	getNonNullableType,
	getRootName,
	isFlashStringType,
	isNullableType,
	isNullLiteralNode,
	isNumericType,
	TYPE_RANGES,
	unwrapParentheses,
} from "./types.js";
import { resolveVariableType } from "./variables.js";
import { walk } from "./walk.js";

const handleScopeEnter = (state, node) => {
	if (state.scopeNodeTypes.has(node.type)) {
		state.context.rangeScopes.push(new Map());
	}
};

const handleObjectLiteralEnter = (state, node) => {
	if (node.type === AST_NODE.objectLiteral) {
		const typeName = state.objectLiteralTypeMap.get(node);
		if (typeName) {
			selfContextStack.push(typeName);
		}
	}
};

const handleFunctionExpression = (state, node) => {
	if (node.type !== AST_NODE.functionExpression) {
		return;
	}
	for (const param of node.params) {
		if (!param?.typeAnnotation) {
			continue;
		}
		const type = param.typeAnnotation.type;
		const range = TYPE_RANGES[type];
		if (!range && type !== DATA_TYPE.string) {
			continue;
		}
		state.context.registerVariableRange(param.name, {
			...(range ?? {}),
			type,
			isConst: false,
		});
	}
};

const handleVariableDeclaration = (state, node) => {
	if (node.type !== AST_NODE.variableDeclaration) {
		return;
	}
	const declaration = getDeclaration(node);
	const name = declaration?.id?.name;
	const variableType = resolveVariableType(
		state.ast,
		node,
		state.wordType,
		state.context.resolveVariableNameType,
		state.resolveLibraryCallType,
		state.wordSize,
		state.objectTypes,
		null,
		state.narrowingRegions,
	);
	const range = variableType ? TYPE_RANGES[variableType] : null;

	if (name) {
		state.context.registerVariableRange(
			name,
			range
				? {
						...range,
						type: variableType,
						isConst: node.kind === "const",
					}
				: { type: variableType, isConst: node.kind === "const" },
		);
	}
	if (name && variableType) {
		state.targetTypeStack.push(variableType);
	}

	const floatContext = FLOAT_TYPES.has(variableType) ? variableType : null;
	const resolvedValue = evaluateConstant(
		state.ast,
		declaration?.init,
		floatContext,
	);

	if (resolvedValue !== null) {
		state.context.checkValueOutOfRange(
			name,
			resolvedValue,
			variableType ?? state.wordType,
			declaration?.init?.loc ?? node.loc,
		);
	}

	state.context.checkAssignmentTypeMismatch(
		name,
		variableType ?? state.wordType,
		declaration?.init,
		floatContext,
		declaration?.init?.loc ?? node.loc,
		declaration?.id?.typeAnnotation ? state.resolveCallType : null,
	);
};

// A local named type whose methods are function-pointer MEMBERS (a writable
// slot): a callback record, a plain type that only declares signatures, or a
// stateless closure factory. A stateful closure keeps its methods as free
// functions over `Object<T>`, so it has no slot to overwrite.
const hasFunctionPointerMethodSlot = (state, receiverType) => {
	const typeInfo = state.objectTypes?.[receiverType];
	if (!state.localObjectTypeNames?.has(receiverType)) {
		return false;
	}
	if (Object.keys(typeInfo?.methods ?? {}).length === 0) {
		return false;
	}
	return !state.closureStatefulTypeNames?.has(receiverType);
};

// Rejects assigning to a name that is a METHOD of the receiver's type when that
// method is a free function (a stateful closure or a library class): there is no
// per-instance slot to overwrite. A local type whose methods are
// function-pointer MEMBERS has a real slot, so reassigning it has TS semantics
// and is validated by `checkFunctionFieldAssignment`.
const checkMethodAssignment = (state, node) => {
	if (node.type !== AST_NODE.assignmentExpression) {
		return;
	}
	const { left } = node;
	if (left?.type !== AST_NODE.memberExpression) {
		return;
	}
	if (left.object?.type !== AST_NODE.identifier) {
		return;
	}
	const methodName = left.property?.name;
	if (!methodName) {
		return;
	}
	const receiverType = state.variableTypes.resolve(
		left.object.name,
		left.object.loc,
	);
	const typeInfo = state.objectTypes?.[receiverType];
	if (!typeInfo?.methods?.[methodName]) {
		return;
	}
	if (hasFunctionPointerMethodSlot(state, receiverType)) {
		return;
	}
	state.errors.push(
		makeDiagnostic({
			code: ERROR_CODE.methodAssignment,
			params: { name: `${left.object.name}.${methodName}` },
			location: left.loc ?? node.loc,
		}),
	);
};

// Resolves the type of an assignment receiver. A bare identifier keeps using
// the registered variable types (import aliases included); a nested member
// chain is resolved through the shared expression-type resolver, which walks
// `object` recursively and already understands parentheses and calls.
const resolveReceiverExpressionType = (state, object) => {
	if (!object) {
		return null;
	}
	if (object.type === AST_NODE.identifier) {
		const variableType = state.variableTypes.resolve(object.name, object.loc);
		if (variableType) {
			return variableType;
		}
	}
	return state.context.resolveCheckExpressionType(object) ?? null;
};

// Human-readable dotted path for diagnostics (`nested.inner.fun`). A nested
// receiver has no `name`, so the message must describe the whole chain.
const describeMemberPath = (node) => {
	if (!node) {
		return "";
	}
	if (node.type === AST_NODE.identifier) {
		return node.name;
	}
	if (node.type === AST_NODE.thisExpression) {
		return "this";
	}
	if (node.type === AST_NODE.memberExpression) {
		const objectPath = describeMemberPath(node.object);
		const propertyName = node.property?.name ?? "";
		return objectPath ? `${objectPath}.${propertyName}` : propertyName;
	}
	return "";
};

// Human-readable target name for an assignment diagnostic: a bare identifier,
// a dotted member path (`packet.sample`) or an array index (`list[…]`).
const describeAssignmentTarget = (node) => {
	if (!node) {
		return "";
	}
	if (node.type === AST_NODE.identifier) {
		return node.name;
	}
	if (node.type === AST_NODE.memberExpression) {
		return describeMemberPath(node);
	}
	if (node.type === AST_NODE.indexExpression) {
		const objectPath = describeAssignmentTarget(node.object);
		return objectPath ? `${objectPath}[…]` : "array[…]";
	}
	return "";
};

// A nullable/optional member destination accepts `null` (the same rule as an
// object literal field), so `item.task = null` stays valid even though the
// stored field type is non-nullable.
const isNullAssignableMember = (state, node) => {
	if (node?.type !== AST_NODE.memberExpression) {
		return false;
	}
	const propertyName = node.property?.name;
	if (!propertyName) {
		return false;
	}
	const receiverType = resolveReceiverExpressionType(state, node.object);
	if (!receiverType) {
		return false;
	}
	const definition = resolveObjectFieldDefinition(
		receiverType,
		propertyName,
		state.objectTypes,
	);
	return Boolean(definition?.optional) || isNullableType(definition?.type);
};

const resolveExpectedFunctionFieldSignature = (
	state,
	receiverType,
	methodName,
) => {
	const fieldType = resolveObjectFieldType(
		receiverType,
		methodName,
		state.objectTypes,
	);
	const decoded = decodeFunctionType(fieldType);
	if (decoded) {
		return {
			params: decoded.parameterTypes.map((type) => {
				return { type };
			}),
			returnType: decoded.returnType ?? DATA_TYPE.void,
		};
	}
	const typeInfo = state.objectTypes?.[receiverType];
	if (!hasFunctionPointerMethodSlot(state, receiverType)) {
		return null;
	}
	const method = typeInfo?.methods?.[methodName];
	if (!method) {
		return null;
	}
	return {
		params: (method.params ?? []).map((param) => {
			return { name: param.name, type: param.type ?? null };
		}),
		returnType: method.returnType ?? DATA_TYPE.void,
	};
};

const resolveActualFunctionFieldSignature = (state, right) => {
	// A parenthesized value (`(second.callback)`) is the same expression as its
	// inner form; resolve through any nesting so parenthesized copies infer the
	// real function signature instead of falling back to "not a function".
	const value = unwrapParentheses(right);
	if (value?.type === AST_NODE.identifier) {
		const referenceSignature = findFunctionReferenceSignature(
			state.ast,
			value.name,
			(name, location) => {
				return state.variableTypes.resolve(name, location);
			},
			state.resolveCallType,
			state.wordSize,
			state.objectTypes,
			(name) => {
				return state.functionDefinitions?.[name];
			},
			value.loc,
		);
		if (referenceSignature) {
			return referenceSignature;
		}
		// The reference resolver only follows function declarations and aliases.
		// A variable that holds a function pointer (e.g. an alias introduced by a
		// `const`) still exposes its encoded `fn(ret)(params)` type, so decode it
		// instead of reporting a false "not a function" mismatch.
		const variableType = state.variableTypes.resolve(value.name, value.loc);
		const decoded = decodeFunctionType(variableType);
		if (!decoded) {
			return null;
		}
		return {
			params: decoded.parameterTypes.map((type) => {
				return { type };
			}),
			returnType: decoded.returnType ?? DATA_TYPE.void,
		};
	}
	// A function field read from another object (`second.callback`) is a real
	// function pointer too: resolve its receiver type and decode the target
	// field's signature, so copying a compatible field is allowed and a
	// mismatching one reports the signature error instead of "not a function".
	if (value?.type === AST_NODE.memberExpression) {
		const methodName = value.property?.name;
		if (!methodName) {
			return null;
		}
		const receiverType = resolveReceiverExpressionType(state, value.object);
		if (!receiverType) {
			return null;
		}
		return resolveExpectedFunctionFieldSignature(
			state,
			receiverType,
			methodName,
		);
	}
	if (value?.type === AST_NODE.functionExpression) {
		return {
			params: (value.params ?? []).map((param) => {
				return { name: param.name, type: param.typeAnnotation?.type ?? null };
			}),
			returnType:
				resolveAnonymousFunctionReturnType(
					value,
					(name, location) => {
						return state.variableTypes.resolve(name, location);
					},
					state.resolveCallType,
					state.wordSize,
					state.ast,
					state.objectTypes,
					(name) => {
						return state.functionDefinitions?.[name];
					},
				) ?? DATA_TYPE.void,
		};
	}
	return null;
};

// An unresolved identifier is already reported by the undefined-reference
// check, so it must not also produce a function-field mismatch (no cascade).
const isUnresolvedIdentifier = (state, right) => {
	if (right?.type !== AST_NODE.identifier) {
		return false;
	}
	if (state.variableTypes.has(right.name)) {
		return false;
	}
	if (state.functionDefinitions?.[right.name]) {
		return false;
	}
	if (state.defined?.has(right.name)) {
		return false;
	}
	return !state.functionDefinitions?.[right.name];
};

// A function field of an anonymous shape or of a local method-only type (a
// callback record) lowers to a C function pointer, so the assigned function
// must match the slot exactly. The diagnostic points at the assigned value
// (`right.loc`): that is the function whose signature is wrong, mirroring the
// callback-argument check, which also anchors at the argument.
const checkFunctionFieldAssignment = (state, node) => {
	if (node.type !== AST_NODE.assignmentExpression || node.operator !== "=") {
		return;
	}
	const { left, right } = node;
	if (left?.type !== AST_NODE.memberExpression) {
		return;
	}
	const methodName = left.property?.name;
	if (!methodName) {
		return;
	}
	const receiverType = resolveReceiverExpressionType(state, left.object);
	if (!receiverType) {
		return;
	}
	const expected = resolveExpectedFunctionFieldSignature(
		state,
		receiverType,
		methodName,
	);
	if (!expected) {
		return;
	}
	if (isUnresolvedIdentifier(state, unwrapParentheses(right))) {
		return;
	}
	const actual = resolveActualFunctionFieldSignature(state, right);
	const detail = actual
		? compareSignatures(expected, actual)
		: NOT_A_FUNCTION_DETAIL;
	if (!detail) {
		return;
	}
	state.errors.push(
		makeDiagnostic({
			code: ERROR_CODE.functionFieldSignatureMismatch,
			params: {
				name: `${describeMemberPath(left.object)}.${methodName}`,
				expected: describeSignature(expected),
				actual: actual ? describeSignature(actual) : NOT_A_FUNCTION_DETAIL,
				detail,
			},
			location: right?.loc ?? left.loc ?? node.loc,
		}),
	);
};

// A compound assignment stores `target op value` back into the target, so the
// destination type itself must support the operator, not only the RHS. Numeric
// types support every arithmetic compound operator and `string` supports `+=`;
// arrays, objects, functions, `void`, `boolean` and `char` have no
// `operator<op>=` in the generated C++, so assigning to them is rejected
// instead of emitting invalid code. Unknown types stay accepted to avoid false
// positives on aliases/enums the checker does not model.
const supportsCompoundOperator = (targetType, operator, objectTypes) => {
	const nonNullType = getNonNullableType(targetType);
	if (nonNullType === DATA_TYPE.string) {
		return operator === "+=";
	}
	if (isNumericType(nonNullType)) {
		return true;
	}
	if (!nonNullType || nonNullType === UNRESOLVED_TYPE) {
		return true;
	}
	if (
		parseArrayType(nonNullType) ||
		decodeFunctionType(nonNullType) ||
		isObjectShapeType(nonNullType) ||
		objectTypes?.[nonNullType] ||
		nonNullType === DATA_TYPE.void ||
		nonNullType === DATA_TYPE.boolean ||
		nonNullType === DATA_TYPE.char
	) {
		return false;
	}
	return true;
};

// A compound assignment (`+=`, `-=`, `*=`, `/=`, `%=`) stores the result back
// into the same destination, so its RHS obeys the exact same assignability rule
// as `=` (ranges, shapes, arrays, nullable and object literals). A nullable
// destination only accepts it once narrowed: the value is guaranteed present
// inside the region and the payload type is the declared type without `null`;
// outside it, `nullable<T> <op>= value` has no `operator<op>=` and would emit
// invalid C++, so it is rejected instead of desreferencing blindly.
const handleCompoundAssignment = (state, node, targetType) => {
	const { left, right } = node;
	const isSimpleTarget = left.type === AST_NODE.identifier;
	const narrowingKey = getNarrowingKey(left);
	const isNarrowed = Boolean(
		narrowingKey &&
			isNarrowedAt(narrowingKey, left.loc ?? node.loc, state.narrowingRegions),
	);
	const isNullableTarget = Boolean(targetType && isNullableType(targetType));
	if (isNullableTarget && !isNarrowed) {
		// A simple nullable local is already rejected by the nullable-uses pass;
		// only member/index destinations need the diagnostic here (no duplicate).
		if (!isSimpleTarget) {
			state.errors.push(
				makeDiagnostic({
					code: ERROR_CODE.nullableOperation,
					params: { name: describeAssignmentTarget(left), type: targetType },
					location: left.loc ?? node.loc,
				}),
			);
		}
		return;
	}
	const resolvedTargetType = isNullableTarget
		? getNonNullableType(targetType)
		: targetType && targetType !== UNRESOLVED_TYPE
			? targetType
			: null;
	if (!resolvedTargetType) {
		return;
	}
	if (
		!supportsCompoundOperator(
			resolvedTargetType,
			node.operator,
			state.objectTypes,
		)
	) {
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.nonNumericOperand,
				params: { type: resolvedTargetType, operator: node.operator },
				location: left.loc ?? node.loc,
			}),
		);
		return;
	}
	const targetName = isSimpleTarget
		? left.name
		: describeAssignmentTarget(left);
	const floatContext = FLOAT_TYPES.has(resolvedTargetType)
		? resolvedTargetType
		: null;
	const resolvedValue = evaluateConstant(state.ast, right, floatContext);
	if (resolvedValue !== null) {
		state.context.checkValueOutOfRange(
			targetName,
			resolvedValue,
			resolvedTargetType,
			right.loc ?? node.loc,
		);
	}
	state.context.checkAssignmentTypeMismatch(
		targetName,
		resolvedTargetType,
		right,
		floatContext,
		right.loc ?? node.loc,
		state.resolveCallType,
		!isSimpleTarget,
		!isSimpleTarget,
	);
};

const resolveReadOnlyFlashTargetName = (state, left) => {
	if (left?.type !== AST_NODE.indexExpression) {
		return null;
	}
	const objectType = state.context.resolveCheckExpressionType(left.object);
	if (!isFlashStringType(objectType)) {
		return null;
	}
	return describeAssignmentTarget(left);
};

const handleAssignmentExpression = (state, node) => {
	if (node.type !== AST_NODE.assignmentExpression) {
		return;
	}
	const { left, right } = node;
	const rootName = getRootName(left);
	const isSimpleTarget = left.type === AST_NODE.identifier;

	checkMethodAssignment(state, node);
	checkFunctionFieldAssignment(state, node);
	const readOnlyFlashTarget = resolveReadOnlyFlashTargetName(state, left);
	if (readOnlyFlashTarget) {
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.readOnlyFlashString,
				params: { name: readOnlyFlashTarget },
				location: left.loc ?? node.loc,
			}),
		);
		return;
	}

	if (isSimpleTarget && state.context.resolveVariableRange(rootName)?.isConst) {
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.constReassignment,
				params: { name: rootName },
				location: left.loc ?? node.loc,
			}),
		);
	}

	const targetType = isSimpleTarget
		? (state.context.resolveVariableRange(left.name)?.type ??
			state.context.resolveVariableTypeAt(left.name, left.loc))
		: state.context.resolveCheckExpressionType(left);
	state.targetTypeStack.push(targetType);

	if (node.operator !== "=") {
		handleCompoundAssignment(state, node, targetType);
		return;
	}

	// A non-simple destination (a member or an index) is validated like a plain
	// variable when its type is known: an anonymous shape assigned to a nominal
	// field/element must be annotated at its declaration, and an incompatible
	// value is reported instead of emitting invalid C++.
	const resolvedTargetType =
		targetType && targetType !== UNRESOLVED_TYPE ? targetType : null;
	if (!isSimpleTarget && !resolvedTargetType) {
		return;
	}

	if (
		!isSimpleTarget &&
		isNullLiteralNode(right) &&
		isNullAssignableMember(state, left)
	) {
		return;
	}

	const targetName = isSimpleTarget
		? left.name
		: describeAssignmentTarget(left);
	const floatContext = FLOAT_TYPES.has(resolvedTargetType)
		? resolvedTargetType
		: null;
	const resolvedValue = evaluateConstant(state.ast, right, floatContext);

	if (resolvedValue !== null) {
		state.context.checkValueOutOfRange(
			targetName,
			resolvedValue,
			resolvedTargetType ?? state.wordType,
			right.loc ?? node.loc,
		);
	}

	state.context.checkAssignmentTypeMismatch(
		targetName,
		resolvedTargetType ?? state.wordType,
		right,
		floatContext,
		right.loc ?? node.loc,
		state.resolveCallType,
		!isSimpleTarget,
		!isSimpleTarget,
	);

	// A function reference/expression is a real value; the expression resolver
	// does not surface it as a type, so the shared assignability rule cannot see
	// it. Storing it in a destination that is not a function slot is a type
	// mismatch (a numeric member, for example).
	if (isSimpleTarget || !resolvedTargetType) {
		return;
	}
	const functionValue = resolveActualFunctionFieldSignature(state, right);
	if (
		functionValue &&
		!decodeFunctionType(resolvedTargetType) &&
		!decodeFunctionType(state.context.resolveCheckExpressionType(left))
	) {
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.assignmentTypeMismatch,
				params: {
					name: targetName,
					type: resolvedTargetType,
					rhsType: describeSignature(functionValue),
				},
				location: right.loc ?? node.loc,
			}),
		);
	}
};

const handleUpdateExpression = (state, node) => {
	if (node.type !== AST_NODE.updateExpression) {
		return;
	}
	state.errors.push(
		makeDiagnostic({
			code: ERROR_CODE.updateExpressionNotAllowed,
			params: {
				operator: node.operator,
				operator0: node.operator[0],
			},
			location: node.loc,
		}),
	);

	const name = node.argument?.name;

	if (name && state.context.resolveVariableRange(name)?.isConst) {
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.constReassignment,
				params: { name },
				location: node.argument?.loc ?? node.loc,
			}),
		);
	}
};

const handleScopeExit = (state, node) => {
	if (state.scopeNodeTypes.has(node.type)) {
		state.context.rangeScopes.pop();
	}
};

const handleObjectLiteralExit = (state, node) => {
	if (node.type === AST_NODE.objectLiteral) {
		const typeName = state.objectLiteralTypeMap.get(node);
		if (typeName) {
			selfContextStack.pop();
		}
	}
};

const handleTargetStackExit = (state, node) => {
	if (
		node.type === AST_NODE.variableDeclaration ||
		node.type === AST_NODE.assignmentExpression
	) {
		state.targetTypeStack.pop();
	}
};

export const runRangeCheck = (state) => {
	walk(state.ast, {
		enter: (node) => {
			handleScopeEnter(state, node);
			handleObjectLiteralEnter(state, node);
			handleFunctionExpression(state, node);
			handleVariableDeclaration(state, node);
			handleAssignmentExpression(state, node);
			handleUpdateExpression(state, node);
			checkCastTargetType(state, node);
			handleBinaryExpression(state, node);
			handleConditionalExpression(state, node);
			handleUnaryExpression(state, node);
		},
		exit: (node) => {
			handleScopeExit(state, node);
			handleObjectLiteralExit(state, node);
			handleTargetStackExit(state, node);
		},
	});
};
