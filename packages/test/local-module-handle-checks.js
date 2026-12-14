// T-064: a module can hold library handles at module scope and accept library
// handles as parameters; both lower to `core_object::Object<T>` (and are defined
// once in the module source, declared `extern` in the header) so the project
// compiles across the entry and module translation units.
import { execFile } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
	BUILD_DIRECTORY_NAME,
	CONFIG_FILE,
	JSON_INDENTATION,
	UTF8,
} from "embedito95-core";
import { platforms } from "embedito95-registry/platforms";
import { computeDiagnostics } from "../lsp/src/diagnostics.js";
import { onHover } from "../lsp/src/server/hover/index.js";
import {
	loadLibrariesFromContext,
	withLocalModules,
} from "../lsp/src/server/shared/libraries.js";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_HANDLE_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const AVR_PLATFORM = "arduino-nano";
const STM32_PLATFORM = "stm32-bluepill";
const ENTRY_FILE_NAME = "main.e95";
const TEMPERATURE_FILE_NAME = "temperature.e95";
const CLIMATE_FILE_NAME = "climate.e95";
const MATRIX_FILE_NAME = "matrix.e95";
const PIN_HANDLE_FILE_NAME = "pin_handle.e95";
const SERVICE_LIBRARY_DIRECTORY_NAME = "service";
const SERVICE_PACKAGE_NAME = "@embedito95/service";
const TEMPERATURE_NAMESPACE = "mod_temperature";
const CLIMATE_NAMESPACE = "mod_climate";
const MATRIX_NAMESPACE = "mod_matrix";
const PIN_HANDLE_NAMESPACE = "mod_pin_handle";
const temperatureSource = (platform) => {
	const pin = platform === STM32_PLATFORM ? "Pin.A0" : "Pin.2";
	return [
		"import { Pin } from '@embedito95/gpio'",
		"import { getSensor, Dht22Sensor } from '@embedito95/dht22'",
		"",
		`export const sensor = getSensor(${pin})`,
		"",
		"export const readTemperature = (sensor: Dht22Sensor): f32 | null => {",
		"  return sensor.getTemperature()",
		"}",
	].join("\n");
};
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
const PIN_HANDLE_SOURCE = [
	"import { I2C } from '@embedito95/i2c'",
	"import { getDisplayI2C, Ssd1306Display } from '@embedito95/ssd1306'",
	"",
	"export const Pin = getDisplayI2C(I2C.1)",
	"",
	"export const makePinHandle = (): Ssd1306Display => {",
	"  return getDisplayI2C(I2C.1)",
	"}",
].join("\n");
const SERVICE_LIBRARY_CONFIG = {
	name: SERVICE_LIBRARY_DIRECTORY_NAME,
	package: SERVICE_PACKAGE_NAME,
};
const SERVICE_LIBRARY_SOURCE = [
	"export type Service = {",
	"  run: (value: u8) => void",
	"}",
	"",
	"export const service: Service = { run: (value: u8) => {} }",
].join("\n");
const matrixSource = (platform) => {
	const pin = platform === STM32_PLATFORM ? "Pin.A4" : "Pin.10";
	return [
		"import { SPI } from '@embedito95/spi'",
		"import { Pin } from '@embedito95/gpio'",
		"import { getMatrix, LedMatrix } from '@embedito95/max7219'",
		"",
		`export const matrix = getMatrix(SPI.1, ${pin})`,
		"",
		"export const animateMatrix = (matrix: LedMatrix) => {",
		"  matrix.clear()",
		"}",
	].join("\n");
};
const ENTRY_SOURCE = [
	"import { Pin as BoardPin, PinMode, setMode } from '@embedito95/gpio'",
	"import { service } from '@embedito95/service'",
	"import { sensor, readTemperature } from './temperature'",
	"import { display, readClimate } from './climate'",
	"import { matrix, animateMatrix } from './matrix'",
	"import { Pin as localPin, makePinHandle } from './pin_handle'",
	"",
	"const setup = () => {",
	"  setMode(BoardPin.LED_BUILTIN, PinMode.OUTPUT)",
	"  service.run(7)",
	"  display.clearDisplay()",
	"  localPin.clearDisplay()",
	"  makePinHandle().clearDisplay()",
	"  matrix.clear()",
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

const registerServiceLibrary = (projectDirectory) => {
	const configurationPath = join(projectDirectory, CONFIG_FILE);
	const configuration = JSON.parse(readFileSync(configurationPath, UTF8));
	configuration.libraries = [
		...(configuration.libraries ?? []),
		SERVICE_PACKAGE_NAME,
	];
	writeFileSync(
		configurationPath,
		`${JSON.stringify(configuration, null, JSON_INDENTATION)}\n`,
		UTF8,
	);
	const libraryDirectory = join(
		projectDirectory,
		"libraries",
		SERVICE_LIBRARY_DIRECTORY_NAME,
	);
	mkdirSync(libraryDirectory, { recursive: true });
	writeFileSync(
		join(libraryDirectory, CONFIG_FILE),
		`${JSON.stringify(SERVICE_LIBRARY_CONFIG, null, JSON_INDENTATION)}\n`,
		UTF8,
	);
	writeFileSync(
		join(libraryDirectory, "main.e95"),
		SERVICE_LIBRARY_SOURCE,
		UTF8,
	);
};

const writeProjectSources = (projectDirectory, platform) => {
	registerServiceLibrary(projectDirectory);
	writeFileSync(
		join(projectDirectory, TEMPERATURE_FILE_NAME),
		temperatureSource(platform),
		UTF8,
	);
	writeFileSync(
		join(projectDirectory, CLIMATE_FILE_NAME),
		CLIMATE_SOURCE,
		UTF8,
	);
	writeFileSync(
		join(projectDirectory, MATRIX_FILE_NAME),
		matrixSource(platform),
		UTF8,
	);
	writeFileSync(
		join(projectDirectory, PIN_HANDLE_FILE_NAME),
		PIN_HANDLE_SOURCE,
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

const readBuildFile = (projectDirectory, platform, ...segments) => {
	return readFileSync(
		join(projectDirectory, BUILD_DIRECTORY_NAME, platform, ...segments),
		UTF8,
	);
};

const entryFileName = (platform) => {
	return platform === STM32_PLATFORM ? `${platform}.cpp` : `${platform}.ino`;
};

const checkModuleHandleGlobals = (projectDirectory, platform) => {
	const temperatureHeader = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"temperature",
		`${TEMPERATURE_NAMESPACE}.h`,
	);
	const pinHandleHeader = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"pin_handle",
		`${PIN_HANDLE_NAMESPACE}.h`,
	);
	const climateHeader = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"climate",
		`${CLIMATE_NAMESPACE}.h`,
	);
	const matrixHeader = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"matrix",
		`${MATRIX_NAMESPACE}.h`,
	);
	const temperatureSource = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"temperature",
		`${TEMPERATURE_NAMESPACE}.cpp`,
	);
	const climateSource = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"climate",
		`${CLIMATE_NAMESPACE}.cpp`,
	);
	const matrixSource = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"matrix",
		`${MATRIX_NAMESPACE}.cpp`,
	);
	return [
		expectEqual(
			`${platform} sensor global is declared as an Object handle`,
			temperatureHeader.includes(`extern ${SENSOR_OBJECT_TYPE} sensor;`),
			true,
		),
		expectEqual(
			`${platform} sensor global is defined once in the module source`,
			temperatureSource.includes(`${SENSOR_OBJECT_TYPE} sensor =`),
			true,
		),
		expectEqual(
			`${platform} display global is declared as an Object handle`,
			climateHeader.includes(`extern ${DISPLAY_OBJECT_TYPE} display;`),
			true,
		),
		expectEqual(
			`${platform} display global is defined once in the module source`,
			climateSource.includes(`${DISPLAY_OBJECT_TYPE} display =`),
			true,
		),
		expectEqual(
			`${platform} matrix global is declared as an Object handle`,
			matrixHeader.includes(`extern ${MATRIX_OBJECT_TYPE} matrix;`),
			true,
		),
		expectEqual(
			`${platform} matrix global is defined once in the module source`,
			matrixSource.includes(`${MATRIX_OBJECT_TYPE} matrix =`),
			true,
		),
		expectEqual(
			`${platform} module header does not define the handle global inline`,
			temperatureHeader.includes("= lib_dht22::getSensor("),
			false,
		),
		expectEqual(
			`${platform} local handle named like a library enum is declared as an Object handle`,
			pinHandleHeader.includes(`extern ${DISPLAY_OBJECT_TYPE} Pin;`),
			true,
		),
	];
};

