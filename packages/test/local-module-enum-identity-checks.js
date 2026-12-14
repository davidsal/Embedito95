// T-064: a module constant typed with a library enum keeps its nominal identity
// across the module boundary. An annotated `export const LED: Pin = Pin.9` and
// an inferred `export const ALERT_LED = Pin.10` are both accepted by main where
// a `Pin` is expected (and re-exported through another module), while a
// different library enum (`DigitalLevel`) is still rejected for `Pin`.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	BUILD_DIRECTORY_NAME,
	ERROR_CODE,
	loadLocalModules,
	loadProjectLibraries,
	mergeModuleLibraries,
	UTF8,
} from "embedito95-core";
import { computeDiagnostics } from "../lsp/src/diagnostics.js";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_ENUM_IDENTITY_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const PROJECT_PLATFORM = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const LED_FILE_NAME = "led.e95";
const PINS_FILE_NAME = "pins.e95";
const CONTROL_FILE_NAME = "gpio_control.e95";
const WRONG_FILE_NAME = "wrong.e95";
const LED_NAMESPACE = "mod_led";
const PINS_NAMESPACE = "mod_pins";
const CONTROL_NAMESPACE = "mod_gpio_control";
const LED_SOURCE = [
	"import { Pin, PinMode } from '@embedito95/gpio'",
	"",
	"export const LED: Pin = Pin.9",
	"export const ALERT_LED = Pin.10",
	"export const LED_MODE: PinMode = PinMode.OUTPUT",
	"export const ALERT_MODE = PinMode.INPUT",
].join("\n");
const PINS_SOURCE = [
	"import { Pin } from '@embedito95/gpio'",
	"import { LED, ALERT_LED } from './led'",
	"",
	"export const PRIMARY_LED = LED",
	"export const BACKUP_LED: Pin = ALERT_LED",
].join("\n");
const CONTROL_SOURCE = [
	"import { Pin, PinMode, setMode } from '@embedito95/gpio'",
	"",
	"export const configurePin = (pin: Pin, mode: PinMode) => {",
	"  setMode(pin, mode)",
	"}",
].join("\n");
const ENTRY_SOURCE = [
	"import { PinMode, setMode } from '@embedito95/gpio'",
	"import { LED, ALERT_LED, LED_MODE, ALERT_MODE } from './led'",
	"import { PRIMARY_LED, BACKUP_LED } from './pins'",
	"import { configurePin } from './gpio_control'",
	"",
	"const setup = () => {",
	"  setMode(LED, LED_MODE)",
	"  setMode(ALERT_LED, ALERT_MODE)",
	"  configurePin(PRIMARY_LED, PinMode.OUTPUT)",
	"  configurePin(BACKUP_LED, PinMode.INPUT)",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");
const WRONG_SOURCE = [
	"import { DigitalLevel } from '@embedito95/gpio'",
	"",
	"export const BAD_PIN: DigitalLevel = DigitalLevel.HIGH",
	"export const BAD_PIN_INFERRED = DigitalLevel.HIGH",
].join("\n");
const WRONG_ENTRY_SOURCE = [
	"import { PinMode, setMode } from '@embedito95/gpio'",
	"import { BAD_PIN, BAD_PIN_INFERRED } from './wrong'",
	"",
	"const setup = () => {",
	"  setMode(BAD_PIN, PinMode.OUTPUT)",
	"  setMode(BAD_PIN_INFERRED, PinMode.INPUT)",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");
const runProcess = promisify(execFile);

const writeSource = (projectDirectory, fileName, source) => {
	writeFileSync(join(projectDirectory, fileName), source, UTF8);
};

const writeValidProject = (projectDirectory) => {
	writeSource(projectDirectory, LED_FILE_NAME, LED_SOURCE);
	writeSource(projectDirectory, PINS_FILE_NAME, PINS_SOURCE);
	writeSource(projectDirectory, CONTROL_FILE_NAME, CONTROL_SOURCE);
	writeSource(projectDirectory, ENTRY_FILE_NAME, ENTRY_SOURCE);
};

const writeWrongProject = (projectDirectory) => {
	writeSource(projectDirectory, WRONG_FILE_NAME, WRONG_SOURCE);
	writeSource(projectDirectory, ENTRY_FILE_NAME, WRONG_ENTRY_SOURCE);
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

const checkExportedConstantTypes = (projectDirectory) => {
	const ledHeader = readBuildFile(
		projectDirectory,
		"modules",
		"led",
		`${LED_NAMESPACE}.h`,
	);
	const pinsHeader = readBuildFile(
		projectDirectory,
		"modules",
		"pins",
		`${PINS_NAMESPACE}.h`,
	);
	return [
		expectEqual(
			"annotated Pin constant keeps the library enum type in the module header",
			ledHeader.includes("const core_gpio::Pin LED ="),
			true,
		),
		expectEqual(
			"inferred Pin constant keeps the library enum type in the module header",
			ledHeader.includes("const core_gpio::Pin ALERT_LED ="),
			true,
		),
		expectEqual(
			"annotated PinMode constant keeps the library enum type in the module header",
			ledHeader.includes("const core_gpio::PinMode LED_MODE ="),
			true,
		),
		expectEqual(
			"re-exported inferred Pin constant keeps the library enum type",
			pinsHeader.includes("const core_gpio::Pin PRIMARY_LED = mod_led::LED;"),
			true,
		),
		expectEqual(
			"re-exported annotated Pin constant keeps the library enum type",
			pinsHeader.includes(
				"const core_gpio::Pin BACKUP_LED = mod_led::ALERT_LED;",
			),
			true,
		),
	];
};

const checkEntryUsesExportedConstants = (projectDirectory) => {
	const generatedSource = readBuildFile(
		projectDirectory,
		`${PROJECT_PLATFORM}.ino`,
	);
	return [
		expectEqual(
			"entry passes the annotated module Pin to setMode",
			generatedSource.includes(
				`core_gpio::setMode(${LED_NAMESPACE}::LED, ${LED_NAMESPACE}::LED_MODE);`,
			),
			true,
		),
		expectEqual(
			"entry passes the inferred module Pin to setMode",
			generatedSource.includes(
				`core_gpio::setMode(${LED_NAMESPACE}::ALERT_LED, ${LED_NAMESPACE}::ALERT_MODE);`,
			),
			true,
		),
		expectEqual(
			"entry passes re-exported module Pins to a module function expecting Pin",
			generatedSource.includes(
				`${CONTROL_NAMESPACE}::configurePin(${PINS_NAMESPACE}::PRIMARY_LED, core_gpio::OUTPUT);`,
			) &&
				generatedSource.includes(
					`${CONTROL_NAMESPACE}::configurePin(${PINS_NAMESPACE}::BACKUP_LED, core_gpio::INPUT);`,
				),
			true,
		),
	];
};

const checkWrongEnumRejected = async (projectDirectory) => {
	try {
		await buildProject(projectDirectory);
		return [
			expectEqual(
				"passing a module constant of another library enum to Pin fails",
				"build succeeded",
				"argument type mismatch",
			),
		];
	} catch (error) {
		const stderr = error.stderr ?? "";
		return [
			expectEqual(
				"annotated wrong-enum constant names DigitalLevel as actual type",
				stderr.includes(
					"Argument 'pin' expects type 'Pin' but 'BAD_PIN' is 'DigitalLevel'",
				),
				true,
			),
			expectEqual(
				"inferred wrong-enum constant names DigitalLevel as actual type",
				stderr.includes(
					"Argument 'pin' expects type 'Pin' but 'BAD_PIN_INFERRED' is 'DigitalLevel'",
				),
				true,
			),
		];
	}
};

const computeEntryDiagnostics = (projectDirectory) => {
	const entryPath = join(projectDirectory, ENTRY_FILE_NAME);
	const projectLibraries = loadProjectLibraries(projectDirectory);
	const localModules = loadLocalModules(entryPath, {
		libraries: projectLibraries,
	});
	const libraries = mergeModuleLibraries(
		projectLibraries,
		localModules.entryLibraries,
	);
	const source = readFileSync(entryPath, UTF8);
	return computeDiagnostics(source, null, libraries, false, true);
};

const checkLspDiagnostics = (validProject, wrongProject) => {
	const validDiagnostics = computeEntryDiagnostics(validProject);
	const validMismatches = validDiagnostics.filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.argumentTypeMismatch;
	});
	const wrongDiagnostics = computeEntryDiagnostics(wrongProject);
	const wrongMismatches = wrongDiagnostics.filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.argumentTypeMismatch;
	});
	return [
		expectEqual(
			"LSP reports no argument type mismatch for a module Pin constant",
			validMismatches.length,
			0,
		),
		expectEqual(
			"LSP reports one visible argument type mismatch for a wrong-enum module constant",
			[
				wrongMismatches.length,
				wrongMismatches[0]?.message,
				wrongMismatches[0]?.range.start.line,
			].join("|"),
			[
				1,
				"Argument 'pin' expects type 'Pin' but 'BAD_PIN' is 'DigitalLevel'",
				4,
			].join("|"),
		),
	];
};

export const runLocalModuleEnumIdentityChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_ENUM_IDENTITY_TEMP_DIRECTORY_PREFIX),
	);
	const validRoot = join(temporaryDirectory, "valid");
	const wrongRoot = join(temporaryDirectory, "wrong");

	try {
		const validProject = await createProject(validRoot, PROJECT_PLATFORM);
		writeValidProject(validProject);
		await buildProject(validProject);

		const wrongProject = await createProject(wrongRoot, PROJECT_PLATFORM);
		writeWrongProject(wrongProject);

		return [
			...checkExportedConstantTypes(validProject),
			...checkEntryUsesExportedConstants(validProject),
			...checkLspDiagnostics(validProject, wrongProject),
			...(await checkWrongEnumRejected(wrongProject)),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
