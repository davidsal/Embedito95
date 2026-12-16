import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { UTF8 } from "embedito95-core";
import { runAnonymousFunctionHoistChecks } from "./anonymous-function-hoist-checks.js";
import { runAsyncIntermediateChecks } from "./async-intermediate-checks.js";
import { runAsyncLocalChecks } from "./async-locals-checks.js";
import { runAsyncTaskTypeChecks } from "./async-task-type-checks.js";
import { runBenchMetricsChecks } from "./bench-metrics-checks.js";
import { runCallTargetChecks } from "./call-target-checks.js";
import {
	listCategories,
	listEntryFiles,
	listPlatformNames,
	listTestDirectory,
	validatePlatformTestParity,
} from "./case-discovery.js";
import { runCastContextChecks } from "./cast-context-checks.js";
import { runCliProjectChecks } from "./cli-project-checks.js";
import { runClosureFactoryChecks } from "./closure-factory-checks.js";
import { runCodegenHermeticChecks } from "./codegen-hermetic-checks.js";
import { runCodegenLibraryPrototypeChecks } from "./codegen-library-prototype-checks.js";
import { runConfigIncludeChecks } from "./config-include-checks.js";
import { runConsoleChecks } from "./console-checks.js";
import {
	ANONYMOUS_FUNCTION_HOIST_UNIT_CHECKS_GROUP,
	ASYNC_INTERMEDIATE_UNIT_CHECKS_GROUP,
	ASYNC_LOCAL_TYPES_UNIT_CHECKS_GROUP,
	ASYNC_TASK_TYPE_UNIT_CHECKS_GROUP,
	BENCH_UNIT_CHECKS_GROUP,
	CALL_TARGET_UNIT_CHECKS_GROUP,
	CAST_CONTEXT_UNIT_CHECKS_GROUP,
	CLI_PROJECT_UNIT_CHECKS_GROUP,
	CLOSURE_FACTORY_UNIT_CHECKS_GROUP,
	CODEGEN_HERMETIC_UNIT_CHECKS_GROUP,
	CODEGEN_LIBRARY_PROTOTYPE_UNIT_CHECKS_GROUP,
	CONFIG_INCLUDE_UNIT_CHECKS_GROUP,
	CONSOLE_UNIT_CHECKS_GROUP,
	CORE_SURFACE_UNIT_CHECKS_GROUP,
	CPP11_HEADER_UNIT_CHECKS_GROUP,
	CYCLES_FLAG_UNIT_CHECKS_GROUP,
	DOC_GENERATOR_UNIT_CHECKS_GROUP,
	ENTRY_POINT_UNIT_CHECKS_GROUP,
	EVENT_LOOP_UNIT_CHECKS_GROUP,
	FLASH_STRING_UNIT_CHECKS_GROUP,
	FORMATTER_COPIES_DIRECTORY_NAME,
	FORMATTER_DIRECTORY_NAME,
	FUNCTION_TYPE_PARSER_UNIT_CHECKS_GROUP,
	GREEN_CHECK,
	HOST_CORE_SOURCES_UNIT_CHECKS_GROUP,
	LANGUAGE_DIRECTORY_NAME,
	LINT_POLICY_UNIT_CHECKS_GROUP,
	LOCAL_MODULE_ALIAS_UNIT_CHECKS_GROUP,
	LOCAL_MODULE_ASYNC_UNIT_CHECKS_GROUP,
	LOCAL_MODULE_AWAIT_UNIT_CHECKS_GROUP,
	LOCAL_MODULE_ENUM_IDENTITY_UNIT_CHECKS_GROUP,
	LOCAL_MODULE_HANDLE_UNIT_CHECKS_GROUP,
	LOCAL_MODULE_LIBRARY_INCLUDE_UNIT_CHECKS_GROUP,
	LOCAL_MODULE_SINGLETON_IDENTITY_UNIT_CHECKS_GROUP,
	LSP_COMPLETION_UNIT_CHECKS_GROUP,
	LSP_DEFINITION_UNIT_CHECKS_GROUP,
	LSP_DIAGNOSTICS_UNIT_CHECKS_GROUP,
	LSP_HOVER_UNIT_CHECKS_GROUP,
	MEMBER_ACCESS_UNIT_CHECKS_GROUP,
	METHOD_ARGUMENT_UNIT_CHECKS_GROUP,
	MODULE_PATH_ALIAS_UNIT_CHECKS_GROUP,
	MONITOR_STATE_UNIT_CHECKS_GROUP,
	NATURAL_INFERENCE_UNIT_CHECKS_GROUP,
	NUMERIC_CONVERSION_UNIT_CHECKS_GROUP,
	NUMERIC_INVARIANTS_UNIT_CHECKS_GROUP,
	POSIX_STRATEGY_UNIT_CHECKS_GROUP,
	RED_CROSS,
	REGISTRY_CORE_PARITY_UNIT_CHECKS_GROUP,
	REGISTRY_DOC_COMMENT_UNIT_CHECKS_GROUP,
	REGISTRY_ENUM_RESOLUTION_UNIT_CHECKS_GROUP,
	REGISTRY_INT_TYPE_PARITY_UNIT_CHECKS_GROUP,
	REGISTRY_INT128_NEGATION_UNIT_CHECKS_GROUP,
	REGISTRY_POST_INSTALL_UNIT_CHECKS_GROUP,
	REGISTRY_STM32_PARALLEL_COMPILE_UNIT_CHECKS_GROUP,
	RETURN_INFERENCE_UNIT_CHECKS_GROUP,
	SHADOWING_CODEGEN_UNIT_CHECKS_GROUP,
	SHARED_CONSTANTS_UNIT_CHECKS_GROUP,
	SNAPSHOT_DIRECTORY_NAME,
	SNAPSHOT_STATUS,
	SNAPSHOT_TEMP_DIRECTORY_PREFIX,
	STM32_CUBEIDE_UNIT_CHECKS_GROUP,
	STM32_DOCTOR_UNIT_CHECKS_GROUP,
	STM32_FIRMWARE_UNIT_CHECKS_GROUP,
	STM32_TOOLCHAIN_UNIT_CHECKS_GROUP,
	SUPPORTED_PLATFORMS_UNIT_CHECKS_GROUP,
	SYSTEM_FREEHEAP_UNIT_CHECKS_GROUP,
	TEMPLATE_CODEGEN_GUARD_UNIT_CHECKS_GROUP,
	TEMPLATE_LITERAL_UNIT_CHECKS_GROUP,
	TEST_SOURCES_DIRECTORY,
	TOOLING_UNIT_CHECKS_GROUP,
	UNUSED_PARAMETERS_UNIT_CHECKS_GROUP,
	UNUSED_SCOPE_UNIT_CHECKS_GROUP,
	UPDATE_SNAPSHOTS_FLAG,
	VSCODE_INDENTATION_UNIT_CHECKS_GROUP,
	VSCODE_QUICK_SUGGESTIONS_UNIT_CHECKS_GROUP,
	WORD_SIZE_UNIT_CHECKS_GROUP,
} from "./constants.js";
import { runCoreSurfaceChecks } from "./core-surface-checks.js";
import { runCpp11HeaderChecks } from "./cpp11-header-checks.js";
import { runCubeIdeChecks } from "./cubeide-checks.js";
import { runCyclesFlagChecks } from "./cycles-flag-checks.js";
import { runDocGeneratorChecks } from "./doc-generator-checks.js";
import { runEntryPointChecks } from "./entry-point-checks.js";
import { runEventLoopChecks } from "./event-loop-checks.js";
import { runFlashStringChecks } from "./flash-string-checks.js";
import { runFunctionTypeParserChecks } from "./function-type-parser-checks.js";
import { runHostCoreSourcesChecks } from "./host-core-sources-checks.js";
import { runRegistryIntTypeParityChecks } from "./int-type-parity-checks.js";
import { listLanguageSnapshots } from "./language-snapshots.js";
import { runLintPolicyChecks } from "./lint-policy-checks.js";
import { runLocalModuleAliasChecks } from "./local-module-alias-checks.js";
import { runLocalModuleAsyncChecks } from "./local-module-async-checks.js";
import { runLocalModuleAwaitChecks } from "./local-module-await-checks.js";
import { runLocalModuleEnumIdentityChecks } from "./local-module-enum-identity-checks.js";
import { runLocalModuleHandleChecks } from "./local-module-handle-checks.js";
import { runLocalModuleLibraryIncludeChecks } from "./local-module-library-include-checks.js";
import { runLocalModuleSingletonIdentityChecks } from "./local-module-singleton-identity-checks.js";
import { runLspCompletionChecks } from "./lsp-completion-checks.js";
import { runLspDefinitionChecks } from "./lsp-definition-checks.js";
import { runLspDiagnosticsChecks } from "./lsp-diagnostics-checks.js";
import { runLspHoverChecks } from "./lsp-hover-checks.js";
import { runLspInterruptChecks } from "./lsp-interrupt-checks.js";
import { runLspObjectCycleChecks } from "./lsp-object-cycle-checks.js";
import { runLspPrefixDiagnosticsChecks } from "./lsp-prefix-diagnostics-checks.js";
import { runLspSerial2Checks } from "./lsp-serial2-checks.js";
import { runLspStrictEqualityChecks } from "./lsp-strict-equality-checks.js";
import { runLspString2Checks } from "./lsp-string2-checks.js";
import { runLspString3Checks } from "./lsp-string3-checks.js";
import { runLspUnionChecks } from "./lsp-union-checks.js";
import { runLspWireChecks } from "./lsp-wire-checks.js";
import { runLspWireSlaveChecks } from "./lsp-wire-slave-checks.js";
import { runMemberAccessChecks } from "./member-access-checks.js";
import { runMethodArgumentChecks } from "./method-argument-checks.js";
import { runModulePathAliasChecks } from "./module-path-alias-checks.js";
import { runNarrowingMemberChecks } from "./narrowing-member-checks.js";
import { runNaturalInferenceChecks } from "./natural-inference-checks.js";
import { runNumericConversionChecks } from "./numeric-conversion-checks.js";
import { runNumericInvariantChecks } from "./numeric-invariants-checks.js";
import { runPosixStrategyChecks } from "./posix-strategy-checks.js";
import { buildEntry, copyEntryFiles, createProject } from "./project-setup.js";
import { runRegistryCoreParityChecks } from "./registry-core-parity-checks.js";
import { runRegistryDocCommentChecks } from "./registry-doc-comment-checks.js";
import { runRegistryEnumResolutionChecks } from "./registry-enum-resolution-checks.js";
import { runRegistryInt128NegationChecks } from "./registry-int128-negation-checks.js";
import { runRegistryPostInstallChecks } from "./registry-post-install-checks.js";
import { printGroupStatus, reportUnitChecks } from "./reporting.js";
import { runReturnInferenceChecks } from "./return-inference-checks.js";
import { runShadowingCodegenChecks } from "./shadowing-codegen-checks.js";
import { runSharedConstantsChecks } from "./shared-constants-checks.js";
import { processSnapshotFile, snapshotBuild } from "./snapshot-comparison.js";
import { listFormatterSnapshots } from "./src/formatter/generate-formatter-snapshots.mjs";
import { runStm32DoctorChecks } from "./stm32-doctor-checks.js";
import { runStm32FirmwareChecks } from "./stm32-firmware-checks.js";
import { runStm32ParallelCompileChecks } from "./stm32-parallel-compile-checks.js";
import { runStm32ToolchainChecks } from "./stm32-toolchain-checks.js";
import { runSupportedPlatformsChecks } from "./supported-platforms-checks.js";
import { runSystemFreeHeapChecks } from "./system-freeheap-checks.js";
import { runTemplateCodegenGuardChecks } from "./template-codegen-guard-checks.js";
import { runTemplateInterpolationChecks } from "./template-interpolation-checks.js";
import { runTemplateLiteralChecks } from "./template-literal-checks.js";
import { runToolingChecks } from "./tooling-checks.js";
import { runMonitorStateChecks } from "./unit-checks.js";
import { runUnusedParameterChecks } from "./unused-parameters-checks.js";
import { runUnusedScopeChecks } from "./unused-scope-checks.js";
import { runVscodeIndentationChecks } from "./vscode-indentation-checks.js";
import { runVscodeQuickSuggestionsChecks } from "./vscode-quick-suggestions-checks.js";
import { runWordSizeChecks } from "./word-size-checks.js";

