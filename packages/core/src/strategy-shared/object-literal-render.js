import {
	decodeObjectShape,
	fitsCxxIntegerLiteral,
	getNonNullableType,
	isIntegerLiteralRaw,
	isNullableType,
	isNullLiteralNode,
	isNumericLiteralExactlyRepresentableInFloat,
	isNumericLiteralInCxxFloatRange,
	isObjectShapeType,
	isStringType,
	parseArrayType,
	resolveNumericLiteralRaw,
} from "../checker/index.js";
import { AST_NODE, DATA_TYPE } from "../constants.js";
import { optionalName } from "./c-types.js";
import { materializeFlashString, storageCast } from "./cast.js";
import { renderExpression } from "./expression.js";
import { formatFloat64Literal } from "./float-format.js";
import { hasFunctionPointerMethods } from "./object-info.js";
import {
	renderOptionalNull,
	renderOptionalWrap,
	renderOptionalZero,
	resolveOptionalEntry,
} from "./optional-value.js";
import { decodeEscapes } from "./rendering.js";
import {
	expressionDataType,
	makeThisFieldResolver,
	makeThisMethodResolver,
} from "./type-resolve.js";

// Returns the field definitions of a data-object type, whether it is a declared
// NAMED object (`context.objectTypes[name]`) or an ANONYMOUS shape (`object:{…}`).
const getObjectStorageFields = (context, type) => {
	return (
		context.objectTypes?.[type]?.fields ??
		(isObjectShapeType(type) ? decodeObjectShape(type) : null) ??
		null
	);
};

// Whether `type` is a data-object type (named or anonymous shape) that an
// object literal can be rendered against through `renderTypedObjectLiteral`.
export const hasObjectStorageFields = (context, type) => {
	return Boolean(getObjectStorageFields(context, type));
};

// Renders an object literal against the storage type of `targetType`, returning
// the typed literal (`{ … }`) or null when the node is not an object literal or
// the target has no object storage fields. The nullable wrapper is stripped so a
// literal initializing `T | null` is rendered against `T` instead of emitting a
// bare property list. Shared by the declaration, return, assignment and argument
// paths so all four accept exactly the same literals and emit the same C++.
export const renderObjectLiteralForType = (
	node,
	targetType,
	context,
	lines,
) => {
	if (node?.type !== AST_NODE.objectLiteral || !targetType) {
		return null;
	}
	const storageType = getNonNullableType(targetType);
	if (!hasObjectStorageFields(context, storageType)) {
		return null;
	}
	return renderTypedObjectLiteral(node, storageType, context, lines);
};

// Renders an object literal as the shared handle value `Object<T>(T{…})` for a
// handle target type (nullable or not). Returns null when the node is not an
// object literal, the type is not an object handle, or it has no storage
// fields, so callers fall back to the generic renderer.
export const renderObjectHandleLiteral = (node, handleType, context, lines) => {
	const nonNullType = getNonNullableType(handleType);
	if (!context.isObjectHandle?.(nonNullType)) {
		return null;
	}
	const typedLiteral = renderObjectLiteralForType(
		node,
		nonNullType,
		context,
		lines,
	);
	if (typedLiteral === null) {
		return null;
	}
	return `${context.toCType(nonNullType)}(${context.objectStorageCType(nonNullType)}${typedLiteral})`;
};

// Storage members in the order the struct declares them. A named type stores
// function-pointer members for its declared methods unless it is a stateful
// closure (whose methods are free functions over `Object<T> &self`). A HANDLE
// type with data fields stores its data fields plus those function-pointer
// slots; a callback record stores only the slots. A stateful closure handle
// stores only its captured fields.
const getObjectStorageMembers = (context, type) => {
	const info = context.objectTypes?.[type];
	if (info) {
		const fields = info.fields ?? {};
		const methods = hasFunctionPointerMethods(info) ? (info.methods ?? {}) : {};
		return { ...fields, ...methods };
	}
	return isObjectShapeType(type) ? (decodeObjectShape(type) ?? {}) : {};
};

export const renderObjectLiteral = (node, context, lines) => {
	const values = node.properties
		.filter((property) => property.value?.type !== AST_NODE.functionExpression)
		.map((property) => renderExpression(property.value, context, lines));
	return `{ ${values.join(", ")} }`;
};

// Boxes an object literal as its own shared handle (`Object<Y>(Y{…})`) because
// the enclosing field is a `core_object::Object<Y>` member.
const renderTypedObjectValue = (node, typeName, context, lines) => {
	const typedLiteral = renderTypedObjectLiteral(node, typeName, context, lines);
	return `${context.toCType(typeName)}(${context.objectStorageCType(typeName)}${typedLiteral})`;
};

