import {
	AST_NODE,
	DATA_TYPE,
	ERROR_CODE,
	FLOAT_TYPES,
	UNRESOLVED_TYPE,
} from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { parseArrayType } from "./arrays.js";
import { isAsyncTaskType } from "./async-task-type.js";
import {
	checkComparisonTypeMismatch,
	resolveCheckExpressionType,
} from "./comparisons.js";
import { resolveExpressionType } from "./expressions.js";
import { getNarrowingKey } from "./narrowing.js";
import {
	createNarrowedTypeResolver,
	resolveNarrowedType,
} from "./narrowing-regions.js";
import { checkInlineFunctionFieldCapture } from "./object-method-validation.js";
import { decodeFunctionType, isObjectShapeType } from "./object-shapes.js";
import {
	isTypeAssignableTo,
	validateArrayLiteralElements,
	validateObjectAssignment,
} from "./object-validation.js";
import { checkTernaryAgainstParam, checkTernaryExpression } from "./ternary.js";
import {
	CHARACTER_TYPES,
	getNonNullableType,
	INTEGER_TYPES,
	isArbitraryUnionType,
	isNullableType,
	isNullLiteralNode,
	isNumericType,
	isStringType,
	TYPE_RANGES,
	unwrapParentheses,
	unwrapParenthesesAndCasts,
} from "./types.js";

// Names bound by an enclosing function/block: every scope except the module-level
// one at index 0. Used to reject an inline callback-record method that would need
// to capture local state.
const collectLocalBindingNames = (rangeScopes) => {
	const names = new Set();
	for (let index = 1; index < rangeScopes.length; index++) {
		for (const name of rangeScopes[index].keys()) {
			names.add(name);
		}
	}
	return names;
};

// `value as f32` is a legal, exact cast wherever it appears; the snag is
// storing the resulting float value in an integer target, which is an implicit
// float -> int conversion and therefore an error (not a truncation warning).
// A plain float literal (`const x: i16 = 1.5`) is not an explicit float cast
// and keeps its current truncating-literal behavior.
const isExplicitFloatCast = (node) => {
	const expression = unwrapParentheses(node);
	return (
		expression?.type === AST_NODE.asExpression &&
		FLOAT_TYPES.has(expression.targetType?.name)
	);
};

