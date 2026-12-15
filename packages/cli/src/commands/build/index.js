import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	BUILD_DIRECTORY_NAME,
	buildLibraryFunctionReturnTypes,
	DEFAULT_WORD_SIZE,
	LIBRARY_PROJECT_TYPE,
	MODULES_DIRECTORY_NAME,
	mergeModuleLibraries,
	shared,
	UTF8,
} from "embedito95-core";
import { FLOAT64_MODE, PLATFORM_CATEGORY } from "embedito95-registry/platforms";
import { green, red, writeErrorLine, writeLine } from "../../console.js";
import { INTERMEDIATE_DIRECTORY_NAME } from "../../constants.js";
import { loadProjectConfiguration } from "../shared/config.js";
import { loadEngineModules } from "../shared/engine.js";
import { getCurrentWorkingDirectory } from "../shared/paths.js";
import {
	buildAsyncModuleOverlay,
	resolveMainIntermediate,
} from "./async-overlay.js";
import { checkIntermediate, checkProject } from "./check.js";
import { compileAsyncTaskModule } from "./compileAsyncTaskModule.js";
import { parseEntryFile, readEntrySource } from "./entry-source.js";
import { generateProjectCode } from "./generate.js";
import {
	collectProjectLibraryImports,
	readLibrarySources,
} from "./library-sources.js";
import { loadProjectLibraryModules } from "./loadModuleLibraries.js";
import {
	buildSharedModuleOverlay,
	lowerProjectAsync,
	needsProjectAsyncLowering,
} from "./project-async.js";
import {
	copyCoreLibraries,
	writeModuleFiles,
	writeProjectFiles,
} from "./write-artifacts.js";

const CURRENT_WORKING_DIRECTORY = getCurrentWorkingDirectory();

const validateProjectConfiguration = (configuration) => {
	if (!configuration.name) {
		writeErrorLine(`${red("✖")} Project name not found in config.json`);
		process.exit(1);
	}

	if (configuration.type === LIBRARY_PROJECT_TYPE) {
		writeErrorLine(`${red("✖")} Cannot build a library. Use 'publish' instead`);
		process.exit(1);
	}

	const aliases = configuration.aliases;
	if (
		aliases !== undefined &&
		(!aliases || typeof aliases !== "object" || Array.isArray(aliases))
	) {
		writeErrorLine(
			`${red("✖")} Invalid "aliases" in config.json: expected an object mapping alias names to paths`,
		);
		process.exit(1);
	}

	const enableCycleCollector =
		configuration[shared.ENABLE_CYCLE_COLLECTOR_OPTION];
	if (
		enableCycleCollector !== undefined &&
		typeof enableCycleCollector !== "boolean"
	) {
		writeErrorLine(
			`${red("✖")} Invalid "${shared.ENABLE_CYCLE_COLLECTOR_OPTION}" in config.json: expected true or false`,
		);
		process.exit(1);
	}
};

const prepareBuildDirectory = (projectName) => {
	const buildDirectory = join(
		CURRENT_WORKING_DIRECTORY,
		BUILD_DIRECTORY_NAME,
		projectName,
	);

	if (existsSync(buildDirectory)) {
		rmSync(buildDirectory, { recursive: true, force: true });
	}

	mkdirSync(buildDirectory, { recursive: true });

	return buildDirectory;
};

const writeBuiltIntermediates = (
	intermediate,
	entryFile,
	buildDirectory,
	moduleResults = null,
) => {
	const intermediateDirectory = join(
		buildDirectory,
		INTERMEDIATE_DIRECTORY_NAME,
	);
	mkdirSync(intermediateDirectory, { recursive: true });
	const intermediateEntryPath = join(
		intermediateDirectory,
		basename(entryFile),
	);
	writeFileSync(intermediateEntryPath, intermediate.main, UTF8);

	if (intermediate.async) {
		writeFileSync(
			join(intermediateDirectory, shared.ASYNC_INTERMEDIATE_FILE_NAME),
			intermediate.async,
			UTF8,
		);
	}

	if (moduleResults) {
		const modulesDirectory = join(intermediateDirectory, "modules");
		mkdirSync(modulesDirectory, { recursive: true });
		for (const [modulePath, result] of moduleResults) {
			writeFileSync(
				join(modulesDirectory, `${basename(modulePath)}`),
				result.source,
				UTF8,
			);
		}
	}

	return { intermediate, intermediateDirectory, intermediateEntryPath };
};

