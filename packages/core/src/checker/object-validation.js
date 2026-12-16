import {
	AST_NODE,
	DATA_TYPE,
	ERROR_CODE,
	FLOAT_TYPES,
	OBJECT_TYPE,
	UNRESOLVED_TYPE,
} from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { parseArrayType } from "./arrays.js";
import { findFunctionReferenceSignature } from "./expression-objects.js";
import { resolveExpressionType } from "./expressions.js";
import { compareSignatures, describeSignature } from "./function-signature.js";
import { isNumericLiteralInCxxFloatRange } from "./numeric-conversions.js";
import { checkInlineFunctionFieldCapture } from "./object-method-validation.js";
import {
	decodeFunctionType,
	encodeFunctionType,
	isObjectShapeType,
} from "./object-shapes.js";
import { isAssignableTo, isValueAssignable } from "./operators.js";
import {
	getNonNullableType,
	INTEGER_TYPES,
	isArbitraryUnionType,
	isNullableType,
	isNullLiteralNode,
	isNumericType,
	isStringType,
	splitUnionTypes,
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

// An anonymous object value (`{ value: 5, label: "ok" }` or a variable holding
// one) infers a structural shape (`object:{value:i8;label:string}`). It is NOT
// convertible to a declared nominal type: the two C++ structs are distinct and
// rebuilding one from the other would allocate (or re-evaluate the source)
// behind the user's back. The value must be annotated at its declaration
// instead, so the literal is built directly as the target struct.
const isNominalObjectType = (type, objectTypes) => {
	return Boolean(type) && Boolean(objectTypes?.[type]?.fields);
};

const TYPE_CATEGORY = {
	shape: "shape",
	array: "array",
	function: "function",
	nullable: "nullable",
	numeric: "numeric",
	boolean: "boolean",
	// `char` and `string` are distinct storage types (a `char` holds one
	// character, a `string` owns a buffer), so they get their own categories:
	// sharing a coarse `character` category would accept a `string` in a `char`
	// field and emit C++ that does not compile.
	char: "char",
	string: "string",
	object: "object",
	enum: "enum",
};

// A coarse classification of a type string. Only used by the shared
// assignability rule to tell a *known* incompatible pair (numeric vs boolean,
// array vs numeric, shape vs nominal…) apart from a pair the checker does not
// model; the unknown case stays assignable so no false positive is invented.
const classifyType = (type, objectTypes, enumTypes = null) => {
	if (!type || type === UNRESOLVED_TYPE) {
		return null;
	}
	if (isObjectShapeType(type)) {
		return TYPE_CATEGORY.shape;
	}
	if (parseArrayType(type)) {
		return TYPE_CATEGORY.array;
	}
	if (decodeFunctionType(type)) {
		return TYPE_CATEGORY.function;
	}
	if (isNullableType(type)) {
		return TYPE_CATEGORY.nullable;
	}
	if (INTEGER_TYPES.has(type) || FLOAT_TYPES.has(type)) {
		return TYPE_CATEGORY.numeric;
	}
	if (type === DATA_TYPE.boolean) {
		return TYPE_CATEGORY.boolean;
	}
	if (type === DATA_TYPE.char) {
		return TYPE_CATEGORY.char;
	}
	if (isStringType(type)) {
		return TYPE_CATEGORY.string;
	}
	if (objectTypes?.[type]?.fields) {
		return TYPE_CATEGORY.object;
	}
	if (enumTypes?.has(type)) {
		return TYPE_CATEGORY.enum;
	}
	return null;
};

// A decoded function type (`{ returnType, parameterTypes }`) converted to the
// `{ params, returnType }` shape `compareSignatures` expects. Parameter names
// are irrelevant for compatibility: only the types participate.
const decodeComparisonSignature = (type) => {
	const decoded = decodeFunctionType(type);
	if (!decoded) {
		return null;
	}
	return {
		params: (decoded.parameterTypes ?? []).map((parameterType) => {
			return { type: parameterType };
		}),
		returnType: decoded.returnType ?? DATA_TYPE.void,
	};
};

// The single assignability rule shared by every destination: declarations,
// object fields, array elements, member/index assignments and arguments. It is
// intentionally conservative — an unknown type pair stays assignable — so the
// dedicated passes (ranges, functions, callbacks) keep owning their cases.
export const isTypeAssignableTo = (
	expectedType,
	actualType,
	objectTypes = null,
	enumTypes = null,
) => {
	if (!expectedType || !actualType || actualType === UNRESOLVED_TYPE) {
		return true;
	}
	// An arbitrary union is normally accepted as a destination (the checker does
	// not model member-by-member conversion for it). But an array and a
	// non-array are never interchangeable, even when the destination is a union:
	// `Array<u8>` cannot flow into `string | char | u8 | ...`. Only accept the
	// pair when both sides (or neither) carry an array member.
	if (isArbitraryUnionType(expectedType)) {
		const expectedHasArray = splitUnionTypes(expectedType).some((member) => {
			return Boolean(parseArrayType(getNonNullableType(member)));
		});
		const actualHasArray = splitUnionTypes(actualType).some((member) => {
			return Boolean(parseArrayType(getNonNullableType(member)));
		});
		if (expectedHasArray !== actualHasArray) {
			return false;
		}
		return true;
	}
	if (expectedType === actualType) {
		return true;
	}
	if (isStringType(expectedType) && isStringType(actualType)) {
		return true;
	}
	// A nullable source cannot be stored in a non-nullable destination without
	// narrowing it first; the same-type and nullable-destination cases were
	// already accepted above.
	if (isNullableType(actualType) && !isNullableType(expectedType)) {
		return false;
	}
	const expectedNonNull = getNonNullableType(expectedType);
	const actualNonNull = getNonNullableType(actualType);
	const expectedArray = parseArrayType(expectedNonNull);
	const actualArray = parseArrayType(actualNonNull);
	if (expectedArray || actualArray) {
		if (!expectedArray || !actualArray) {
			return false;
		}
		// Arrays are invariant: `Array<T>` and `Array<U>` are distinct C++
		// templates with no implicit conversion. Two different numeric element
		// types (`i8[]` into `i16[]`) must therefore be rejected instead of
		// emitting a covariant `Array<i16> wide = narrow;` that does not compile.
		// Any other differing pair still falls back to the element rule so
		// equivalent aliases and unknown types are not turned into false
		// positives.
		if (
			isNumericType(expectedArray.elementType) &&
			isNumericType(actualArray.elementType)
		) {
			return expectedArray.elementType === actualArray.elementType;
		}
		return isTypeAssignableTo(
			expectedArray.elementType,
			actualArray.elementType,
			objectTypes,
			enumTypes,
		);
	}
	// A function destination (a method slot or a callback field) can only store a
	// function value. A value that is known to be non-function (numeric, boolean,
	// char, string, array, object or anonymous shape) is rejected; an unknown
	// type or a nullable stays accepted so callbacks, imports and ternary
	// expressions of functions are not flagged. When the value is itself typed as
	// a function, its real signature must match the slot exactly: storing a
	// function pointer of another signature would emit C++ that does not compile
	// (`i16 (*run)(i16)` fed by an `i16 run(u8)`).
	if (decodeFunctionType(getNonNullableType(expectedType))) {
		const expectedSignature = decodeComparisonSignature(
			getNonNullableType(expectedType),
		);
		const actualSignature = decodeComparisonSignature(actualNonNull);
		if (expectedSignature && actualSignature) {
			return compareSignatures(expectedSignature, actualSignature) === null;
		}
		const actualCategory = classifyType(actualNonNull, objectTypes, enumTypes);
		return !actualCategory || actualCategory === TYPE_CATEGORY.function;
	}
	// A nullable destination stores a non-nullable value only when it fits the
	// non-nullable part exactly; numeric narrowing is allowed for plain numeric
	// fields but not through a `T | null` field, mirroring the field rule.
	if (isNullableType(expectedType)) {
		return isAssignableTo(expectedNonNull, actualType);
	}
	if (isAssignableTo(expectedType, actualType)) {
		return true;
	}
	if (isNumericFieldConversion(actualType, expectedType)) {
		return true;
	}
	// Two distinct nominal structs are never interchangeable: rebuilding one
	// from the other would allocate or re-evaluate the source.
	if (
		isNominalObjectType(expectedNonNull, objectTypes) &&
		isNominalObjectType(actualNonNull, objectTypes)
	) {
		return false;
	}
	const expectedCategory = classifyType(
		expectedNonNull,
		objectTypes,
		enumTypes,
	);
	const actualCategory = classifyType(actualNonNull, objectTypes, enumTypes);
	if (
		expectedCategory &&
		actualCategory &&
		expectedCategory !== actualCategory
	) {
		return false;
	}
	return true;
};

// Walks arrays down to the leaf so a shape value (directly or inside an array)
// aimed at a nominal destination can point at the nominal type the user must
// annotate instead of emitting `Array<Object<Anonymous>>`.
const findShapeAnnotationTarget = (expectedType, actualType, objectTypes) => {
	const expectedNonNull = getNonNullableType(expectedType);
	const actualNonNull = actualType ? getNonNullableType(actualType) : null;
	const expectedArray = parseArrayType(expectedNonNull);
	const actualArray = actualNonNull ? parseArrayType(actualNonNull) : null;
	if (expectedArray && actualArray) {
		return findShapeAnnotationTarget(
			expectedArray.elementType,
			actualArray.elementType,
			objectTypes,
		);
	}
	if (
		isObjectShapeType(actualNonNull) &&
		isNominalObjectType(expectedNonNull, objectTypes)
	) {
		return expectedNonNull;
	}
	return null;
};

const buildAssignabilityDiagnostic = ({
	mismatchCode,
	name,
	expectedType,
	actual,
	location,
}) => {
	const params =
		mismatchCode === ERROR_CODE.objectFieldTypeMismatch
			? { actual, field: name, expected: expectedType }
			: { name: name ?? "?", type: expectedType, rhsType: actual };
	return makeDiagnostic({ code: mismatchCode, params, location });
};

// Shared entry point for the non-literal values of any destination. Object and
// array literals are left to their contextual-typing callers; everything else
// (identifiers, member reads, calls, null, shapes, function references…)
// resolves to a type and goes through `isTypeAssignableTo`.
export const collectAssignabilityErrors = ({
	valueNode,
	expectedType,
	name,
	objectTypes,
	resolveNameType,
	wordSize,
	resolveCallType = null,
	mismatchCode = ERROR_CODE.assignmentTypeMismatch,
	location = null,
	isFunctionValue = false,
	allowNullObjectDefaults = false,
}) => {
	const errors = [];
	if (!valueNode || !expectedType) {
		return errors;
	}
	const diagnosticLocation = location ?? valueNode.loc;
	if (isNullLiteralNode(valueNode)) {
		if (
			isNullableType(expectedType) ||
			(allowNullObjectDefaults && isObjectFieldType(expectedType, objectTypes))
		) {
			return errors;
		}
		errors.push(
			buildAssignabilityDiagnostic({
				mismatchCode,
				name,
				expectedType,
				actual: "null",
				location: diagnosticLocation,
			}),
		);
		return errors;
	}
	if (
		valueNode.type === AST_NODE.objectLiteral ||
		valueNode.type === AST_NODE.arrayLiteral
	) {
		return errors;
	}
	const expectedNonNull = getNonNullableType(expectedType);
	if (isFunctionValue && !decodeFunctionType(expectedNonNull)) {
		errors.push(
			buildAssignabilityDiagnostic({
				mismatchCode,
				name,
				expectedType,
				actual: "function",
				location: diagnosticLocation,
			}),
		);
		return errors;
	}
	const actualType = resolveExpressionType(
		resolveNameType,
		valueNode,
		null,
		resolveCallType ?? undefined,
		wordSize,
		objectTypes,
		null,
		null,
		null,
		false,
	);
	if (!actualType || actualType === UNRESOLVED_TYPE) {
		return errors;
	}
	const annotationTarget = findShapeAnnotationTarget(
		expectedType,
		actualType,
		objectTypes,
	);
	if (annotationTarget) {
		errors.push(
			makeDiagnostic({
				code: ERROR_CODE.objectLiteralRequiresAnnotation,
				params: { type: annotationTarget },
				location: diagnosticLocation,
			}),
		);
		return errors;
	}
	if (!isTypeAssignableTo(expectedType, actualType, objectTypes)) {
		errors.push(
			buildAssignabilityDiagnostic({
				mismatchCode,
				name,
				expectedType,
				actual: actualType,
				location: diagnosticLocation,
			}),
		);
	}
	return errors;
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

// A qualified enum member (`Mode.on`) resolves to an enum type only when the
// checker knows the base name is an enum; the generic expression resolver has no
// enum table. Used by destinations that need the real enum category (a method
// slot cannot store an enum).
const resolveEnumMemberReferenceType = (node, enumTypes) => {
	if (
		enumTypes &&
		node?.type === AST_NODE.memberExpression &&
		node.object?.type === AST_NODE.identifier &&
		enumTypes.has(node.object.name)
	) {
		return node.object.name;
	}
	return null;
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
	enumTypes = null,
	ast = null,
	resolveImportedFunction = null,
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
					enumTypes,
					ast,
					resolveImportedFunction,
				);
				continue;
			}
			// A non-array value in a nested array destination is validated like
			// any assignment against the element type. This covers a shape
			// variable holding an anonymous array (`Reading[][] = [shapes]`),
			// which must be rejected instead of emitting an anonymous struct.
			errors.push(
				...collectAssignabilityErrors({
					valueNode: element,
					expectedType: elementType,
					name,
					objectTypes,
					resolveNameType,
					wordSize,
					resolveCallType,
					mismatchCode: ERROR_CODE.assignmentTypeMismatch,
					location: element?.loc,
					allowNullObjectDefaults,
				}),
			);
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
					enumTypes,
					ast,
					resolveImportedFunction,
				),
			);
			continue;
		}

		// A literal object/array element that does not fit the element type is
		// rejected here: for a scalar element type (`u8[]`) the object is not a
		// nominal type and the nested array is not an array type, so emitting the
		// C++ element directly would not compile. Nominal object elements were
		// handled above and nested arrays were handled by the `nestedArray` branch.
		if (
			element?.type === AST_NODE.arrayLiteral ||
			element?.type === AST_NODE.objectLiteral
		) {
			if (element.type === AST_NODE.arrayLiteral) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.arrayLiteralRequiresArrayType,
						params: { type: elementType },
						location: element.loc,
					}),
				);
			} else {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.assignmentTypeMismatch,
						params: {
							name: name ?? elementType,
							type: elementType,
							rhsType: "object",
						},
						location: element.loc,
					}),
				);
			}
			continue;
		}

		if (FLOAT_TYPES.has(elementType)) {
			errors.push(...collectFloatRangeErrors(elementType, element));
		}

		const literalValue = elementLiteralValue(element);

		// A literal (including a negated one) with a dedicated numeric range
		// keeps that precise `valueOutOfRange` diagnostic. A literal aimed at a
		// type without a numeric range (`char`, `string`, `bool`, floats) has
		// nothing to range-check, so it falls through to the shared assignability
		// rule below. That is what rejects `const chars: char[] = ["x"]` /
		// `[65]` (the same values a plain `char` declaration rejects) instead of
		// emitting `Array<char>{ "x" }`.
		if (!isNullLiteralNode(element) && literalValue !== null && elementRange) {
			if (!isValueAssignable(literalValue, elementType)) {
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
			continue;
		}

		// A `null` element is accepted only when the element type itself is
		// nullable (`T | null`). An element of a plain nominal type (`Reading[]`)
		// is non-nullable storage, so `[null]` is rejected instead of emitting a
		// zero-initialized struct. The same rule covers non-literal elements
		// (a nullable member read, a shape variable, a wrong primitive).
		errors.push(
			...collectAssignabilityErrors({
				valueNode: element,
				expectedType: elementType,
				name,
				objectTypes,
				resolveNameType,
				wordSize,
				resolveCallType,
				mismatchCode: ERROR_CODE.assignmentTypeMismatch,
				location: element?.loc,
				isFunctionValue: element?.type === AST_NODE.functionExpression,
				allowNullObjectDefaults,
			}),
		);
	}
};

