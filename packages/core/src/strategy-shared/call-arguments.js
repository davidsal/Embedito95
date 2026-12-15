import {
	getNonNullableType,
	isFlashStringType,
	isNullableType,
	isNumericType,
	isStringType,
	parseArrayType,
	rangeFitsWithin,
	resolveOverloadSignature,
	TYPE_RANGES,
} from "../checker/index.js";
import { INTEGER_TYPES } from "../checker/types.js";
import { AST_NODE, DATA_TYPE, FLOAT_TYPES } from "../constants.js";
import { isFloatType } from "./c-types.js";
import { isFloatToIntegerCast, materializeFlashString } from "./cast.js";
import { renderExpression } from "./expression.js";
import {
	renderObjectHandleLiteral,
	renderObjectLiteralForType,
} from "./object-literal-render.js";
import { renderOptionalWrap, resolveOptionalEntry } from "./optional-value.js";
import {
	expressionDataType,
	makeThisFieldResolver,
	makeThisMethodResolver,
} from "./type-resolve.js";

const resolveArgumentType = (argument, context) => {
	return expressionDataType(
		argument,
		context.resolveNameType,
		context.ast,
		context.floatContext,
		context.resolveCallType,
		context.wordSize,
		makeThisFieldResolver(context),
		context.narrowingRegions,
		makeThisMethodResolver(context),
		context.objectTypes,
	);
};

export const resolveSignatureParamTypes = (signature) => {
	return signature ? signature.params.map((param) => param.type) : null;
};

export const resolveSignatureParamDefaults = (signature) => {
	if (!signature) {
		return null;
	}
	return signature.params.map((param) => param.defaultValue ?? null);
};

// Resolves the overload the checker selected for this call site. Only library
// definitions carry `signatures`; local functions fall back to their single
// declared parameter list.
export const resolveCallSignature = (node, calleeName, context) => {
	const localBinding = context.resolveVisibleReferenceBinding?.(
		calleeName,
		node.callee?.loc,
	);
	// A value binding (parameter, alias or data variable) shadows an import; a
	// local function declaration keeps its own (non-library) resolution.
	if (localBinding && !localBinding.functionExpression) {
		return null;
	}
	const definition = context.libFunctionDefinitions?.[calleeName];
	if (!definition) {
		return null;
	}
	const argumentTypes = (node.arguments ?? []).map((argument) => {
		return resolveArgumentType(argument, context);
	});
	return resolveOverloadSignature(definition, argumentTypes, context.wordSize);
};

// An argument initializes the parameter, so float literals must use the
// parameter type as their float context.
const resolveArgumentFloatContext = (paramType) => {
	const nonNullType = getNonNullableType(paramType);
	return isFloatType(nonNullType) ? nonNullType : null;
};

const FLOAT_LITERAL_TEXT_PATTERN = /[.eE]/;

// A literal whose source text carries a decimal point or an exponent is already
// a floating-point literal in C++, so it never creates the float/double
// ambiguity that an integer-looking `2` does. The numeric value alone is not
// enough: `0.0` and `100.0` are integers by value but float by text.
const isIntegerLiteral = (argument) => {
	if (
		argument?.type !== AST_NODE.literal ||
		typeof argument.value !== "number" ||
		!Number.isInteger(argument.value)
	) {
		return false;
	}
	return (
		typeof argument.raw !== "string" ||
		!FLOAT_LITERAL_TEXT_PATTERN.test(argument.raw)
	);
};

// A literal with a decimal point or exponent is rendered in the parameter's
// float context, so in an `f64` signature it is already an `f64` value and
// needs no widening cast (casting it would only duplicate the conversion).
const isFloatLiteral = (argument) => {
	if (
		argument?.type !== AST_NODE.literal ||
		typeof argument.value !== "number"
	) {
		return false;
	}
	return (
		typeof argument.raw === "string" &&
		FLOAT_LITERAL_TEXT_PATTERN.test(argument.raw)
	);
};

const integerLiteralFitsParameter = (argument, paramType) => {
	const range = TYPE_RANGES[paramType];
	return Boolean(
		range && argument.value >= range.min && argument.value <= range.max,
	);
};

