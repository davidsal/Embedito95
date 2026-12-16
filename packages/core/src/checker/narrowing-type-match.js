import {
	DATA_TYPE,
	FLOAT_TYPES,
	QUOTE_DOUBLE,
	QUOTE_SINGLE,
} from "../constants.js";
import {
	CHARACTER_TYPES,
	getNonNullableType,
	INTEGER_TYPES,
	isStringType,
	rangeFitsWithin,
	TYPE_RANGES,
} from "./types.js";

export const literalMatchesType = (node, type) => {
	if (CHARACTER_TYPES.has(type)) {
		if (typeof node.value !== "string") {
			return false;
		}
		if (node.quote === QUOTE_SINGLE) {
			return type === DATA_TYPE.char;
		}
		if (node.quote === QUOTE_DOUBLE) {
			return isStringType(type);
		}
		return isStringType(type) || node.value.length === 1;
	}
	if (FLOAT_TYPES.has(type)) {
		return typeof node.value === "number";
	}
	const range = TYPE_RANGES[type];
	if (!range) {
		return true;
	}
	if (typeof node.value !== "number" || !Number.isInteger(node.value)) {
		return false;
	}
	return node.value >= range.min && node.value <= range.max;
};

export const identifierMatchesType = (argumentType, type) => {
	const nonNullableType = getNonNullableType(argumentType);
	if (CHARACTER_TYPES.has(type)) {
		if (isStringType(type)) {
			return isStringType(nonNullableType);
		}
		return nonNullableType === type;
	}
	if (FLOAT_TYPES.has(type)) {
		return (
			INTEGER_TYPES.has(nonNullableType) || FLOAT_TYPES.has(nonNullableType)
		);
	}
	if (!TYPE_RANGES[type]) {
		return true;
	}
	if (!INTEGER_TYPES.has(nonNullableType)) {
		return false;
	}
	const argumentRange = TYPE_RANGES[nonNullableType];
	const paramRange = TYPE_RANGES[type];
	return rangeFitsWithin(argumentRange, paramRange);
};