const checkModuleHandleParameters = (projectDirectory, platform) => {
	const temperatureHeader = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"temperature",
		`${TEMPERATURE_NAMESPACE}.h`,
	);
	const climateHeader = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"climate",
		`${CLIMATE_NAMESPACE}.h`,
	);
	const matrixHeader = readBuildFile(
		projectDirectory,
		platform,
		"modules",
		"matrix",
		`${MATRIX_NAMESPACE}.h`,
	);
	const generatedSource = readBuildFile(
		projectDirectory,
		platform,
		entryFileName(platform),
	);
	return [
		expectEqual(
			`${platform} temperature function takes the sensor handle as Object<T>`,
			temperatureHeader.includes(
				`nullable<f32> readTemperature(${SENSOR_OBJECT_TYPE} sensor);`,
			),
			true,
		),
		expectEqual(
			`${platform} climate function takes both handles as Object<T>`,
			climateHeader.includes(
				`nullable<f32> readClimate(${SENSOR_OBJECT_TYPE} sensor, ${DISPLAY_OBJECT_TYPE} display);`,
			),
			true,
		),
		expectEqual(
			`${platform} matrix function takes the matrix handle as Object<T>`,
			matrixHeader.includes(
				`void animateMatrix(${MATRIX_OBJECT_TYPE} matrix);`,
			),
			true,
		),
		expectEqual(
			`${platform} entry passes the matrix handle to the matrix module`,
			generatedSource.includes(
				`${MATRIX_NAMESPACE}::animateMatrix(${MATRIX_NAMESPACE}::matrix);`,
			),
			true,
		),
		expectEqual(
			`${platform} entry passes handles across modules into climate`,
			generatedSource.includes(
				`${CLIMATE_NAMESPACE}::readClimate(${TEMPERATURE_NAMESPACE}::sensor, ${CLIMATE_NAMESPACE}::display);`,
			),
			true,
		),
		expectEqual(
			`${platform} entry passes the sensor handle into temperature`,
			generatedSource.includes(
				`${TEMPERATURE_NAMESPACE}::readTemperature(${TEMPERATURE_NAMESPACE}::sensor);`,
			),
			true,
		),
	];
};

