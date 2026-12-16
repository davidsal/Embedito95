import {
	AST_NODE,
	DATA_TYPE,
	ERROR_CODE,
	FLOAT_TYPES,
	UNRESOLVED_TYPE,
} from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { parseArrayElementType } from "./arrays.js";
import { isAsyncTaskType, unwrapAsyncTaskType } from "./async-task-type.js";
import {
	resolveExpressionType,
	resolveMethodCallReturnType,
} from "./expressions.js";
import { flattenLogicalChain, resolveLogicalResultType } from "./logical.js";
import { getNarrowingKey } from "./narrowing.js";
import { resolveNarrowedType } from "./narrowing-regions.js";
import { decodeFunctionType, resolveObjectFieldType } from "./object-shapes.js";
import { normalizeOperandTypes } from "./operators.js";
import {
	resolveLiteralDataType,
	resolveNegationType,
} from "./type-resolution.js";
import {
	CHARACTER_TYPES,
	COMPARISON_OPERATORS,
	isNullableType,
	isNumericType,
	isStringType,
	LOGICAL_OPERATORS,
	NULL_TYPE,
} from "./types.js";

const resolveMemberExpressionType = (context, node) => {
	const propertyName = node.property?.name;
	if (propertyName && node.object?.type === AST_NODE.identifier) {
		if (
			context.libEnumTypeNames.has(node.object.name) &&
			context.libEnumMembersByType[node.object.name]?.has(propertyName)
		) {
			return node.object.name;
		}
		if (context.enumTypes.has(node.object.name)) {
			return node.object.name;
		}
	}
	if (propertyName) {
		const objectType = resolveCheckExpressionType(context, node.object);
		if (objectType) {
			const fieldType = resolveObjectFieldType(
				objectType,
				propertyName,
				context.objectTypes,
			);
			if (fieldType) {
				return resolveNarrowedType(
					fieldType,
					getNarrowingKey(node),
					node.loc,
					context.narrowingRegions,
				);
			}
		}
	}
	return node.object?.type === AST_NODE.identifier ? UNRESOLVED_TYPE : null;
};

// A member read is rooted at an inline literal when any of its receivers is an
// object literal (`{ nested: { run } }.nested`, `{ nested }.nested.run`), which
// means no variable holds the anonymous shape and the shape must be inferred.
const isLiteralRootedReceiver = (node) => {
	if (!node) {
		return false;
	}
	if (node.type === AST_NODE.objectLiteral) {
		return true;
	}
	if (node.type === AST_NODE.parenthesizedExpression) {
		return isLiteralRootedReceiver(node.expression);
	}
	if (node.type === AST_NODE.memberExpression) {
		return isLiteralRootedReceiver(node.object);
	}
	return false;
};

// A method call whose receiver is an inline literal (`{ run: () => {} }.run()`),
// or a nested member of one (`{ nested: { run } }.nested.run()`), has no
// variable to read its type from: resolve the literal's anonymous shape with the
// same inference the object initializer uses, so the method return type is
// visible to the call-aware resolvers (void checks, comparisons). Every other
// receiver keeps the lighter `resolveCheckExpressionType` path.
const resolveCallReceiverType = (context, node) => {
	if (isLiteralRootedReceiver(node)) {
		return resolveExpressionType(
			context.resolveVariableTypeAt,
			node,
			null,
			context.resolveCallType,
			context.wordSize,
			context.objectTypes,
			context.ast ?? null,
		);
	}
	return resolveCheckExpressionType(context, node);
};

const resolveCallExpressionType = (context, node) => {
	if (node.callee?.type === AST_NODE.identifier) {
		const name = node.callee.name;
		const argumentTypes = (node.arguments ?? []).map((argument) => {
			return resolveCheckExpressionType(context, argument);
		});
		const callType = context.resolveCallType?.(name, argumentTypes);
		if (callType) {
			return callType;
		}
		const definition = context.functionDefinitions[name];

		if (definition?.returnType) {
			return definition.returnType;
		}
	}
	// A method call (`holder.run()`) returns the method's declared type. The
	// receiver can be a named object type (methods), an anonymous object shape or
	// a library object exposed through `objectTypes`, so resolve its type first
	// and reuse the shared method/field return resolution.
	if (node.callee?.type === AST_NODE.memberExpression) {
		const methodName = node.callee.property?.name;
		const receiverType = resolveCallReceiverType(context, node.callee.object);
		if (!methodName || !receiverType) {
			return null;
		}
		const methodType = resolveMethodCallReturnType(
			receiverType,
			methodName,
			context.objectTypes,
		);
		if (methodType) {
			return methodType;
		}
		const fieldType = resolveObjectFieldType(
			receiverType,
			methodName,
			context.objectTypes,
		);
		return decodeFunctionType(fieldType)?.returnType ?? null;
	}
	return null;
};

const resolveConditionalExpressionType = (context, node) => {
	const consequentType = resolveCheckExpressionType(context, node.consequent);
	const alternateType = resolveCheckExpressionType(context, node.alternate);

	if (consequentType === alternateType) {
		return consequentType;
	}
	if (isNumericType(consequentType) && isNumericType(alternateType)) {
		return normalizeOperandTypes(
			consequentType,
			alternateType,
			undefined,
			context.wordSize,
		);
	}
	return consequentType ?? alternateType ?? null;
};