// Compares an actual function signature against a method slot and reports the
// `objectFieldTypeMismatch` when they differ. An unannotated return is inferred
// by the return pass, so it is not assumed `void` here (that would flag a valid
// slot); a declared return type is compared exactly.
const collectSignatureMismatchErrors = (
	property,
	expectedSignature,
	actualSignature,
	location,
) => {
	const comparableSignature = actualSignature.returnType
		? actualSignature
		: { ...actualSignature, returnType: expectedSignature.returnType };
	if (compareSignatures(expectedSignature, comparableSignature) === null) {
		return [];
	}
	return [
		makeDiagnostic({
			code: ERROR_CODE.objectFieldTypeMismatch,
			params: {
				actual: describeSignature(actualSignature),
				field: property.key,
				expected: describeSignature(expectedSignature),
			},
			location,
		}),
	];
};

// An inline method is a captureless function, so its declared signature is the
// one that fills the slot. Parameters are always compared.
const collectInlineMethodSignatureErrors = (property, expectedSignature) => {
	const functionExpression = property.value;
	const actualSignature = {
		params: (functionExpression.params ?? []).map((parameter) => {
			return {
				name: parameter.name,
				type: parameter.typeAnnotation?.type ?? null,
			};
		}),
		returnType: functionExpression.returnType?.name ?? null,
	};
	return collectSignatureMismatchErrors(
		property,
		expectedSignature,
		actualSignature,
		functionExpression.loc ?? property.loc,
	);
};

