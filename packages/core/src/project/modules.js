import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getImportEffectiveName } from "../checker/imports.js";
import { buildLibraryFunctionDefinitions } from "../checker/library-types.js";
import { resolveDefinitionReturnType } from "../checker/overloads.js";
import {
	AST_NODE,
	E95_EXTENSION,
	MAIN_FILE,
	MODULE_PREFIX,
	UTF8,
} from "../constants.js";
import { tokenize } from "../lexer/index.js";
import { parse } from "../parser/index.js";
import { processLibraryAST, sanitizeNamespace } from "./libraries.js";

const isRelativeSource = (source) => {
	return (
		typeof source === "string" &&
		(source.startsWith("./") || source.startsWith("../"))
	);
};

const isFile = (path) => {
	return existsSync(path) && statSync(path).isFile();
};

const resolveFromDirectory = (source, fromDirectory) => {
	const candidate = resolve(fromDirectory, source);

	if (isFile(candidate)) {
		return candidate;
	}

	const withExtension = candidate.endsWith(E95_EXTENSION)
		? candidate
		: `${candidate}${E95_EXTENSION}`;

	if (isFile(withExtension)) {
		return withExtension;
	}

	const mainPath = join(candidate, MAIN_FILE);

	if (isFile(mainPath)) {
		return mainPath;
	}

	return null;
};

const resolveModuleFile = (source, fromDirectories) => {
	for (const fromDirectory of fromDirectories) {
		const resolved = resolveFromDirectory(source, fromDirectory);
		if (resolved) {
			return resolved;
		}
	}

	return null;
};

const moduleName = (path) => {
	const base = path.split(/[\\/]/).pop() ?? path;
	return base.endsWith(E95_EXTENSION)
		? base.slice(0, -E95_EXTENSION.length)
		: base;
};

const collectRelativeImports = (ast) => {
	const imports = [];

	for (const statement of ast.body) {
		if (
			statement.type === AST_NODE.importDeclaration &&
			isRelativeSource(statement.source)
		) {
			imports.push({ source: statement.source, path: null });
		}
	}

	return imports;
};

const collectLibraryImports = (ast) => {
	const imports = [];

	for (const statement of ast.body) {
		if (
			statement.type === AST_NODE.importDeclaration &&
			!isRelativeSource(statement.source)
		) {
			imports.push(statement.source);
		}
	}

	return imports;
};

const readModule = (path) => {
	const source = readFileSync(path, UTF8);
	const { tokens } = tokenize(source);
	const { ast, comments } = parse(tokens);
	const name = moduleName(path);

	return {
		path,
		name,
		namespace: `${MODULE_PREFIX}${sanitizeNamespace(name)}`,
		source,
		ast,
		comments,
		imports: collectRelativeImports(ast),
		libraryImports: collectLibraryImports(ast),
	};
};

const buildImportTypeMaps = (info, libraries, byPath) => {
	const importedEnums = new Map();
	const importedTypes = new Map();
	const pathBySource = new Map(
		info.imports.map((imported) => {
			return [imported.source, imported.path];
		}),
	);

	for (const statement of info.ast.body) {
		if (statement.type !== AST_NODE.importDeclaration) {
			continue;
		}
		const isRelative = isRelativeSource(statement.source);
		const dependency = isRelative
			? byPath.get(pathBySource.get(statement.source))
			: null;
		const enumInfo = isRelative
			? (dependency?.enumInfo ?? null)
			: (libraries?.libraryEnumInfo?.[statement.source] ?? null);
		const types = isRelative
			? (dependency?.types ?? null)
			: (libraries?.libraryTypes?.[statement.source] ?? null);

		for (const specifier of statement.specifiers) {
			const localName = getImportEffectiveName(specifier);
			const originalName = specifier.name;
			if (enumInfo?.typeNames?.has(originalName)) {
				importedEnums.set(localName, { typeName: originalName, enumInfo });
			}
			if (types && types[originalName] !== undefined) {
				importedTypes.set(localName, types[originalName]);
			}
		}
	}

	return { importedEnums, importedTypes };
};

