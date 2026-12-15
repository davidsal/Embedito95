import { buildTypeDeclarationMembers } from "../checker/declarations.js";
import {
	buildImportedFunctionDefinitions,
	buildLibraryFunctionDefinitions,
	collectImportAliases,
	flattenLibraryObjectTypes,
	makeResolveImportedName,
	resolveDefinitionReturnType,
} from "../checker/index.js";
import {
	AST_NODE,
	DEFAULT_WORD_SIZE,
	SPECIAL_LIBRARY_TYPES,
} from "../constants.js";
import { reserveAnonymousObjectTypeNames } from "./anonymous-type-names.js";
import { resolveWordCType } from "./c-types.js";
import { collectObjectMethods } from "./object-methods.js";
import { collectImportNamespaces } from "./prelude.js";

export const resolveWordOptions = (platform) => {
	const wordCType = resolveWordCType(platform);
	const wordSize = platform?.specs?.wordSize ?? DEFAULT_WORD_SIZE;
	return { wordCType, wordSize, wordType: wordCType };
};

const buildLibraryParamTypes = (ast, libraryFunctions) => {
	const libParamTypes = {};
	const registerDefinitions = (definitions) => {
		for (const [name, definition] of Object.entries(definitions)) {
			if (definition?.params) {
				libParamTypes[name] = definition.params.map((param) => param.type);
			}
		}
	};
	for (const functions of Object.values(libraryFunctions)) {
		registerDefinitions(functions);
	}
	registerDefinitions(buildImportedFunctionDefinitions(ast, libraryFunctions));
	for (const statement of ast.body) {
		if (statement.type === AST_NODE.variableDeclaration) {
			const declaration = statement.declarations?.[0];
			if (declaration?.init?.type === AST_NODE.functionExpression) {
				libParamTypes[declaration.id.name] = declaration.init.params.map(
					(param) => param.typeAnnotation?.type ?? null,
				);
			}
		}
	}
	return libParamTypes;
};

// Default-value AST nodes per function parameter (`null` when the parameter is
// required). Used to fill omitted trailing arguments at the call site.
const buildLibraryParamDefaults = (ast, libraryFunctions) => {
	const libParamDefaults = {};
	const registerDefinitions = (definitions) => {
		for (const [name, definition] of Object.entries(definitions)) {
			if (definition?.params) {
				libParamDefaults[name] = definition.params.map((param) => {
					return param.defaultValue ?? null;
				});
			}
		}
	};
	for (const functions of Object.values(libraryFunctions)) {
		registerDefinitions(functions);
	}
	registerDefinitions(buildImportedFunctionDefinitions(ast, libraryFunctions));
	for (const statement of ast.body) {
		if (statement.type === AST_NODE.variableDeclaration) {
			const declaration = statement.declarations?.[0];
			if (declaration?.init?.type === AST_NODE.functionExpression) {
				libParamDefaults[declaration.id.name] = declaration.init.params.map(
					(param) => {
						return param.defaultValue ?? null;
					},
				);
			}
		}
	}
	return libParamDefaults;
};

// A library can export a constant whose type declares methods but no fields,
// e.g. a stateless service object. Calls such as `service.run(value)` are
// emitted as `namespace::run(value)`: the object is a namespace at the call
// site, not a runtime handle. Any library type with methods and zero data
// fields qualifies, so this stays generic across libraries.
const buildLibraryNamespaceObjects = (
	libraryTypes,
	libraryObjectTypes,
	libraryNamespaces,
) => {
	const namespaceObjects = new Map();
	for (const [packageName, types] of Object.entries(libraryTypes ?? {})) {
		const namespace = libraryNamespaces?.[packageName];
		if (!namespace) {
			continue;
		}
		const objectTypes = libraryObjectTypes?.[packageName] ?? {};
		for (const [name, typeName] of Object.entries(types ?? {})) {
			const info = objectTypes[typeName];
			if (!info) {
				continue;
			}
			const hasMethods = Object.keys(info.methods ?? {}).length > 0;
			const hasFields = Object.keys(info.fields ?? {}).length > 0;
			if (hasMethods && !hasFields) {
				namespaceObjects.set(name, namespace);
			}
		}
	}
	return namespaceObjects;
};

const collectLibraryTypeNamespaces = (
	libraryNamespaces,
	libraryObjectTypes,
) => {
	const namespaces = new Map();
	for (const [packageName, types] of Object.entries(libraryObjectTypes ?? {})) {
		const namespace = libraryNamespaces?.[packageName];
		if (!namespace) {
			continue;
		}
		for (const typeName of Object.keys(types ?? {})) {
			if (!namespaces.has(typeName)) {
				namespaces.set(typeName, namespace);
			}
		}
	}
	return namespaces;
};

const buildImportNamespaces = (ast, libraryNamespaces, libraryObjectTypes) => {
	if (!libraryNamespaces) {
		return null;
	}
	const namespaces = collectImportNamespaces(
		ast,
		libraryNamespaces,
		libraryObjectTypes,
	);
	const libraryTypeNamespaces = collectLibraryTypeNamespaces(
		libraryNamespaces,
		libraryObjectTypes,
	);
	for (const [typeName, namespace] of libraryTypeNamespaces) {
		if (!namespaces.has(typeName)) {
			namespaces.set(typeName, namespace);
		}
	}
	return namespaces;
};

