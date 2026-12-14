import { collectProjectLibraryImports } from "./library-sources.js";
import { loadLibraryModules } from "./loadLibraryModules.js";

export const loadProjectLibraryModules = async ({
	localModules,
	projectLibraries,
	entryUsedLibraries,
	strategyName,
	workingDirectory,
	platform,
}) => {
	const moduleDirectLibraries = localModules.modules.map((moduleInfo) => {
		return new Set(moduleInfo.libraryImports ?? []);
	});
	const moduleExpandedLibraries = moduleDirectLibraries.map((names) => {
		return collectProjectLibraryImports(projectLibraries, names);
	});
	const allUsedLibraries = new Set(entryUsedLibraries);
	for (const names of moduleExpandedLibraries) {
		for (const name of names) {
			allUsedLibraries.add(name);
		}
	}

	const loadOptions = [strategyName, workingDirectory, platform];
	const [entryLoad, allLoad, ...moduleLoads] = await Promise.all([
		loadLibraryModules(entryUsedLibraries, ...loadOptions),
		loadLibraryModules(allUsedLibraries, ...loadOptions),
		...moduleDirectLibraries.map((names) => {
			return loadLibraryModules(names, ...loadOptions);
		}),
	]);

	const moduleLibraryModules = new Map(
		localModules.modules.map((moduleInfo, index) => {
			return [moduleInfo.path, moduleLoads[index].modules];
		}),
	);

	return {
		libraryModules: entryLoad.modules,
		allLibraryModules: allLoad.modules,
		moduleLibraryModules,
		allUsedLibraries,
	};
};