// An integer narrowing converts implicitly in C++ and stays visible in the
// generated call without an explicit cast; the e95 parameter type may be
// narrower than the native implementation the platform ships, so casting to it
// would truncate before the ABI. Widening and sign-changing conversions keep
// their visible cast.
const isUnsignedInteger = (type) => {
	const range = TYPE_RANGES[type];
	return Boolean(range) && range.min >= 0;
};

const isIntegerNarrowing = (argumentType, paramType) => {
	if (!INTEGER_TYPES.has(argumentType) || !INTEGER_TYPES.has(paramType)) {
		return false;
	}
	const argumentRange = TYPE_RANGES[argumentType];
	const parameterRange = TYPE_RANGES[paramType];
	if (!argumentRange || !parameterRange) {
		return false;
	}
	if (isUnsignedInteger(argumentType) !== isUnsignedInteger(paramType)) {
		return false;
	}
	return (
		parameterRange.max - parameterRange.min <
		argumentRange.max - argumentRange.min
	);
};

// Decides whether the emitted argument needs an explicit cast. Same type needs
// none; for a non-overloaded callee an integer literal that already fits an
// integer parameter gets none, but an integer literal into a float parameter
// always does, because C++ would otherwise see an ambiguous `float`/`double`
// conversion. An overloaded callee casts every integer argument that is not
// already the selected parameter type (the i32/u32 ambiguity). Narrowing and
// int<->float conversions keep the conversion visible in the generated C++.
const needsArgumentCast = (
	argument,
	argumentType,
	paramType,
	overloadedCallee,
) => {
	if (!argumentType || !paramType || argumentType === paramType) {
		return false;
	}
	if (!isNumericType(argumentType) || !isNumericType(paramType)) {
		return false;
	}
	// An overloaded callee can expose an i32 and a u32 parameter under the same
	// name. A bare integer (a literal or a narrower value) converts equally well
	// to both, so C++ reports the call as ambiguous. Spelling out the parameter
	// type of the selected signature on every integer argument that is not
	// already that exact type keeps the C++ call unambiguous. Non-overloaded
	// callees keep their plain arguments.
	if (
		overloadedCallee &&
		INTEGER_TYPES.has(argumentType) &&
		INTEGER_TYPES.has(paramType)
	) {
		return true;
	}
	if (isIntegerLiteral(argument)) {
		if (FLOAT_TYPES.has(paramType)) {
			return true;
		}
		return !integerLiteralFitsParameter(argument, paramType);
	}
	if (FLOAT_TYPES.has(paramType) && FLOAT_TYPES.has(argumentType)) {
		// A mixed float call selects one uniform width, so an `f32` value in an
		// `f64` signature is widened with a visible cast: without it, overloads
		// declared for `f32` and `f64` make the bare C++ call ambiguous. Float
		// literals are already rendered in the parameter's context, so they need
		// no extra cast. The reverse direction keeps its narrowing cast.
		if (paramType === DATA_TYPE.f64 && isFloatLiteral(argument)) {
			return false;
		}
		return true;
	}
	if (FLOAT_TYPES.has(paramType) !== FLOAT_TYPES.has(argumentType)) {
		return true;
	}
	if (isIntegerNarrowing(argumentType, paramType)) {
		return false;
	}
	return !rangeFitsWithin(TYPE_RANGES[argumentType], TYPE_RANGES[paramType]);
};

const materializeFlashStringArgument = (
	rendered,
	argumentType,
	paramType,
	context,
) => {
	if (
		!isFlashStringType(getNonNullableType(argumentType)) ||
		!isStringType(getNonNullableType(paramType))
	) {
		return null;
	}
	const materialized = `${context.toCType(DATA_TYPE.string)}(${rendered})`;
	if (isNullableType(paramType)) {
		return renderOptionalWrap(
			resolveOptionalEntry(paramType, context),
			materialized,
			context.float64Software,
		);
	}
	return materialized;
};

