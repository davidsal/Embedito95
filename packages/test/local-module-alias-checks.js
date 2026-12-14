// T-064: relative modules that export the same function name must resolve each
// `import { setup as alias }` to its own module namespace, and inlining the
// entry setup must not rewrite `mod_x::setup();` into `mod_x::// SETUP`.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { BUILD_DIRECTORY_NAME, UTF8 } from "embedito95-core";
import { onHover } from "../lsp/src/server/hover/index.js";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_ALIAS_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const PROJECT_PLATFORM = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const MODULE_A_FILE_NAME = "mod_a.e95";
const MODULE_B_FILE_NAME = "mod_b.e95";
const MODULE_A_DIRECTORY = "mod_a";
const MODULE_B_DIRECTORY = "mod_b";
const MODULE_A_NAMESPACE = "mod_mod_a";
const MODULE_B_NAMESPACE = "mod_mod_b";
const MODULE_A_SOURCE = [
	"import { I2C } from '@embedito95/i2c'",
	"import { getDisplayI2C } from '@embedito95/ssd1306'",
	"",
	"export const setup = () => {",
	"}",
	"export const taskA = () => {",
	"}",
	"export const ping = (value: u8): u8 => { return value }",
	"export const thing = getDisplayI2C(I2C.1)",
].join("\n");
const MODULE_B_SOURCE = [
	"import { SPI } from '@embedito95/spi'",
	"import { Pin } from '@embedito95/gpio'",
	"import { getMatrix } from '@embedito95/max7219'",
	"",
	"export const setup = () => {",
	"}",
	"export const taskB = () => {",
	"}",
	"export const ping = (first: u8, second: f32): boolean => { return true }",
	"export const thing = getMatrix(SPI.1, Pin.10)",
].join("\n");
const ENTRY_SOURCE = [
	"import { setup as setupA, taskA, ping as pingA, thing as first } from './mod_a'",
	"import { setup as setupB, taskB, ping as pingB, thing as second } from './mod_b'",
	"const setup = () => { setupA(); setupB(); taskA(); taskB() }",
	"const main = () => { setup(); setupA(); const resultA = pingA(1); const resultB = pingB(1, 2); first.clearDisplay(); second.clear() }",
	"main()",
].join("\n");
const SETUP_MARKER_LINE = "\t// SETUP";
const SETUP_BODY_BLOCK = [
	SETUP_MARKER_LINE,
	`\t${MODULE_A_NAMESPACE}::setup();`,
	`\t${MODULE_B_NAMESPACE}::setup();`,
	`\t${MODULE_A_NAMESPACE}::taskA();`,
	`\t${MODULE_B_NAMESPACE}::taskB();`,
].join("\n");
const PREFIXED_SETUP_MARKER_PATTERN = /mod_\w+::\s*\/\/ SETUP/;
const runProcess = promisify(execFile);

