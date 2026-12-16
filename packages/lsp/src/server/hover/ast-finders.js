import { AST_NODE } from "embedito95-core";
import { isInLocation } from "../shared/location.js";

export const findIdentifierAt = (node, line, column) => {
	if (!node || typeof node !== "object") {
		return null;
	}

	if (
		node.type === AST_NODE.identifier &&
		isInLocation(line, column, node.loc)
	) {
		return node;
	}

	if (node.type === AST_NODE.memberExpression) {
		const propertyFound = findIdentifierAt(node.property, line, column);

		if (propertyFound) {
			return { ...propertyFound, memberExpression: node };
		}

		return findIdentifierAt(node.object, line, column);
	}

	if (
		node.type === AST_NODE.importSpecifier &&
		isInLocation(line, column, node.loc)
	) {
		return { type: AST_NODE.identifier, name: node.name, loc: node.loc };
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "loc") {
			continue;
		}

		if (Array.isArray(value)) {
			for (const item of value) {
				const found = findIdentifierAt(item, line, column);

				if (found) {
					return found;
				}
			}
		} else {
			const found = findIdentifierAt(value, line, column);

			if (found) {
				return found;
			}
		}
	}

	return null;
};

const AWAIT_KEYWORD_LENGTH = "await".length;

// The await node spans the whole `await <expression>`, so the keyword check
// keeps the hover anchored to `await` instead of stealing positions from the
// awaited expression (an identifier there has its own hover).
const isInAwaitKeyword = (line, column, node) => {
	const start = node.loc?.start;

	if (!start || start.line !== line) {
		return false;
	}
	return column >= start.column && column < start.column + AWAIT_KEYWORD_LENGTH;
};

export const findAwaitExpressionAt = (node, line, column) => {
	if (!node || typeof node !== "object") {
		return null;
	}

	if (
		node.type === AST_NODE.awaitExpression &&
		isInAwaitKeyword(line, column, node)
	) {
		return node;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "loc") {
			continue;
		}

		if (Array.isArray(value)) {
			for (const item of value) {
				const found = findAwaitExpressionAt(item, line, column);

				if (found) {
					return found;
				}
			}
		} else {
			const found = findAwaitExpressionAt(value, line, column);

			if (found) {
				return found;
			}
		}
	}

	return null;
};

export const findLiteralAt = (node, line, column) => {
	if (!node || typeof node !== "object") {
		return null;
	}

	if (node.type === AST_NODE.literal && isInLocation(line, column, node.loc)) {
		return node;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "loc") {
			continue;
		}

		if (Array.isArray(value)) {
			for (const item of value) {
				const found = findLiteralAt(item, line, column);

				if (found) {
					return found;
				}
			}
		} else {
			const found = findLiteralAt(value, line, column);

			if (found) {
				return found;
			}
		}
	}

	return null;
};

export const findTypeNameAt = (node, line, column) => {
	if (!node || typeof node !== "object") {
		return null;
	}

	const typeAnnotation = node.typeAnnotation;
	if (typeAnnotation && typeof typeAnnotation === "object") {
		for (const member of typeAnnotation.members ?? []) {
			if (member?.loc && isInLocation(line, column, member.loc)) {
				return member.name;
			}
		}
		if (typeAnnotation.loc && isInLocation(line, column, typeAnnotation.loc)) {
			return typeAnnotation.type ?? null;
		}
	}

	const returnType = node.returnType;
	if (
		returnType &&
		typeof returnType === "object" &&
		returnType.loc &&
		isInLocation(line, column, returnType.loc)
	) {
		return returnType.name ?? null;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "loc") {
			continue;
		}

		if (Array.isArray(value)) {
			for (const item of value) {
				const found = findTypeNameAt(item, line, column);
				if (found) {
					return found;
				}
			}
		} else {
			const found = findTypeNameAt(value, line, column);
			if (found) {
				return found;
			}
		}
	}

	return null;
};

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

export const findVariableDeclaration = (node, name) => {
	if (!node || typeof node !== "object") {
		return null;
	}

	if (
		node.type === AST_NODE.variableDeclaration &&
		(node.kind === "const" || node.kind === "let") &&
		node.declarations?.[0]?.id?.name === name
	) {
		return node;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "loc") {
			continue;
		}

		if (Array.isArray(value)) {
			for (const item of value) {
				const found = findVariableDeclaration(item, name);

				if (found) {
					return found;
				}
			}
		} else {
			const found = findVariableDeclaration(value, name);

			if (found) {
				return found;
			}
		}
	}

	return null;
};

const collectFunctionExpressionsAt = (node, line, column, matches) => {
	if (!node || typeof node !== "object") {
		return;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "loc") {
			continue;
		}

		const children = Array.isArray(value) ? value : [value];

		for (const child of children) {
			collectFunctionExpressionsAt(child, line, column, matches);
		}
	}

	if (
		node.type === AST_NODE.functionExpression &&
		isInLocation(line, column, node.loc)
	) {
		matches.push(node);
	}
};

export const collectEnclosingFunctionExpressions = (
	syntaxTree,
	line,
	column,
) => {
	const matches = [];
	collectFunctionExpressionsAt(syntaxTree, line, column, matches);
	return matches;
};

export const findFunctionDeclaration = (syntaxTree, name) => {
	for (const statement of syntaxTree.body) {
		if (
			statement.type === AST_NODE.variableDeclaration &&
			statement.declarations[0]?.id?.name === name &&
			statement.declarations[0]?.init?.type === AST_NODE.functionExpression
		) {
			return statement.declarations[0].init;
		}
	}

	return null;
};

export const findObjectPropertyKeyAt = (node, line, column) => {
	if (!node || typeof node !== "object") {
		return null;
	}

	if (node.type === AST_NODE.objectProperty) {
		const start = node.loc?.start;
		const valueStart = node.value?.loc?.start ?? node.loc?.end;

		if (
			start &&
			valueStart &&
			isInLocation(line, column, { start, end: valueStart })
		) {
			return node;
		}
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "loc") {
			continue;
		}

		if (Array.isArray(value)) {
			for (const item of value) {
				const found = findObjectPropertyKeyAt(item, line, column);

				if (found) {
					return found;
				}
			}
		} else {
			const found = findObjectPropertyKeyAt(value, line, column);

			if (found) {
				return found;
			}
		}
	}

	return null;
};

export const findTypeMemberAt = (syntaxTree, line, column) => {
	for (const statement of syntaxTree.body) {
		if (statement.type !== AST_NODE.typeDeclaration) {
			continue;
		}

		const member = statement.members?.find((memberItem) => {
			return memberItem.loc && isInLocation(line, column, memberItem.loc);
		});

		if (member) {
			return member;
		}
	}

	return null;
};
