// T-064: a module can hold library handles at module scope and accept library
// handles as parameters; both lower to `core_object::Object<T>` (and are defined
// once in the module source, declared `extern` in the header) so the project
// compiles across the entry and module translation units.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BUILD_DIRECTORY_NAME, UTF8 } from "embedito95-core";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_HANDLE_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const PROJECT_PLATFORM = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const TEMPERATURE_FILE_NAME = "temperature.e95";
const CLIMATE_FILE_NAME = "climate.e95";
const MATRIX_FILE_NAME = "matrix.e95";
const TEMPERATURE_NAMESPACE = "mod_temperature";
const CLIMATE_NAMESPACE = "mod_climate";
const MATRIX_NAMESPACE = "mod_matrix";
const TEMPERATURE_SOURCE = [
	"import { Pin } from '@embedito95/gpio'",
	"import { getSensor, Dht22Sensor } from '@embedito95/dht22'",
	"",
	"export const sensor = getSensor(Pin.2)",
	"",
	"export const readTemperature = (sensor: Dht22Sensor): f32 | null => {",
	"  return sensor.getTemperature()",
	"}",
].join("\n");
const CLIMATE_SOURCE = [
	"import { I2C } from '@embedito95/i2c'",
	"import { getDisplayI2C, Ssd1306Display } from '@embedito95/ssd1306'",
	"import { Dht22Sensor } from '@embedito95/dht22'",
	"",
	"export const display = getDisplayI2C(I2C.1)",
	"",
	"export const readClimate = (sensor: Dht22Sensor, display: Ssd1306Display): f32 | null => {",
	"  display.clearDisplay()",
	"  return sensor.getTemperature()",
	"}",
].join("\n");
const MATRIX_SOURCE = [
	"import { SPI } from '@embedito95/spi'",
	"import { Pin } from '@embedito95/gpio'",
	"import { getMatrix, LedMatrix } from '@embedito95/max7219'",
	"",
	"export const matrix = getMatrix(SPI.1, Pin.10)",
	"",
	"export const animateMatrix = (matrix: LedMatrix) => {",
	"  matrix.clear()",
	"}",
].join("\n");
const ENTRY_SOURCE = [
	"import { sensor, readTemperature } from './temperature'",
	"import { display, readClimate } from './climate'",
	"import { matrix, animateMatrix } from './matrix'",
	"",
	"const setup = () => {",
	"  animateMatrix(matrix)",
	"  readClimate(sensor, display)",
	"  readTemperature(sensor)",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");
const SENSOR_OBJECT_TYPE = "core_object::Object<lib_dht22::Dht22Sensor>";
const DISPLAY_OBJECT_TYPE = "core_object::Object<lib_ssd1306::Ssd1306Display>";
const MATRIX_OBJECT_TYPE = "core_object::Object<lib_max7219::LedMatrix>";
const runProcess = promisify(execFile);

const writeProjectSources = (projectDirectory) => {
	writeFileSync(
		join(projectDirectory, TEMPERATURE_FILE_NAME),
		TEMPERATURE_SOURCE,
		UTF8,
	);
	writeFileSync(
		join(projectDirectory, CLIMATE_FILE_NAME),
		CLIMATE_SOURCE,
		UTF8,
	);
	writeFileSync(join(projectDirectory, MATRIX_FILE_NAME), MATRIX_SOURCE, UTF8);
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

const checkModuleHandleGlobals = (projectDirectory) => {
	const temperatureHeader = readBuildFile(
		projectDirectory,
		"modules",
		"temperature",
		`${TEMPERATURE_NAMESPACE}.h`,
	);
	const climateHeader = readBuildFile(
		projectDirectory,
		"modules",
		"climate",
		`${CLIMATE_NAMESPACE}.h`,
	);
	const matrixHeader = readBuildFile(
		projectDirectory,
		"modules",
		"matrix",
		`${MATRIX_NAMESPACE}.h`,
	);
	const temperatureSource = readBuildFile(
		projectDirectory,
		"modules",
		"temperature",
		`${TEMPERATURE_NAMESPACE}.cpp`,
	);
	const climateSource = readBuildFile(
		projectDirectory,
		"modules",
		"climate",
		`${CLIMATE_NAMESPACE}.cpp`,
	);
	const matrixSource = readBuildFile(
		projectDirectory,
		"modules",
		"matrix",
		`${MATRIX_NAMESPACE}.cpp`,
	);
	return [
		expectEqual(
			"sensor global is declared as an Object handle",
			temperatureHeader.includes(`extern ${SENSOR_OBJECT_TYPE} sensor;`),
			true,
		),
		expectEqual(
			"sensor global is defined once in the module source",
			temperatureSource.includes(`${SENSOR_OBJECT_TYPE} sensor =`),
			true,
		),
		expectEqual(
			"display global is declared as an Object handle",
			climateHeader.includes(`extern ${DISPLAY_OBJECT_TYPE} display;`),
			true,
		),
		expectEqual(
			"display global is defined once in the module source",
			climateSource.includes(`${DISPLAY_OBJECT_TYPE} display =`),
			true,
		),
		expectEqual(
			"matrix global is declared as an Object handle",
			matrixHeader.includes(`extern ${MATRIX_OBJECT_TYPE} matrix;`),
			true,
		),
		expectEqual(
			"matrix global is defined once in the module source",
			matrixSource.includes(`${MATRIX_OBJECT_TYPE} matrix =`),
			true,
		),
		expectEqual(
			"module header does not define the handle global inline",
			temperatureHeader.includes("= lib_dht22::getSensor("),
			false,
		),
	];
};

const checkModuleHandleParameters = (projectDirectory) => {
	const temperatureHeader = readBuildFile(
		projectDirectory,
		"modules",
		"temperature",
		`${TEMPERATURE_NAMESPACE}.h`,
	);
	const climateHeader = readBuildFile(
		projectDirectory,
		"modules",
		"climate",
		`${CLIMATE_NAMESPACE}.h`,
	);
	const matrixHeader = readBuildFile(
		projectDirectory,
		"modules",
		"matrix",
		`${MATRIX_NAMESPACE}.h`,
	);
	const generatedSource = readBuildFile(
		projectDirectory,
		`${PROJECT_PLATFORM}.ino`,
	);
	return [
		expectEqual(
			"temperature function takes the sensor handle as Object<T>",
			temperatureHeader.includes(
				`nullable<f32> readTemperature(${SENSOR_OBJECT_TYPE} sensor);`,
			),
			true,
		),
		expectEqual(
			"climate function takes both handles as Object<T>",
			climateHeader.includes(
				`nullable<f32> readClimate(${SENSOR_OBJECT_TYPE} sensor, ${DISPLAY_OBJECT_TYPE} display);`,
			),
			true,
		),
		expectEqual(
			"matrix function takes the matrix handle as Object<T>",
			matrixHeader.includes(
				`void animateMatrix(${MATRIX_OBJECT_TYPE} matrix);`,
			),
			true,
		),
		expectEqual(
			"entry passes the matrix handle to the matrix module",
			generatedSource.includes(
				`${MATRIX_NAMESPACE}::animateMatrix(${MATRIX_NAMESPACE}::matrix);`,
			),
			true,
		),
		expectEqual(
			"entry passes handles across modules into climate",
			generatedSource.includes(
				`${CLIMATE_NAMESPACE}::readClimate(${TEMPERATURE_NAMESPACE}::sensor, ${CLIMATE_NAMESPACE}::display);`,
			),
			true,
		),
		expectEqual(
			"entry passes the sensor handle into temperature",
			generatedSource.includes(
				`${TEMPERATURE_NAMESPACE}::readTemperature(${TEMPERATURE_NAMESPACE}::sensor);`,
			),
			true,
		),
	];
};

export const runLocalModuleHandleChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_HANDLE_TEMP_DIRECTORY_PREFIX),
	);

	try {
		const projectDirectory = await createProject(
			temporaryDirectory,
			PROJECT_PLATFORM,
		);
		writeProjectSources(projectDirectory);
		await buildProject(projectDirectory);
		return [
			...checkModuleHandleGlobals(projectDirectory),
			...checkModuleHandleParameters(projectDirectory),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
