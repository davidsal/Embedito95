import { containsType, isValueAssignable } from "./operators.js";
import { splitUnionTypes } from "./types.js";

// A return value is assignable when every member of its (possibly union) type
// fits some member of the declared union. Splitting the actual type matters for
// nullable returns: `_X | null` into `_X | null` must be accepted, while
// `u8 | null` into `u8` must still be rejected.
//
// This is intentionally NOT routed through `isTypeAssignableTo`: returns are
// inferred as whole unions (the function may return `i8 | i16`) and checked
// member-by-member against the declared union, and literal returns are checked
// by value (`containsType`/`isValueAssignable`). The type-only predicate takes
// a single source type and cannot reproduce that union/literal split, so it is
// kept here as the dedicated return pass. (See MT29.)
const isValueAssignableToType = (annotation, type, value) => {
	const declaredMembers = splitUnionTypes(annotation);
	const isLiteral =
		value !== null && (typeof value === "number" || typeof value === "boolean");

	if (isLiteral) {
		return declaredMembers.some((member) => {
			return isValueAssignable(value, member);
		});
	}

	const actualMembers = type ? splitUnionTypes(type) : [];
	const candidates = actualMembers.length > 0 ? actualMembers : [type];
	return candidates.every((actualMember) => {
		return declaredMembers.some((declaredMember) => {
			return containsType(declaredMember, actualMember);
		});
	});
};

export const findInvalidReturns = (annotation, inferred) => {
	const invalid = [];

	for (const entry of inferred.returns) {
		const { type, value } = entry;
		const assignable = isValueAssignableToType(annotation, type, value);
		if (!assignable) {
			invalid.push(entry);
		}
	}

	return invalid;
};
