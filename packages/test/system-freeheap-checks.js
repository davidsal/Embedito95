import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { UTF8 } from "embedito95-core";
import { expectEqual } from "./reporting.js";

// T-067: `getFreeHeap` subtracted a stack pointer from a heap pointer, which is
// undefined behavior in C++. The registry now does integer address arithmetic
// with a clamp at zero. This host check compiles the real Arduino `system.cpp`
// and exercises the values at known stack/near heap offsets.
const ARDUINO_SYSTEM_SOURCE_PATH = fileURLToPath(
	new URL(
		"../registry/src/strategies/arduino/system/system.cpp",
		import.meta.url,
	),
);
const CLANG_EXECUTABLE = "clang++";
const CXX11_STANDARD_FLAG = "-std=gnu++11";
const OUTPUT_FLAG = "-o";
const INCLUDE_FLAG = "-I";
const CLANG_VERSION_FLAG = "--version";
const STUB_INCLUDE_DIRECTORY_NAME = "stub-include";
const PROGRAM_FILE_NAME = "system-freeheap";
const CORE_SYSTEM_HEADER_FILE_NAME = "core_system.h";
const AVR_PGMSPACE_DIRECTORY_NAME = "avr";
const AVR_PGMSPACE_FILE_NAME = "pgmspace.h";
const DRIVER_FILE_NAME = "system-freeheap-driver.cpp";
const RESULT_PREFIX = "RESULT:";
const RESULT_SEPARATOR = ":";
const THOUSAND_OFFSET_LABEL = "thousand";
const FIVE_HUNDRED_OFFSET_LABEL = "fivehundred";
const ABOVE_STACK_LABEL = "above-stack";
const THOUSAND_OFFSET = 1000;
const FIVE_HUNDRED_OFFSET = 500;
const ABOVE_STACK_OFFSET = -500;
const THOUSAND_MINIMUM = 600;
const FIVE_HUNDRED_MINIMUM = 100;
const CLAMPED_VALUE = 0;

const CORE_SYSTEM_HEADER_CONTENT = `#ifndef _E95_SYSTEM_H
#define _E95_SYSTEM_H

typedef unsigned short _e95_replace_freeHeapType;

namespace core_system {

_e95_replace_freeHeapType getFreeHeap();

}

#endif
`;

const AVR_PGMSPACE_HEADER_CONTENT = `#ifndef _STUB_AVR_PGMSPACE_H
#define _STUB_AVR_PGMSPACE_H

#endif
`;

const DRIVER_SOURCE_CONTENT = `#include <stdint.h>
#include <stdio.h>
#include "core_system.h"

unsigned int __heap_start = 0;
void *__brkval = 0;

static void measure(const char *label, intptr_t offset) {
	char probe;
	intptr_t stackAddress = static_cast<intptr_t>(
		reinterpret_cast<uintptr_t>(&probe));
	__brkval = reinterpret_cast<void *>(stackAddress - offset);
	unsigned int freeHeap = core_system::getFreeHeap();
	printf("${RESULT_PREFIX}%s${RESULT_SEPARATOR}%u\\n", label, freeHeap);
}

int main() {
	measure("${THOUSAND_OFFSET_LABEL}", ${THOUSAND_OFFSET});
	measure("${FIVE_HUNDRED_OFFSET_LABEL}", ${FIVE_HUNDRED_OFFSET});
	measure("${ABOVE_STACK_LABEL}", ${ABOVE_STACK_OFFSET});
	return 0;
}
`;

const writeStubIncludeDirectory = (includeDirectory) => {
	const avrDirectory = join(includeDirectory, AVR_PGMSPACE_DIRECTORY_NAME);
	mkdirSync(avrDirectory, { recursive: true });
	writeFileSync(
		join(includeDirectory, CORE_SYSTEM_HEADER_FILE_NAME),
		CORE_SYSTEM_HEADER_CONTENT,
		UTF8,
	);
	writeFileSync(
		join(avrDirectory, AVR_PGMSPACE_FILE_NAME),
		AVR_PGMSPACE_HEADER_CONTENT,
		UTF8,
	);
};

const isClangAvailable = () => {
	try {
		execFileSync(CLANG_EXECUTABLE, [CLANG_VERSION_FLAG], {
			encoding: UTF8,
		});
		return true;
	} catch {
		return false;
	}
};

const parseResults = (output) => {
	const results = new Map();
	for (const line of output.split("\n")) {
		if (!line.startsWith(RESULT_PREFIX)) {
			continue;
		}
		const parts = line.split(RESULT_SEPARATOR);
		const value = Number.parseInt(parts[2], 10);
		results.set(parts[1], value);
	}
	return results;
};

const compileAndRun = ({ workDirectory, includeDirectory, driverPath }) => {
	const programPath = join(workDirectory, PROGRAM_FILE_NAME);
	execFileSync(
		CLANG_EXECUTABLE,
		[
			CXX11_STANDARD_FLAG,
			INCLUDE_FLAG,
			includeDirectory,
			ARDUINO_SYSTEM_SOURCE_PATH,
			driverPath,
			OUTPUT_FLAG,
			programPath,
		],
		{ encoding: UTF8 },
	);
	return execFileSync(programPath, [], { encoding: UTF8 });
};

const checkThousandOffset = (results) => {
	const value = results.get(THOUSAND_OFFSET_LABEL);
	return [
		expectEqual(
			`getFreeHeap reports the thousand-byte offset in the expected range (${value})`,
			value >= THOUSAND_MINIMUM && value <= THOUSAND_OFFSET,
			true,
		),
	];
};

const checkFiveHundredOffset = (results) => {
	const value = results.get(FIVE_HUNDRED_OFFSET_LABEL);
	return [
		expectEqual(
			`getFreeHeap reports the five-hundred-byte offset in the expected range (${value})`,
			value >= FIVE_HUNDRED_MINIMUM && value <= FIVE_HUNDRED_OFFSET,
			true,
		),
	];
};

const checkAboveStackClamp = (results) => {
	const value = results.get(ABOVE_STACK_LABEL);
	return [
		expectEqual(
			`getFreeHeap clamps to zero when the heap is above the stack (${value})`,
			value,
			CLAMPED_VALUE,
		),
	];
};

const runChecks = () => {
	const workDirectory = mkdtempSync(
		join(tmpdir(), "embedito95-system-freeheap-"),
	);
	const includeDirectory = join(workDirectory, STUB_INCLUDE_DIRECTORY_NAME);

	try {
		writeStubIncludeDirectory(includeDirectory);
		const driverPath = join(workDirectory, DRIVER_FILE_NAME);
		writeFileSync(driverPath, DRIVER_SOURCE_CONTENT, UTF8);
		const output = compileAndRun({
			workDirectory,
			includeDirectory,
			driverPath,
		});
		const results = parseResults(output);
		return [
			...checkThousandOffset(results),
			...checkFiveHundredOffset(results),
			...checkAboveStackClamp(results),
		];
	} finally {
		rmSync(workDirectory, { recursive: true, force: true });
	}
};

export const runSystemFreeHeapChecks = () => {
	if (!isClangAvailable()) {
		return [
			expectEqual(
				"system getFreeHeap host check skipped because clang++ is unavailable",
				isClangAvailable(),
				false,
			),
		];
	}

	return runChecks();
};
