import { formatExpression } from "embedito95-core";

export const OPTIONAL_TYPE_SUFFIX = " | null";

const getParameterType = (parameter) => {
	if (!parameter) {
		return null;
	}
	if (typeof parameter.type === "string" && parameter.type) {
		return parameter.type;
	}
	return parameter.typeAnnotation?.type ?? null;
};

const formatDefaultValue = (parameter) => {
	if (!parameter.defaultValue) {
		return "";
	}
	return ` = ${formatExpression(parameter.defaultValue)}`;
};

export const formatFunctionParameter = (parameter, explicitType = null) => {
	const type = explicitType ?? getParameterType(parameter);
	const optional = parameter.defaultValue ? "?" : "";
	const typeSuffix = type ? `: ${type}` : "";
	return `${parameter.name}${optional}${typeSuffix}${formatDefaultValue(parameter)}`;
};

export const formatMethodParameterList = (parameters) => {
	return (parameters ?? [])
		.map((parameter) => {
			return formatFunctionParameter(parameter);
		})
		.join(", ");
};

export const formatFunctionSignature = (parameters, returnType) => {
	return `(${formatMethodParameterList(parameters)}) => ${returnType ?? "void"}`;
};

export const formatFieldType = (type, optional) => {
	return `${type ?? "unknown"}${optional ? OPTIONAL_TYPE_SUFFIX : ""}`;
};