const checkEntryHandleMethodCalls = (projectDirectory, platform) => {
	const generatedSource = readBuildFile(
		projectDirectory,
		platform,
		entryFileName(platform),
	);
	return [
		expectEqual(
			`${platform} entry calls the display handle method as a library free function`,
			generatedSource.includes(
				`lib_ssd1306::clearDisplay(${CLIMATE_NAMESPACE}::display);`,
			),
			true,
		),
		expectEqual(
			`${platform} entry does not emit a member call on the imported display handle`,
			generatedSource.includes(`${CLIMATE_NAMESPACE}::display.clearDisplay`),
			false,
		),
		expectEqual(
			`${platform} entry calls the matrix handle method as a library free function`,
			generatedSource.includes(
				`lib_max7219::clear(${MATRIX_NAMESPACE}::matrix);`,
			),
			true,
		),
		expectEqual(
			`${platform} entry does not emit a member call on the imported matrix handle`,
			generatedSource.includes(`${MATRIX_NAMESPACE}::matrix.clear`),
			false,
		),
		expectEqual(
			`${platform} entry lowers an external service object method to a free call`,
			generatedSource.includes("lib_service::run(7);"),
			true,
		),
		expectEqual(
			`${platform} entry does not emit a member call on the external service object`,
			generatedSource.includes("service.run"),
			false,
		),
		expectEqual(
			`${platform} local handle named like a library enum is kept`,
			generatedSource.includes(
				`lib_ssd1306::clearDisplay(${PIN_HANDLE_NAMESPACE}::Pin);`,
			),
			true,
		),
		expectEqual(
			`${platform} local handle named like a library enum is not a member call`,
			generatedSource.includes(`${PIN_HANDLE_NAMESPACE}::Pin.clearDisplay`),
			false,
		),
		expectEqual(
			`${platform} handle returned by a local function is used from the entry`,
			generatedSource.includes("lib_ssd1306::clearDisplay(") &&
				!generatedSource.includes(".clearDisplay("),
			true,
		),
	];
};