const writeIntermediates = (
	source,
	entryFile,
	projectLibraries,
	usedLibraries,
	buildDirectory,
	variableTypes,
	userFunctionReturnTypes,
	libraryTypeContext,
	platform,
) => {
	const functionReturnTypes = {
		...buildLibraryFunctionReturnTypes(
			projectLibraries?.libraryFunctions ?? {},
		),
		...Object.fromEntries(userFunctionReturnTypes ?? []),
	};
	const intermediate = shared.buildAsyncIntermediate(
		source,
		readLibrarySources(projectLibraries, usedLibraries),
		functionReturnTypes,
		variableTypes,
		libraryTypeContext,
		{ exitWhenIdle: platform?.category === PLATFORM_CATEGORY.HOST },
	);
	return writeBuiltIntermediates(intermediate, entryFile, buildDirectory);
};

const compileAsyncModule = (
	intermediate,
	platform,
	libraryModules,
	projectLibraries,
	cycles,
) => {
	if (!intermediate.async) {
		return null;
	}
	return compileAsyncTaskModule(
		intermediate.async,
		platform,
		libraryModules,
		projectLibraries.libraryNamespaces,
		cycles,
	);
};

const buildAsyncModuleIncludes = (strategy, asyncTaskModule) => {
	if (!asyncTaskModule) {
		return [];
	}
	return [
		strategy.renderModuleInclude({
			directory: asyncTaskModule.directory,
			headerFileName: asyncTaskModule.headerFileName,
		}),
	];
};

const checkIntermediates = ({
	intermediate,
	intermediateDirectory,
	intermediateEntryPath,
	entryLibraries,
	localModules,
	projectLibraries,
	platform,
}) => {
	if (intermediate.async) {
		checkIntermediate(
			intermediate.async,
			join(intermediateDirectory, shared.ASYNC_INTERMEDIATE_FILE_NAME),
			mergeModuleLibraries(projectLibraries, localModules.entryLibraries),
			platform,
		);
	}

	checkIntermediate(
		intermediate.main,
		intermediateEntryPath,
		entryLibraries,
		platform,
	);
};

const writeBuildOutput = ({
	generated,
	projectName,
	strategy,
	projectLibraryFiles,
	moduleFiles,
	asyncTaskModule,
	libraryModules,
	buildDirectory,
	cycles,
	platform,
}) => {
	mkdirSync(join(buildDirectory, MODULES_DIRECTORY_NAME), { recursive: true });

	const main = generated.main ?? "";
	const outputPath = join(
		buildDirectory,
		`${projectName}${strategy.extension}`,
	);
	writeFileSync(outputPath, main, UTF8);

	writeProjectFiles(projectLibraryFiles, buildDirectory);
	writeModuleFiles(
		asyncTaskModule ? [...moduleFiles, asyncTaskModule] : moduleFiles,
		buildDirectory,
	);
	copyCoreLibraries(libraryModules, buildDirectory, CURRENT_WORKING_DIRECTORY);
	shared.writeCyclesConfigHeaders(
		buildDirectory,
		cycles,
		platform.float64 === FLOAT64_MODE.SOFTWARE,
	);

	writeLine(`${green("✔")} Built ${projectName}${strategy.extension}`);
};

