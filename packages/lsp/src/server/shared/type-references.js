import { isInLocation } from "./location.js";

const TYPE_REFERENCE_SUFFIX_PATTERN = /[<[]/;

const getBaseTypeName = (name) => {
	if (typeof name !== "string" || name.length === 0) {
		return "";
	}
	const suffixIndex = name.search(TYPE_REFERENCE_SUFFIX_PATTERN);
	return suffixIndex === -1 ? name : name.slice(0, suffixIndex);
};

const matchTypeReferenceNode = (node, line, column) => {
	if (!node?.loc?.start) {
		return null;
	}
	const baseName = getBaseTypeName(node.name);
	if (baseName.length === 0) {
		return null;
	}
	const location = {
		start: node.loc.start,
		end: {
			line: node.loc.start.line,
			column: node.loc.start.column + baseName.length,
		},
	};
	if (!isInLocation(line, column, location)) {
		return null;
	}
	return { name: baseName, loc: location };
};

const findTypeReferenceInTypeArguments = (typeArguments, line, column) => {
	for (const typeArgument of typeArguments ?? []) {
		const typeArgumentMatch = matchTypeReferenceNode(
			typeArgument,
			line,
			column,
		);
		if (typeArgumentMatch) {
			return typeArgumentMatch;
		}
		const nestedMatch = findTypeReferenceInTypeArguments(
			typeArgument.typeArguments,
			line,
			column,
		);
		if (nestedMatch) {
			return nestedMatch;
		}
	}
	return null;
};

const findTypeReferenceInMembers = (members, line, column) => {
	for (const member of members ?? []) {
		const memberMatch = matchTypeReferenceNode(member, line, column);
		if (memberMatch) {
			return memberMatch;
		}
		const argumentMatch = findTypeReferenceInTypeArguments(
			member.typeArguments,
			line,
			column,
		);
		if (argumentMatch) {
			return argumentMatch;
		}
	}
	return null;
};

const findTypeReferenceInAnnotation = (annotation, line, column) => {
	if (!annotation || typeof annotation !== "object") {
		return null;
	}
	const memberMatch = findTypeReferenceInMembers(
		annotation.members,
		line,
		column,
	);
	if (memberMatch) {
		return memberMatch;
	}
	const functionType = annotation.functionType;
	if (!functionType) {
		return null;
	}
	for (const parameter of functionType.params ?? []) {
		const parameterMatch = findTypeReferenceInAnnotation(
			parameter.typeAnnotation,
			line,
			column,
		);
		if (parameterMatch) {
			return parameterMatch;
		}
	}
	return findTypeReferenceInAnnotation(
		functionType.returnTypeAnnotation,
		line,
		column,
	);
};

const matchReturnTypeNode = (returnType, line, column) => {
	if (!returnType || typeof returnType !== "object") {
		return null;
	}
	const directMatch = matchTypeReferenceNode(returnType, line, column);
	if (directMatch) {
		return directMatch;
	}
	return findTypeReferenceInTypeArguments(
		returnType.typeArguments,
		line,
		column,
	);
};

export const findTypeReferenceAt = (node, line, column) => {
	if (!node || typeof node !== "object") {
		return null;
	}
	const annotationMatch = findTypeReferenceInAnnotation(
		node.typeAnnotation,
		line,
		column,
	);
	if (annotationMatch) {
		return annotationMatch;
	}
	const returnAnnotationMatch = findTypeReferenceInAnnotation(
		node.returnTypeAnnotation,
		line,
		column,
	);
	if (returnAnnotationMatch) {
		return returnAnnotationMatch;
	}
	const returnTypeMatch = matchReturnTypeNode(node.returnType, line, column);
	if (returnTypeMatch) {
		return returnTypeMatch;
	}
	for (const [key, value] of Object.entries(node)) {
		if (
			key === "loc" ||
			key === "typeAnnotation" ||
			key === "returnTypeAnnotation"
		) {
			continue;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				const found = findTypeReferenceAt(item, line, column);
				if (found) {
					return found;
				}
			}
		} else if (value && typeof value === "object") {
			const found = findTypeReferenceAt(value, line, column);
			if (found) {
				return found;
			}
		}
	}
	return null;
};
