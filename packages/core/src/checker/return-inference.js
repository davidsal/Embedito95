import { evaluateConstant } from "../const-eval.js";
import { AST_NODE, DATA_TYPE } from "../constants.js";
import { inferArrayElementType } from "./arrays.js";
import { inferObjectFields } from "./expression-objects.js";
import { getNarrowingKey } from "./narrowing.js";
import { resolveNarrowedType } from "./narrowing-regions.js";
import { encodeObjectShape, resolveObjectFieldType } from "./object-shapes.js";
import { containsType, resolveBinaryOperationType } from "./operators.js";
import {
	resolveLiteralDataType,
	resolveNegationType,
} from "./type-resolution.js";
import {
	getNonNullableType,
	isNumericType,
	isStringType,
	NULL_TYPE,
} from "./types.js";

const mergeReturnTypes = (types) => {
	const unique = [...new Set(types.filter(Boolean))];

	if (unique.length <= 1) {
		return { type: unique[0] ?? null };
	}

	if (unique.some((type) => type === NULL_TYPE)) {
		const nonNull = unique.filter((type) => type !== NULL_TYPE);
		if (nonNull.length === 0) {
			return { type: NULL_TYPE };
		}
		const merged = mergeReturnTypes(nonNull);
		if (merged.conflict || merged.type == null) {
			return { conflict: true };
		}
		return { type: `${merged.type} | null` };
	}

	if (unique.some((type) => type === DATA_TYPE.f64)) {
		return unique.every((type) => isNumericType(type))
			? { type: DATA_TYPE.f64 }
			: { conflict: true };
	}
	if (unique.some((type) => type === DATA_TYPE.f32)) {
		return unique.every((type) => isNumericType(type))
			? { type: DATA_TYPE.f32 }
			: { conflict: true };
	}

	const normalized = unique.map((type) => {
		return isStringType(type) ? DATA_TYPE.string : type;
	});
	if (new Set(normalized).size <= 1) {
		return { type: normalized[0] ?? null };
	}

	let result = normalized[0];
	for (const type of normalized) {
		if (containsType(result, type)) {
			continue;
		}
		if (containsType(type, result)) {
			result = type;
			continue;
		}
		return { conflict: true };
	}
	return { type: result };
};

