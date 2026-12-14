// T-064: each relative module must emit the includes of the libraries it
// imports itself, even when the entry file only imports the local module.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BUILD_DIRECTORY_NAME, UTF8 } from "embedito95-core";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_LIBRARY_INCLUDE_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const PROJECT_PLATFORM = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const LED_MODULE_FILE_NAME = "led.e95";
const SENSOR_MODULE_FILE_NAME = "sensor.e95";
const LED_MODULE_NAMESPACE = "mod_led";
const SENSOR_MODULE_NAMESPACE = "mod_sensor";
const LED_MODULE_SOURCE = [
	"import { Pin, PinMode, setMode } from '@embedito95/gpio'",
	"export const configureLed = () => {",
	"  setMode(Pin.9, PinMode.OUTPUT)",
	"}",
].join("\n");
const SENSOR_MODULE_SOURCE = [
	"import { decodeTemperature } from '@embedito95/dht22'",
	"export const decodeSample = (): f32 => {",
	"  return decodeTemperature(0, 0)",
	"}",
].join("\n");
const ENTRY_SOURCE = [
	"import { configureLed } from './led'",
	"import { decodeSample } from './sensor'",
	"const setup = () => {",
	"  configureLed()",
	"  decodeSample()",
	"}",
	"const main = () => {",
	"  setup()",
	"}",
	"main()",
].join("\n");
const GPIO_INCLUDE = "#include <core_gpio.h>";
const DHT22_INCLUDE = "#include <lib_dht22.h>";
const LED_MODULE_INCLUDE = "#include <mod_led.h>";
const SENSOR_MODULE_INCLUDE = "#include <mod_sensor.h>";
const runProcess = promisify(execFile);

const writeProjectSources = (projectDirectory) => {
	writeFileSync(
		join(projectDirectory, LED_MODULE_FILE_NAME),
		LED_MODULE_SOURCE,
		UTF8,
	);
	writeFileSync(
		join(projectDirectory, SENSOR_MODULE_FILE_NAME),
		SENSOR_MODULE_SOURCE,
		UTF8,
	);
	writeFileSync(join(projectDirectory, ENTRY_FILE_NAME), ENTRY_SOURCE, UTF8);
};

const buildProject = async (projectDirectory) => {
	await runProcess(NODE_EXECUTABLE, [CLI_PATH, BUILD_COMMAND], {
		cwd: projectDirectory,
		env: { ...process.env, INIT_CWD: projectDirectory },
		encoding: UTF8,
	});
};

const readBuildFile = (projectDirectory, ...segments) => {
	return readFileSync(
		join(projectDirectory, BUILD_DIRECTORY_NAME, PROJECT_PLATFORM, ...segments),
		UTF8,
	);
};

const checkModuleHeaders = (projectDirectory) => {
	const ledHeader = readBuildFile(
		projectDirectory,
		"modules",
		"led",
		`${LED_MODULE_NAMESPACE}.h`,
	);
	const sensorHeader = readBuildFile(
		projectDirectory,
		"modules",
		"sensor",
		`${SENSOR_MODULE_NAMESPACE}.h`,
	);
	return [
		expectEqual(
			"gpio module header includes core_gpio.h",
			ledHeader.includes(GPIO_INCLUDE),
			true,
		),
		expectEqual(
			"gpio module header does not include the dht22 library header",
			ledHeader.includes(DHT22_INCLUDE),
			false,
		),
		expectEqual(
			"dht22 module header includes lib_dht22.h",
			sensorHeader.includes(DHT22_INCLUDE),
			true,
		),
		expectEqual(
			"dht22 module header does not include core_gpio.h",
			sensorHeader.includes(GPIO_INCLUDE),
			false,
		),
	];
};

const checkEntryIncludes = (projectDirectory) => {
	const generatedSource = readBuildFile(
		projectDirectory,
		`${PROJECT_PLATFORM}.ino`,
	);
	return [
		expectEqual(
			"entry includes the led module header",
			generatedSource.includes(LED_MODULE_INCLUDE),
			true,
		),
		expectEqual(
			"entry includes the sensor module header",
			generatedSource.includes(SENSOR_MODULE_INCLUDE),
			true,
		),
	];
};

export const runLocalModuleLibraryIncludeChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_LIBRARY_INCLUDE_TEMP_DIRECTORY_PREFIX),
	);

	try {
		const projectDirectory = await createProject(
			temporaryDirectory,
			PROJECT_PLATFORM,
		);
		writeProjectSources(projectDirectory);
		await buildProject(projectDirectory);
		return [
			...checkModuleHeaders(projectDirectory),
			...checkEntryIncludes(projectDirectory),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