const resolveLogicalChainType = (context, node) => {
	const operands = flattenLogicalChain(node, node.operator);
	const types = operands.map((operand) =>
		resolveCheckExpressionType(context, operand),
	);
	return resolveLogicalResultType(types, node.operator, context.wordSize);
};

export const resolveCheckExpressionType = (context, node) => {
	if (!node || typeof node !== "object") {
		return null;
	}
	if (node.type === AST_NODE.literal) {
		return resolveLiteralDataType(node);
	}
	if (node.type === AST_NODE.templateLiteral) {
		return DATA_TYPE.string;
	}
	if (node.type === AST_NODE.identifier) {
		return (
			context.resolveVariableRange(node.name)?.type ??
			context.resolveVariableTypeAt(node.name, node.loc) ??
			context.libEnumMemberToType[node.name] ??
			null
		);
	}
	if (node.type === AST_NODE.memberExpression) {
		return resolveMemberExpressionType(context, node);
	}
	if (node.type === AST_NODE.indexExpression) {
		const objectType = resolveCheckExpressionType(context, node.object);
		if (isStringType(objectType)) {
			return DATA_TYPE.char;
		}
		return parseArrayElementType(objectType);
	}
	if (node.type === AST_NODE.callExpression) {
		return resolveCallExpressionType(context, node);
	}
	if (node.type === AST_NODE.asExpression) {
		return node.targetType.name;
	}
	if (node.type === AST_NODE.parenthesizedExpression) {
		return resolveCheckExpressionType(context, node.expression);
	}
	if (node.type === AST_NODE.unaryExpression) {
		if (node.operator === "!") {
			return DATA_TYPE.boolean;
		}
		const operandType = resolveCheckExpressionType(context, node.argument);
		return node.operator === "-"
			? resolveNegationType(operandType, context.wordSize)
			: operandType;
	}
	if (node.type === AST_NODE.awaitExpression) {
		return unwrapAsyncTaskType(
			resolveCheckExpressionType(context, node.argument),
		);
	}
	if (node.type === AST_NODE.binaryExpression) {
		if (LOGICAL_OPERATORS.has(node.operator)) {
			return resolveLogicalChainType(context, node);
		}
		if (COMPARISON_OPERATORS.has(node.operator)) {
			return DATA_TYPE.boolean;
		}
		return normalizeOperandTypes(
			resolveCheckExpressionType(context, node.left),
			resolveCheckExpressionType(context, node.right),
			node.operator,
			context.wordSize,
		);
	}
	if (node.type === AST_NODE.conditionalExpression) {
		return resolveConditionalExpressionType(context, node);
	}
	return null;
};

export const checkComparisonTypeMismatch = (
	context,
	left,
	right,
	operator,
	location,
) => {
	const leftType = resolveCheckExpressionType(context, left);
	const rightType = resolveCheckExpressionType(context, right);

	if (
		leftType === NULL_TYPE ||
		rightType === NULL_TYPE ||
		(leftType && isNullableType(leftType)) ||
		(rightType && isNullableType(rightType))
	) {
		if (operator === "==" || operator === "!=") {
			const leftIsNullable = leftType === NULL_TYPE || isNullableType(leftType);
			const rightIsNullable =
				rightType === NULL_TYPE || isNullableType(rightType);

			if (leftIsNullable && rightIsNullable) {
				return;
			}
			if (
				(leftType === NULL_TYPE && rightType && !isNullableType(rightType)) ||
				(rightType === NULL_TYPE && leftType && !isNullableType(leftType))
			) {
				context.errors.push(
					makeDiagnostic({
						code: ERROR_CODE.comparisonTypeMismatch,
						params: { operator, leftType, rightType },
						location,
					}),
				);
			}
		}
		return;
	}

	const leftIsAsyncTask = isAsyncTaskType(leftType);
	const rightIsAsyncTask = isAsyncTaskType(rightType);

	if (leftIsAsyncTask !== rightIsAsyncTask) {
		context.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.comparisonTypeMismatch,
				params: { operator, leftType, rightType },
				location,
			}),
		);
		return;
	}

	const isEnum =
		context.libEnumTypeNames.has(leftType) ||
		context.libEnumTypeNames.has(rightType) ||
		context.enumTypes.has(leftType) ||
		context.enumTypes.has(rightType);

	if (isEnum && operator !== "==" && operator !== "!=") {
		context.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.enumOrderingComparison,
				params: { operator },
				location,
			}),
		);
		return;
	}

	if (!leftType || !rightType || leftType === rightType) {
		return;
	}
	if (isNumericType(leftType) && isNumericType(rightType)) {
		if (FLOAT_TYPES.has(leftType) !== FLOAT_TYPES.has(rightType)) {
			context.errors.push(
				makeDiagnostic({
					code: ERROR_CODE.comparisonTypeMismatch,
					params: { operator, leftType, rightType },
					location,
				}),
			);
		}
		return;
	}

	const isCharMismatch =
		CHARACTER_TYPES.has(leftType) !== CHARACTER_TYPES.has(rightType);
	const charLikeMismatch =
		CHARACTER_TYPES.has(leftType) &&
		CHARACTER_TYPES.has(rightType) &&
		leftType !== rightType &&
		!(isStringType(leftType) && isStringType(rightType));

	if (
		isEnum ||
		isCharMismatch ||
		charLikeMismatch ||
		leftType === DATA_TYPE.boolean ||
		rightType === DATA_TYPE.boolean
	) {
		context.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.comparisonTypeMismatch,
				params: { operator, leftType, rightType },
				location,
			}),
		);
	}
};
