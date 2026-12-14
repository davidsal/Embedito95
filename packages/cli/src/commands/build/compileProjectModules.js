import {
	check,
	HEADER_EXTENSION,
	MODULE_PREFIX,
	mergeModuleLibraries,
	parse,
	resolvePlatformTypes,
	SOURCE_EXTENSION,
	shared,
	tokenize,
} from "embedito95-core";
import { hasErrorDiagnostics, printDiagnostics } from "../../console.js";

const parseModuleSource = (source) => {
	const { tokens, errors: lexErrors } = tokenize(source);

	if (lexErrors.length > 0) {
		return { errors: lexErrors };
	}

	const { ast, errors: parseErrors } = parse(tokens);

	if (parseErrors.length > 0) {
		return { errors: parseErrors };
	}

	return { ast, errors: [] };
};

export const inspectProjectModule = (
	moduleInfo,
	overlay,
	projectLibraries,
	platform,
	defaultWordSize,
	source = moduleInfo.source,
) => {
	const { ast, errors: parseErrors } = parseModuleSource(source);

	if (parseErrors.length > 0) {
		return {
			errors: parseErrors,
			variableTypes: null,
			userFunctionReturnTypes: null,
		};
	}

	const libraries = mergeModuleLibraries(projectLibraries, overlay);
	const checked = check(ast, {
		...libraries,
		isLibrary: false,
		isEntry: false,
		source,
		wordSize: platform?.specs?.wordSize ?? defaultWordSize,
		platformTypes: resolvePlatformTypes(platform),
	});

	return {
		errors: checked.errors,
		ast,
		variableTypes: checked.variableTypes,
		userFunctionReturnTypes: checked.userFunctionReturnTypes,
	};
};

const checkModule = (
	moduleInfo,
	overlay,
	projectLibraries,
	platform,
	defaultWordSize,
	source,
) => {
	return inspectProjectModule(
		moduleInfo,
		overlay,
		projectLibraries,
		platform,
		defaultWordSize,
		source,
	).errors;
};

const compileModule = (
	moduleInfo,
	overlay,
	strategy,
	platform,
	projectLibraries,
	libraryModules,
	libraryObjectInfo,
	headerIncludes,
	cycles,
	source,
) => {
	const libraries = mergeModuleLibraries(projectLibraries, overlay);
	const compiled = shared.compileProjectLibrary({
		source,
		sourceLines: source.split("\n"),
		platform,
		libraryModules,
		libraryFunctions: libraries.libraryFunctions,
		libraryEnumInfo: libraries.libraryEnumInfo,
		libraryObjectTypes: libraries.libraryObjectTypes,
		libraryTypes: libraries.libraryTypes,
		libraryNamespaces: libraries.libraryNamespaces,
		libraryObjectInfo,
		namespace: moduleInfo.namespace,
		headerIncludes,
		cycles,
		...shared.resolvePlatformRenderOptions(platform),
	});

	const directory = moduleInfo.namespace.replace(MODULE_PREFIX, "");
	const headerFileName = `${moduleInfo.namespace}${HEADER_EXTENSION}`;
	const sourceFileName = `${moduleInfo.namespace}${SOURCE_EXTENSION}`;

	return {
		include: strategy.renderModuleInclude({ directory, headerFileName }),
		file: {
			directory,
			headerFileName,
			sourceFileName,
			header: compiled.header,
			source: compiled.source,
		},
	};
};

const collectModuleProjectLibraryHeaders = (moduleInfo, projectLibraries) => {
	const headerFileNames = new Set();

	for (const source of moduleInfo.libraryImports ?? []) {
		const namespace = projectLibraries.libraryNamespaces?.[source];
		if (namespace) {
			headerFileNames.add(`${namespace}${HEADER_EXTENSION}`);
		}
	}

	return headerFileNames;
};

const buildHeaderIncludes = (
	moduleInfo,
	localModules,
	projectLibraryFiles,
	projectLibraries,
	strategy,
	loweredModule,
	asyncTaskModule,
) => {
	const importedProjectHeaders = collectModuleProjectLibraryHeaders(
		moduleInfo,
		projectLibraries,
	);
	const includes = projectLibraryFiles
		.filter((file) => {
			return importedProjectHeaders.has(file.headerFileName);
		})
		.map((file) => {
			return strategy.renderDependencyInclude({
				headerFileName: file.headerFileName,
			});
		});

	for (const imported of moduleInfo.imports) {
		const dependency = imported.path
			? localModules.byPath.get(imported.path)
			: null;
		if (dependency) {
			includes.push(
				strategy.renderDependencyInclude({
					headerFileName: `${dependency.namespace}${HEADER_EXTENSION}`,
				}),
			);
		}
	}

	for (const namespace of loweredModule?.dependencyNamespaces ?? []) {
		includes.push(
			strategy.renderDependencyInclude({
				headerFileName: `${namespace}${HEADER_EXTENSION}`,
			}),
		);
	}

	if (loweredModule?.usesAsyncTaskModule && asyncTaskModule) {
		includes.push(
			strategy.renderDependencyInclude({
				headerFileName: asyncTaskModule.headerFileName,
			}),
		);
	}

	return [...new Set(includes)];
};

export const compileProjectModules = (
	localModules,
	strategy,
	platform,
	projectLibraries,
	libraryModules,
	defaultWordSize,
	projectLibraryFiles = [],
	moduleLibraryModules = new Map(),
	cycles = true,
	libraryObjectInfo = null,
	projectAsync = null,
) => {
	const includes = [];
	const files = [];
	const loweredModules = projectAsync?.loweredModules ?? new Map();
	const moduleOverlays = projectAsync?.moduleOverlays ?? new Map();
	const asyncTaskModule = projectAsync?.asyncTaskModule ?? null;

	for (const moduleInfo of localModules.modules) {
		const loweredModule = loweredModules.get(moduleInfo.path) ?? null;
		const extraOverlay = moduleOverlays.get(moduleInfo.path) ?? null;
		const overlay = extraOverlay
			? mergeModuleLibraries(
					localModules.librariesFor(moduleInfo.path),
					extraOverlay,
				)
			: localModules.librariesFor(moduleInfo.path);
		const moduleLibraries =
			moduleLibraryModules.get(moduleInfo.path) ?? libraryModules;
		const source = loweredModule?.source ?? moduleInfo.source;
		const errors = checkModule(
			moduleInfo,
			overlay,
			projectLibraries,
			platform,
			defaultWordSize,
			source,
		);

		if (hasErrorDiagnostics(errors)) {
			printDiagnostics(errors, moduleInfo.path);
			process.exit(1);
		}

		const { include, file } = compileModule(
			moduleInfo,
			overlay,
			strategy,
			platform,
			projectLibraries,
			moduleLibraries,
			libraryObjectInfo,
			buildHeaderIncludes(
				moduleInfo,
				localModules,
				projectLibraryFiles,
				projectLibraries,
				strategy,
				loweredModule,
				asyncTaskModule,
			),
			cycles,
			source,
		);

		includes.push(include);
		files.push(file);
	}

	return { moduleIncludes: includes, moduleFiles: files };
};