// A method slot may also be filled by a reference to a named function instead of
// an inline body. The referenced declaration (a local arrow, a `const` alias or
// an imported library function) carries the real signature, so it must be
// compared against the slot exactly like an inline body. Without this, the value
// type stays unresolved (the variable resolver drops function types) and the
// assignment is accepted, emitting a C++ function pointer the compiler rejects.
const collectReferenceMethodSignatureErrors = ({
	property,
	resolveNameType,
	wordSize,
	objectTypes,
	resolveCallType,
	resolveImportedFunction,
	expectedSignature,
	ast,
}) => {
	const valueNode = property.value;
	if (!ast || valueNode?.type !== AST_NODE.identifier) {
		return null;
	}
	const referencedSignature = findFunctionReferenceSignature(
		ast,
		valueNode.name,
		resolveNameType,
		resolveCallType ?? null,
		wordSize,
		objectTypes,
		resolveImportedFunction ?? null,
		valueNode.loc,
	);
	if (!referencedSignature) {
		return null;
	}
	return collectSignatureMismatchErrors(
		property,
		expectedSignature,
		referencedSignature,
		valueNode.loc ?? property.loc,
	);
};

// A declared method (`run: () => void`) is stored as a function pointer, never
// as a nullable or data slot. `null` or any non-function value would emit a
// zero-initialized function pointer that the codegen later calls (`action->run()`),
// so it is rejected as a field type mismatch. An inline function expression is
// compared against the slot signature here (its own pass), and a named function
// reference resolves the referenced signature for the same comparison. Every
// other value is judged by the single assignability predicate
// (`isTypeAssignableTo`), which also compares signatures when the value is itself
// typed as a function.
const collectMethodValueErrors = ({
	property,
	method,
	resolveNameType,
	wordSize,
	objectTypes,
	resolveCallType,
	enumTypes = null,
	ast = null,
	resolveImportedFunction = null,
}) => {
	const valueNode = property.value;
	if (!valueNode) {
		return [];
	}
	const expectedSignature = {
		params: method.params ?? [],
		returnType: method.returnType ?? DATA_TYPE.void,
	};
	if (valueNode.type === AST_NODE.functionExpression) {
		return collectInlineMethodSignatureErrors(property, expectedSignature);
	}
	const referenceErrors = collectReferenceMethodSignatureErrors({
		property,
		resolveNameType,
		wordSize,
		objectTypes,
		resolveCallType,
		resolveImportedFunction,
		expectedSignature,
		ast,
	});
	if (referenceErrors) {
		return referenceErrors;
	}
	const enumMemberType = resolveEnumMemberReferenceType(valueNode, enumTypes);
	const actualType = isNullLiteralNode(valueNode)
		? null
		: (enumMemberType ??
			resolveExpressionType(
				resolveNameType,
				valueNode,
				null,
				resolveCallType ?? undefined,
				wordSize,
				objectTypes,
				null,
				null,
				null,
				false,
			));
	if (
		!isNullLiteralNode(valueNode) &&
		isTypeAssignableTo(
			encodeFunctionType(expectedSignature),
			actualType,
			objectTypes,
			enumTypes,
		)
	) {
		return [];
	}
	const actual = isNullLiteralNode(valueNode)
		? "null"
		: actualType && actualType !== UNRESOLVED_TYPE
			? actualType
			: "value";
	return [
		makeDiagnostic({
			code: ERROR_CODE.objectFieldTypeMismatch,
			params: {
				actual,
				field: property.key,
				expected: describeSignature(expectedSignature),
			},
			location: valueNode.loc ?? property.loc,
		}),
	];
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
	enumTypes = null,
	ast = null,
	resolveImportedFunction = null,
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
				errors.push(
					...collectMethodValueErrors({
						property,
						method: declaredMethods[property.key],
						resolveNameType,
						wordSize,
						objectTypes,
						resolveCallType,
						enumTypes,
						ast,
						resolveImportedFunction,
					}),
				);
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

		// A function expression is a callable value, never a data value: storing
		// it in a non-function field would emit C++ that does not compile. The
		// signature of a legitimate function-typed field is owned by the
		// dedicated function/field pass. The shared assignability helper owns the
		// rule so fields and array elements reject the same value the same way.
		if (
			property.value?.type === AST_NODE.functionExpression &&
			!decodeFunctionType(nonNullableExpectedType)
		) {
			errors.push(
				...collectAssignabilityErrors({
					valueNode: property.value,
					expectedType,
					name: property.key,
					objectTypes,
					resolveNameType,
					wordSize,
					resolveCallType,
					mismatchCode: ERROR_CODE.objectFieldTypeMismatch,
					location: property.value.loc ?? property.loc,
					isFunctionValue: true,
				}),
			);
			continue;
		}

		// An array literal is contextually typed by the field: its elements are
		// built into the declared element type, so the literal's own inferred
		// element type (e.g. i8 from small integer literals) must not be compared
		// against it. Each element is instead validated against the declared
		// element type.
		const expectedArray = parseArrayType(nonNullableExpectedType);

		if (property.value?.type === AST_NODE.arrayLiteral) {
			// The field annotation always wins: an array literal only fits an
			// array field. A scalar/union field must reject it instead of silently
			// ignoring the annotation and emitting an `Array<...>`.
			if (!expectedArray) {
				errors.push(
					makeDiagnostic({
						code: ERROR_CODE.arrayLiteralRequiresArrayType,
						params: { type: expectedType },
						location: property.value?.loc ?? property.loc,
					}),
				);
				continue;
			}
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
				enumTypes,
				ast,
				resolveImportedFunction,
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
					enumTypes,
					ast,
					resolveImportedFunction,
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
			!isTypeAssignableTo(expectedType, actualType, objectTypes)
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
