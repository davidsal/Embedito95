import {
	AST_NODE,
	ERROR_CODE,
	FLOAT_TYPES,
	OBJECT_TYPE,
	UNRESOLVED_TYPE,
} from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { parseArrayType } from "./arrays.js";
import { resolveExpressionType } from "./expressions.js";
import { isNumericLiteralInCxxFloatRange } from "./numeric-conversions.js";
import { checkInlineFunctionFieldCapture } from "./object-method-validation.js";
import { isObjectShapeType } from "./object-shapes.js";
import { isAssignableTo, isValueAssignable } from "./operators.js";
import {
	getNonNullableType,
	isNullableType,
	isNullLiteralNode,
	TYPE_RANGES,
} from "./types.js";

const isObjectFieldType = (type, objectTypes) => {
	return (
		type === OBJECT_TYPE ||
		Boolean(objectTypes?.[type]) ||
		isObjectShapeType(type)
	);
};

// A numeric field value goes through the same implicit cast as a declaration:
// no diagnostic, the hover reports the possible loss. Any non-numeric
// mismatch (string, enum, object, nullable, boolean) stays an error.
const isNumericFieldConversion = (actualType, expectedType) => {
	const isNumeric = (type) => {
		return (
			Boolean(type) && (FLOAT_TYPES.has(type) || Boolean(TYPE_RANGES[type]))
		);
	};

	return isNumeric(actualType) && isNumeric(expectedType);
};

// A nullable field accepts a non-nullable value assignable to its non-nullable
// part, mirroring the assignment rule (`T` is assignable to `T | null`). Without
// this, `{ value: 5 as i16 }` would be rejected for a field typed `i16 | null`.
// A nullable source of a different type (e.g. `u8 | null` into `i16 | null`) is
// not accepted here: its nullability would be narrowed away and the generated
// `nullable<i16>{ ... (u8) }` would not compile. The same-type case
// (`i16 | null` into `i16 | null`) is already handled by `isAssignableTo`.
const isAssignableToNullableField = (expectedType, actualType) => {
	if (!isNullableType(expectedType) || isNullableType(actualType)) {
		return false;
	}
	return isAssignableTo(getNonNullableType(expectedType), actualType);
};

// An anonymous object value (`{ value: 5, label: "ok" }` or a variable holding
// one) infers a structural shape (`object:{value:i8;label:string}`). It is NOT
// convertible to a declared nominal type: the two C++ structs are distinct and
// rebuilding one from the other would allocate (or re-evaluate the source)
// behind the user's back. The value must be annotated at its declaration
// instead, so the literal is built directly as the target struct.
const isNominalObjectType = (type, objectTypes) => {
	return Boolean(type) && Boolean(objectTypes?.[type]?.fields);
};

const isEnumMemberOf = (node, expectedType) => {
	return (
		Boolean(expectedType) &&
		node?.type === AST_NODE.memberExpression &&
		node.object?.type === AST_NODE.identifier &&
		node.object.name === expectedType
	);
};

const isEnumMemberValue = (node, expectedType) => {
	if (isEnumMemberOf(node, expectedType)) {
		return true;
	}
	return (
		node?.type === AST_NODE.conditionalExpression &&
		isEnumMemberOf(node.consequent, expectedType) &&
		isEnumMemberOf(node.alternate, expectedType)
	);
};

// Keys that never hold a child expression: the location range and a node's
// `type`/`operator` tags are plain metadata, not nested nodes.
const EXPRESSION_TRAVERSAL_SKIP_KEYS = new Set(["loc", "type", "operator"]);

// Every numeric literal inside an expression, no matter how deep it is nested:
// binary/conditional operands, call arguments, member/index access, casts,
// unary signs, parentheses and template substitutions. A literal node carries
// its own raw lexeme and location, so the diagnostic can anchor on it even when
// the field value is a compound expression (`1e400 + 0`, `f(1e400)`, …).
const collectNumericLiteralNodes = (node, literals) => {
	if (!node || typeof node !== "object") {
		return literals;
	}
	if (Array.isArray(node)) {
		for (const child of node) {
			collectNumericLiteralNodes(child, literals);
		}
		return literals;
	}
	if (
		node.type === AST_NODE.literal &&
		typeof node.value === "number" &&
		typeof node.raw === "string"
	) {
		literals.push(node);
		return literals;
	}
	for (const [key, value] of Object.entries(node)) {
		if (EXPRESSION_TRAVERSAL_SKIP_KEYS.has(key)) {
			continue;
		}
		collectNumericLiteralNodes(value, literals);
	}
	return literals;
};