const writeProjectSources = (projectDirectory) => {
	writeFileSync(
		join(projectDirectory, MODULE_A_FILE_NAME),
		MODULE_A_SOURCE,
		UTF8,
	);
	writeFileSync(
		join(projectDirectory, MODULE_B_FILE_NAME),
		MODULE_B_SOURCE,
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

const checkAliasResolution = (generatedSource) => {
	return [
		expectEqual(
			"setup body calls each aliased module exactly once in order",
			generatedSource.includes(SETUP_BODY_BLOCK),
			true,
		),
		expectEqual(
			"main call to an aliased module setup targets module A",
			generatedSource.includes(
				`\t// MAIN\n\t${MODULE_A_NAMESPACE}::setup();\n`,
			),
			true,
		),
	];
};

const checkDuplicateExportAliasSignatures = (generatedSource) => {
	return [
		expectEqual(
			"alias pingA keeps module A arity and return type",
			generatedSource.includes(
				`\tconst u8 resultA = ${MODULE_A_NAMESPACE}::ping(1);`,
			),
			true,
		),
		expectEqual(
			"alias pingB keeps module B arity, parameter type and return type",
			generatedSource.includes(
				`\tconst boolean resultB = ${MODULE_B_NAMESPACE}::ping(1, (f32)(2.0f));`,
			),
			true,
		),
	];
};

const checkDuplicateExportValueTypeAliases = (generatedSource) => {
	return [
		expectEqual(
			"alias first keeps module A export type when modules share export name",
			generatedSource.includes(
				`lib_ssd1306::clearDisplay(${MODULE_A_NAMESPACE}::thing);`,
			),
			true,
		),
		expectEqual(
			"alias second keeps module B export type when modules share export name",
			generatedSource.includes(
				`lib_max7219::clear(${MODULE_B_NAMESPACE}::thing);`,
			),
			true,
		),
		expectEqual(
			"alias first does not emit a free function from module B type",
			generatedSource.includes(
				`lib_ssd1306::clearDisplay(${MODULE_B_NAMESPACE}::thing);`,
			),
			false,
		),
		expectEqual(
			"alias second does not emit a free function from module A type",
			generatedSource.includes(
				`lib_max7219::clear(${MODULE_A_NAMESPACE}::thing);`,
			),
			false,
		),
	];
};

const checkSetupMarker = (generatedSource) => {
	return [
		expectEqual(
			"setup marker is not prefixed by a module namespace",
			PREFIXED_SETUP_MARKER_PATTERN.test(generatedSource),
			false,
		),
		expectEqual(
			"setup marker line is emitted on its own",
			generatedSource.split("\n").includes(SETUP_MARKER_LINE),
			true,
		),
	];
};

const checkModuleSetupDeclarations = (projectDirectory) => {
	const moduleAHeader = readBuildFile(
		projectDirectory,
		"modules",
		MODULE_A_DIRECTORY,
		`${MODULE_A_NAMESPACE}.h`,
	);
	const moduleBHeader = readBuildFile(
		projectDirectory,
		"modules",
		MODULE_B_DIRECTORY,
		`${MODULE_B_NAMESPACE}.h`,
	);
	return [
		expectEqual(
			"module A header declares its exported setup",
			moduleAHeader.includes("void setup();"),
			true,
		),
		expectEqual(
			"module B header declares its exported setup",
			moduleBHeader.includes("void setup();"),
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

const checkDuplicateExportAliasHovers = async (projectDirectory) => {
	const documentUri = pathToFileURL(
		join(projectDirectory, ENTRY_FILE_NAME),
	).href;
	const hoverA = await hoverDocument(
		documentUri,
		ENTRY_SOURCE,
		findHoverPosition(ENTRY_SOURCE, "pingA(1)", 2),
	);
	const hoverB = await hoverDocument(
		documentUri,
		ENTRY_SOURCE,
		findHoverPosition(ENTRY_SOURCE, "pingB(1, 2)", 2),
	);
	return [
		expectEqual(
			"hover on pingA shows module A signature",
			hoverA.includes("const pingA(value: u8): u8"),
			true,
		),
		expectEqual(
			"hover on pingB shows module B signature",
			hoverB.includes("const pingB(first: u8, second: f32): boolean"),
			true,
		),
	];
};

export const runLocalModuleAliasChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_ALIAS_TEMP_DIRECTORY_PREFIX),
	);
	const projectDirectory = await createProject(
		temporaryDirectory,
		PROJECT_PLATFORM,
	);

	try {
		writeProjectSources(projectDirectory);
		await buildProject(projectDirectory);
		const generatedSource = readBuildFile(
			projectDirectory,
			`${PROJECT_PLATFORM}.ino`,
		);
		return [
			...checkAliasResolution(generatedSource),
			...checkDuplicateExportAliasSignatures(generatedSource),
			...checkDuplicateExportValueTypeAliases(generatedSource),
			...checkSetupMarker(generatedSource),
			...checkModuleSetupDeclarations(projectDirectory),
			...(await checkDuplicateExportAliasHovers(projectDirectory)),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
