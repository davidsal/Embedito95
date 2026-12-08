import { AST_NODE, DATA_TYPE } from "../constants.js";
import { resolveFloatTypeForIntegerType } from "./overloads.js";
import { INTEGER_TYPES, rangeFitsWithin, TYPE_RANGES } from "./types.js";

// An integer is exactly representable in a binary float when it fits the
// mantissa (24 bits for f32, 53 for f64) or its low-order bits are zero enough
// to be dropped without loss. Reading the raw lexeme with `BigInt` is what lets
// `9007199254740993` and `9007199254740992` be told apart: both collapse to the
// same JS `number`, but only the second survives the f64 round-trip.
const FLOAT32_MANTISSA_BITS = 24n;
const FLOAT64_MANTISSA_BITS = 53n;
const INTEGER_LITERAL_PATTERN = /^-?\d+$/;
const DECIMAL_LITERAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

// A decimal integer literal without a suffix is typed as `int`, `long` or
// `long long` (signed only), so its magnitude must fit `LLONG_MAX` to be a
// portable C++11 token. Larger lexemes (2^64, 2^100, ...) are still
// representable in the destination float but must be emitted as C++
// floating-point literals instead of integer tokens.
const CXX_SIGNED_INTEGER_LITERAL_MAX = 9223372036854775807n;

export const isIntegerLiteralRaw = (raw) => {
	return typeof raw === "string" && INTEGER_LITERAL_PATTERN.test(raw);
};

const isNumericLiteralNode = (node) => {
	return (
		node?.type === AST_NODE.literal &&
		typeof node.value === "number" &&
		typeof node.raw === "string"
	);
};

const isNumericSignExpression = (node) => {
	return (
		node?.type === AST_NODE.unaryExpression &&
		(node.operator === "-" || node.operator === "+")
	);
};

// The deepest literal node inside an optional chain of parentheses, casts and
// unary signs. The diagnostic anchors on this node so `(1e400)`/`1e400 as f32`
// report over the literal, not over the surrounding wrapper.
export const resolveNumericLiteralNode = (node) => {
	if (isNumericLiteralNode(node)) {
		return node;
	}
	if (
		node?.type === AST_NODE.parenthesizedExpression ||
		node?.type === AST_NODE.asExpression
	) {
		return resolveNumericLiteralNode(node.expression);
	}
	if (isNumericSignExpression(node)) {
		return resolveNumericLiteralNode(node.argument);
	}
	return null;
};

// Raw lexeme of a numeric literal wrapped in any nested parentheses, casts
// (`as`) and unary signs. `-5` parses as a unary expression around `5`, so the
// sign is folded back into the text (double negation cancels) to keep exactness
// and range decisions on the same signed value the user wrote.
export const resolveNumericLiteralRaw = (node) => {
	if (isNumericLiteralNode(node)) {
		return node.raw;
	}
	if (
		node?.type === AST_NODE.parenthesizedExpression ||
		node?.type === AST_NODE.asExpression
	) {
		return resolveNumericLiteralRaw(node.expression);
	}
	if (isNumericSignExpression(node)) {
		const innerRaw = resolveNumericLiteralRaw(node.argument);
		if (innerRaw === null) {
			return null;
		}
		if (node.operator === "+") {
			return innerRaw;
		}
		return innerRaw.startsWith("-") ? innerRaw.slice(1) : `-${innerRaw}`;
	}
	return null;
};

// Whether the integer lexeme can be written as a portable C++11 integer
// literal. Non-integer lexemes (decimals/exponents) are already floating
// literals and are not constrained here.
export const fitsCxxIntegerLiteral = (raw) => {
	if (!isIntegerLiteralRaw(raw)) {
		return true;
	}
	const value = BigInt(raw);
	const magnitude = value < 0n ? -value : value;
	return magnitude <= CXX_SIGNED_INTEGER_LITERAL_MAX;
};

// Whether the literal can be written as a C++ floating-point value for the
// destination float without overflowing it. `Number` overflow to `Infinity` is
// exactly the `double` range boundary C++ rejects at compile time; the `f32`
// check also catches values that fit a `double` but not a 32-bit float.
export const isNumericLiteralInCxxFloatRange = (raw, targetType) => {
	const value = Number(raw);
	if (!Number.isFinite(value)) {
		return false;
	}
	if (targetType === DATA_TYPE.f32) {
		return Number.isFinite(Math.fround(value));
	}
	return true;
};

const resolveMantissaBits = (targetType) => {
	return targetType === DATA_TYPE.f64
		? FLOAT64_MANTISSA_BITS
		: FLOAT32_MANTISSA_BITS;
};

