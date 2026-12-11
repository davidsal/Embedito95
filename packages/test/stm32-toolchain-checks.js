// Hermetic checks for the shared ARM toolchain and firmware resolvers (F-610).
// The environment, the executable probe and the `shared` locators are
// injected, so the precedence order stays pinned without touching the real
// filesystem or running any ARM binary.
import { readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UTF8 } from "embedito95-core";
import { expectEqual } from "./reporting.js";
import {
	ARM_COMPILER_NAME,
	COMPILER_OVERRIDE_ENVIRONMENT_KEY,
	findFirmwareRoot,
	findStm32Compiler,
} from "./stm32-toolchain.js";

const MODULE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const TOOLCHAIN_MODULE_PATH = join(MODULE_DIRECTORY, "stm32-toolchain.js");
const PLATFORMIO_MARKER_PATTERN = /platformio/i;
const OVERRIDE_DIRECTORY = join("/override", "bin");
const OVERRIDE_COMPILER_PATH = join(OVERRIDE_DIRECTORY, ARM_COMPILER_NAME);
const FIRST_PATH_DIRECTORY = join("/first", "bin");
const SECOND_PATH_DIRECTORY = join("/second", "bin");
const CUBEIDE_BIN_DIRECTORY = join("/cubeide", "bin");
const CUBEIDE_COMPILER_PATH = join(CUBEIDE_BIN_DIRECTORY, ARM_COMPILER_NAME);
const FIRMWARE_CACHE_PATH = join("/cache", "STM32Cube_FW_F1");
const EMPTY_PATH = [];
const NO_BIN_DIRECTORY = null;
const NO_FIRMWARE_CACHE = null;
const ZERO_CALLS = 0;
const ONE_CALL = 1;
const FIRST_PROBED_PATH_INDEX = 0;

const createExecutableProbe = ({ executablePaths = [] } = {}) => {
	const probedPaths = [];
	const isExecutable = (filePath) => {
		probedPaths.push(filePath);
		return executablePaths.includes(filePath);
	};

	return { isExecutable, probedPaths };
};

const createToolchainLocator = ({ binDirectory = NO_BIN_DIRECTORY } = {}) => {
	const calls = { count: ZERO_CALLS };
	const findToolchain = () => {
		calls.count += 1;
		return binDirectory;
	};

	return { calls, findToolchain };
};

const createFirmwareCacheLocator = ({ cachePath = NO_FIRMWARE_CACHE } = {}) => {
	const calls = { count: ZERO_CALLS };
	const findFirmwareCache = () => {
		calls.count += 1;
		return cachePath;
	};

	return { calls, findFirmwareCache };
};

const createEnvironment = ({ override = "", pathEntries = EMPTY_PATH }) => {
	const environment = { PATH: pathEntries.join(delimiter) };
	environment[COMPILER_OVERRIDE_ENVIRONMENT_KEY] = override;

	return environment;
};

const checkCompilerOverrideWins = () => {
	const probe = createExecutableProbe({
		executablePaths: [
			OVERRIDE_COMPILER_PATH,
			join(FIRST_PATH_DIRECTORY, ARM_COMPILER_NAME),
		],
	});
	const toolchain = createToolchainLocator({
		binDirectory: CUBEIDE_BIN_DIRECTORY,
	});
	const compiler = findStm32Compiler({
		environment: createEnvironment({
			override: OVERRIDE_COMPILER_PATH,
			pathEntries: [FIRST_PATH_DIRECTORY],
		}),
		isExecutable: probe.isExecutable,
		findToolchain: toolchain.findToolchain,
	});

	return [
		expectEqual(
			"toolchain compiler uses a valid E95_ARM_NONE_EABI_GXX override",
			compiler,
			OVERRIDE_COMPILER_PATH,
		),
		expectEqual(
			"toolchain compiler probes only the override when it is valid",
			probe.probedPaths.length,
			ONE_CALL,
		),
		expectEqual(
			"toolchain compiler does not look for CubeIDE when the override is valid",
			toolchain.calls.count,
			ZERO_CALLS,
		),
	];
};

const checkCompilerIgnoresNonExecutableOverride = () => {
	const pathCompilerPath = join(FIRST_PATH_DIRECTORY, ARM_COMPILER_NAME);
	const probe = createExecutableProbe({
		executablePaths: [pathCompilerPath],
	});
	const toolchain = createToolchainLocator({
		binDirectory: CUBEIDE_BIN_DIRECTORY,
	});
	const compiler = findStm32Compiler({
		environment: createEnvironment({
			override: OVERRIDE_COMPILER_PATH,
			pathEntries: [FIRST_PATH_DIRECTORY],
		}),
		isExecutable: probe.isExecutable,
		findToolchain: toolchain.findToolchain,
	});

	const lonelyProbe = createExecutableProbe({
		executablePaths: [CUBEIDE_COMPILER_PATH],
	});
	const lonelyToolchain = createToolchainLocator({
		binDirectory: CUBEIDE_BIN_DIRECTORY,
	});
	const lonelyCompiler = findStm32Compiler({
		environment: createEnvironment({ override: OVERRIDE_COMPILER_PATH }),
		isExecutable: lonelyProbe.isExecutable,
		findToolchain: lonelyToolchain.findToolchain,
	});

	return [
		expectEqual(
			"toolchain compiler probes the override first",
			probe.probedPaths[FIRST_PROBED_PATH_INDEX],
			OVERRIDE_COMPILER_PATH,
		),
		expectEqual(
			"toolchain compiler ignores a non-executable override and keeps the order",
			compiler,
			pathCompilerPath,
		),
		expectEqual(
			"toolchain compiler ignores a non-executable override and falls back to CubeIDE",
			lonelyCompiler,
			CUBEIDE_COMPILER_PATH,
		),
		expectEqual(
			"toolchain compiler reaches CubeIDE after a non-executable override",
			lonelyToolchain.calls.count,
			ONE_CALL,
		),
	];
};

