import { AST_NODE, ERROR_CODE } from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { parseArrayType } from "./arrays.js";
import {
	isAsyncTaskStateLiteral,
	isAsyncTaskType,
	parseAsyncTaskType,
} from "./async-task-type.js";
import { isObjectShapeType } from "./object-shapes.js";
import {
	validateArrayLiteralElements,
	validateObjectAssignment,
} from "./object-validation.js";
import { findInvalidReturns } from "./return-assignability.js";
import {
	inferFunctionReturnType,
	resolveReturnArgumentType,
} from "./return-inference.js";
import {
	getNonNullableType,
	NULL_TYPE,
	unwrapParenthesesAndCasts,
} from "./types.js";

const filterTaskStateReturns = (inferred) => {
	return {
		...inferred,
		returns: (inferred.returns ?? []).filter((entry) => {
			return !isAsyncTaskStateLiteral(entry.argument);
		}),
	};
};

const resolvePayloadAnnotation = (returnAnnotation) => {
	const parsed = parseAsyncTaskType(returnAnnotation);
	if (!parsed) {
		return returnAnnotation;
	}
	return parsed.argumentType ?? NULL_TYPE;
};

// A returned value is a leaf once parentheses and casts are unwrapped and a
// ternary is expanded into both branches: each branch is a possible return
// value and must be validated against the annotation on its own.
const collectReturnLeafExpressions = (node, leaves) => {
	const expression = unwrapParenthesesAndCasts(node);
	if (!expression) {
		return leaves;
	}
	if (expression.type === AST_NODE.conditionalExpression) {
		collectReturnLeafExpressions(expression.consequent, leaves);
		collectReturnLeafExpressions(expression.alternate, leaves);
		return leaves;
	}
	leaves.push(expression);
	return leaves;
};

const hasArrayLiteralLeaf = (node) => {
	return collectReturnLeafExpressions(node, []).some((leaf) => {
		return leaf.type === AST_NODE.arrayLiteral;
	});
};

// An array return annotation is validated contextually per returned leaf: an
// array literal has its elements checked against the declared element type
// (numeric literals narrow into `u8[]` instead of being compared with array
// invariance), while every other leaf is compared by type. This is what lets
// ternaries, parenthesized literals and multi-branch returns mix with the
// annotation without false `incompatibleReturnTypes`/`returnTypeMismatch`.
const validateArrayAnnotatedReturns = ({
	arrayType,
	payloadAnnotation,
	returns,
	functionName,
	fallbackLocation,
	resolveNameType,
	resolveCallType,
	wordSize,
	ast,
	objectTypes,
	errors,
	narrowingRegions,
	enumTypes,
	resolveImportedFunction,
}) => {
	for (const entry of returns.returns ?? []) {
		for (const leaf of collectReturnLeafExpressions(entry.argument, [])) {
			if (leaf.type === AST_NODE.arrayLiteral) {
				validateArrayLiteralElements(
					leaf,
					arrayType.elementType,
					objectTypes,
					resolveNameType,
					wordSize,
					null,
					errors,
					functionName,
					false,
					resolveCallType,
					enumTypes,
					ast,
					resolveImportedFunction,
				);
				continue;
			}
			const type = resolveReturnArgumentType(
				leaf,
				resolveNameType,
				resolveCallType,
				wordSize,
				objectTypes,
				ast,
				resolveImportedFunction,
				narrowingRegions,
			);
			if (!type) {
				continue;
			}
			const invalid = findInvalidReturns(payloadAnnotation, {
				returns: [{ type, value: null, argument: leaf, loc: leaf.loc }],
			});
			if (invalid.length > 0) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.returnTypeMismatch,
						params: {
							name: functionName,
							actual: type,
							declared: payloadAnnotation,
						},
						location: leaf.loc ?? entry.loc ?? fallbackLocation,
					}),
				);
			}
		}
	}
};