// A float destination (field or array element) can only store literals that are
// writable as a C++ floating-point value for that type. A value beyond the C++
// `double` range (e.g. `1e400`) or beyond the destination `f32` is invalid, not
// a precision loss: report every offending literal with its own code, anchored
// on the literal node itself even when it sits inside a larger expression.
const collectFloatRangeErrors = (expectedType, valueNode) => {
	const targetType = getNonNullableType(expectedType);
	if (!FLOAT_TYPES.has(targetType)) {
		return [];
	}
	const errors = [];
	for (const literalNode of collectNumericLiteralNodes(valueNode, [])) {
		if (isNumericLiteralInCxxFloatRange(literalNode.raw, targetType)) {
			continue;
		}
		errors.push(
			makeDiagnostic({
				code: ERROR_CODE.numericLiteralOutOfRange,
				params: { value: literalNode.raw, type: targetType },
				location: literalNode.loc,
			}),
		);
	}
	return errors;
};

// Constant value of an array element that is a plain literal or a negated
// literal (`-1` parses as a unary expression, not a literal).
const elementLiteralValue = (element) => {
	if (element?.type === AST_NODE.literal) {
		return element.value;
	}
	if (
		element?.type === AST_NODE.unaryExpression &&
		element.operator === "-" &&
		element.argument?.type === AST_NODE.literal &&
		typeof element.argument.value === "number"
	) {
		return -element.argument.value;
	}
	return null;
};

// An array literal is contextually typed by the target element type, so each
// literal element must fit it (e.g. `-1` cannot go into a `u8[]`). Nested
// literals recurse into the nested element type; object elements are validated
// against the declared object type.
export const validateArrayLiteralElements = (
	arrayNode,
	elementType,
	objectTypes,
	resolveNameType,
	wordSize,
	localNames,
	errors,
	name,
	allowNullObjectDefaults,
	resolveCallType = null,
) => {
	const nestedArray = parseArrayType(elementType);
	const elementRange = TYPE_RANGES[elementType];

	for (const element of arrayNode.elements ?? []) {
		if (nestedArray) {
			if (element?.type === AST_NODE.arrayLiteral) {
				validateArrayLiteralElements(
					element,
					nestedArray.elementType,
					objectTypes,
					resolveNameType,
					wordSize,
					localNames,
					errors,
					name,
					allowNullObjectDefaults,
					resolveCallType,
				);
			}
			continue;
		}

		if (
			element?.type === AST_NODE.objectLiteral &&
			objectTypes?.[elementType]
		) {
			errors.push(
				...validateObjectAssignment(
					element,
					elementType,
					objectTypes,
					resolveNameType,
					wordSize,
					localNames,
					allowNullObjectDefaults,
					resolveCallType,
				),
			);
			continue;
		}

		// An element that is not an object literal (an identifier, a member read
		// or a call result) is not rebuilt into a nominal element type either: if
		// it holds an anonymous shape, the literal must be annotated where it is
		// declared so codegen emits the target struct directly. Without this,
		// `Reading[]` would emit `Array<Object<Reading>>` initialized from an
		// `Object<_AnonymousObject>`, which does not compile.
		const nominalElementType = getNonNullableType(elementType);

		if (
			objectTypes?.[nominalElementType]?.fields &&
			element?.type !== AST_NODE.objectLiteral
		) {
			const actualElementType = resolveExpressionType(
				resolveNameType,
				element,
				null,
				resolveCallType ?? undefined,
				wordSize,
				objectTypes,
				null,
				null,
				null,
				false,
			);

			if (isObjectShapeType(actualElementType)) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.objectLiteralRequiresAnnotation,
						params: { type: nominalElementType },
						location: element?.loc,
					}),
				);
				continue;
			}
		}

		if (FLOAT_TYPES.has(elementType)) {
			errors.push(...collectFloatRangeErrors(elementType, element));
			continue;
		}

		const literalValue = elementLiteralValue(element);

		if (
			literalValue !== null &&
			elementRange &&
			!isValueAssignable(literalValue, elementType)
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.valueOutOfRange,
					params: {
						name: name ?? elementType,
						value: literalValue,
						type: elementType,
						min: elementRange.min,
						max: elementRange.max,
					},
					location: element.loc,
				}),
			);
		}
	}
};

