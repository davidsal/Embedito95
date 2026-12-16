import { AST_NODE, DATA_TYPE, ERROR_CODE } from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { checkAllowedArgumentValue } from "./allowed-values.js";
import {
	inferArrayElementType,
	parseArrayElementType,
	parseArrayType,
} from "./arrays.js";
import { getNarrowingKey } from "./narrowing.js";
import { resolveNarrowedType } from "./narrowing-regions.js";
import {
	identifierMatchesType,
	literalMatchesType,
} from "./narrowing-type-match.js";
import { resolveObjectFieldType } from "./object-shapes.js";
import {
	isTypeAssignableTo,
	validateArrayLiteralElements,
} from "./object-validation.js";
import {
	inferLiteralType,
	resolveLiteralDataType,
	resolveWordDataType,
} from "./type-resolution.js";
import {
	getNonNullableType,
	isNullableType,
	isNumericType,
	isStringType,
	splitUnionTypes,
	TYPE_RANGES,
	unwrapParenthesesAndCasts,
} from "./types.js";

// Resolves the element type of an argument that is an array: a plain
// identifier (the variable's array type) or an index expression (the element
// type of the indexed array). Anything else falls back to the expression
// resolver, which may not know array shapes.
const resolveArrayArgumentType = (
	argument,
	resolveVariableTypeAt,
	resolveExpressionType,
) => {
	if (argument?.type === AST_NODE.identifier && resolveVariableTypeAt) {
		return resolveVariableTypeAt(argument.name, argument.loc);
	}
	if (argument?.type === AST_NODE.literal) {
		return resolveLiteralDataType(argument);
	}
	// An array literal bound for an array parameter is not validated here: its
	// element type widens to the target word size, so comparing it as-is against
	// the declared element type would reject valid call sites.
	if (argument?.type === AST_NODE.arrayLiteral) {
		return null;
	}
	if (argument?.type === AST_NODE.indexExpression) {
		const objectType = resolveArrayArgumentType(
			argument.object,
			resolveVariableTypeAt,
			resolveExpressionType,
		);
		if (isStringType(objectType)) {
			return DATA_TYPE.char;
		}
		return parseArrayElementType(objectType);
	}
	return resolveExpressionType?.(argument) ?? null;
};

// Infers the array type of an array-literal argument using the same context the
// checker already carries (AST + target word size), so the diagnostic reports a
// concrete element type when it can (`[1]` -> `i32[]`) instead of just "array".
const resolveArrayLiteralArgumentType = (argument, context) => {
	if (!context?.wordSize) {
		return "array";
	}
	const elementType = inferArrayElementType(
		context.ast ?? null,
		argument.elements,
		context.resolveNameType ?? null,
		resolveWordDataType(context.wordSize),
		null,
		true,
	);
	return elementType ? `${elementType}[]` : "array";
};