export const checkFunctionReturnTypes = (
	functionExpression,
	functionName,
	returnAnnotation,
	fallbackLocation,
	resolveNameType,
	resolveCallType,
	wordSize,
	ast,
	objectTypes,
	errors,
	narrowingRegions,
	enumTypes = null,
	resolveImportedFunction = null,
) => {
	if (!functionExpression) {
		return;
	}

	const inferred = inferFunctionReturnType(
		functionExpression,
		resolveNameType,
		resolveCallType,
		wordSize,
		ast,
		objectTypes,
		null,
		narrowingRegions,
	);

	if (!returnAnnotation) {
		if (inferred.conflict) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.incompatibleReturnTypes,
					params: { name: functionName },
					location: fallbackLocation,
				}),
			);
		}
		return;
	}

	const isAsyncTaskAnnotation = isAsyncTaskType(returnAnnotation);
	const payloadAnnotation = resolvePayloadAnnotation(returnAnnotation);
	const allowTaskStateLiterals =
		functionExpression.async === true && isAsyncTaskAnnotation;
	const returnsToValidate = allowTaskStateLiterals
		? filterTaskStateReturns(inferred)
		: inferred;
	const returnAnnotationArray = parseArrayType(
		getNonNullableType(payloadAnnotation),
	);

	if (returnAnnotationArray) {
		validateArrayAnnotatedReturns({
			arrayType: returnAnnotationArray,
			payloadAnnotation,
			returns: returnsToValidate,
			functionName,
			fallbackLocation,
			resolveNameType,
			resolveCallType,
			wordSize,
			ast,
			objectTypes,
			errors,
			narrowingRegions,
			enumTypes,
			resolveImportedFunction,
		});
		return;
	}

	if (inferred.conflict) {
		errors.push(
			makeDiagnostic({
				code: ERROR_CODE.incompatibleReturnTypes,
				params: { name: functionName },
				location: fallbackLocation,
			}),
		);
		return;
	}

	// The return annotation is not an array: every returned leaf (parentheses and
	// casts unwrapped, ternary branches expanded) that is an array literal would
	// be silently stored as an invented `Array<...>`, so it is rejected at the
	// literal. Non-literal returned values keep the dedicated return pass.
	const allReturns = returnsToValidate.returns ?? [];
	for (const arrayReturn of allReturns) {
		for (const leaf of collectReturnLeafExpressions(arrayReturn.argument, [])) {
			if (leaf.type === AST_NODE.arrayLiteral) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.arrayLiteralRequiresArrayType,
						params: { type: payloadAnnotation },
						location: leaf.loc ?? arrayReturn.loc ?? fallbackLocation,
					}),
				);
			}
		}
	}
	const typedReturns = {
		...returnsToValidate,
		returns: allReturns.filter((entry) => {
			return !hasArrayLiteralLeaf(entry.argument) && entry.type;
		}),
	};
	const invalidReturns = findInvalidReturns(payloadAnnotation, typedReturns);

	for (const invalid of invalidReturns) {
		if (
			invalid.argument?.type === AST_NODE.objectLiteral &&
			objectTypes?.[payloadAnnotation]
		) {
			continue;
		}
		// An anonymous shape returned where a nominal type is declared is not
		// rebuilt; the value must be annotated at its declaration instead.
		if (
			isObjectShapeType(invalid.type) &&
			objectTypes?.[payloadAnnotation]?.fields
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.objectLiteralRequiresAnnotation,
					params: { type: payloadAnnotation },
					location: invalid.loc ?? fallbackLocation,
				}),
			);
			continue;
		}
		errors.push(
			makeDiagnostic({
				code: ERROR_CODE.returnTypeMismatch,
				params: {
					name: functionName,
					actual: invalid.type,
					declared: payloadAnnotation,
				},
				location: invalid.loc ?? fallbackLocation,
			}),
		);
	}

	for (const returnEntry of returnsToValidate.returns ?? []) {
		const argument = returnEntry.argument;

		if (
			argument?.type !== AST_NODE.objectLiteral ||
			!objectTypes?.[payloadAnnotation]
		) {
			continue;
		}

		const fieldErrors = validateObjectAssignment(
			argument,
			payloadAnnotation,
			objectTypes,
			resolveNameType,
			wordSize,
			null,
			false,
			resolveCallType,
			enumTypes,
			ast,
			resolveImportedFunction,
		);

		if (fieldErrors.length > 0) {
			errors.push(...fieldErrors);
		}
	}
};