// At file scope `F("x")` expands to a statement-expression, which AVR rejects
// outside functions and in template-argument lists. Build the String directly
// instead; inside a function the regular flash literal stays in ROM.
const renderGlobalStringLeaf = (elementNode, elementType, context) => {
	if (
		context.getCurrentFunctionName?.() ||
		elementNode?.type !== AST_NODE.literal ||
		typeof elementNode.value !== "string" ||
		elementNode.quote === "'" ||
		!isStringType(getNonNullableType(elementType))
	) {
		return null;
	}
	const rendered = JSON.stringify(decodeEscapes(elementNode.value));
	if (!elementNode.value) {
		return rendered;
	}
	return `${context.toCType(DATA_TYPE.string)}(${rendered})`;
};

// Renders one element of an array literal when building an array that is stored
// as an object field. An element that is itself an object literal is boxed as
// its own shared handle (`Object<Point>(Point{…})`).
const renderArrayElementValue = (elementNode, elementType, context, lines) => {
	const nestedArrayType = parseArrayType(elementType);
	if (elementNode?.type === AST_NODE.arrayLiteral && nestedArrayType) {
		return renderArrayLiteralValue(elementNode, elementType, context, lines);
	}
	const globalStringLeaf = renderGlobalStringLeaf(
		elementNode,
		elementType,
		context,
	);
	if (globalStringLeaf !== null) {
		return globalStringLeaf;
	}
	if (
		elementNode?.type === AST_NODE.objectLiteral &&
		!nestedArrayType &&
		context.isObjectHandle?.(elementType)
	) {
		return renderTypedObjectValue(elementNode, elementType, context, lines);
	}
	const rendered = renderExpression(elementNode, context, lines);
	const sourceType = expressionDataType(
		elementNode,
		context.resolveNameType,
		context.ast,
		context.floatContext ?? null,
		context.resolveCallType,
		context.wordSize,
		makeThisFieldResolver(context),
		context.narrowingRegions,
		makeThisMethodResolver(context),
		context.objectTypes,
	);
	return materializeFlashString(
		rendered,
		elementType,
		sourceType,
		context.toCType,
	);
};

// Builds the expression for an array literal against a known array type: the
// enclosing container is a `core_array::Array<E>`, so it is constructed
// element-wise (`core_array::Array<E>(e1, e2, ...)`) via the variadic ctor; an
// empty array falls back to the default ctor. Nested array literals recurse
// with their own inner element type so FlashString leaves materialize at any
// depth.
const renderArrayLiteralValue = (node, arrayType, context, lines) => {
	const elementType = parseArrayType(arrayType)?.elementType;
	const elements = (node.elements ?? []).map((element) =>
		renderArrayElementValue(element, elementType, context, lines),
	);
	const fullType = context.toCType(arrayType);
	if (elements.length === 0) {
		return `${fullType}()`;
	}
	return `${fullType}(${elements.join(", ")})`;
};

export const renderArrayFieldValue = (node, fieldType, context, lines) => {
	return renderArrayLiteralValue(node, fieldType, context, lines);
};

// Renders a single object-literal property value. When the declared field type
// is an ARRAY, an array literal is built element-wise; when it is a named
// object handle, a nested object literal is boxed as its own shared handle.
const renderFieldInit = (propertyNode, fieldType, context, lines) => {
	if (parseArrayType(fieldType)) {
		if (propertyNode?.type === AST_NODE.arrayLiteral) {
			return renderArrayFieldValue(propertyNode, fieldType, context, lines);
		}
		return renderExpression(propertyNode, context, lines);
	}
	const isNestedObjectLiteral =
		propertyNode?.type === AST_NODE.objectLiteral &&
		fieldType &&
		context.isObjectHandle?.(fieldType) &&
		getObjectStorageFields(context, fieldType);
	if (isNestedObjectLiteral) {
		return renderTypedObjectValue(propertyNode, fieldType, context, lines);
	}
	return renderExpression(propertyNode, context, lines);
};

// Type of the value stored into a field, used to decide whether it already has
// the nullable storage (`nullable<T>`) or needs wrapping.
const resolvePropertyValueType = (propertyNode, context) => {
	return expressionDataType(
		propertyNode,
		context.resolveNameType,
		context.ast,
		context.floatContext ?? null,
		context.resolveCallType,
		context.wordSize,
		makeThisFieldResolver(context),
		context.narrowingRegions,
		makeThisMethodResolver(context),
		context.objectTypes,
	);
};

