// T-067 (mini task 30): the host runners link a hand-picked subset of the
// generated core sources (`listHostCoreSources`). Drifting that allowlist is
// dangerous in two directions: adding `core_system.cpp` breaks the host link
// (`__heap_start`/`__brkval` are AVR-only) and losing a source (or linking it
// twice) breaks the link with a missing or duplicate symbol. This check
// provisions a real project, asks the harness for the list it will compile and
// pins the expected contents plus its determinism.
//
// The project is created from tracked registry sources (same helper as the
// codegen suites), so the assertion runs against the real generated
// `core/<library>/build/core_<library>.cpp` tree, not a fixture.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	BUILD_DIRECTORY_NAME,
	CORE_LIBRARIES_DIRECTORY_NAME,
} from "embedito95-core";
import { HOST_CORE_SOURCES_TEMP_DIRECTORY_PREFIX } from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";
import { listHostCoreSources, TESTER_PLATFORM_NAME } from "./runner-harness.js";

// `type` renders these standalone translation units (there is no
// `core_type.cpp`: `core_type.h` is header-only).
const EXPECTED_TYPE_SOURCES = [
	"core_f64.cpp",
	"core_int128.cpp",
	"core_string.cpp",
];
const I2C_LIBRARY_NAME = "i2c";
const I2C_SOURCE_BASENAME = "core_i2c.cpp";
// The generated name carries the library prefix, but reject the bare form too
// so a future rename of the renderer cannot sneak the system unit back in.
const SYSTEM_SOURCE_PATTERN = /^(?:core_)?system\.cpp$/;
const VALID_SAMPLE_SOURCES = [
	join("/", "project", "core", "type", "build", "core_f64.cpp"),
	join("/", "project", "core", "type", "build", "core_int128.cpp"),
	join("/", "project", "core", "type", "build", "core_string.cpp"),
	join("/", "project", "core", "i2c", "build", "core_i2c.cpp"),
];

const basenamesOf = (sources) => {
	return sources.map((source) => {
		return basename(source);
	});
};

// Pure predicate so the sensitivity of the check can be exercised without
// mutating the allowlist. Returns a list of human-readable problems.
const collectHostCoreSourceProblems = (sources, { i2cPresent }) => {
	const problems = [];
	const basenames = basenamesOf(sources);

	if (new Set(basenames).size !== basenames.length) {
		problems.push("a core source is listed more than once");
	}

	for (const expected of EXPECTED_TYPE_SOURCES) {
		if (!basenames.includes(expected)) {
			problems.push(`missing ${expected}`);
		}
	}

	if (i2cPresent && !basenames.includes(I2C_SOURCE_BASENAME)) {
		problems.push(`missing ${I2C_SOURCE_BASENAME}`);
	}

	for (const name of basenames) {
		if (SYSTEM_SOURCE_PATTERN.test(name)) {
			problems.push(`must not link ${name}`);
		}
	}

	return problems;
};

const checkDeterministicOrder = (sources, i2cPresent) => {
	const expected = i2cPresent
		? [...EXPECTED_TYPE_SOURCES, I2C_SOURCE_BASENAME]
		: [...EXPECTED_TYPE_SOURCES];
	return [
		expectEqual(
			"host core sources come back in the same order every run",
			basenamesOf(sources).join(" "),
			expected.join(" "),
		),
	];
};

const checkPredicateSensitivity = () => {
	const withSystem = [
		...VALID_SAMPLE_SOURCES,
		join("/", "project", "core", "system", "build", "core_system.cpp"),
	];
	const withDuplicate = [...VALID_SAMPLE_SOURCES, VALID_SAMPLE_SOURCES[0]];
	const withoutI2c = VALID_SAMPLE_SOURCES.filter((source) => {
		return basename(source) !== I2C_SOURCE_BASENAME;
	});
	const withoutTypeSource = VALID_SAMPLE_SOURCES.filter((source) => {
		return basename(source) !== EXPECTED_TYPE_SOURCES[0];
	});
	return [
		expectEqual(
			"the list check accepts the expected sources",
			collectHostCoreSourceProblems(VALID_SAMPLE_SOURCES, {
				i2cPresent: true,
			}).join("; "),
			"",
		),
		expectEqual(
			"the list check rejects core_system.cpp",
			collectHostCoreSourceProblems(withSystem, { i2cPresent: true }).length >
				0,
			true,
		),
		expectEqual(
			"the list check rejects a duplicated source",
			collectHostCoreSourceProblems(withDuplicate, { i2cPresent: true })
				.length > 0,
			true,
		),
		expectEqual(
			"the list check rejects a missing i2c source",
			collectHostCoreSourceProblems(withoutI2c, { i2cPresent: true }).length >
				0,
			true,
		),
		expectEqual(
			"the list check rejects a missing type source",
			collectHostCoreSourceProblems(withoutTypeSource, {
				i2cPresent: true,
			}).length > 0,
			true,
		),
	];
};

export const runHostCoreSourcesChecks = async () => {
	const rootDirectory = mkdtempSync(
		join(tmpdir(), HOST_CORE_SOURCES_TEMP_DIRECTORY_PREFIX),
	);

	try {
		const projectDirectory = await createProject(
			rootDirectory,
			TESTER_PLATFORM_NAME,
		);
		const i2cBuildDirectory = join(
			projectDirectory,
			CORE_LIBRARIES_DIRECTORY_NAME,
			I2C_LIBRARY_NAME,
			BUILD_DIRECTORY_NAME,
		);
		const sources = listHostCoreSources(projectDirectory);
		const i2cPresent = existsSync(i2cBuildDirectory);
		const problems = collectHostCoreSourceProblems(sources, { i2cPresent });
		return [
			expectEqual(
				`host core sources are the expected subset (${sources.length} sources)`,
				problems.join("; "),
				"",
			),
			...checkDeterministicOrder(sources, i2cPresent),
			...checkPredicateSensitivity(),
		];
	} finally {
		rmSync(rootDirectory, { recursive: true, force: true });
	}
};