const isIntegerExactlyRepresentableInFloatBits = (
	integerText,
	mantissaBits,
) => {
	const value = BigInt(integerText);
	const magnitude = value < 0n ? -value : value;
	if (magnitude === 0n) {
		return true;
	}
	const width = BigInt(magnitude.toString(2).length);
	if (width <= mantissaBits) {
		return true;
	}
	const discardedBits = width - mantissaBits;
	return magnitude % (1n << discardedBits) === 0n;
};

export const isIntegerLiteralExactlyRepresentableInFloat = (
	raw,
	targetType,
) => {
	return isIntegerExactlyRepresentableInFloatBits(
		raw,
		resolveMantissaBits(targetType),
	);
};

// Canonical form of a decimal spelling (`sign`, significant digits, decimal
// exponent) so equivalent spellings compare equal: `1.50`, `15e-1` and `1.5`
// all become `15e-1`. It decides whether a decimal/exponent lexeme survives the
// `f64` round-trip: if `String(Number(raw))` canonicalises to the same form,
// every digit the user wrote is one the double keeps.
const canonicalizeDecimalSpelling = (text) => {
	const match = DECIMAL_LITERAL_PATTERN.exec(String(text).trim());
	if (!match) {
		return null;
	}
	const sign = match[1] === "-" ? "-" : "";
	const fraction = match[3] ?? "";
	const digits = `${match[2]}${fraction}`.replace(/^0+/, "");
	if (digits.length === 0) {
		return "0";
	}
	const trimmedDigits = digits.replace(/0+$/, "");
	const exponent =
		Number(match[4] ?? "0") -
		fraction.length +
		(digits.length - trimmedDigits.length);
	return `${sign}${trimmedDigits}e${exponent}`;
};

// Value-level exactness of a literal lexeme in the destination float, used for
// precision warnings. Unlike `isNumericLiteralExactlyRepresentableInFloat`
// (which follows C++11 list-initialization narrowing, where every decimal
// lexeme already parses as a `double` and only an `f32` target narrows), this
// asks whether the lexeme's own digits survive the destination float's
// round-trip. That reports `9007199254740993.0` (collapses to 2^53) and a
// fraction longer than the double keeps, while a plain `1.5`/`2.5e38` that the
// destination widens losslessly stays silent.
export const isNumericLiteralValueExactlyRepresentableInFloat = (
	raw,
	targetType,
) => {
	if (typeof raw !== "string") {
		return false;
	}
	if (isIntegerLiteralRaw(raw)) {
		return isIntegerLiteralExactlyRepresentableInFloat(raw, targetType);
	}
	const value = Number(raw);
	if (!Number.isFinite(value)) {
		return false;
	}
	if (targetType === DATA_TYPE.f32) {
		return Math.fround(value) === value;
	}
	if (targetType === DATA_TYPE.f64) {
		return (
			canonicalizeDecimalSpelling(raw) === canonicalizeDecimalSpelling(value)
		);
	}
	return false;
};

// A literal is exactly representable in the target float when C++11 list
// initialization would not treat the conversion as narrowing. Integer lexemes
// are decided from their text (`BigInt`); decimal/exponent lexemes are `double`
// literals, so only an `f32` target can narrow them.
export const isNumericLiteralExactlyRepresentableInFloat = (
	raw,
	targetType,
) => {
	if (typeof raw !== "string") {
		return false;
	}
	if (isIntegerLiteralRaw(raw)) {
		return isIntegerLiteralExactlyRepresentableInFloat(raw, targetType);
	}
	if (targetType !== DATA_TYPE.f32) {
		return true;
	}
	const value = Number(raw);
	return Number.isFinite(value) && Math.fround(value) === value;
};

// A numeric conversion is allowed in every direction; the checker only warns
// when the value can lose precision or range. Nothing here produces an error.
export const canLoseFloatPrecision = (sourceType, targetType) => {
	if (targetType === DATA_TYPE.f32) {
		if (sourceType === DATA_TYPE.f64) {
			return true;
		}
		if (INTEGER_TYPES.has(sourceType)) {
			return resolveFloatTypeForIntegerType(sourceType) !== DATA_TYPE.f32;
		}
	}
	return false;
};

export const canTruncateInteger = (sourceType, targetType) => {
	if (!INTEGER_TYPES.has(sourceType) || !INTEGER_TYPES.has(targetType)) {
		return false;
	}
	return !rangeFitsWithin(TYPE_RANGES[sourceType], TYPE_RANGES[targetType]);
};

export const shouldWarnNumericConversion = (sourceType, targetType) => {
	return (
		canLoseFloatPrecision(sourceType, targetType) ||
		canTruncateInteger(sourceType, targetType)
	);
};
