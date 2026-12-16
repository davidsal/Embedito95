import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getImportEffectiveName } from "../checker/imports.js";
import { buildLibraryFunctionDefinitions } from "../checker/library-types.js";
import { resolveDefinitionReturnType } from "../checker/overloads.js";
import {
	AST_NODE,
	CONFIG_FILE,
	E95_EXTENSION,
	ERROR_CODE,
	MAIN_FILE,
	MODULE_PREFIX,
	UTF8,
} from "../constants.js";
import { tokenize } from "../lexer/index.js";
import { parse } from "../parser/index.js";
import { findEnclosingProjectRoot } from "./install.js";
import { processLibraryAST, sanitizeNamespace } from "./libraries.js";
import {
	isAliasModuleSource,
	isLocalModuleSource,
	loadProjectAliases,
	resolveAliasedModulePath,
} from "./module-aliases.js";

const isFile = (path) => {
	return existsSync(path) && statSync(path).isFile();
};

const resolveCandidatePath = (candidate) => {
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

const resolveFromDirectory = (source, fromDirectory) => {
	return resolveCandidatePath(resolve(fromDirectory, source));
};

const resolveFromDirectories = (source, fromDirectories) => {
	for (const fromDirectory of fromDirectories) {
		const resolved = resolveFromDirectory(source, fromDirectory);
		if (resolved) {
			return resolved;
		}
	}

	return null;
};

const resolveImportedSource = (imported, fromDirectories, aliases) => {
	if (!isAliasModuleSource(imported.source)) {
		return resolveFromDirectories(imported.source, fromDirectories);
	}
	const aliased = resolveAliasedModulePath(imported.source, aliases);
	if (aliased.error) {
		imported.error = aliased.error;
		return null;
	}
	const resolved = resolveCandidatePath(aliased.path);
	if (!resolved) {
		imported.error = {
			code: ERROR_CODE.unknownModuleAlias,
			params: { name: imported.source },
		};
	}
	return resolved;
};

const moduleName = (path) => {
	const base = path.split(/[\\/]/).pop() ?? path;
	return base.endsWith(E95_EXTENSION)
		? base.slice(0, -E95_EXTENSION.length)
		: base;
};

const collectLocalImports = (ast) => {
	const imports = [];

	for (const statement of ast.body) {
		if (
			statement.type === AST_NODE.importDeclaration &&
			isLocalModuleSource(statement.source)
		) {
			imports.push({ source: statement.source, path: null, error: null });
		}
	}

	return imports;
};

const collectLibraryImports = (ast) => {
	const imports = [];

	for (const statement of ast.body) {
		if (
			statement.type === AST_NODE.importDeclaration &&
			!isLocalModuleSource(statement.source)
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
		imports: collectLocalImports(ast),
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
		const isLocal = isLocalModuleSource(statement.source);
		const dependency = isLocal
			? byPath.get(pathBySource.get(statement.source))
			: null;
		const enumInfo = isLocal
			? (dependency?.enumInfo ?? null)
			: (libraries?.libraryEnumInfo?.[statement.source] ?? null);
		const types = isLocal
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

	return collectLocalImports(ast);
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
		moduleAliasErrors: {},
	};

	for (const imported of imports) {
		if (imported.error) {
			overlay.moduleAliasErrors[imported.source] = imported.error;
			continue;
		}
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

const visitModule = (path, graph, aliases) => {
	const existing = graph.byPath.get(path);
	if (existing) {
		return existing;
	}
	const info = readModule(path);
	graph.byPath.set(path, info);
	for (const imported of info.imports) {
		const resolved = resolveImportedSource(imported, [dirname(path)], aliases);
		if (!resolved) {
			continue;
		}
		imported.path = resolved;
		visitModule(resolved, graph, aliases);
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

// A malformed config.json still marks the enclosing project root, so alias
// diagnostics can explain the config error instead of reporting every alias as
// unknown. The valid-config lookup above keeps normal projects on their
// type-aware path.
const findEnclosingConfigDirectory = (startDirectory) => {
	let directory = startDirectory;
	while (true) {
		if (existsSync(join(directory, CONFIG_FILE))) {
			return directory;
		}
		const parentDirectory = dirname(directory);
		if (parentDirectory === directory) {
			return null;
		}
		directory = parentDirectory;
	}
};

export const loadLocalModules = (entryPath, options = {}) => {
	const { extraDirectories = [], libraries = null } = options;
	const graph = { byPath: new Map(), order: [] };
	const entryDirectories = [dirname(entryPath), ...extraDirectories];
	const fallbackStartDirectory = extraDirectories[0] ?? dirname(entryPath);
	const projectRoot =
		options.projectRoot ??
		findEnclosingProjectRoot(dirname(entryPath)) ??
		findEnclosingProjectRoot(fallbackStartDirectory) ??
		findEnclosingConfigDirectory(dirname(entryPath)) ??
		findEnclosingConfigDirectory(fallbackStartDirectory);
	const aliases = loadProjectAliases(projectRoot);
	const entryImports = readEntryImports(entryPath);

	for (const imported of entryImports) {
		const resolved = resolveImportedSource(imported, entryDirectories, aliases);
		if (!resolved) {
			continue;
		}
		imported.path = resolved;
		visitModule(resolved, graph, aliases);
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
		aliasConfigError: aliases.error ?? null,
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
		"moduleAliasErrors",
	]) {
		merged[key] = { ...(libraries[key] ?? {}), ...(overlay[key] ?? {}) };
	}

	return merged;
};
