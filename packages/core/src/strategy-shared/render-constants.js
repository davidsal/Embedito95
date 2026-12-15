import { parseArrayType } from "../checker/index.js";
import { AST_NODE } from "../constants.js";
import {
	renderArrayDeclaration,
	resolveArrayElementType,
} from "./collections.js";
import {
	extractLiteralConstants,
	renderLiteralConstant,
	renderLiteralConstantDeclaration,
} from "./literal-constants.js";

const collectArrayDeclarations = (ast, renderContext) => {
	const definitions = [];
	const declarations = [];
	for (const statement of ast.body) {
		if (statement.type !== AST_NODE.variableDeclaration) {
			continue;
		}
		const declaration = statement.declarations?.[0];
		const annotation = declaration?.id?.typeAnnotation?.type;
		if (
			declaration?.init?.type !== AST_NODE.arrayLiteral &&
			!parseArrayType(annotation)
		) {
			continue;
		}
		const arrayInfo = parseArrayType(annotation) ?? {
			elementType: resolveArrayElementType(
				annotation,
				declaration.init,
				renderContext,
				statement.kind === "let",
			),
			capacity: null,
		};
		const renderedLines = [];
		renderArrayDeclaration(
			declaration,
			arrayInfo,
			renderContext,
			renderedLines,
		);
		definitions.push(...renderedLines);
		declarations.push(
			`extern core_array::Array<${renderContext.toCType(arrayInfo.elementType)}> ${declaration.id.name};`,
		);
	}
	return { definitions, declarations };
};

const renderConstantDeclarations = (
	orderedConstants,
	arrayDeclarations,
	wordCType,
	flashStrings,
	userTypeNames,
	importNamespaces,
	objectTypeNames,
	renderContext,
) => {
	const definitions = [];
	const headerDeclarations = [];
	const sourceDefinitions = [];

	for (const constant of orderedConstants) {
		const definition = renderLiteralConstant(
			constant,
			wordCType,
			flashStrings,
			userTypeNames,
			importNamespaces,
			objectTypeNames,
			renderContext,
		);
		const declaration = renderLiteralConstantDeclaration(
			constant,
			wordCType,
			flashStrings,
			userTypeNames,
			importNamespaces,
			objectTypeNames,
			renderContext,
		);
		if (!definition) {
			continue;
		}
		definitions.push(definition);
		if (declaration) {
			headerDeclarations.push(declaration);
			sourceDefinitions.push(definition);
		} else {
			headerDeclarations.push(definition);
		}
	}

	definitions.push(...arrayDeclarations.definitions);
	headerDeclarations.push(...arrayDeclarations.declarations);
	sourceDefinitions.push(...arrayDeclarations.definitions);

	return {
		constantDeclarations: definitions.join("\n"),
		constantHeaderDeclarations: headerDeclarations.join("\n"),
		constantSourceDefinitions: sourceDefinitions.join("\n"),
	};
};

export const renderConstantsAndArrays = (
	ast,
	variableTypes,
	renderContext,
	wordCType,
	flashStrings,
	userTypeNames,
	importNamespaces,
	objectTypes,
	libraryTypes = null,
) => {
	const orderedConstants = extractLiteralConstants(
		ast,
		variableTypes,
		renderContext,
		libraryTypes,
	);
	const arrayDeclarations = collectArrayDeclarations(ast, renderContext);
	const objectTypeNames = new Set(Object.keys(objectTypes));
	return renderConstantDeclarations(
		orderedConstants,
		arrayDeclarations,
		wordCType,
		flashStrings,
		userTypeNames,
		importNamespaces,
		objectTypeNames,
		renderContext,
	);
};