const buildLanguageResults = (updateSnapshots) => {
	const results = [];

	for (const { fileName, snapshotPath, content } of listLanguageSnapshots()) {
		const status = processSnapshotFile(snapshotPath, content, updateSnapshots);
		results.push({
			label: `${LANGUAGE_DIRECTORY_NAME}/${fileName}`,
			...status,
		});
	}

	return results;
};

const buildFormatterResults = (temporaryDirectory, updateSnapshots) => {
	const results = [];
	const formatterCopiesDirectory = join(
		temporaryDirectory,
		FORMATTER_COPIES_DIRECTORY_NAME,
	);

	for (const {
		snapshotName,
		snapshotPath,
		content,
	} of listFormatterSnapshots()) {
		const copyPath = join(formatterCopiesDirectory, snapshotName);
		mkdirSync(dirname(copyPath), { recursive: true });
		writeFileSync(copyPath, content, UTF8);
		const status = processSnapshotFile(snapshotPath, content, updateSnapshots);
		results.push({
			label: `${FORMATTER_DIRECTORY_NAME}/${snapshotName}`,
			...status,
		});
	}

	return results;
};

const buildCategoryResults = async (
	projectDirectory,
	platformName,
	snapshotsDirectory,
	category,
	updateSnapshots,
) => {
	const results = [];

	for (const entryFile of listEntryFiles(
		listTestDirectory(platformName, category),
	)) {
		await buildEntry(projectDirectory, platformName, entryFile);
		const status = snapshotBuild(
			snapshotsDirectory,
			projectDirectory,
			platformName,
			entryFile,
			category,
			updateSnapshots,
		);
		results.push({
			label: `${platformName}/${category}/${entryFile}`,
			...status,
		});
	}

	return results;
};