const findHoverPosition = (source, marker, offset = 0) => {
	const markerIndex = source.indexOf(marker) + offset;
	const beforeMarker = source.slice(0, markerIndex);
	const lines = beforeMarker.split("\n");
	return {
		line: lines.length - 1,
		character: lines[lines.length - 1].length,
	};
};

const hoverDocument = async (documentUri, source, position) => {
	const documents = new Map([
		[
			documentUri,
			{
				uri: documentUri,
				getText: () => {
					return source;
				},
			},
		],
	]);
	const hover = await onHover(
		{ textDocument: { uri: documentUri }, position },
		documents,
	);
	return hover?.contents?.value ?? "";
};

const checkEntryLspDiagnostics = async (projectDirectory, platformName) => {
	const documentPath = join(projectDirectory, ENTRY_FILE_NAME);
	const libraries = withLocalModules(
		loadLibrariesFromContext(projectDirectory),
		documentPath,
	);
	const platform = platforms.find((candidate) => {
		return candidate.name === platformName;
	});
	const diagnostics = computeDiagnostics(
		ENTRY_SOURCE,
		platform,
		libraries,
		false,
		true,
	);
	const errors = diagnostics
		.filter((diagnostic) => {
			return diagnostic.severity === 1;
		})
		.map((diagnostic) => {
			return diagnostic.code;
		});
	const documentUri = pathToFileURL(documentPath).href;
	const hover = await hoverDocument(
		documentUri,
		ENTRY_SOURCE,
		findHoverPosition(ENTRY_SOURCE, "display.clearDisplay", 2),
	);
	return [
		expectEqual(
			`${platformName} LSP reports no diagnostics for imported local handles`,
			errors.join(","),
			"",
		),
		expectEqual(
			`${platformName} LSP hover shows the imported local handle type`,
			hover.includes("Ssd1306Display"),
			true,
		),
	];
};

const buildPlatformHandleChecks = async (platformDirectory, platform) => {
	const projectDirectory = await createProject(platformDirectory, platform);
	writeProjectSources(projectDirectory, platform);
	await buildProject(projectDirectory);
	return [
		...checkModuleHandleGlobals(projectDirectory, platform),
		...checkModuleHandleParameters(projectDirectory, platform),
		...checkEntryHandleMethodCalls(projectDirectory, platform),
		...(await checkEntryLspDiagnostics(projectDirectory, platform)),
	];
};

export const runLocalModuleHandleChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_HANDLE_TEMP_DIRECTORY_PREFIX),
	);

	try {
		return [
			...(await buildPlatformHandleChecks(
				join(temporaryDirectory, AVR_PLATFORM),
				AVR_PLATFORM,
			)),
			...(await buildPlatformHandleChecks(
				join(temporaryDirectory, STM32_PLATFORM),
				STM32_PLATFORM,
			)),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