// The C++ payload type a field stores once a nullable field is stripped of its
// null member. Rendering against it lets an array literal build the payload's
// element-wise constructor and a nested object literal box its shared handle.
const resolveFieldPayloadType = (fieldType) => {
	return isNullableType(fieldType) ? getNonNullableType(fieldType) : fieldType;
};

// A non-null value stored into a field must be coerced to the field's payload
// type: `i16 -> f32` needs an explicit `(f32)` cast because C++11 list
// initialization rejects the implicit narrowing. A literal is normally left
// untouched (the checker already validated it fits), except when the literal
// cannot be represented exactly as the target float: C++11 list initialization
// treats that conversion as narrowing, so a bare
// `nullable<f32>{ false, 16777217 }` or `nullable<f64>{ false, 9007199254740993 }`
// does not compile and needs `(f32)(…)` / `(f64)(…)`. Exactness is read from the
// raw lexeme (`BigInt` for integers) so values past `Number.MAX_SAFE_INTEGER`
// are not collapsed by the JS `number`.
// A nullable source already owns a `nullable<T>` value that must not be
// re-wrapped.
const needsExactFloatCast = (raw, targetType) => {
	if (targetType !== DATA_TYPE.f32 && targetType !== DATA_TYPE.f64) {
		return false;
	}
	return !isNumericLiteralExactlyRepresentableInFloat(raw, targetType);
};

// On the software `f64` strategy the portable type is a class, so no bare
// literal (integer, decimal or exponent) can initialize it. Every finite
// lexeme is rendered through the same `f64::fromBits` helper a folded constant
// uses, storing the double the lexeme rounds to; on natively-supported doubles
// the helper returns null so the plain text and the cast-free regressions stay
// intact. The signed raw lexeme is used so `-5`/`-16777216` behave like their
// positive counterparts.
const renderExactSoftwareFloat64Literal = (raw, payloadType, context) => {
	if (payloadType !== DATA_TYPE.f64 || !context.float64Software) {
		return null;
	}
	const value = Number(raw);
	if (!Number.isFinite(value)) {
		return null;
	}
	return formatFloat64Literal(value, true);
};

// An integer lexeme that does not fit a C++11 integer literal (e.g. 2^64) cannot
// be emitted verbatim: it would overflow `unsigned long long` and fail on AVR.
// Since it is still representable in the destination float, emit a C++ floating
// literal (`… .0`) and cast it; the software `f64` strategy renders the rounded
// value through `fromBits` so AVR's 32-bit `double` does not truncate it.
const renderCxxFloatLiteral = (raw, payloadType, context) => {
	if (payloadType === DATA_TYPE.f64 && context.float64Software) {
		return formatFloat64Literal(Number(raw), true);
	}
	return `(${context.toCType(payloadType)})(${raw}.0)`;
};

const coerceFieldPayload = (
	rendered,
	fieldType,
	sourceType,
	sourceNode,
	context,
) => {
	if (!fieldType || isNullableType(sourceType)) {
		return rendered;
	}
	const payloadType = resolveFieldPayloadType(fieldType);
	const literalRaw = resolveNumericLiteralRaw(sourceNode);
	if (literalRaw !== null) {
		const isFloatPayload =
			payloadType === DATA_TYPE.f32 || payloadType === DATA_TYPE.f64;
		if (!isFloatPayload) {
			return rendered;
		}
		if (!isNumericLiteralInCxxFloatRange(literalRaw, payloadType)) {
			// Out of the C++ floating-literal (or destination) range: the
			// checker reports it as an error and there is no valid C++ spelling.
			return rendered;
		}
		if (isIntegerLiteralRaw(literalRaw) && !fitsCxxIntegerLiteral(literalRaw)) {
			return renderCxxFloatLiteral(literalRaw, payloadType, context);
		}
		if (!needsExactFloatCast(literalRaw, payloadType)) {
			return (
				renderExactSoftwareFloat64Literal(literalRaw, payloadType, context) ??
				rendered
			);
		}
	} else if (!sourceType) {
		return rendered;
	}
	const coerced = storageCast(
		rendered,
		payloadType,
		sourceType,
		context.wordCType,
		context.toCType,
	);
	if (coerced !== rendered) {
		return coerced;
	}
	// A decimal/exponent lexeme is a C++ `double` literal. When it is inferred to
	// the destination float itself (`3.4e38`, `1e23` infer as `f32`) the storage
	// cast above is a no-op, yet the lexeme is still a `double` that does not fit
	// the target exactly: emit the explicit cast so C++11 list initialization
	// does not reject the narrowing and the precision loss stays visible.
	if (literalRaw !== null && needsExactFloatCast(literalRaw, payloadType)) {
		return `(${context.toCType(payloadType)})(${rendered})`;
	}
	return coerced;
};