// Array parameters are invariant: `Array<T>` and `Array<U>` are distinct C++
// types with no implicit conversion. The check delegates to the single
// assignability predicate (`isTypeAssignableTo`) so method/array-literal
// arguments share the same rule as fields, declarations and returns. Returns
// true when the parameter is an array (the caller should not fall through to
// the scalar checks).
export const checkArrayArgument = (
	argument,
	param,
	errors,
	resolveVariableTypeAt,
	resolveExpressionType,
	objectTypes = null,
	arrayLiteralContext = null,
) => {
	const paramArray = parseArrayType(param.type);
	// Parentheses and casts are transparent for locating an array-literal
	// argument: `take(([]))` and `take([] as u8)` still pass an array literal to
	// a scalar parameter, and the cast target does not validate the origin.
	const arrayLiteralSource = unwrapParenthesesAndCasts(argument);

	if (!paramArray) {
		// An array-valued argument never fits a non-array parameter, even when the
		// parameter is a large union (`sendLine(columns)` with `Array<u8>` against
		// the scalar union): the two C++ types are not interchangeable.
		const nonArrayParam = !parseArrayType(getNonNullableType(param.type));
		if (nonArrayParam && arrayLiteralSource?.type === AST_NODE.arrayLiteral) {
			const actualType = resolveArrayLiteralArgumentType(
				arrayLiteralSource,
				arrayLiteralContext,
			);
			pushResolvedArgumentMismatch(
				errors,
				arrayLiteralSource,
				param,
				actualType,
			);
			return true;
		}
		const argumentType = nonArrayParam
			? resolveArrayArgumentType(
					argument,
					resolveVariableTypeAt,
					resolveExpressionType,
				)
			: null;
		if (argumentType && parseArrayType(getNonNullableType(argumentType))) {
			pushResolvedArgumentMismatch(errors, argument, param, argumentType);
			return true;
		}
		return false;
	}

	// An array literal is contextually typed by the parameter's element type, so
	// each element goes through the same element-assignability rule as an array
	// declaration/field (ranges, shapes, functions). Comparing the literal's own
	// inferred element type would let `send([300])` through, because small
	// integer literals widen to the word type and a numeric conversion is
	// accepted. The context is optional so callers that lack the declaration
	// machinery keep the previous behavior.
	if (
		arrayLiteralSource?.type === AST_NODE.arrayLiteral &&
		arrayLiteralContext
	) {
		validateArrayLiteralElements(
			arrayLiteralSource,
			paramArray.elementType,
			arrayLiteralContext.objectTypes,
			arrayLiteralContext.resolveNameType,
			arrayLiteralContext.wordSize,
			arrayLiteralContext.localNames,
			errors,
			param.name,
			false,
			arrayLiteralContext.resolveCallType,
			arrayLiteralContext.enumTypes,
			arrayLiteralContext.ast,
			arrayLiteralContext.resolveImportedFunction,
		);
		return true;
	}

	const argumentType = resolveArrayArgumentType(
		argument,
		resolveVariableTypeAt,
		resolveExpressionType,
	);

	if (
		argumentType &&
		!isTypeAssignableTo(param.type, argumentType, objectTypes)
	) {
		errors.push(
			makeDiagnostic({
				code: ERROR_CODE.argumentTypeMismatch,
				params: {
					name: param.name,
					expected: param.type,
					actual: argumentType,
					value: describeExpression(argument),
				},
				location: argument.loc,
			}),
		);
	}

	return true;
};

const describeArrayLiteralElements = (elements) => {
	const parts = [];
	for (const element of elements ?? []) {
		parts.push(describeExpression(element) ?? "");
	}
	return parts.join(", ");
};

export const describeExpression = (node) => {
	if (!node || typeof node !== "object") {
		return null;
	}
	if (node.type === AST_NODE.arrayLiteral) {
		return `[${describeArrayLiteralElements(node.elements)}]`;
	}
	if (node.type === AST_NODE.identifier) {
		return node.name;
	}
	if (node.type === AST_NODE.memberExpression) {
		return `${describeExpression(node.object)}.${describeExpression(node.property) ?? ""}`;
	}
	if (node.type === AST_NODE.indexExpression) {
		return `${describeExpression(node.object) ?? "array"}[${describeExpression(node.index) ?? ""}]`;
	}
	if (node.type === AST_NODE.literal) {
		return String(node.raw ?? node.value);
	}
	if (node.type === AST_NODE.templateLiteral) {
		return node.raw ?? "";
	}
	if (node.type === AST_NODE.parenthesizedExpression) {
		return describeExpression(node.expression);
	}
	if (node.type === AST_NODE.asExpression) {
		return describeExpression(node.expression);
	}
	if (node.type === AST_NODE.callExpression) {
		return `${describeExpression(node.callee) ?? "call"}(...)`;
	}
	if (node.type === AST_NODE.awaitExpression) {
		return `await ${describeExpression(node.argument) ?? ""}`;
	}
	return null;
};

const pushNullableArgumentMismatch = (
	errors,
	argument,
	param,
	argumentType,
) => {
	errors.push(
		makeDiagnostic({
			code: ERROR_CODE.argumentTypeMismatch,
			params: {
				name: param.name,
				expected: param.type,
				actual: argumentType,
				value: describeExpression(argument),
			},
			location: argument.loc,
		}),
	);
};