const resolveImportedEnumMemberType = (
	importedEnums,
	objectName,
	memberName,
) => {
	const entry = importedEnums.get(objectName);
	if (!entry) {
		return null;
	}
	const declarations = entry.enumInfo.declarations?.[entry.typeName];
	if (
		Array.isArray(declarations) &&
		declarations.some((member) => {
			return member.name === memberName;
		})
	) {
		return entry.typeName;
	}
	return null;
};

const resolveImportedType = (importedTypes, name) => {
	return importedTypes.get(name) ?? null;
};

const buildModuleFunctionDefinitions = (info, libraries, byPath) => {
	const libraryFunctions = { ...(libraries?.libraryFunctions ?? {}) };
	for (const imported of info.imports) {
		if (!imported.path) {
			continue;
		}
		const dependency = byPath.get(imported.path);
		if (!dependency?.functions) {
			continue;
		}
		libraryFunctions[imported.source] = dependency.functions;
	}
	return buildLibraryFunctionDefinitions(libraryFunctions, info.ast);
};

const makeInitializerTypeResolver = (definitions) => {
	return (initializer) => {
		if (initializer?.type !== AST_NODE.callExpression) {
			return null;
		}
		if (initializer.callee?.type !== AST_NODE.identifier) {
			return null;
		}
		const definition = definitions[initializer.callee.name];
		if (!definition) {
			return null;
		}
		return resolveDefinitionReturnType(definition, [], 0);
	};
};

const populateModuleInfo = (info, libraries, byPath) => {
	const libraryEnumInfo = {};
	const libraryObjectTypes = {};
	const { importedEnums, importedTypes } = buildImportTypeMaps(
		info,
		libraries,
		byPath,
	);
	const functionDefinitions = buildModuleFunctionDefinitions(
		info,
		libraries,
		byPath,
	);
	const { exportNames, functions, types } = processLibraryAST(
		info.ast,
		info.path,
		libraryEnumInfo,
		libraryObjectTypes,
		{
			onlyExported: true,
			comments: info.comments,
			enumMemberResolver: resolveImportedEnumMemberType.bind(
				null,
				importedEnums,
			),
			importedTypeResolver: resolveImportedType.bind(null, importedTypes),
			initializerTypeResolver: makeInitializerTypeResolver(functionDefinitions),
		},
	);
	info.exports = exportNames;
	info.functions = functions;
	info.types = types;
	info.enumInfo = libraryEnumInfo[info.path] ?? null;
	info.objectTypes = libraryObjectTypes[info.path] ?? {};
};

const readEntryImports = (entryPath) => {
	if (!isFile(entryPath)) {
		return [];
	}

	const source = readFileSync(entryPath, UTF8);
	const { tokens } = tokenize(source);
	const { ast } = parse(tokens);

	return collectRelativeImports(ast);
};

const buildImportOverlay = (imports, byPath) => {
	const overlay = {
		knownLibraries: new Set(),
		libraryExports: {},
		libraryFunctions: {},
		libraryTypes: {},
		libraryEnumInfo: {},
		libraryObjectTypes: {},
		libraryNamespaces: {},
	};

	for (const imported of imports) {
		if (!imported.path) {
			continue;
		}
		const info = byPath.get(imported.path);
		if (!info) {
			continue;
		}
		overlay.knownLibraries.add(imported.source);
		overlay.libraryExports[imported.source] = info.exports;
		overlay.libraryFunctions[imported.source] = info.functions;
		overlay.libraryTypes[imported.source] = info.types;
		overlay.libraryNamespaces[imported.source] = info.namespace;
		if (info.enumInfo) {
			overlay.libraryEnumInfo[imported.source] = info.enumInfo;
		}
		if (info.objectTypes) {
			overlay.libraryObjectTypes[imported.source] = info.objectTypes;
		}
	}

	return overlay;
};