export const renderTypedObjectLiteral = (node, typeName, context, lines) => {
	const fields = getObjectStorageMembers(context, typeName);
	const providedValues = {};
	const wrappedNullableFields = new Set();
	const prewrappedOptionalFields = new Set();
	for (const property of node.properties ?? []) {
		if (property.value?.type === AST_NODE.functionExpression) {
			// An inline function of an ANONYMOUS shape is hoisted to a named
			// file-scope function and the slot stores its pointer: a lambda inside
			// the aggregate ICEs avr-gcc 7.3 (`-flto -Os`) when it returns a
			// non-trivial type. A named type / callback record keeps the captureless
			// lambda, which converts to its function-pointer slot.
			if (
				fields[property.key] &&
				isObjectShapeType(typeName) &&
				context.renderHoistedFunctionExpression
			) {
				providedValues[property.key] = context.renderHoistedFunctionExpression(
					property.value,
					context,
					fields[property.key],
				);
			} else if (fields[property.key] && context.renderFunctionExpression) {
				providedValues[property.key] = context.renderFunctionExpression(
					property.value,
					context,
					fields[property.key],
				);
			}
			continue;
		}
		const fieldDefinition = fields[property.key];
		const fieldType = fieldDefinition?.type;
		if (isNullLiteralNode(property.value)) {
			if (fieldDefinition?.optional) {
				// An optional field is filled by the values loop below as a
				// non-allocating null handle.
				continue;
			}
			if (isNullableType(fieldType)) {
				// A nullable field lowers to `nullable<T>`; the values loop fills
				// its null default (`nullable<T>{ true, <zero> }`) below.
				continue;
			}
			// A generated task default uses a `null` field to say "no allocation
			// yet": emit the shared handle's non-allocating `null()` factory.
			if (context.isObjectHandle?.(fieldType)) {
				providedValues[property.key] = `${context.toCType(fieldType)}::null()`;
			}
			continue;
		}
		const sourceType = resolvePropertyValueType(property.value, context);
		const rendered = renderFieldInit(
			property.value,
			resolveFieldPayloadType(fieldType),
			context,
			lines,
		);
		providedValues[property.key] = coerceFieldPayload(
			rendered,
			fieldType,
			sourceType,
			property.value,
			context,
		);
		if (isNullableType(fieldType)) {
			if (fieldDefinition?.optional) {
				// An optional nullable field stored as a single `nullable<T>`: a
				// nullable source already carries that storage, so it must be used
				// as-is instead of being wrapped again.
				if (isNullableType(sourceType)) {
					prewrappedOptionalFields.add(property.key);
				}
			} else if (!isNullableType(sourceType)) {
				wrappedNullableFields.add(property.key);
			}
		}
	}

	const values = [];
	for (const [fieldName, definition] of Object.entries(fields)) {
		if (definition?.optional) {
			// An optional field stores a single `nullable<payload>` slot. When it is
			// also declared nullable (`value?: T | null`) the two markers describe
			// the same "absent or null" state, so they collapse into one wrapper
			// instead of nesting `nullable<nullable<T>>`.
			const hasValue = providedValues[fieldName] !== undefined;
			const entry = resolveOptionalEntry(definition.type, context);
			if (hasValue && prewrappedOptionalFields.has(fieldName)) {
				values.push(providedValues[fieldName]);
				continue;
			}
			const value = hasValue
				? providedValues[fieldName]
				: renderOptionalZero(entry, context.float64Software);
			values.push(
				`${optionalName(entry.ctype)}{ ${hasValue ? "false" : "true"}, ${value} }`,
			);
		} else if (isNullableType(definition?.type)) {
			// A nullable field starts as null (`nullable<T>{ true, <zero> }`).
			// A provided nullable value is kept as-is because it is already a
			// `nullable<T>` (wrapping it would nest the wrapper). A non-null value
			// (scalar, array, handle) is wrapped as `nullable<T>{ false, value }`.
			const entry = resolveOptionalEntry(definition.type, context);
			const providedValue = providedValues[fieldName];
			if (providedValue === undefined) {
				values.push(renderOptionalNull(entry, context.float64Software));
			} else if (wrappedNullableFields.has(fieldName)) {
				values.push(renderOptionalWrap(entry, providedValue));
			} else {
				values.push(providedValue);
			}
		} else {
			values.push(providedValues[fieldName] ?? "0");
		}
	}

	return `{ ${values.join(", ")} }`;
};
