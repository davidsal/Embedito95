import {
	buildImportedValueTypes,
	collectNullNarrowing,
	resolveProjectTypes,
} from "../checker/index.js";
import { AST_NODE } from "../constants.js";
import { renderAssignmentExpression } from "./assignment-render.js";
import { transformClosureFactories } from "./closures.js";
import {
	assembleMainParts,
	buildIncludeSections,
	buildSplitLibraryArtifacts,
	renderSetupAndMain,
	renderTypeDeclarations,
} from "./codegen-assembly.js";
import {
	buildClosureMetadata,
	buildImportContext,
	buildLibraryEnumMetadata,
	buildObjectTypes,
	makeLibraryEnumMemberResolver,
	resolveWordOptions,
} from "./codegen-context.js";
import {
	assertClosuresAreHandles,
	buildObjectTypeInfo,
	collectLibraryHandleTypes,
	collectOwnedLibraryTypeNames,
	collectOwnedPODTypeNames,
	deriveObjectHandleTypeNames,
	makeShapeHandlePredicate,
} from "./object-ownership.js";
import { renderConstantsAndArrays } from "./render-constants.js";
import { makeRenderContext } from "./render-context.js";
import {
	renderFunctionExpression,
	renderHoistedFunctionExpression,
} from "./statements.js";
import { renderUserCode } from "./user-code.js";

const SOFTWARE_FLOAT64_MODE = "software";

const isSoftwareFloat64 = (platform) => {
	return platform?.float64 === SOFTWARE_FLOAT64_MODE;
};

const collectEnumTypeNames = (libraryEnumInfo) => {
	const enumTypeNames = new Set();
	for (const info of Object.values(libraryEnumInfo ?? {})) {
		for (const name of info.typeNames ?? []) {
			enumTypeNames.add(name);
		}
	}
	return enumTypeNames;
};

const makeResolveImportedType = (ast, libraryTypes, libraryEnumInfo) => {
	const importedNameTypes = buildImportedValueTypes(
		ast,
		libraryTypes,
		collectEnumTypeNames(libraryEnumInfo),
	);
	return (name) => {
		return importedNameTypes[name] ?? null;
	};
};