const buildPlatformResults = async (
	platformName,
	temporaryDirectory,
	updateSnapshots,
) => {
	const sourceDirectory = join(TEST_SOURCES_DIRECTORY, platformName);
	const projectDirectory = await createProject(
		temporaryDirectory,
		platformName,
	);
	const snapshotsDirectory = join(sourceDirectory, SNAPSHOT_DIRECTORY_NAME);

	if (updateSnapshots) {
		rmSync(snapshotsDirectory, { recursive: true, force: true });
	}

	for (const category of listCategories()) {
		copyEntryFiles(listTestDirectory(platformName, category), projectDirectory);
	}

	const groupResults = [];
	for (const category of listCategories()) {
		groupResults.push(
			...(await buildCategoryResults(
				projectDirectory,
				platformName,
				snapshotsDirectory,
				category,
				updateSnapshots,
			)),
		);
	}

	return groupResults;
};

const collectMismatches = (results, mismatches) => {
	for (const result of results) {
		if (result.status === SNAPSHOT_STATUS.mismatch) {
			mismatches.push(result.label);
		}
	}
};

export const run = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), SNAPSHOT_TEMP_DIRECTORY_PREFIX),
	);
	const updateSnapshots = process.argv.includes(UPDATE_SNAPSHOTS_FLAG);
	const mismatches = [];

	const unitCheckResults = runMonitorStateChecks();
	reportUnitChecks(MONITOR_STATE_UNIT_CHECKS_GROUP, unitCheckResults);
	collectMismatches(unitCheckResults, mismatches);

	const coreSurfaceResults = runCoreSurfaceChecks();
	reportUnitChecks(CORE_SURFACE_UNIT_CHECKS_GROUP, coreSurfaceResults);
	collectMismatches(coreSurfaceResults, mismatches);

	const systemFreeHeapResults = runSystemFreeHeapChecks();
	reportUnitChecks(SYSTEM_FREEHEAP_UNIT_CHECKS_GROUP, systemFreeHeapResults);
	collectMismatches(systemFreeHeapResults, mismatches);

	const cpp11HeaderResults = runCpp11HeaderChecks();
	reportUnitChecks(CPP11_HEADER_UNIT_CHECKS_GROUP, cpp11HeaderResults);
	collectMismatches(cpp11HeaderResults, mismatches);

	const hostCoreSourcesResults = await runHostCoreSourcesChecks();
	reportUnitChecks(HOST_CORE_SOURCES_UNIT_CHECKS_GROUP, hostCoreSourcesResults);
	collectMismatches(hostCoreSourcesResults, mismatches);

	const toolingResults = await runToolingChecks();
	reportUnitChecks(TOOLING_UNIT_CHECKS_GROUP, toolingResults);
	collectMismatches(toolingResults, mismatches);

	const cyclesFlagResults = await runCyclesFlagChecks();
	reportUnitChecks(CYCLES_FLAG_UNIT_CHECKS_GROUP, cyclesFlagResults);
	collectMismatches(cyclesFlagResults, mismatches);

	const docGeneratorResults = runDocGeneratorChecks();
	reportUnitChecks(DOC_GENERATOR_UNIT_CHECKS_GROUP, docGeneratorResults);
	collectMismatches(docGeneratorResults, mismatches);

	const configIncludeResults = await runConfigIncludeChecks();
	reportUnitChecks(CONFIG_INCLUDE_UNIT_CHECKS_GROUP, configIncludeResults);
	collectMismatches(configIncludeResults, mismatches);

	const codegenHermeticResults = await runCodegenHermeticChecks();
	reportUnitChecks(CODEGEN_HERMETIC_UNIT_CHECKS_GROUP, codegenHermeticResults);
	collectMismatches(codegenHermeticResults, mismatches);

	const asyncLocalResults = runAsyncLocalChecks();
	reportUnitChecks(ASYNC_LOCAL_TYPES_UNIT_CHECKS_GROUP, asyncLocalResults);
	collectMismatches(asyncLocalResults, mismatches);

	const asyncIntermediateResults = await runAsyncIntermediateChecks();
	reportUnitChecks(
		ASYNC_INTERMEDIATE_UNIT_CHECKS_GROUP,
		asyncIntermediateResults,
	);
	collectMismatches(asyncIntermediateResults, mismatches);

	const asyncTaskTypeResults = runAsyncTaskTypeChecks();
	reportUnitChecks(ASYNC_TASK_TYPE_UNIT_CHECKS_GROUP, asyncTaskTypeResults);
	collectMismatches(asyncTaskTypeResults, mismatches);

	const eventLoopResults = runEventLoopChecks();
	reportUnitChecks(EVENT_LOOP_UNIT_CHECKS_GROUP, eventLoopResults);
	collectMismatches(eventLoopResults, mismatches);

	const benchMetricsResults = runBenchMetricsChecks();
	reportUnitChecks(BENCH_UNIT_CHECKS_GROUP, benchMetricsResults);
	collectMismatches(benchMetricsResults, mismatches);

	const memberAccessResults = runMemberAccessChecks();
	reportUnitChecks(MEMBER_ACCESS_UNIT_CHECKS_GROUP, memberAccessResults);
	collectMismatches(memberAccessResults, mismatches);

	const narrowingMemberResults = runNarrowingMemberChecks();
	reportUnitChecks(MEMBER_ACCESS_UNIT_CHECKS_GROUP, narrowingMemberResults);
	collectMismatches(narrowingMemberResults, mismatches);

	const returnInferenceResults = runReturnInferenceChecks();
	reportUnitChecks(RETURN_INFERENCE_UNIT_CHECKS_GROUP, returnInferenceResults);
	collectMismatches(returnInferenceResults, mismatches);

	const naturalInferenceResults = await runNaturalInferenceChecks();
	reportUnitChecks(
		NATURAL_INFERENCE_UNIT_CHECKS_GROUP,
		naturalInferenceResults,
	);
	collectMismatches(naturalInferenceResults, mismatches);

	const methodArgumentResults = runMethodArgumentChecks();
	reportUnitChecks(METHOD_ARGUMENT_UNIT_CHECKS_GROUP, methodArgumentResults);
	collectMismatches(methodArgumentResults, mismatches);

	const callTargetResults = await runCallTargetChecks();
	reportUnitChecks(CALL_TARGET_UNIT_CHECKS_GROUP, callTargetResults);
	collectMismatches(callTargetResults, mismatches);

	const unusedScopeResults = runUnusedScopeChecks();
	reportUnitChecks(UNUSED_SCOPE_UNIT_CHECKS_GROUP, unusedScopeResults);
	collectMismatches(unusedScopeResults, mismatches);

	const unusedParameterResults = runUnusedParameterChecks();
	reportUnitChecks(UNUSED_PARAMETERS_UNIT_CHECKS_GROUP, unusedParameterResults);
	collectMismatches(unusedParameterResults, mismatches);

	const entryPointResults = runEntryPointChecks();
	reportUnitChecks(ENTRY_POINT_UNIT_CHECKS_GROUP, entryPointResults);
	collectMismatches(entryPointResults, mismatches);

	const functionTypeParserResults = runFunctionTypeParserChecks();
	reportUnitChecks(
		FUNCTION_TYPE_PARSER_UNIT_CHECKS_GROUP,
		functionTypeParserResults,
	);
	collectMismatches(functionTypeParserResults, mismatches);

	const cliProjectResults = await runCliProjectChecks();
	reportUnitChecks(CLI_PROJECT_UNIT_CHECKS_GROUP, cliProjectResults);
	collectMismatches(cliProjectResults, mismatches);

	const closureFactoryResults = runClosureFactoryChecks();
	reportUnitChecks(CLOSURE_FACTORY_UNIT_CHECKS_GROUP, closureFactoryResults);
	collectMismatches(closureFactoryResults, mismatches);

	const codegenLibraryPrototypeResults = runCodegenLibraryPrototypeChecks();
	reportUnitChecks(
		CODEGEN_LIBRARY_PROTOTYPE_UNIT_CHECKS_GROUP,
		codegenLibraryPrototypeResults,
	);
	collectMismatches(codegenLibraryPrototypeResults, mismatches);

	const anonymousFunctionHoistResults = runAnonymousFunctionHoistChecks();
	reportUnitChecks(
		ANONYMOUS_FUNCTION_HOIST_UNIT_CHECKS_GROUP,
		anonymousFunctionHoistResults,
	);
	collectMismatches(anonymousFunctionHoistResults, mismatches);

	const shadowingCodegenResults = await runShadowingCodegenChecks();
	reportUnitChecks(
		SHADOWING_CODEGEN_UNIT_CHECKS_GROUP,
		shadowingCodegenResults,
	);
	collectMismatches(shadowingCodegenResults, mismatches);

	const lintPolicyResults = runLintPolicyChecks();
	reportUnitChecks(LINT_POLICY_UNIT_CHECKS_GROUP, lintPolicyResults);
	collectMismatches(lintPolicyResults, mismatches);

	const registryDocCommentResults = runRegistryDocCommentChecks();
	reportUnitChecks(
		REGISTRY_DOC_COMMENT_UNIT_CHECKS_GROUP,
		registryDocCommentResults,
	);
	collectMismatches(registryDocCommentResults, mismatches);

	const registryEnumResolutionResults = runRegistryEnumResolutionChecks();
	reportUnitChecks(
		REGISTRY_ENUM_RESOLUTION_UNIT_CHECKS_GROUP,
		registryEnumResolutionResults,
	);
	collectMismatches(registryEnumResolutionResults, mismatches);

	const registryInt128NegationResults = runRegistryInt128NegationChecks();
	reportUnitChecks(
		REGISTRY_INT128_NEGATION_UNIT_CHECKS_GROUP,
		registryInt128NegationResults,
	);
	collectMismatches(registryInt128NegationResults, mismatches);

	const registryPostInstallResults = runRegistryPostInstallChecks();
	reportUnitChecks(
		REGISTRY_POST_INSTALL_UNIT_CHECKS_GROUP,
		registryPostInstallResults,
	);
	collectMismatches(registryPostInstallResults, mismatches);

	const registryIntTypeParityResults = runRegistryIntTypeParityChecks();
	reportUnitChecks(
		REGISTRY_INT_TYPE_PARITY_UNIT_CHECKS_GROUP,
		registryIntTypeParityResults,
	);
	collectMismatches(registryIntTypeParityResults, mismatches);

	const posixStrategyResults = await runPosixStrategyChecks();
	reportUnitChecks(POSIX_STRATEGY_UNIT_CHECKS_GROUP, posixStrategyResults);
	collectMismatches(posixStrategyResults, mismatches);

	const consoleResults = await runConsoleChecks();
	reportUnitChecks(CONSOLE_UNIT_CHECKS_GROUP, consoleResults);
	collectMismatches(consoleResults, mismatches);

	const registryCoreParityResults = runRegistryCoreParityChecks();
	reportUnitChecks(
		REGISTRY_CORE_PARITY_UNIT_CHECKS_GROUP,
		registryCoreParityResults,
	);
	collectMismatches(registryCoreParityResults, mismatches);

	const sharedConstantsResults = await runSharedConstantsChecks();
	reportUnitChecks(SHARED_CONSTANTS_UNIT_CHECKS_GROUP, sharedConstantsResults);
	collectMismatches(sharedConstantsResults, mismatches);

	const numericConversionResults = await runNumericConversionChecks();
	reportUnitChecks(
		NUMERIC_CONVERSION_UNIT_CHECKS_GROUP,
		numericConversionResults,
	);
	collectMismatches(numericConversionResults, mismatches);

	const numericInvariantResults = await runNumericInvariantChecks();
	reportUnitChecks(
		NUMERIC_INVARIANTS_UNIT_CHECKS_GROUP,
		numericInvariantResults,
	);
	collectMismatches(numericInvariantResults, mismatches);

	const wordSizeResults = runWordSizeChecks();
	reportUnitChecks(WORD_SIZE_UNIT_CHECKS_GROUP, wordSizeResults);
	collectMismatches(wordSizeResults, mismatches);

	const castContextResults = runCastContextChecks();
	reportUnitChecks(CAST_CONTEXT_UNIT_CHECKS_GROUP, castContextResults);
	collectMismatches(castContextResults, mismatches);

	const vscodeIndentationResults = runVscodeIndentationChecks();
	reportUnitChecks(
		VSCODE_INDENTATION_UNIT_CHECKS_GROUP,
		vscodeIndentationResults,
	);
	collectMismatches(vscodeIndentationResults, mismatches);

	const vscodeQuickSuggestionsResults = runVscodeQuickSuggestionsChecks();
	reportUnitChecks(
		VSCODE_QUICK_SUGGESTIONS_UNIT_CHECKS_GROUP,
		vscodeQuickSuggestionsResults,
	);
	collectMismatches(vscodeQuickSuggestionsResults, mismatches);

	const stm32ParallelCompileResults = await runStm32ParallelCompileChecks();
	reportUnitChecks(
		REGISTRY_STM32_PARALLEL_COMPILE_UNIT_CHECKS_GROUP,
		stm32ParallelCompileResults,
	);
	collectMismatches(stm32ParallelCompileResults, mismatches);

	const stm32FirmwareResults = await runStm32FirmwareChecks();
	reportUnitChecks(STM32_FIRMWARE_UNIT_CHECKS_GROUP, stm32FirmwareResults);
	collectMismatches(stm32FirmwareResults, mismatches);

	const stm32CubeIdeResults = await runCubeIdeChecks();
	reportUnitChecks(STM32_CUBEIDE_UNIT_CHECKS_GROUP, stm32CubeIdeResults);
	collectMismatches(stm32CubeIdeResults, mismatches);

	const stm32DoctorResults = await runStm32DoctorChecks();
	reportUnitChecks(STM32_DOCTOR_UNIT_CHECKS_GROUP, stm32DoctorResults);
	collectMismatches(stm32DoctorResults, mismatches);

	const stm32ToolchainResults = runStm32ToolchainChecks();
	reportUnitChecks(STM32_TOOLCHAIN_UNIT_CHECKS_GROUP, stm32ToolchainResults);
	collectMismatches(stm32ToolchainResults, mismatches);

	const supportedPlatformsResults = await runSupportedPlatformsChecks();
	reportUnitChecks(
		SUPPORTED_PLATFORMS_UNIT_CHECKS_GROUP,
		supportedPlatformsResults,
	);
	collectMismatches(supportedPlatformsResults, mismatches);

	const templateLiteralResults = runTemplateLiteralChecks();
	reportUnitChecks(TEMPLATE_LITERAL_UNIT_CHECKS_GROUP, templateLiteralResults);
	collectMismatches(templateLiteralResults, mismatches);

	const templateInterpolationResults = runTemplateInterpolationChecks();
	reportUnitChecks(
		TEMPLATE_LITERAL_UNIT_CHECKS_GROUP,
		templateInterpolationResults,
	);
	collectMismatches(templateInterpolationResults, mismatches);

	const templateCodegenGuardResults = await runTemplateCodegenGuardChecks();
	reportUnitChecks(
		TEMPLATE_CODEGEN_GUARD_UNIT_CHECKS_GROUP,
		templateCodegenGuardResults,
	);
	collectMismatches(templateCodegenGuardResults, mismatches);

	const lspHoverResults = await runLspHoverChecks();
	reportUnitChecks(LSP_HOVER_UNIT_CHECKS_GROUP, lspHoverResults);
	collectMismatches(lspHoverResults, mismatches);

	const lspString2Results = await runLspString2Checks();
	reportUnitChecks(LSP_HOVER_UNIT_CHECKS_GROUP, lspString2Results);
	collectMismatches(lspString2Results, mismatches);

	const lspSerial2Results = await runLspSerial2Checks();
	reportUnitChecks(LSP_HOVER_UNIT_CHECKS_GROUP, lspSerial2Results);
	collectMismatches(lspSerial2Results, mismatches);

	const lspString3Results = await runLspString3Checks();
	reportUnitChecks(LSP_HOVER_UNIT_CHECKS_GROUP, lspString3Results);
	collectMismatches(lspString3Results, mismatches);

	const lspInterruptResults = await runLspInterruptChecks();
	reportUnitChecks(LSP_HOVER_UNIT_CHECKS_GROUP, lspInterruptResults);
	collectMismatches(lspInterruptResults, mismatches);

	const lspUnionResults = await runLspUnionChecks();
	reportUnitChecks(LSP_DIAGNOSTICS_UNIT_CHECKS_GROUP, lspUnionResults);
	collectMismatches(lspUnionResults, mismatches);

	const lspStrictEqualityResults = await runLspStrictEqualityChecks();
	reportUnitChecks(LSP_DIAGNOSTICS_UNIT_CHECKS_GROUP, lspStrictEqualityResults);
	collectMismatches(lspStrictEqualityResults, mismatches);

	const lspDiagnosticsResults = await runLspDiagnosticsChecks();
	reportUnitChecks(LSP_DIAGNOSTICS_UNIT_CHECKS_GROUP, lspDiagnosticsResults);
	collectMismatches(lspDiagnosticsResults, mismatches);

	const lspPrefixDiagnosticsResults = await runLspPrefixDiagnosticsChecks();
	reportUnitChecks(
		LSP_DIAGNOSTICS_UNIT_CHECKS_GROUP,
		lspPrefixDiagnosticsResults,
	);
	collectMismatches(lspPrefixDiagnosticsResults, mismatches);

	const lspObjectCycleResults = await runLspObjectCycleChecks();
	reportUnitChecks(LSP_DIAGNOSTICS_UNIT_CHECKS_GROUP, lspObjectCycleResults);
	collectMismatches(lspObjectCycleResults, mismatches);

	const lspWireResults = await runLspWireChecks();
	reportUnitChecks(LSP_HOVER_UNIT_CHECKS_GROUP, lspWireResults);
	collectMismatches(lspWireResults, mismatches);

	const lspWireSlaveResults = await runLspWireSlaveChecks();
	reportUnitChecks(LSP_HOVER_UNIT_CHECKS_GROUP, lspWireSlaveResults);
	collectMismatches(lspWireSlaveResults, mismatches);

	const flashStringResults = await runFlashStringChecks();
	reportUnitChecks(FLASH_STRING_UNIT_CHECKS_GROUP, flashStringResults);
	collectMismatches(flashStringResults, mismatches);

	const modulePathAliasResults = await runModulePathAliasChecks();
	reportUnitChecks(MODULE_PATH_ALIAS_UNIT_CHECKS_GROUP, modulePathAliasResults);
	collectMismatches(modulePathAliasResults, mismatches);

	const localModuleAliasResults = await runLocalModuleAliasChecks();
	reportUnitChecks(
		LOCAL_MODULE_ALIAS_UNIT_CHECKS_GROUP,
		localModuleAliasResults,
	);
	collectMismatches(localModuleAliasResults, mismatches);

	const localModuleLibraryIncludeResults =
		await runLocalModuleLibraryIncludeChecks();
	reportUnitChecks(
		LOCAL_MODULE_LIBRARY_INCLUDE_UNIT_CHECKS_GROUP,
		localModuleLibraryIncludeResults,
	);
	collectMismatches(localModuleLibraryIncludeResults, mismatches);

	const localModuleAsyncResults = await runLocalModuleAsyncChecks();
	reportUnitChecks(
		LOCAL_MODULE_ASYNC_UNIT_CHECKS_GROUP,
		localModuleAsyncResults,
	);
	collectMismatches(localModuleAsyncResults, mismatches);

	const localModuleAwaitResults = await runLocalModuleAwaitChecks();
	reportUnitChecks(
		LOCAL_MODULE_AWAIT_UNIT_CHECKS_GROUP,
		localModuleAwaitResults,
	);
	collectMismatches(localModuleAwaitResults, mismatches);

	const localModuleHandleResults = await runLocalModuleHandleChecks();
	reportUnitChecks(
		LOCAL_MODULE_HANDLE_UNIT_CHECKS_GROUP,
		localModuleHandleResults,
	);
	collectMismatches(localModuleHandleResults, mismatches);

	const localModuleEnumIdentityResults =
		await runLocalModuleEnumIdentityChecks();
	reportUnitChecks(
		LOCAL_MODULE_ENUM_IDENTITY_UNIT_CHECKS_GROUP,
		localModuleEnumIdentityResults,
	);
	collectMismatches(localModuleEnumIdentityResults, mismatches);

	const localModuleSingletonIdentityResults =
		await runLocalModuleSingletonIdentityChecks();
	reportUnitChecks(
		LOCAL_MODULE_SINGLETON_IDENTITY_UNIT_CHECKS_GROUP,
		localModuleSingletonIdentityResults,
	);
	collectMismatches(localModuleSingletonIdentityResults, mismatches);

	const lspCompletionResults = runLspCompletionChecks();
	reportUnitChecks(LSP_COMPLETION_UNIT_CHECKS_GROUP, lspCompletionResults);
	collectMismatches(lspCompletionResults, mismatches);

	const lspDefinitionResults = runLspDefinitionChecks();
	reportUnitChecks(LSP_DEFINITION_UNIT_CHECKS_GROUP, lspDefinitionResults);
	collectMismatches(lspDefinitionResults, mismatches);

	const platformNames = listPlatformNames();
	const parityErrors = validatePlatformTestParity(platformNames);
	if (parityErrors.length > 0) {
		for (const error of parityErrors) {
			process.stderr.write(`${RED_CROSS} ${error}\n`);
		}
		process.exit(1);
	}

	try {
		const languageResults = buildLanguageResults(updateSnapshots);
		printGroupStatus(LANGUAGE_DIRECTORY_NAME, languageResults);
		collectMismatches(languageResults, mismatches);

		const formatterResults = buildFormatterResults(
			temporaryDirectory,
			updateSnapshots,
		);
		printGroupStatus(FORMATTER_DIRECTORY_NAME, formatterResults);
		collectMismatches(formatterResults, mismatches);

		for (const platformName of platformNames) {
			const groupResults = await buildPlatformResults(
				platformName,
				temporaryDirectory,
				updateSnapshots,
			);
			printGroupStatus(platformName, groupResults);
			collectMismatches(groupResults, mismatches);
		}
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}

	if (mismatches.length > 0) {
		process.stderr.write(
			`${RED_CROSS} ${mismatches.length} snapshot(s) out of date\n`,
		);
		process.exit(1);
	}
	process.stdout.write(`${GREEN_CHECK} All snapshots up to date\n`);
};