// A literal never stands for an enum value: an enum-typed parameter only accepts
// one of its own members (e.g. `SpiBitOrder.MSB_FIRST`), mirroring the function
// argument path. Numeric literals are checked against the type's range instead.
const literalMatchesMethodParam = (argument, type, libEnumTypeNames) => {
	if (libEnumTypeNames.has(type)) {
		return false;
	}
	return literalMatchesType(argument, type);
};

// A member argument carries the type of the field it reads, not the type of the
// receiver. The field is resolved from the receiver's type, which supports both
// nominal objects and `AsyncTask<T>.value` payloads; a receiver the resolver
// cannot type leaves the field type unknown so the caller skips diagnostics.
const resolveMemberFieldType = (
	argument,
	resolveVariableTypeAt,
	resolveExpressionType,
	objectTypes,
) => {
	const propertyName = argument.property?.name;
	if (!propertyName) {
		return null;
	}
	const objectType =
		argument.object?.type === AST_NODE.identifier
			? (resolveVariableTypeAt?.(argument.object.name, argument.object.loc) ??
				null)
			: (resolveExpressionType?.(argument.object) ?? null);
	if (!objectType) {
		return null;
	}
	return resolveObjectFieldType(objectType, propertyName, objectTypes);
};

const pushResolvedArgumentMismatch = (
	errors,
	argument,
	param,
	argumentType,
) => {
	errors.push(
		makeDiagnostic({
			code: ERROR_CODE.argumentTypeMismatch,
			params: {
				name: param.name,
				expected: param.type,
				actual: argumentType,
				value: describeExpression(argument),
			},
			location: argument.loc,
		}),
	);
};

// Validates an already-resolved argument type (member or `await` expression)
// against the parameter using the same union matching as identifiers. A numeric
// value flowing into a numeric parameter truncates without a diagnostic.
const checkResolvedFieldArgument = (
	argument,
	param,
	errors,
	argumentType,
	memberTypes,
	hasNumericMember,
) => {
	if (isNullableType(argumentType) && !isNullableType(param.type)) {
		pushResolvedArgumentMismatch(errors, argument, param, argumentType);
		return;
	}

	const accepted = memberTypes.some((type) => {
		return identifierMatchesType(argumentType, type);
	});
	if (accepted) {
		return;
	}

	if (hasNumericMember && isNumericType(getNonNullableType(argumentType))) {
		// Numeric source into a numeric parameter is an implicit cast with
		// truncation: no diagnostic. The hover reports the precision note.
		return;
	}

	pushResolvedArgumentMismatch(errors, argument, param, argumentType);
};

const isOutsideParameterRange = (value, param) => {
	if (param.minimum === undefined || param.maximum === undefined) {
		return false;
	}
	return value < param.minimum || value > param.maximum;
};

const checkLiteralParameterRange = (argument, param, errors) => {
	if (!isOutsideParameterRange(argument.value, param)) {
		return;
	}
	errors.push(
		makeDiagnostic({
			code: ERROR_CODE.valueOutOfRange,
			params: {
				name: param.name,
				value: argument.value,
				type: param.type,
				min: param.minimum,
				max: param.maximum,
			},
			location: argument.loc,
		}),
	);
};