export const generateCode = ({
	ast,
	sourceLines,
	platform,
	libraryModules,
	libraryFunctions = {},
	libraryEnumInfo = {},
	libraryObjectTypes = {},
	libraryTypes = {},
	libraryObjectInfo = null,
	mainGenerator,
	additionalParts,
	renderStringLiteral = (text) => JSON.stringify(text),
	flashStrings = null,
	additionalUserObjectMethods = null,
	libraryParts,
	moduleParts,
	libraryNamespaces = null,
	namespace = null,
	splitLibrary = false,
	libraryGlobalsInSource = false,
	cycles = true,
}) => {
	const { wordCType, wordSize, wordType } = resolveWordOptions(platform);
	const {
		resolveImportedName,
		importNamespaces,
		libraryNamespaceObjects,
		libFunctionDefinitions,
		resolveLibraryCallType,
		libParamTypes,
		libParamDefaults,
	} = buildImportContext(
		ast,
		libraryNamespaces,
		libraryObjectTypes,
		libraryFunctions,
		libraryTypes,
		wordSize,
	);
	const {
		libEnumMemberToType,
		libEnumNames,
		libEnumTypeNames,
		libEnumNamespaces,
	} = buildLibraryEnumMetadata(libraryEnumInfo, libraryNamespaces);

	const objectTypes = buildObjectTypes(ast, libraryObjectTypes);
	transformClosureFactories(ast, objectTypes);

	const narrowingRegions = collectNullNarrowing(ast);

	const userTypeNames = new Set(
		ast.body
			.filter((statement) => statement.type === AST_NODE.typeDeclaration)
			.map((statement) => statement.name),
	);

	const ownedFieldTypes = collectOwnedPODTypeNames(ast, libEnumNames);
	for (const typeName of collectOwnedLibraryTypeNames(libraryObjectTypes)) {
		ownedFieldTypes.add(typeName);
	}

	const objectHandleTypeNames = deriveObjectHandleTypeNames(
		objectTypes,
		ownedFieldTypes,
		userTypeNames,
	);
	assertClosuresAreHandles(userTypeNames, objectTypes, objectHandleTypeNames);
	const libraryFreeMethodTypes = collectLibraryHandleTypes(
		libraryObjectInfo,
		userTypeNames,
		objectHandleTypeNames,
	);
	const isObjectHandleKey = makeShapeHandlePredicate(
		objectHandleTypeNames,
		ownedFieldTypes,
	);

	const resolveImportedType = makeResolveImportedType(
		ast,
		libraryTypes,
		libraryEnumInfo,
	);
	const { variableTypes, userFunctionReturnTypes, resolveCallType } =
		resolveProjectTypes(
			ast,
			wordType,
			resolveLibraryCallType,
			wordSize,
			objectTypes,
			(name) => libFunctionDefinitions[name],
			resolveImportedType,
		);

	const { anonymousObjectTypes, userObjectMethods, closureFactoryTypes } =
		buildClosureMetadata(
			ast,
			objectTypes,
			libraryFunctions,
			userFunctionReturnTypes,
			additionalUserObjectMethods,
			userTypeNames,
		);

	const renderContext = makeRenderContext({
		ast,
		sourceLines,
		types: variableTypes,
		wordType,
		wordSize,
		wordCType,
		enumNames: libEnumNames,
		enumTypeNames: libEnumTypeNames,
		libEnumMemberToType,
		libParamTypes,
		libParamDefaults,
		libFunctionDefinitions,
		resolveCallType,
		objectTypes,
		narrowingRegions,
		resolveImportedName,
		renderStringLiteral,
		userTypeNames,
		flashStrings,
		anonymousObjectTypes,
		userObjectMethods,
		importNamespaces,
		libraryNamespaceObjects,
		libEnumNamespaces,
		closureFactoryTypes,
		currentNamespace: namespace,
		objectHandlePredicate: isObjectHandleKey,
		libraryFreeMethodTypes,
		resolveImportedType,
		resolveLibraryEnumMember: makeLibraryEnumMemberResolver(libraryModules),
		renderFunctionExpression,
		renderHoistedFunctionExpression,
		renderAssignmentExpression,
		float64Software: isSoftwareFloat64(platform),
	});

	const { mainBody } = renderSetupAndMain(ast, renderContext, libraryModules);

	const { userFunctions, sharedFunctionPrototypes } = renderUserCode(
		ast,
		objectTypes,
		renderContext,
		userFunctionReturnTypes,
		userTypeNames,
	);

	renderContext.setCurrentFunctionName(null);

	const {
		constantDeclarations,
		constantHeaderDeclarations,
		constantSourceDefinitions,
	} = renderConstantsAndArrays(
		ast,
		variableTypes,
		renderContext,
		wordCType,
		flashStrings,
		userTypeNames,
		importNamespaces,
		objectTypes,
		libraryTypes,
	);

	// Render the struct declarations once every expression has been visited:
	// rendering the main body/user functions registers the anonymous shapes they
	// use (`mainReturn`, literal shapes inside functions), and a shape must be
	// declared before the named struct that stores it.
	const typeDeclarations = renderTypeDeclarations(
		ast,
		renderContext,
		anonymousObjectTypes,
	);

	const { includeSections, engineIncludes } = buildIncludeSections(
		libraryModules,
		libraryParts,
		moduleParts,
	);

	const assembledMain = assembleMainParts(
		includeSections,
		typeDeclarations,
		anonymousObjectTypes,
		renderContext,
		constantDeclarations,
		sharedFunctionPrototypes,
		userFunctions,
		mainBody,
		mainGenerator,
		additionalParts,
		ast,
		namespace,
		cycles,
	);
	const generated = { main: assembledMain, userObjectMethods };
	generated.objectTypeInfo = buildObjectTypeInfo(
		userTypeNames,
		objectTypes,
		objectHandleTypeNames,
	);

	if (splitLibrary) {
		buildSplitLibraryArtifacts(
			generated,
			ast,
			libraryEnumInfo,
			engineIncludes,
			typeDeclarations,
			anonymousObjectTypes,
			renderContext,
			constantDeclarations,
			constantHeaderDeclarations,
			constantSourceDefinitions,
			userFunctions,
			libraryGlobalsInSource,
			namespace,
			cycles,
		);
	}

	return generated;
};