export const validateObjectAssignment = (
	objectNode,
	targetType,
	objectTypes,
	resolveNameType,
	wordSize,
	localNames = null,
	allowNullObjectDefaults = false,
	resolveCallType = null,
) => {
	const declaredFields = objectTypes?.[targetType]?.fields ?? {};
	const declaredMethods = objectTypes?.[targetType]?.methods ?? {};

	const providedKeys = new Set(
		(objectNode.properties ?? []).map((property) => property.key),
	);
	const errors = [];

	const requiredMembers = [
		...Object.entries(declaredFields).map(([memberName, definition]) => ({
			memberName,
			definition,
		})),
		...Object.entries(declaredMethods).map(([memberName, definition]) => ({
			memberName,
			definition,
		})),
	];

	for (const { memberName, definition } of requiredMembers) {
		if (definition?.optional) {
			continue;
		}
		if (!providedKeys.has(memberName)) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.missingObjectField,
					params: { type: targetType, field: memberName },
					location: objectNode.loc,
				}),
			);
		}
	}

	for (const property of objectNode.properties ?? []) {
		const declaredField = declaredFields[property.key];

		if (!declaredField) {
			if (declaredMethods[property.key]) {
				continue;
			}
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.unknownObjectField,
					params: { type: targetType, field: property.key },
					location: property.loc,
				}),
			);
			continue;
		}

		const expectedType = declaredField.type;
		// The non-nullable part of a nullable field: an array literal is
		// contextually typed by it (`u8[] | null` accepts `[1, 2]` as `u8[]`), and
		// a literal value is range-checked against it.
		const nonNullableExpectedType = getNonNullableType(expectedType);

		if (
			isNullLiteralNode(property.value) &&
			(declaredField.optional ||
				isNullableType(expectedType) ||
				(allowNullObjectDefaults &&
					isObjectFieldType(expectedType, objectTypes)))
		) {
			continue;
		}

		const isEnumMemberAssignment = isEnumMemberValue(
			property.value,
			expectedType,
		);

		if (isEnumMemberAssignment) {
			continue;
		}

		const floatRangeErrors = collectFloatRangeErrors(
			expectedType,
			property.value,
		);

		if (floatRangeErrors.length > 0) {
			errors.push(...floatRangeErrors);
			continue;
		}

		// An array literal is contextually typed by the field: its elements are
		// built into the declared element type, so the literal's own inferred
		// element type (e.g. i8 from small integer literals) must not be compared
		// against it. Each element is instead validated against the declared
		// element type.
		const expectedArray = parseArrayType(nonNullableExpectedType);

		if (expectedArray && property.value?.type === AST_NODE.arrayLiteral) {
			validateArrayLiteralElements(
				property.value,
				expectedArray.elementType,
				objectTypes,
				resolveNameType,
				wordSize,
				localNames,
				errors,
				property.key,
				allowNullObjectDefaults,
				resolveCallType,
			);
			continue;
		}

		// The payload of a nullable object field is the non-nullable part
		// (`Inner | null` stores an `Inner`), so the nested literal must be
		// validated against it. Looking up the raw nullable type misses
		// `objectTypes["Inner | null"]` and reports a false type mismatch.
		if (
			property.value?.type === AST_NODE.objectLiteral &&
			objectTypes?.[nonNullableExpectedType]
		) {
			errors.push(
				...validateObjectAssignment(
					property.value,
					nonNullableExpectedType,
					objectTypes,
					resolveNameType,
					wordSize,
					localNames,
					allowNullObjectDefaults,
					resolveCallType,
				),
				...checkInlineFunctionFieldCapture(
					property.value,
					nonNullableExpectedType,
					objectTypes,
					localNames,
				),
			);
			continue;
		}

		const actualType = resolveExpressionType(
			resolveNameType,
			property.value,
			null,
			resolveCallType ?? undefined,
			wordSize,
			objectTypes,
			null,
			null,
			null,
			false,
		);

		if (
			expectedType === OBJECT_TYPE &&
			(actualType === OBJECT_TYPE || objectTypes?.[actualType])
		) {
			continue;
		}

		// A shape value (an unannotated literal or the variable/member holding
		// it) is not rebuilt into a nominal type: the user must annotate the
		// literal at its declaration so codegen emits the target struct directly.
		if (
			isObjectShapeType(actualType) &&
			isNominalObjectType(nonNullableExpectedType, objectTypes)
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.objectLiteralRequiresAnnotation,
					params: { type: nonNullableExpectedType },
					location: property.value?.loc ?? property.loc,
				}),
			);
			continue;
		}

		const literalValue =
			property.value?.type === AST_NODE.literal ? property.value.value : null;
		// A literal is checked against the field's non-nullable part: `{ value: 5 }`
		// must be accepted by a `u8 | null` field because `5` fits in `u8`, while
		// `{ value: 300 }` stays rejected. Checking the raw nullable type would
		// look up a non-existent `TYPE_RANGES["u8 | null"]` and reject every literal.
		const valueAssignable =
			(typeof literalValue === "number" || typeof literalValue === "boolean") &&
			isValueAssignable(literalValue, nonNullableExpectedType);

		// `UNRESOLVED_TYPE` is a sentinel (its literal value is "Pin"): an
		// unresolved member read is not a real type, so comparing it against
		// the nominal field type would report a bogus `Pin` mismatch. Treat it
		// like an unknown type and skip the comparison.
		if (
			actualType &&
			actualType !== UNRESOLVED_TYPE &&
			expectedType &&
			actualType !== expectedType &&
			!valueAssignable &&
			!isAssignableTo(expectedType, actualType) &&
			!isAssignableToNullableField(expectedType, actualType) &&
			!isNumericFieldConversion(actualType, expectedType)
		) {
			errors.push(
				makeDiagnostic({
					code: ERROR_CODE.objectFieldTypeMismatch,
					params: {
						actual: actualType,
						field: property.key,
						expected: expectedType,
					},
					location: property.loc,
				}),
			);
		}
	}

	return errors;
};
