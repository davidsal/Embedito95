// Shared discovery of the ARM bare-metal toolchain and the CMSIS/LL firmware
// headers used by the executable STM32 checks (compile-check-probes.js and the
// stm32-*-check.js modules). Keeping the lookup in one place means every check
// skips under exactly the same toolchain conditions and cannot drift apart.
// Compiler precedence: E95_ARM_NONE_EABI_GXX, then PATH, then CubeIDE.
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { shared } from "embedito95-core";
import { PACKAGE_DIRECTORY } from "./runner-harness.js";

export const ARM_COMPILER_NAME = shared.ARM_COMPILER_EXECUTABLE;
export const COMPILER_OVERRIDE_ENVIRONMENT_KEY = "E95_ARM_NONE_EABI_GXX";
export const CPP_STANDARD_ARGUMENT = "-std=c++17";
export const SYNTAX_ONLY_ARGUMENT = "-fsyntax-only";
export const MCU_DEFINE_ARGUMENT = "-DSTM32F103xB";
export const CPU_ARGUMENTS = ["-mcpu=cortex-m3", "-mthumb"];
export const INCLUDE_ARGUMENT = "-I";

export const STM32_SNAPSHOT_DIRECTORY = join(
	PACKAGE_DIRECTORY,
	"src",
	"stm32-bluepill",
	"snapshots",
	"engine",
);
export const TYPE_INCLUDE_DIRECTORY = join(STM32_SNAPSHOT_DIRECTORY, "type");

const FIRMWARE_INCLUDE_PATHS = [
	join("Drivers", "CMSIS", "Include"),
	join("Drivers", "CMSIS", "Device", "ST", "STM32F1xx", "Include"),
	join("Drivers", "STM32F1xx_HAL_Driver", "Inc"),
];

const isExecutableFile = (filePath) => {
	try {
		accessSync(filePath, constants.X_OK);
		return true;
	} catch {
		return false;
	}
};

const findCompilerInPath = ({ environment, isExecutable }) => {
	const pathEntries = (environment.PATH ?? "").split(delimiter).filter(Boolean);
	const compilerPath = pathEntries
		.map((directory) => {
			return join(directory, ARM_COMPILER_NAME);
		})
		.find(isExecutable);

	return compilerPath ?? null;
};

// The environment, the executable probe and the CubeIDE locator are injected
// so stm32-toolchain-checks.js pins the precedence order without touching the
// real filesystem or running any ARM binary.
export const findStm32Compiler = ({
	environment = process.env,
	isExecutable = isExecutableFile,
	findToolchain = shared.findStm32Toolchain,
} = {}) => {
	const configuredCompiler = environment[COMPILER_OVERRIDE_ENVIRONMENT_KEY];

	if (configuredCompiler && isExecutable(configuredCompiler)) {
		return configuredCompiler;
	}

	const pathCompiler = findCompilerInPath({ environment, isExecutable });

	if (pathCompiler) {
		return pathCompiler;
	}

	const cubeIdeBinDirectory = findToolchain();

	if (!cubeIdeBinDirectory) {
		return null;
	}

	const cubeIdeCompiler = join(cubeIdeBinDirectory, ARM_COMPILER_NAME);

	return isExecutable(cubeIdeCompiler) ? cubeIdeCompiler : null;
};

export const findFirmwareRoot = ({
	findFirmwareCache = shared.findStm32FirmwareCache,
} = {}) => {
	return findFirmwareCache();
};

const buildFirmwareIncludeArguments = ({ firmwareRoot }) => {
	if (!firmwareRoot) {
		return [];
	}

	return FIRMWARE_INCLUDE_PATHS.flatMap((relativePath) => {
		return [INCLUDE_ARGUMENT, join(firmwareRoot, relativePath)];
	});
};

export const buildCompilerArguments = ({
	sourceFile,
	firmwareRoot,
	includeDirectories = [TYPE_INCLUDE_DIRECTORY],
}) => {
	return [
		CPP_STANDARD_ARGUMENT,
		SYNTAX_ONLY_ARGUMENT,
		MCU_DEFINE_ARGUMENT,
		...CPU_ARGUMENTS,
		...includeDirectories.flatMap((directory) => {
			return [INCLUDE_ARGUMENT, directory];
		}),
		...buildFirmwareIncludeArguments({ firmwareRoot }),
		sourceFile,
	];
};