const visitModule = (path, graph) => {
	const existing = graph.byPath.get(path);
	if (existing) {
		return existing;
	}
	const info = readModule(path);
	graph.byPath.set(path, info);
	for (const imported of info.imports) {
		const resolved = resolveModuleFile(imported.source, [dirname(path)]);
		if (!resolved) {
			continue;
		}
		imported.path = resolved;
		visitModule(resolved, graph);
	}
	graph.order.push(info);
	return info;
};

const resolveModuleLibraries = (filePath, entryPath, entryImports, byPath) => {
	if (filePath === entryPath) {
		return buildImportOverlay(entryImports, byPath);
	}
	const info = byPath.get(filePath);
	return buildImportOverlay(info?.imports ?? [], byPath);
};

const makeLibrariesResolver = (entryPath, entryImports, byPath) => {
	return (filePath) => {
		return resolveModuleLibraries(filePath, entryPath, entryImports, byPath);
	};
};

export const loadLocalModules = (entryPath, options = {}) => {
	const { extraDirectories = [], libraries = null } = options;
	const graph = { byPath: new Map(), order: [] };
	const entryDirectories = [dirname(entryPath), ...extraDirectories];
	const entryImports = readEntryImports(entryPath);

	for (const imported of entryImports) {
		const resolved = resolveModuleFile(imported.source, entryDirectories);
		if (!resolved) {
			continue;
		}
		imported.path = resolved;
		visitModule(resolved, graph);
	}

	// Dependencies are pushed before their importers, so module types can
	// resolve imported enums/constants after the graph is built.
	for (const info of graph.order) {
		populateModuleInfo(info, libraries, graph.byPath);
	}

	const librariesFor = makeLibrariesResolver(
		entryPath,
		entryImports,
		graph.byPath,
	);

	return {
		modules: graph.order,
		byPath: graph.byPath,
		entryImports,
		entryLibraries: buildImportOverlay(entryImports, graph.byPath),
		librariesFor,
	};
};

export const applyLoweredModuleMetadata = (moduleInfo, result) => {
	const libraryEnumInfo = {};
	const libraryObjectTypes = {};
	const { exportNames, functions, types } = processLibraryAST(
		result.ast,
		moduleInfo.path,
		libraryEnumInfo,
		libraryObjectTypes,
		{
			onlyExported: true,
			comments: [],
		},
	);
	const removed = new Set(result.removedExportedAsync ?? []);
	const generated = new Set(result.generatedExportNames ?? []);
	for (const name of removed) {
		moduleInfo.exports.delete(name);
		delete moduleInfo.functions[name];
		delete moduleInfo.types[name];
	}
	const generatedObjectTypes = libraryObjectTypes[moduleInfo.path] ?? {};
	for (const name of generated) {
		if (exportNames.has(name)) {
			moduleInfo.exports.add(name);
		}
		if (functions[name]) {
			moduleInfo.functions[name] = functions[name];
		}
		if (types[name] !== undefined) {
			moduleInfo.types[name] = types[name];
		}
		if (generatedObjectTypes[name]) {
			moduleInfo.objectTypes[name] = generatedObjectTypes[name];
		}
	}
	moduleInfo.source = result.source;
	return moduleInfo;
};

export const mergeModuleLibraries = (libraries, overlay) => {
	if (!overlay) {
		return libraries;
	}

	const merged = { ...libraries };

	merged.knownLibraries = new Set([
		...(libraries.knownLibraries ?? []),
		...(overlay.knownLibraries ?? []),
	]);

	for (const key of [
		"libraryExports",
		"libraryFunctions",
		"libraryTypes",
		"libraryEnumInfo",
		"libraryObjectTypes",
		"libraryNamespaces",
	]) {
		merged[key] = { ...(libraries[key] ?? {}), ...(overlay[key] ?? {}) };
	}

	return merged;
};