const checkCompilerPrefersPathOverCubeIde = () => {
	const secondPathCompiler = join(SECOND_PATH_DIRECTORY, ARM_COMPILER_NAME);
	const probe = createExecutableProbe({
		executablePaths: [secondPathCompiler],
	});
	const toolchain = createToolchainLocator({
		binDirectory: CUBEIDE_BIN_DIRECTORY,
	});
	const compiler = findStm32Compiler({
		environment: createEnvironment({
			pathEntries: [FIRST_PATH_DIRECTORY, SECOND_PATH_DIRECTORY],
		}),
		isExecutable: probe.isExecutable,
		findToolchain: toolchain.findToolchain,
	});

	return [
		expectEqual(
			"toolchain compiler takes the first executable compiler in PATH",
			compiler,
			secondPathCompiler,
		),
		expectEqual(
			"toolchain compiler probes PATH entries in order",
			probe.probedPaths[FIRST_PROBED_PATH_INDEX],
			join(FIRST_PATH_DIRECTORY, ARM_COMPILER_NAME),
		),
		expectEqual(
			"toolchain compiler does not look for CubeIDE when PATH has a compiler",
			toolchain.calls.count,
			ZERO_CALLS,
		),
	];
};

const checkCompilerFallsBackToCubeIde = () => {
	const probe = createExecutableProbe({
		executablePaths: [CUBEIDE_COMPILER_PATH],
	});
	const toolchain = createToolchainLocator({
		binDirectory: CUBEIDE_BIN_DIRECTORY,
	});
	const compiler = findStm32Compiler({
		environment: createEnvironment({}),
		isExecutable: probe.isExecutable,
		findToolchain: toolchain.findToolchain,
	});

	return [
		expectEqual(
			"toolchain compiler falls back to the CubeIDE toolchain without PATH",
			compiler,
			CUBEIDE_COMPILER_PATH,
		),
		expectEqual(
			"toolchain compiler queries CubeIDE once as the last resort",
			toolchain.calls.count,
			ONE_CALL,
		),
	];
};

const checkCompilerReturnsNullWhenNothingIsAvailable = () => {
	const probe = createExecutableProbe({});
	const toolchain = createToolchainLocator({});
	const compiler = findStm32Compiler({
		environment: createEnvironment({}),
		isExecutable: probe.isExecutable,
		findToolchain: toolchain.findToolchain,
	});

	const missingCompilerProbe = createExecutableProbe({});
	const missingCompilerToolchain = createToolchainLocator({
		binDirectory: CUBEIDE_BIN_DIRECTORY,
	});
	const missingCompiler = findStm32Compiler({
		environment: createEnvironment({}),
		isExecutable: missingCompilerProbe.isExecutable,
		findToolchain: missingCompilerToolchain.findToolchain,
	});

	return [
		expectEqual(
			"toolchain compiler returns null when no toolchain is found",
			compiler,
			null,
		),
		expectEqual(
			"toolchain compiler still consults CubeIDE before giving up",
			toolchain.calls.count,
			ONE_CALL,
		),
		expectEqual(
			"toolchain compiler returns null when the CubeIDE compiler is not executable",
			missingCompiler,
			null,
		),
	];
};

const checkFirmwareRootDelegatesToShared = () => {
	const firmwareCache = createFirmwareCacheLocator({
		cachePath: FIRMWARE_CACHE_PATH,
	});
	const firmwareRoot = findFirmwareRoot({
		findFirmwareCache: firmwareCache.findFirmwareCache,
	});

	const missingFirmwareCache = createFirmwareCacheLocator({});
	const missingFirmwareRoot = findFirmwareRoot({
		findFirmwareCache: missingFirmwareCache.findFirmwareCache,
	});

	return [
		expectEqual(
			"firmware root returns the shared firmware cache",
			firmwareRoot,
			FIRMWARE_CACHE_PATH,
		),
		expectEqual(
			"firmware root delegates to the shared cache exactly once",
			firmwareCache.calls.count,
			ONE_CALL,
		),
		expectEqual(
			"firmware root returns null without a shared cache",
			missingFirmwareRoot,
			null,
		),
		expectEqual(
			"firmware root does not fall back to a local cache",
			missingFirmwareCache.calls.count,
			ONE_CALL,
		),
	];
};

const checkPlatformIoBranchesStayRemoved = () => {
	const toolchainSource = readFileSync(TOOLCHAIN_MODULE_PATH, UTF8);
	const probe = createExecutableProbe({});
	const toolchain = createToolchainLocator({});
	const compiler = findStm32Compiler({
		environment: createEnvironment({}),
		isExecutable: probe.isExecutable,
		findToolchain: toolchain.findToolchain,
	});

	return [
		expectEqual(
			"toolchain module has no PlatformIO branch",
			PLATFORMIO_MARKER_PATTERN.test(toolchainSource),
			false,
		),
		expectEqual(
			"toolchain compiler does not fall back to a PlatformIO toolchain",
			compiler,
			null,
		),
	];
};

export const runStm32ToolchainChecks = () => {
	return [
		...checkCompilerOverrideWins(),
		...checkCompilerIgnoresNonExecutableOverride(),
		...checkCompilerPrefersPathOverCubeIde(),
		...checkCompilerFallsBackToCubeIde(),
		...checkCompilerReturnsNullWhenNothingIsAvailable(),
		...checkFirmwareRootDelegatesToShared(),
		...checkPlatformIoBranchesStayRemoved(),
	];
};