export const resolveReturnArgumentType = (
	node,
	resolveNameType,
	resolveCallType,
	wordSize,
	objectTypes,
	ast,
	resolveImportedFunction,
	narrowingRegions,
) => {
	if (!node || typeof node !== "object") {
		return null;
	}
	switch (node.type) {
		case AST_NODE.literal:
			return resolveLiteralDataType(node);
		case AST_NODE.templateLiteral:
			return DATA_TYPE.string;
		case AST_NODE.identifier:
			return resolveNameType?.(node.name, node.loc) ?? null;
		case AST_NODE.callExpression: {
			const argumentTypes = (node.arguments ?? []).map((argument) => {
				return resolveReturnArgumentType(
					argument,
					resolveNameType,
					resolveCallType,
					wordSize,
					objectTypes,
					ast,
					resolveImportedFunction,
					narrowingRegions,
				);
			});
			return resolveCallType?.(node.callee?.name, argumentTypes) ?? null;
		}
		case AST_NODE.memberExpression: {
			// `this` is rejected by the checker, so this branch is only reachable
			// from an already-lowered AST; it has no meaningful source type.
			if (node.object?.type === AST_NODE.thisExpression) {
				return null;
			}
			const objectType = resolveReturnArgumentType(
				node.object,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
				resolveImportedFunction,
				narrowingRegions,
			);
			return objectType
				? resolveNarrowedType(
						resolveObjectFieldType(
							objectType,
							node.property?.name,
							objectTypes,
						) ?? null,
						getNarrowingKey(node),
						node.loc,
						narrowingRegions,
					)
				: null;
		}
		case AST_NODE.asExpression:
			return node.targetType.name;
		case AST_NODE.parenthesizedExpression:
			return resolveReturnArgumentType(
				node.expression,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
				resolveImportedFunction,
				narrowingRegions,
			);
		case AST_NODE.arrayLiteral: {
			const elementType = inferArrayElementType(
				ast,
				node.elements,
				resolveNameType,
				null,
				null,
				false,
			);
			return elementType ? `${elementType}[]` : null;
		}
		case AST_NODE.unaryExpression: {
			const operand = resolveReturnArgumentType(
				node.argument,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
				resolveImportedFunction,
				narrowingRegions,
			);
			return node.operator === "-" && operand
				? resolveNegationType(operand, wordSize)
				: operand;
		}
		case AST_NODE.binaryExpression: {
			const left = resolveReturnArgumentType(
				node.left,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
				resolveImportedFunction,
				narrowingRegions,
			);
			const right = resolveReturnArgumentType(
				node.right,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
				resolveImportedFunction,
				narrowingRegions,
			);
			// `??` is not an arithmetic promotion: it yields the non-null left
			// operand or the right one, so the return type is the union of both
			// with the same merge table every other branch uses.
			if (node.operator === "??") {
				const nonNullLeft = left ? getNonNullableType(left) : null;
				const merged = mergeReturnTypes([nonNullLeft, right].filter(Boolean));
				if (!merged.conflict) {
					return merged.type;
				}
				// Mixed integer signs do not fit a single range, so fall back to
				// the existing binary promotion table instead of losing the type.
				return nonNullLeft && right
					? resolveBinaryOperationType(node.operator, nonNullLeft, right)
					: null;
			}
			return left && right
				? resolveBinaryOperationType(node.operator, left, right)
				: null;
		}
		case AST_NODE.objectLiteral: {
			const fields = inferObjectFields(
				node,
				resolveNameType,
				resolveCallType,
				objectTypes,
				wordSize,
				ast,
				null,
				null,
				true,
				resolveImportedFunction,
			);
			return encodeObjectShape(fields);
		}
		case AST_NODE.conditionalExpression: {
			const types = [
				resolveReturnArgumentType(
					node.consequent,
					resolveNameType,
					resolveCallType,
					wordSize,
					objectTypes,
					ast,
					resolveImportedFunction,
					narrowingRegions,
				),
				resolveReturnArgumentType(
					node.alternate,
					resolveNameType,
					resolveCallType,
					wordSize,
					objectTypes,
					ast,
					resolveImportedFunction,
					narrowingRegions,
				),
			].filter(Boolean);
			const merged = mergeReturnTypes(types);
			return merged.conflict ? null : merged.type;
		}
		default:
			return null;
	}
};

const collectReturnTypes = (
	node,
	resolveNameType,
	resolveCallType,
	wordSize,
	ast,
	returns,
	objectTypes,
	resolveImportedFunction,
	narrowingRegions,
) => {
	const visit = (current) => {
		if (!current) {
			return;
		}
		if (Array.isArray(current)) {
			for (const child of current) {
				visit(child);
			}
			return;
		}
		if (current.type === AST_NODE.returnStatement) {
			const type = resolveReturnArgumentType(
				current.argument,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
				resolveImportedFunction,
				narrowingRegions,
			);
			// Every returned value is collected, even when its merged type is not
			// inferable (an empty `[]` or a ternary whose branches disagree): the
			// return pass validates array literals contextually against the
			// declared annotation and must still see those expressions.
			if (type || current.argument) {
				returns.push({
					type,
					value: ast ? evaluateConstant(ast, current.argument) : null,
					argument: current.argument,
					loc: current.loc,
				});
			}
			return;
		}
		if (current.type === AST_NODE.blockStatement) {
			visit(current.body);
			return;
		}
		if (current.type === AST_NODE.ifStatement) {
			visit(current.consequent);
			visit(current.alternate);
			return;
		}
		if (current.type === AST_NODE.switchStatement) {
			for (const switchCase of current.cases ?? []) {
				visit(switchCase.consequent);
			}
			return;
		}
		if (
			current.type === AST_NODE.whileStatement ||
			current.type === AST_NODE.forStatement ||
			current.type === AST_NODE.doWhileStatement
		) {
			visit(current.body);
		}
	};
	visit(node);
};

export const inferFunctionReturnType = (
	functionExpression,
	resolveNameType,
	resolveCallType,
	wordSize,
	ast,
	objectTypes,
	resolveImportedFunction = null,
	narrowingRegions = null,
) => {
	const returns = [];
	collectReturnTypes(
		functionExpression.body?.body,
		resolveNameType,
		resolveCallType,
		wordSize,
		ast,
		returns,
		objectTypes,
		resolveImportedFunction,
		narrowingRegions,
	);
	const types = returns.map((entry) => entry.type);
	return { ...mergeReturnTypes(types), returns };
};
