import { DATA_TYPE } from "../constants.js";

const PARAMETER_SEPARATOR = ", ";

export const NOT_A_FUNCTION_DETAIL = "value is not a function";

const describeParameter = (parameter) => {
	const type = parameter.type ?? null;
	if (!parameter.name) {
		return type ?? "";
	}
	if (!type) {
		return parameter.name;
	}
	return `${parameter.name}: ${type}`;
};

export const describeSignature = (signature) => {
	if (!signature) {
		return DATA_TYPE.void;
	}
	const parameters = (signature.params ?? [])
		.map(describeParameter)
		.join(PARAMETER_SEPARATOR);
	const returnType = signature.returnType ?? DATA_TYPE.void;
	return `(${parameters}) => ${returnType}`;
};

// A function field lowers to a C function pointer, so the assigned function
// must match the slot exactly: same parameter count, same parameter types and
// same return type. `void` is a real return type, not a wildcard. An untyped
// parameter on one side is not a wildcard either: if one side declares a type
// and the other does not, the signatures are incompatible.
export const compareSignatures = (expected, actual) => {
	const expectedParams = expected?.params ?? [];
	const actualParams = actual?.params ?? [];
	if (expectedParams.length !== actualParams.length) {
		return `parameter count (expected ${expectedParams.length}, found ${actualParams.length})`;
	}
	for (const [index, expectedParam] of expectedParams.entries()) {
		const actualParam = actualParams[index];
		const expectedType = expectedParam.type ?? null;
		const actualType = actualParam.type ?? null;
		if (expectedType !== actualType) {
			return `parameter '${expectedParam.name ?? actualParam.name ?? ""}' type (expected '${expectedType ?? "untyped"}', found '${actualType ?? "untyped"}')`;
		}
	}
	const expectedReturnType = expected?.returnType ?? DATA_TYPE.void;
	const actualReturnType = actual?.returnType ?? DATA_TYPE.void;
	if (expectedReturnType !== actualReturnType) {
		return `return type (expected '${expectedReturnType}', found '${actualReturnType}')`;
	}
	return null;
};
