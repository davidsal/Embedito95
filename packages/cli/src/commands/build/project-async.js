import {
	applyLoweredModuleMetadata,
	buildLibraryFunctionReturnTypes,
	mergeModuleLibraries,
	shared,
} from "embedito95-core";
import { hasErrorDiagnostics, printDiagnostics } from "../../console.js";
import { inspectProjectModule } from "./compileProjectModules.js";
import { readLibrarySources } from "./library-sources.js";

const SYNTHETIC_MODULE_SOURCE_PREFIX = "./__module_";

export const needsProjectAsyncLowering = (localModules) => {
	return localModules.modules.some((moduleInfo) => {
		return shared.containsAsyncUsage(moduleInfo.ast);
	});
};

const inspectLocalModules = (
	localModules,
	projectLibraries,
	platform,
	defaultWordSize,
) => {
	const infos = new Map();
	for (const moduleInfo of localModules.modules) {
		const overlay = localModules.librariesFor(moduleInfo.path);
		const info = inspectProjectModule(
			moduleInfo,
			overlay,
			projectLibraries,
			platform,
			defaultWordSize,
		);
		if (hasErrorDiagnostics(info.errors)) {
			printDiagnostics(info.errors, moduleInfo.path);
			process.exit(1);
		}
		infos.set(moduleInfo.path, info);
	}
	return infos;
};

export const lowerProjectAsync = ({
	entrySource,
	entryAst,
	entryPath,
	entryVariableTypes,
	entryUserFunctionReturnTypes,
	libraryTypeContext,
	localModules,
	projectLibraries,
	allUsedLibraries,
	platform,
	defaultWordSize,
	options,
}) => {
	const moduleInfos = inspectLocalModules(
		localModules,
		projectLibraries,
		platform,
		defaultWordSize,
	);
	const libraryReturnTypes = buildLibraryFunctionReturnTypes(
		projectLibraries?.libraryFunctions ?? {},
	);
	const entry = {
		path: entryPath,
		source: entrySource,
		ast: entryAst,
		variableTypes: entryVariableTypes,
		returnTypes: {
			...libraryReturnTypes,
			...Object.fromEntries(entryUserFunctionReturnTypes ?? []),
		},
		imports: localModules.entryImports,
	};
	const modules = localModules.modules.map((moduleInfo) => {
		const info = moduleInfos.get(moduleInfo.path);
		return {
			path: moduleInfo.path,
			name: moduleInfo.name,
			namespace: moduleInfo.namespace,
			source: moduleInfo.source,
			ast: moduleInfo.ast,
			variableTypes: info.variableTypes,
			returnTypes: {
				...libraryReturnTypes,
				...Object.fromEntries(info.userFunctionReturnTypes ?? []),
			},
			imports: moduleInfo.imports,
		};
	});
	const result = shared.buildAsyncProjectIntermediate({
		entry,
		modules,
		librarySources: readLibrarySources(projectLibraries, allUsedLibraries),
		libraryTypeContext,
		options,
	});
	for (const moduleInfo of localModules.modules) {
		const moduleResult = result.modules.get(moduleInfo.path);
		if (moduleResult) {
			applyLoweredModuleMetadata(moduleInfo, moduleResult);
		}
	}
	return result;
};

export const buildSyntheticModuleOverlay = (
	localModules,
	namespaces = null,
) => {
	const overlay = {
		knownLibraries: new Set(),
		libraryExports: {},
		libraryFunctions: {},
		libraryTypes: {},
		libraryEnumInfo: {},
		libraryObjectTypes: {},
		libraryNamespaces: {},
	};
	for (const moduleInfo of localModules.modules) {
		if (namespaces && !namespaces.has(moduleInfo.namespace)) {
			continue;
		}
		const source = `${SYNTHETIC_MODULE_SOURCE_PREFIX}${moduleInfo.namespace}`;
		overlay.knownLibraries.add(source);
		overlay.libraryExports[source] = moduleInfo.exports;
		overlay.libraryFunctions[source] = moduleInfo.functions;
		overlay.libraryTypes[source] = moduleInfo.types;
		overlay.libraryNamespaces[source] = moduleInfo.namespace;
		if (moduleInfo.enumInfo) {
			overlay.libraryEnumInfo[source] = moduleInfo.enumInfo;
		}
		if (moduleInfo.objectTypes) {
			overlay.libraryObjectTypes[source] = moduleInfo.objectTypes;
		}
	}
	return overlay;
};

export const buildSharedModuleOverlay = (
	localModules,
	asyncModuleOverlay,
	namespaces = null,
) => {
	const synthetic = buildSyntheticModuleOverlay(localModules, namespaces);
	return asyncModuleOverlay
		? mergeModuleLibraries(synthetic, asyncModuleOverlay)
		: synthetic;
};