// Array arguments delegate to the single assignability predicate inside
// `checkArrayArgument`. Scalar method arguments keep their dedicated pass below:
// they match against each member of a declared union, resolve library enums and
// validate literal parameter ranges (`param.minimum`/`maximum`) that the
// type-only predicate does not model. Migrating them would change that
// union/literal behavior, which is out of MT29's scope.
export const checkMethodArgument = (
	argument,
	param,
	errors,
	resolveVariableTypeAt,
	libEnumMembersByType,
	libEnumTypeNames,
	resolveExpressionType = null,
	objectTypes = null,
	narrowingRegions = null,
	arrayLiteralContext = null,
) => {
	checkAllowedArgumentValue(errors, argument, param);
	if (!param?.type) {
		return;
	}

	if (
		checkArrayArgument(
			argument,
			param,
			errors,
			resolveVariableTypeAt,
			resolveExpressionType,
			objectTypes,
			arrayLiteralContext,
		)
	) {
		return;
	}

	const memberTypes = splitUnionTypes(param.type);
	const hasNumericMember = memberTypes.some((type) => TYPE_RANGES[type]);

	if (argument.type === AST_NODE.literal) {
		const accepted = memberTypes.some((type) =>
			literalMatchesMethodParam(argument, type, libEnumTypeNames),
		);

		if (!accepted) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.argumentTypeMismatch,
					params: {
						name: param.name,
						expected: param.type,
						actual:
							typeof argument.value === "string"
								? resolveLiteralDataType(argument)
								: typeof argument.value === "number"
									? inferLiteralType(argument.value)
									: typeof argument.value,
						value: argument.value,
					},
					location: argument.loc,
				}),
			);
			return;
		}
		checkLiteralParameterRange(argument, param, errors);
		return;
	}

	if (argument.type === AST_NODE.identifier) {
		const argumentType = resolveVariableTypeAt(argument.name, argument.loc);

		if (!argumentType) {
			return;
		}

		if (isNullableType(argumentType) && !isNullableType(param.type)) {
			pushNullableArgumentMismatch(errors, argument, param, argumentType);
			return;
		}

		const accepted = memberTypes.some((type) =>
			identifierMatchesType(argumentType, type),
		);

		if (!accepted) {
			if (hasNumericMember && isNumericType(getNonNullableType(argumentType))) {
				// Numeric source into a numeric parameter is an implicit cast
				// with truncation: no diagnostic.
				return;
			}
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.argumentTypeMismatch,
					params: {
						name: param.name,
						expected: param.type,
						actual: argumentType,
						value: argument.name,
					},
					location: argument.loc,
				}),
			);
		}
		return;
	}

	if (argument.type === AST_NODE.memberExpression) {
		const objectName = argument.object?.name;
		const propertyName = argument.property?.name;

		if (libEnumTypeNames.has(param.type)) {
			if (
				objectName &&
				propertyName &&
				!libEnumMembersByType[param.type]?.has(propertyName)
			) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.argumentTypeMismatch,
						params: {
							name: param.name,
							expected: param.type,
							actual: `${objectName}.${propertyName}`,
							value: `${objectName}.${propertyName}`,
						},
						location: argument.loc,
					}),
				);
			}
			return;
		}

		const fieldType = resolveMemberFieldType(
			argument,
			resolveVariableTypeAt,
			resolveExpressionType,
			objectTypes,
		);
		if (!fieldType) {
			return;
		}
		checkResolvedFieldArgument(
			argument,
			param,
			errors,
			resolveNarrowedType(
				fieldType,
				getNarrowingKey(argument),
				argument.loc,
				narrowingRegions,
			),
			memberTypes,
			hasNumericMember,
		);
		return;
	}

	if (argument.type === AST_NODE.awaitExpression) {
		const argumentType = resolveExpressionType?.(argument) ?? null;
		if (!argumentType) {
			return;
		}
		checkResolvedFieldArgument(
			argument,
			param,
			errors,
			argumentType,
			memberTypes,
			hasNumericMember,
		);
		return;
	}

	if (
		argument.type === AST_NODE.callExpression ||
		argument.type === AST_NODE.templateLiteral ||
		argument.type === AST_NODE.asExpression ||
		argument.type === AST_NODE.arrayLiteral
	) {
		const argumentType = resolveExpressionType?.(argument) ?? null;

		if (!argumentType) {
			return;
		}

		if (isNullableType(argumentType) && !isNullableType(param.type)) {
			pushNullableArgumentMismatch(errors, argument, param, argumentType);
			return;
		}

		const accepted = memberTypes.some((type) =>
			identifierMatchesType(argumentType, type),
		);

		if (!accepted) {
			if (hasNumericMember && isNumericType(getNonNullableType(argumentType))) {
				// Numeric source into a numeric parameter is an implicit cast
				// with truncation: no diagnostic.
				return;
			}
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.argumentTypeMismatch,
					params: {
						name: param.name,
						expected: param.type,
						actual: argumentType,
						value: describeExpression(argument),
					},
					location: argument.loc,
				}),
			);
		}
	}
};