export const buildCheckContext = ({
	ast,
	errors,
	objectTypes,
	variableTypes,
	libEnumMemberToType,
	libEnumMembersByType,
	libEnumTypeNames,
	enumTypes,
	functionDefinitions,
	resolveImportedName,
	resolveImportedFunction,
	wordSize,
	resolveCallType,
	narrowingRegions,
	allowNullObjectDefaults = false,
}) => {
	const rangeScopes = [new Map()];

	const registerVariableRange = (name, entry) => {
		if (!name || !entry || rangeScopes.length === 0) {
			return;
		}
		rangeScopes[rangeScopes.length - 1].set(name, entry);
	};

	const resolveVariableRange = (name) => {
		for (let index = rangeScopes.length - 1; index >= 0; index--) {
			const entry = rangeScopes[index].get(name);
			if (entry) {
				return entry;
			}
		}
		return null;
	};

	const resolveVariableNameType = (name, loc) => {
		const ranged = resolveVariableRange(name)?.type;
		if (ranged) {
			return ranged;
		}
		const type = variableTypes.resolve(name, loc);
		return type &&
			(objectTypes[type] ||
				isAsyncTaskType(type) ||
				Boolean(parseArrayType(type)))
			? type
			: undefined;
	};

	const resolveVariableTypeAt = createNarrowedTypeResolver(
		variableTypes,
		narrowingRegions,
	);

	const checkValueOutOfRange = (name, value, variableType, location) => {
		const range = TYPE_RANGES[variableType];

		if (
			!range ||
			typeof value !== "number" ||
			!Number.isInteger(value) ||
			(value >= range.min && value <= range.max)
		) {
			return;
		}

		errors.push(
			makeDiagnostic({
				code: ERROR_CODE.valueOutOfRange,
				params: {
					name: name ?? "?",
					value,
					type: variableType,
					min: range.min,
					max: range.max,
				},
				location,
			}),
		);
	};

	const checkAssignmentTypeMismatch = (
		name,
		targetType,
		rhsNode,
		floatContext,
		location,
		resolveCallType = null,
		allowContextualFloatTruncation = false,
		functionSignatureOwnedByFieldPass = false,
	) => {
		// An array literal is contextually typed by the declared element type, so
		// its elements must be validated against it. This is what rejects a shape
		// value (`[{ … }]`, `[shape]`, `[makeShape()]`) assigned to `Reading[]`
		// instead of emitting `Array<Object<Reading>>` from a shape.
		const targetArray = parseArrayType(getNonNullableType(targetType));
		// Parentheses and casts are transparent here: `const x: u8 = ([])` and
		// `const x: u8 = [] as u8` still assign an array literal to a scalar. The
		// cast target does not validate the origin, so the literal inside it is the
		// real source against the declared annotation.
		const arrayLiteralSource = unwrapParenthesesAndCasts(rhsNode);
		// The annotation always wins: an array literal can only be stored in an
		// array destination. When the annotation is a scalar, a union or anything
		// else that is not an array, the literal would previously be silently
		// accepted (the checker skipped it because it has no standalone type) and
		// codegen would invent an `Array<...>` that ignored the annotation. Reject
		// it at the literal's location instead, including union destinations.
		if (arrayLiteralSource?.type === AST_NODE.arrayLiteral && !targetArray) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.arrayLiteralRequiresArrayType,
					params: { type: targetType },
					location: arrayLiteralSource.loc ?? location,
				}),
			);
			return;
		}
		if (isArbitraryUnionType(targetType)) {
			return;
		}
		if (targetArray && arrayLiteralSource?.type === AST_NODE.arrayLiteral) {
			validateArrayLiteralElements(
				arrayLiteralSource,
				targetArray.elementType,
				objectTypes,
				resolveVariableNameType,
				wordSize,
				collectLocalBindingNames(rangeScopes),
				errors,
				name,
				allowNullObjectDefaults,
				resolveCallType,
				enumTypes,
				ast,
				resolveImportedFunction,
			);
		}
		if (
			rhsNode?.type === AST_NODE.objectLiteral &&
			objectTypes?.[targetType]?.fields
		) {
			const localNames = collectLocalBindingNames(rangeScopes);
			errors.push(
				...validateObjectAssignment(
					rhsNode,
					targetType,
					objectTypes,
					resolveVariableNameType,
					wordSize,
					localNames,
					allowNullObjectDefaults,
					resolveCallType,
					enumTypes,
					ast,
					resolveImportedFunction,
				),
				...checkInlineFunctionFieldCapture(
					rhsNode,
					targetType,
					objectTypes,
					localNames,
				),
			);
		}

		const rhsType = resolveExpressionType(
			resolveVariableNameType,
			rhsNode,
			floatContext,
			undefined,
			wordSize,
			objectTypes,
		);
		const callAwareRhsType = resolveCallType
			? resolveExpressionType(
					resolveVariableNameType,
					rhsNode,
					floatContext,
					resolveCallType,
					wordSize,
					objectTypes,
				)
			: null;
		// The RHS may embed a narrowed member read inside a composite expression
		// (`reading.value + (1)`): the float/call-aware resolver reports the
		// inner field as `i16 | null` because it does not understand narrowing.
		// When the narrowing-aware resolver resolves that same expression to its
		// non-null form, use it. Every other expression keeps the richer
		// resolver's type, so shape, float and call context are unchanged.
		const checkExpressionRhsType = resolveCheckExpressionType(context, rhsNode);
		const narrowedExpressionType =
			rhsType &&
			isNullableType(rhsType) &&
			checkExpressionRhsType &&
			checkExpressionRhsType !== UNRESOLVED_TYPE &&
			!isNullableType(checkExpressionRhsType)
				? checkExpressionRhsType
				: rhsType;
		// A member read narrowed by `!= null` behaves as its non-null type, so a
		// typed declaration (`const x: f32 = obj.field`) accepts it inside the
		// narrowed region exactly like a bare identifier.
		const narrowedRhsType =
			rhsNode?.type === AST_NODE.memberExpression
				? resolveNarrowedType(
						narrowedExpressionType,
						getNarrowingKey(rhsNode),
						rhsNode.loc,
						narrowingRegions,
					)
				: narrowedExpressionType;

		if (
			narrowedRhsType &&
			isNullableType(narrowedRhsType) &&
			targetType &&
			!isNullableType(targetType)
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.assignmentTypeMismatch,
					params: {
						name: name ?? "?",
						type: targetType,
						rhsType: narrowedRhsType,
					},
					location,
				}),
			);
			return;
		}

		const nonNullTarget = targetType
			? getNonNullableType(targetType)
			: targetType;
		const nonNullRhs = narrowedRhsType
			? getNonNullableType(narrowedRhsType)
			: narrowedRhsType;
		const nonNullCallRhs = callAwareRhsType
			? getNonNullableType(callAwareRhsType)
			: null;
		// An anonymous shape is never rebuilt into a nominal object type: the
		// user has to annotate the literal at its declaration so codegen emits the
		// target struct directly. A direct annotated literal (`const x: T = { … }`)
		// is validated by `validateObjectAssignment` and stays accepted.
		if (
			rhsNode?.type !== AST_NODE.objectLiteral &&
			(isObjectShapeType(nonNullRhs) || isObjectShapeType(nonNullCallRhs)) &&
			objectTypes?.[nonNullTarget]?.fields
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.objectLiteralRequiresAnnotation,
					params: { type: nonNullTarget },
					location,
				}),
			);
			return;
		}
		const taskRhsType = isAsyncTaskType(nonNullRhs)
			? narrowedRhsType
			: isAsyncTaskType(nonNullCallRhs)
				? callAwareRhsType
				: null;
		if (taskRhsType && !isAsyncTaskType(nonNullTarget)) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.assignmentTypeMismatch,
					params: { name: name ?? "?", type: targetType, rhsType: taskRhsType },
					location,
				}),
			);
			return;
		}
		const targetIsChar = CHARACTER_TYPES.has(nonNullTarget);
		const rhsIsChar = CHARACTER_TYPES.has(nonNullRhs);

		if (
			narrowedRhsType &&
			!isNullLiteralNode(rhsNode) &&
			(targetIsChar || rhsIsChar)
		) {
			if (targetIsChar !== rhsIsChar) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.assignmentTypeMismatch,
						params: {
							name: name ?? "?",
							type: targetType,
							rhsType: narrowedRhsType,
						},
						location,
					}),
				);
				return;
			}
			if (
				targetIsChar &&
				rhsIsChar &&
				nonNullTarget !== nonNullRhs &&
				!(isStringType(nonNullTarget) && isStringType(nonNullRhs))
			) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.assignmentTypeMismatch,
						params: {
							name: name ?? "?",
							type: targetType,
							rhsType: narrowedRhsType,
						},
						location,
					}),
				);
				return;
			}
		}

		if (
			isExplicitFloatCast(rhsNode) &&
			INTEGER_TYPES.has(nonNullTarget) &&
			!allowContextualFloatTruncation
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.explicitFloatInIntContext,
					location,
				}),
			);
			return;
		}

		// A member/index assignment to a function slot is owned by the dedicated
		// function-field pass, which reports the richer `functionFieldSignatureMismatch`
		// (expected vs found signature and the offending parameter/return). Comparing
		// the signatures here too would emit a second, redundant `assignmentTypeMismatch`.
		if (
			functionSignatureOwnedByFieldPass &&
			decodeFunctionType(getNonNullableType(targetType)) &&
			narrowedRhsType &&
			decodeFunctionType(getNonNullableType(narrowedRhsType))
		) {
			return;
		}

		// The single assignability rule also covers every destination that is not
		// an object/array literal (those are contextually typed by their own
		// pass): a member/index assignment or a plain declaration never stores a
		// boolean, an array, a different struct or a nullable value into a
		// non-nullable target. Shape values are handled above, and an unknown
		// type pair stays silent inside `isTypeAssignableTo`.
		if (
			rhsNode?.type !== AST_NODE.objectLiteral &&
			rhsNode?.type !== AST_NODE.arrayLiteral &&
			!isNullLiteralNode(rhsNode) &&
			narrowedRhsType &&
			!isTypeAssignableTo(targetType, narrowedRhsType, objectTypes)
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.assignmentTypeMismatch,
					params: {
						name: name ?? "?",
						type: targetType,
						rhsType: narrowedRhsType,
					},
					location,
				}),
			);
		}
	};

	const checkUnaryExpression = (node) => {
		if (node.operator !== "-") {
			return;
		}

		const argument = unwrapParentheses(node.argument);
		let operandType = null;

		if (argument?.type === AST_NODE.identifier) {
			operandType = resolveVariableTypeAt(argument.name, argument.loc);
		}

		if (!operandType) {
			operandType = resolveCheckExpressionType(node.argument);
		}

		if (
			!operandType ||
			isNullableType(operandType) ||
			isNumericType(operandType)
		) {
			return;
		}

		errors.push(
			makeDiagnostic({
				code: ERROR_CODE.nonNumericOperand,
				params: { operator: "-", type: operandType },
				location: node.loc,
			}),
		);
	};

	const evaluateAlwaysCondition = (range, value, operator) => {
		const { min, max } = range;
		switch (operator) {
			case "<":
				return max < value ? "true" : min >= value ? "false" : null;
			case "<=":
				return max <= value ? "true" : min > value ? "false" : null;
			case ">":
				return min > value ? "true" : max <= value ? "false" : null;
			case ">=":
				return min >= value ? "true" : max < value ? "false" : null;
			case "==":
				return min === max && min === value
					? "true"
					: value < min || value > max
						? "false"
						: null;
			case "!=":
				return value < min || value > max
					? "true"
					: min === max && min === value
						? "false"
						: null;
			default:
				return null;
		}
	};

	const resolveMethodArgumentType = (node) => {
		if (node?.type === AST_NODE.arrayLiteral) {
			return resolveExpressionType(
				resolveVariableTypeAt,
				node,
				undefined,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
			);
		}
		if (node?.type === AST_NODE.awaitExpression) {
			// `await AsyncTask<T>` yields `T`; the expression resolver already
			// unwraps the task payload, so the method argument path delegates to
			// it instead of duplicating the unwrapping.
			return resolveExpressionType(
				resolveVariableTypeAt,
				node,
				undefined,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
			);
		}
		if (node?.type === AST_NODE.callExpression) {
			if (node.callee?.type === AST_NODE.identifier) {
				const argumentTypes = (node.arguments ?? []).map((argument) => {
					return resolveExpressionType(
						resolveVariableTypeAt,
						argument,
						undefined,
						resolveCallType,
						wordSize,
						objectTypes,
						ast,
					);
				});
				return resolveCallType(node.callee.name, argumentTypes) ?? null;
			}
			if (node.callee?.type === AST_NODE.memberExpression) {
				const objectName = node.callee.object?.name;
				const propertyName = node.callee.property?.name;
				const objectType = objectName
					? variableTypes.resolve(objectName, node.callee.object.loc)
					: null;
				const method = objectType
					? objectTypes[objectType]?.methods?.[propertyName]
					: null;
				return method?.returnType ?? null;
			}
			return null;
		}
		if (node?.type === AST_NODE.templateLiteral) {
			return DATA_TYPE.string;
		}
		if (node?.type === AST_NODE.asExpression) {
			return node.targetType?.name ?? null;
		}
		return null;
	};

	const context = {
		errors,
		objectTypes,
		ast,
		libEnumTypeNames,
		libEnumMemberToType,
		libEnumMembersByType,
		enumTypes,
		functionDefinitions,
		resolveImportedName,
		resolveCallType,
		wordSize,
		narrowingRegions,
		rangeScopes,
		registerVariableRange,
		resolveVariableRange,
		resolveVariableNameType,
		resolveVariableTypeAt,
		resolveLocalBindingNames: () => collectLocalBindingNames(rangeScopes),
		checkValueOutOfRange,
		checkAssignmentTypeMismatch,
		checkUnaryExpression,
		evaluateAlwaysCondition,
		resolveMethodArgumentType,
	};

	const fullContext = {
		...context,
		resolveCheckExpressionType: (node) =>
			resolveCheckExpressionType(context, node),
		checkComparisonTypeMismatch: (left, right, operator, location) =>
			checkComparisonTypeMismatch(context, left, right, operator, location),
	};

	return {
		...fullContext,
		checkTernaryExpression: (node) => checkTernaryExpression(fullContext, node),
		checkTernaryAgainstParam: (conditionalNode, param) =>
			checkTernaryAgainstParam(fullContext, conditionalNode, param),
	};
};