export const buildImportContext = (
	ast,
	libraryNamespaces,
	libraryObjectTypes,
	libraryFunctions,
	libraryTypes,
	wordSize = 0,
) => {
	const importAliases = collectImportAliases(ast);
	const resolveImportedName = makeResolveImportedName(importAliases);
	const importNamespaces = buildImportNamespaces(
		ast,
		libraryNamespaces,
		libraryObjectTypes,
	);
	const libraryNamespaceObjects = buildLibraryNamespaceObjects(
		libraryTypes,
		libraryObjectTypes,
		libraryNamespaces,
	);
	const libraryDefinitions = buildLibraryFunctionDefinitions(
		libraryFunctions,
		ast,
	);
	const resolveLibraryCallType = (name, argumentTypes = []) => {
		return resolveDefinitionReturnType(
			libraryDefinitions[name],
			argumentTypes,
			wordSize,
		);
	};
	const libParamTypes = buildLibraryParamTypes(ast, libraryFunctions);
	const libParamDefaults = buildLibraryParamDefaults(ast, libraryFunctions);

	return {
		importAliases,
		resolveImportedName,
		importNamespaces,
		libraryNamespaceObjects,
		libFunctionDefinitions: libraryDefinitions,
		resolveLibraryCallType,
		libParamTypes,
		libParamDefaults,
	};
};

export const buildLibraryEnumMetadata = (
	libraryEnumInfo,
	libraryNamespaces,
) => {
	const libEnumMemberToType = {};
	const libEnumNames = new Set();
	const libEnumTypeNames = new Set();
	const libEnumNamespaces = new Map();
	for (const [packageName, info] of Object.entries(libraryEnumInfo)) {
		const enumNamespace = libraryNamespaces?.[packageName];
		for (const typeName of info.typeNames ?? []) {
			libEnumTypeNames.add(typeName);
			if (!SPECIAL_LIBRARY_TYPES.has(typeName)) {
				libEnumNames.add(typeName);
				if (enumNamespace) {
					libEnumNamespaces.set(typeName, enumNamespace);
				}
			}
		}
		Object.assign(libEnumMemberToType, info.members ?? {});
	}
	return {
		libEnumMemberToType,
		libEnumNames,
		libEnumTypeNames,
		libEnumNamespaces,
	};
};

export const makeLibraryEnumMemberResolver = (libraryModules = {}) => {
	const modules = Object.values(libraryModules).filter((module) => {
		return typeof module?.resolveEnumMember === "function";
	});
	return (moduleName, memberName) => {
		for (const module of modules) {
			const symbol = module.resolveEnumMember(moduleName, memberName);
			if (symbol != null) {
				return symbol;
			}
		}
		return null;
	};
};

export const buildObjectTypes = (ast, libraryObjectTypes) => {
	const objectTypes = flattenLibraryObjectTypes(libraryObjectTypes);

	for (const statement of ast.body) {
		if (statement.type !== AST_NODE.typeDeclaration) {
			continue;
		}
		const { methods, fields } = buildTypeDeclarationMembers(
			statement.members ?? [],
		);
		objectTypes[statement.name] = { methods, fields };
	}

	return objectTypes;
};

export const buildClosureMetadata = (
	ast,
	objectTypes,
	libraryFunctions,
	userFunctionReturnTypes,
	additionalUserObjectMethods,
	userTypeNames = null,
) => {
	const anonymousObjectTypes = {};
	const userObjectMethods = collectObjectMethods(ast, objectTypes);
	if (additionalUserObjectMethods) {
		for (const [typeName, methods] of additionalUserObjectMethods) {
			if (!userObjectMethods.has(typeName)) {
				userObjectMethods.set(typeName, new Map());
			}
			for (const [methodName, functionExpression] of methods) {
				userObjectMethods.get(typeName).set(methodName, functionExpression);
			}
		}
	}
	reserveAnonymousObjectTypeNames(
		ast,
		userFunctionReturnTypes,
		anonymousObjectTypes,
		userTypeNames,
	);
	const isClosureClassType = (returnType) => {
		return (
			Boolean(objectTypes[returnType]?.isClosureClass) ||
			(userObjectMethods.get(returnType)?.size ?? 0) > 0
		);
	};
	const closureFactoryTypes = new Map();
	for (const [name, returnType] of userFunctionReturnTypes) {
		if (isClosureClassType(returnType)) {
			closureFactoryTypes.set(name, returnType);
		}
	}
	for (const functions of Object.values(libraryFunctions)) {
		for (const [name, definition] of Object.entries(functions)) {
			const returnType = definition.returnType;
			if (returnType && isClosureClassType(returnType)) {
				closureFactoryTypes.set(name, returnType);
			}
		}
	}
	for (const [name, definition] of Object.entries(
		buildImportedFunctionDefinitions(ast, libraryFunctions),
	)) {
		const returnType = definition.returnType;
		if (returnType && isClosureClassType(returnType)) {
			closureFactoryTypes.set(name, returnType);
		}
	}
	return { anonymousObjectTypes, userObjectMethods, closureFactoryTypes };
};
