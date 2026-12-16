import {
	getNonNullableType,
	isFlashStringType,
	isNumericType,
	isStringType,
	rangeFitsWithin,
	TYPE_RANGES,
} from "../checker/index.js";
import { INTEGER_TYPES } from "../checker/types.js";
import { DATA_TYPE } from "../constants.js";
import { dataTypeToCType, isFloatType } from "./c-types.js";

export const isFloatToIntegerCast = (valueType, targetType) => {
	return (
		Boolean(valueType) &&
		Boolean(targetType) &&
		isFloatType(getNonNullableType(valueType)) &&
		INTEGER_TYPES.has(getNonNullableType(targetType))
	);
};

const fitsInTargetRange = (rhsType, targetType) => {
	return rangeFitsWithin(TYPE_RANGES[rhsType], TYPE_RANGES[targetType]);
};

const needsNumericCast = (valueType, targetType) => {
	if (!targetType || !valueType) {
		return false;
	}
	const targetIsFloat = isFloatType(targetType);
	const valueIsFloat = isFloatType(valueType);

	if (targetIsFloat !== valueIsFloat) {
		return true;
	}
	if (targetIsFloat) {
		// Widen `f32 -> f64` implicitly; narrow `f64 -> f32` with an explicit
		// cast so the precision loss is visible in the generated C++.
		return valueType === DATA_TYPE.f64 && targetType === DATA_TYPE.f32;
	}
	return (
		isNumericType(targetType) &&
		isNumericType(valueType) &&
		!fitsInTargetRange(valueType, targetType)
	);
};

// A FlashString is not a String in C++: passing it where a `string` is
// expected needs one explicit `core_string::String(...)` materialization to
// avoid relying on a converting constructor (or an invalid chained
// conversion in C++11 assignments/returns/arguments).
export const needsFlashStringMaterialization = (targetType, sourceType) => {
	if (!targetType || !sourceType) {
		return false;
	}
	return (
		isFlashStringType(getNonNullableType(sourceType)) &&
		isStringType(getNonNullableType(targetType))
	);
};

export const materializeFlashString = (
	rendered,
	targetType,
	sourceType,
	toCType = null,
) => {
	if (!rendered || !needsFlashStringMaterialization(targetType, sourceType)) {
		return rendered;
	}
	const ctype = toCType
		? toCType(DATA_TYPE.string)
		: dataTypeToCType(DATA_TYPE.string, "");
	return `${ctype}(${rendered})`;
};

export const storageCast = (
	rendered,
	targetType,
	rhsType,
	wordCType,
	toCType,
) => {
	if (!targetType || !rendered) {
		return rendered;
	}
	const materialized = materializeFlashString(
		rendered,
		targetType,
		rhsType,
		toCType,
	);
	if (materialized !== rendered) {
		return materialized;
	}
	if (needsNumericCast(rhsType, targetType)) {
		return `(${toCType ? toCType(targetType) : dataTypeToCType(targetType, wordCType)})(${rendered})`;
	}
	return rendered;
};

export const castOperand = (rendered, operandType, commonType) => {
	if (!operandType || !commonType || operandType === commonType) {
		return rendered;
	}
	return `(${dataTypeToCType(commonType, "")})(${rendered})`;
};