export const run = async () => {
	const configuration = loadProjectConfiguration(CURRENT_WORKING_DIRECTORY);
	validateProjectConfiguration(configuration);

	const projectName = configuration.name;
	const cycles = shared.resolveCyclesEnabled(configuration);
	const { strategy, platform } = await loadEngineModules(
		"generate",
		`${red("✖")} Could not load engine`,
	);

	const entryFile = parseEntryFile();
	const { source, sourceLines, entryPath } = readEntrySource(
		entryFile,
		CURRENT_WORKING_DIRECTORY,
	);
	const {
		ast,
		projectLibraries,
		localModules,
		variableTypes,
		userFunctionReturnTypes,
		libraryTypeContext,
	} = checkProject(
		source,
		entryFile,
		entryPath,
		platform,
		CURRENT_WORKING_DIRECTORY,
	);
	const usedLibraries = collectProjectLibraryImports(
		projectLibraries,
		shared.extractUsedLibraries(ast),
	);
	const {
		libraryModules,
		allLibraryModules,
		moduleLibraryModules,
		allUsedLibraries,
	} = await loadProjectLibraryModules({
		localModules,
		projectLibraries,
		entryUsedLibraries: usedLibraries,
		strategyName: strategy.name,
		workingDirectory: CURRENT_WORKING_DIRECTORY,
		platform,
	});

	const buildDirectory = prepareBuildDirectory(projectName);
	const projectAsyncNeeded = needsProjectAsyncLowering(localModules);
	const projectAsyncResult = projectAsyncNeeded
		? lowerProjectAsync({
				entrySource: source,
				entryAst: ast,
				entryPath,
				entryVariableTypes: variableTypes,
				entryUserFunctionReturnTypes: userFunctionReturnTypes,
				libraryTypeContext,
				localModules,
				projectLibraries,
				allUsedLibraries,
				platform,
				defaultWordSize: DEFAULT_WORD_SIZE,
				options: {
					exitWhenIdle: platform?.category === PLATFORM_CATEGORY.HOST,
				},
			})
		: null;
	const { intermediate, intermediateDirectory, intermediateEntryPath } =
		projectAsyncResult
			? writeBuiltIntermediates(
					{
						main: projectAsyncResult.main,
						async: projectAsyncResult.async,
					},
					entryFile,
					buildDirectory,
					projectAsyncResult.modules,
				)
			: writeIntermediates(
					source,
					entryFile,
					projectLibraries,
					usedLibraries,
					buildDirectory,
					variableTypes,
					userFunctionReturnTypes,
					libraryTypeContext,
					platform,
				);

	const asyncTaskModule = compileAsyncModule(
		intermediate,
		platform,
		projectAsyncNeeded ? allLibraryModules : libraryModules,
		projectLibraries,
		cycles,
	);
	const asyncModuleIncludes = buildAsyncModuleIncludes(
		strategy,
		asyncTaskModule,
	);
	const asyncModuleOverlay = buildAsyncModuleOverlay(asyncTaskModule);

	const entryLibraries = projectAsyncNeeded
		? mergeModuleLibraries(
				mergeModuleLibraries(
					projectLibraries,
					localModules.librariesFor(entryPath),
				),
				buildSharedModuleOverlay(
					localModules,
					asyncModuleOverlay,
					projectAsyncResult.entrySyntheticNamespaces,
				),
			)
		: mergeModuleLibraries(
				projectLibraries,
				asyncModuleOverlay ?? localModules.entryLibraries,
			);

	checkIntermediates({
		intermediate,
		intermediateDirectory,
		intermediateEntryPath,
		entryLibraries,
		localModules,
		projectLibraries,
		platform,
	});

	const mainIntermediate = resolveMainIntermediate(
		intermediate,
		ast,
		sourceLines,
	);

	const projectAsyncContext = projectAsyncNeeded
		? {
				loweredModules: projectAsyncResult.modules,
				moduleOverlays: new Map(
					localModules.modules.map((moduleInfo) => {
						const result = projectAsyncResult.modules.get(moduleInfo.path);
						return [
							moduleInfo.path,
							buildSharedModuleOverlay(
								localModules,
								asyncModuleOverlay,
								result?.syntheticNamespaces,
							),
						];
					}),
				),
				asyncTaskModule,
			}
		: null;
	const { generated, projectLibraryFiles, moduleFiles } =
		await generateProjectCode(
			mainIntermediate.ast,
			mainIntermediate.sourceLines,
			strategy,
			platform,
			projectLibraries,
			allUsedLibraries,
			localModules,
			libraryModules,
			entryLibraries,
			asyncModuleIncludes,
			asyncTaskModule?.objectTypeInfo ?? null,
			cycles,
			moduleLibraryModules,
			allLibraryModules,
			projectAsyncContext,
		);

	writeBuildOutput({
		generated,
		projectName,
		strategy,
		projectLibraryFiles,
		moduleFiles,
		asyncTaskModule,
		libraryModules: allLibraryModules,
		buildDirectory,
		cycles,
		platform,
	});
};