const castArgument = (
	rendered,
	argument,
	paramType,
	castArguments,
	overloadedCallee,
	context,
) => {
	const argumentType = resolveArgumentType(argument, context);
	const materialized = materializeFlashStringArgument(
		rendered,
		argumentType,
		paramType,
		context,
	);
	if (materialized !== null) {
		return materialized;
	}
	// A float flowing into an integer parameter is a truncation the generated
	// C++ makes visible on every call, library or local, independently of the
	// signature-driven casts.
	if (isFloatToIntegerCast(argumentType, paramType)) {
		return `(${context.toCType(getNonNullableType(paramType))})(${rendered})`;
	}
	if (!castArguments) {
		return rendered;
	}
	if (!needsArgumentCast(argument, argumentType, paramType, overloadedCallee)) {
		return rendered;
	}
	return `(${context.toCType(paramType)})(${rendered})`;
};

// Boxes a typed object literal as the shared handle value `Object<T>(T{…})`.
// A nullable parameter wraps the engaged payload as
// `nullable<Object<T>>{ false, Object<T>(T{…}) }` instead of constructing the
// whole nullable type with a null storage ctype.
const wrapObjectHandleArgument = (rendered, paramType, context) => {
	const nonNullType = getNonNullableType(paramType);
	const boxed = `${context.toCType(nonNullType)}(${context.objectStorageCType(nonNullType)}${rendered})`;
	if (!isNullableType(paramType)) {
		return boxed;
	}
	return renderOptionalWrap(
		resolveOptionalEntry(paramType, context),
		boxed,
		context.float64Software,
	);
};

// An array literal argument is contextually typed by the parameter's array
// type. Render it recursively so nested arrays keep their element type and
// FlashString leaves materialize into Strings at any depth.
const renderArrayLiteralArgument = (node, arrayType, context, lines) => {
	const elementType = parseArrayType(arrayType)?.elementType ?? null;
	const elements = (node.elements ?? []).map((element) => {
		if (
			element?.type === AST_NODE.arrayLiteral &&
			elementType &&
			parseArrayType(elementType)
		) {
			return renderArrayLiteralArgument(element, elementType, context, lines);
		}
		const rendered =
			renderObjectHandleLiteral(element, elementType, context, lines) ??
			renderExpression(element, context, lines);
		return materializeFlashString(
			rendered,
			elementType,
			resolveArgumentType(element, context),
			context.toCType,
		);
	});
	return `{ ${elements.join(", ")} }`;
};

const renderArgument = (
	argument,
	index,
	paramTypes,
	castArguments,
	overloadedCallee,
	context,
	lines,
) => {
	const paramType = paramTypes?.[index];
	const shouldWrap =
		argument?.type === AST_NODE.objectLiteral &&
		paramType &&
		context.isObjectHandle?.(paramType);
	const savedFloatContext = context.floatContext;
	context.floatContext = resolveArgumentFloatContext(paramType);
	const rendered =
		(argument?.type === AST_NODE.arrayLiteral && parseArrayType(paramType)
			? renderArrayLiteralArgument(argument, paramType, context, lines)
			: null) ??
		renderObjectLiteralForType(argument, paramType, context, lines) ??
		renderExpression(argument, context, lines);
	context.floatContext = savedFloatContext;
	if (!rendered) {
		return rendered;
	}
	if (shouldWrap) {
		return wrapObjectHandleArgument(rendered, paramType, context);
	}
	return castArgument(
		rendered,
		argument,
		paramType,
		castArguments,
		overloadedCallee,
		context,
	);
};

// Renders the call arguments, filling omitted trailing parameters that have a
// default value.
export const renderCallArguments = (
	node,
	paramTypes,
	paramDefaults,
	castArguments,
	context,
	lines,
	overloadedCallee = false,
) => {
	const args = node.arguments.map((argument, index) => {
		return renderArgument(
			argument,
			index,
			paramTypes,
			castArguments,
			overloadedCallee,
			context,
			lines,
		);
	});
	if (paramDefaults) {
		for (
			let index = node.arguments.length;
			index < paramDefaults.length;
			index++
		) {
			const defaultValue = paramDefaults[index];
			args.push(
				defaultValue ? renderExpression(defaultValue, context, lines) : "0",
			);
		}
	}
	return args.join(", ");
};

export const renderMethodArguments = (
	node,
	context,
	lines,
	paramTypes = null,
) => {
	return node.arguments
		.map((argument, index) => {
			return renderArgument(
				argument,
				index,
				paramTypes,
				false,
				false,
				context,
				lines,
			);
		})
		.join(", ");
};
