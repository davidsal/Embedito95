// Shared plumbing for the C++ host runners (runtime-test.js, codegen-run,
// codegen-bench and codegen-leak): repository/package paths, the host compiler
// selection and the helpers that list scenarios, collect host-linkable core
// sources, run a compiled binary and clean up a temp dir.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	BUILD_DIRECTORY_NAME,
	CORE_LIBRARIES_DIRECTORY_NAME,
} from "embedito95-core";

const MODULE_DIRECTORY = dirname(fileURLToPath(import.meta.url));

export const PACKAGE_DIRECTORY = MODULE_DIRECTORY;
export const REPOSITORY_ROOT = resolve(MODULE_DIRECTORY, "..", "..");
export const CLI_PATH = join(
	REPOSITORY_ROOT,
	"packages",
	"cli",
	"src",
	"cli.js",
);
export const COMPILER = process.env.E95_CXX || "clang++";
export const TESTER_PLATFORM_NAME = "arduino-nano";
export const TESTERS_DIRECTORY = join(
	PACKAGE_DIRECTORY,
	"testers",
	TESTER_PLATFORM_NAME,
);

export const CPP_STANDARD_ARGUMENT = "-std=c++17";
export const SANITIZER_ARGUMENTS = "-fsanitize=address,undefined";
export const FRAME_POINTER_ARGUMENT = "-fno-omit-frame-pointer";
export const INCLUDE_ARGUMENT = "-I";
export const OUTPUT_ARGUMENT = "-o";

export const ENTRY_EXTENSION = ".e95";
export const ENTRY_SUFFIX_PATTERN = /\.e95$/;

export const listScenarios = (directory) => {
	return readdirSync(directory).filter((file) => {
		return file.endsWith(ENTRY_EXTENSION);
	});
};

const CORE_SOURCE_EXTENSION = ".cpp";
// Core library sources are generated from platform templates, and only some of
// them are host-linkable: they define plain C++ symbols. The rest are excluded
// on purpose (`system.cpp` needs `__heap_start`/`__brkval`; `string.cpp`,
// `servo_hardware.cpp` and `serial.cpp` pull AVR/Arduino headers), so the host
// fixtures never glob all of `core/`. `i2c` must be listed here because its
// header declares `activeSlaveBody` as `extern` while the definition lives in
// `core_i2c.cpp`; without it the host link fails with an undefined symbol.
const HOST_LINKABLE_CORE_LIBRARY_NAMES = ["type", "i2c"];

export const listFilesByExtension = (directory, extension) => {
	const results = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const filePath = join(directory, entry.name);
		if (entry.isDirectory()) {
			results.push(...listFilesByExtension(filePath, extension));
		} else if (entry.name.endsWith(extension)) {
			results.push(filePath);
		}
	}
	// `readdirSync` order is not stable across platforms or file systems, so the
	// final array is sorted to keep the core source list deterministic. Sorting
	// the fully accumulated array (not each level) gives a global order even when
	// the recursion walks sibling directories in different orders.
	return results.sort();
};

export const listHostCoreSources = (projectDirectory) => {
	const coreDirectory = join(projectDirectory, CORE_LIBRARIES_DIRECTORY_NAME);
	const sources = [];
	for (const libraryName of HOST_LINKABLE_CORE_LIBRARY_NAMES) {
		const buildDirectory = join(
			coreDirectory,
			libraryName,
			BUILD_DIRECTORY_NAME,
		);
		if (!existsSync(buildDirectory)) {
			continue;
		}
		sources.push(
			...listFilesByExtension(buildDirectory, CORE_SOURCE_EXTENSION),
		);
	}
	return sources;
};

export const runCompiledBinary = (binary, options) => {
	try {
		execFileSync(binary, [], options);
	} finally {
		if (existsSync(binary)) {
			rmSync(binary);
		}
	}
};

export const withTemporaryDirectory = (prefix, callback) => {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	try {
		return callback(directory);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
};

// Async variant for suites that provision their project template with the async
// `createProject` helper before running the (synchronous) scenarios.
export const withTemporaryDirectoryAsync = async (prefix, callback) => {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	try {
		return await callback(directory);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
};

// Runs every scenario, printing PASS/FAIL per label and returning the failed
// labels so the caller can exit with the right status after cleaning up.
export const runScenarioSuite = ({
	scenarios,
	runScenario,
	passSuffix = "",
}) => {
	const failures = [];
	for (const scenario of scenarios) {
		const label = scenario.replace(ENTRY_SUFFIX_PATTERN, "");
		console.log(`\n=== ${label} ===`);
		try {
			runScenario(scenario);
			console.log(`PASS ${label}${passSuffix}`);
		} catch (error) {
			failures.push(label);
			console.error(`FAIL ${label}`);
			console.error(error?.stderr?.toString() ?? error);
		}
	}
	return failures;
};
