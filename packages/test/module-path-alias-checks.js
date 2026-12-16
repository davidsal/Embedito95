// T-068 (a): module import aliases (`@name` / `@/path`). Aliases declared in
// `config.json` and the default `@` -> `./src` root resolve local modules in
// checker, codegen and LSP, while the resolver rejects missing or escaping
// aliases and leaves relative imports and `@embedito95/*` packages intact.
import { execFile } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
	BUILD_DIRECTORY_NAME,
	CONFIG_FILE,
	ENTRY_OPTION,
	ERROR_CODE,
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
	MODULE_PATH_ALIAS_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const PROJECT_PLATFORM = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const ENTRY_NAMESPACE = "mod_display";
const PANEL_NAMESPACE = "mod_panel";
const LOCAL_NAMESPACE = "mod_local";
const WIDGET_NAMESPACE = "mod_widget";
const DISPLAY_HANDLE_TYPE = "core_object::Object<lib_ssd1306::Ssd1306Display>";
const runProcess = promisify(execFile);

const DISPLAY_SOURCE = [
	"import { I2C } from '@embedito95/i2c'",
	"import { getDisplayI2C, Ssd1306Display } from '@embedito95/ssd1306'",
	"import { sleep } from '@embedito95/async'",
	"",
	"export const display = getDisplayI2C(I2C.1)",
	"",
	"export const readDisplay = (value: Ssd1306Display): u8 => {",
	"  value.clearDisplay()",
	"  return 7",
	"}",
	"",
	"export const blink = async () => {",
	"  while (true) {",
	"    await sleep(100)",
	"  }",
	"}",
].join("\n");

const WIDGET_SOURCE = [
	"export type Widget = { value: u8 }",
	"",
	"export const widget: Widget = { value: 9 }",
].join("\n");

const PANEL_SOURCE = [
	"import { Widget, widget } from '@ui/widget'",
	"",
	"export const readPanel = (): u8 => {",
	"  const current: Widget = widget",
	"  return current.value",
	"}",
].join("\n");

const LOCAL_SOURCE = [
	"export const localValue = (): u8 => {",
	"  return 3",
	"}",
].join("\n");

const ENTRY_SOURCE = [
	"import { Pin, PinMode, setMode } from '@embedito95/gpio'",
	"import { display, readDisplay, blink } from '@/display'",
	"import { readPanel } from '@panel'",
	"import { localValue } from './local'",
	"",
	"const setup = () => {",
	"  setMode(Pin.LED_BUILTIN, PinMode.OUTPUT)",
	"  display.clearDisplay()",
	"  readDisplay(display)",
	"  readPanel()",
	"  localValue()",
	"  blink()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");

const writeSource = (projectDirectory, relativePath, source) => {
	const targetPath = join(projectDirectory, relativePath);
	mkdirSync(dirname(targetPath), { recursive: true });
	writeFileSync(targetPath, source, UTF8);
};

const updateConfigurationAliases = (projectDirectory, aliases) => {
	const configurationPath = join(projectDirectory, CONFIG_FILE);
	const configuration = JSON.parse(readFileSync(configurationPath, UTF8));
	configuration.aliases = aliases;
	writeFileSync(
		configurationPath,
		`${JSON.stringify(configuration, null, JSON_INDENTATION)}\n`,
		UTF8,
	);
};

const writeValidProjectSources = (projectDirectory) => {
	writeSource(projectDirectory, "src/display.e95", DISPLAY_SOURCE);
	writeSource(projectDirectory, "src/ui/widget.e95", WIDGET_SOURCE);
	writeSource(projectDirectory, "src/panel.e95", PANEL_SOURCE);
	writeSource(projectDirectory, "local.e95", LOCAL_SOURCE);
	writeSource(projectDirectory, ENTRY_FILE_NAME, ENTRY_SOURCE);
	// The `@ui` key normalizes to `ui` and overrides the earlier colliding
	// entry, so `@ui/widget` must resolve through `./src/ui`.
	updateConfigurationAliases(projectDirectory, {
		ui: "./src/wrong",
		"@ui": "./src/ui",
	});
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

const resolvePlatform = () => {
	return platforms.find((candidate) => {
		return candidate.name === PROJECT_PLATFORM;
	});
};

const checkCodegen = (projectDirectory) => {
	const generatedSource = readBuildFile(
		projectDirectory,
		`${PROJECT_PLATFORM}.ino`,
	);
	const displayHeader = readBuildFile(
		projectDirectory,
		"modules",
		"display",
		`${ENTRY_NAMESPACE}.h`,
	);
	const displaySource = readBuildFile(
		projectDirectory,
		"modules",
		"display",
		`${ENTRY_NAMESPACE}.cpp`,
	);
	const panelHeaderPath = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		PROJECT_PLATFORM,
		"modules",
		"panel",
		`${PANEL_NAMESPACE}.h`,
	);
	const widgetHeaderPath = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		PROJECT_PLATFORM,
		"modules",
		"widget",
		`${WIDGET_NAMESPACE}.h`,
	);
	return [
		expectEqual(
			"default @ alias imports the display module",
			generatedSource.includes(`#include <${ENTRY_NAMESPACE}.h>`),
			true,
		),
		expectEqual(
			"default bare @ alias imports the panel module",
			generatedSource.includes(`#include <${PANEL_NAMESPACE}.h>`),
			true,
		),
		expectEqual(
			"relative import still imports the local module",
			generatedSource.includes(`#include <${LOCAL_NAMESPACE}.h>`) &&
				generatedSource.includes(`${LOCAL_NAMESPACE}::localValue();`),
			true,
		),
		expectEqual(
			"declared @ui alias resolves the panel's widget dependency",
			existsSync(panelHeaderPath) && existsSync(widgetHeaderPath),
			true,
		),
		expectEqual(
			"@embedito95 package import still works in the entry",
			generatedSource.includes("core_gpio::setMode(") &&
				generatedSource.includes("core_gpio::OUTPUT"),
			true,
		),
		expectEqual(
			"module handle global is declared as an Object handle",
			displayHeader.includes(`extern ${DISPLAY_HANDLE_TYPE} display;`),
			true,
		),
		expectEqual(
			"module function parameter keeps the handle type",
			displayHeader.includes(`u8 readDisplay(${DISPLAY_HANDLE_TYPE} value);`),
			true,
		),
		expectEqual(
			"async function in an aliased module lowers to the add wrapper",
			generatedSource.includes(
				`${ENTRY_NAMESPACE}::_displayBlinkAsyncAdd(false);`,
			),
			true,
		),
		expectEqual(
			"async handler from an aliased module is registered",
			generatedSource.includes(`${ENTRY_NAMESPACE}::_displayBlinkAsyncHandler`),
			true,
		),
		expectEqual(
			"aliased module async body does not block on core_async::sleep",
			displaySource.includes("core_async::sleep"),
			false,
		),
		expectEqual(
			"entry calls the panel function resolved through a bare @ alias",
			generatedSource.includes(`${PANEL_NAMESPACE}::readPanel();`),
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

const computeDocumentDiagnostics = (projectDirectory, documentPath, source) => {
	const libraries = withLocalModules(
		loadLibrariesFromContext(projectDirectory),
		documentPath,
	);
	return computeDiagnostics(source, resolvePlatform(), libraries, false, true);
};

const findErrorDiagnostic = (diagnostics) => {
	return diagnostics.find((diagnostic) => {
		return diagnostic.severity === 1;
	});
};

const checkValidLsp = async (projectDirectory) => {
	const documentPath = join(projectDirectory, ENTRY_FILE_NAME);
	const diagnostics = computeDocumentDiagnostics(
		projectDirectory,
		documentPath,
		ENTRY_SOURCE,
	);
	const errors = diagnostics.filter((diagnostic) => {
		return diagnostic.severity === 1;
	});
	const documentUri = pathToFileURL(documentPath).href;
	const readPanelHover = await hoverDocument(
		documentUri,
		ENTRY_SOURCE,
		findHoverPosition(ENTRY_SOURCE, "readPanel()", 2),
	);
	const readDisplayHover = await hoverDocument(
		documentUri,
		ENTRY_SOURCE,
		findHoverPosition(ENTRY_SOURCE, "readDisplay(display)", 2),
	);
	return [
		expectEqual(
			"LSP reports no diagnostics for alias imports",
			errors
				.map((diagnostic) => {
					return diagnostic.code;
				})
				.join(","),
			"",
		),
		expectEqual(
			"LSP hover resolves a bare @ alias import",
			readPanelHover.includes("const readPanel(): u8"),
			true,
		),
		expectEqual(
			"LSP hover resolves a default @/ alias import",
			readDisplayHover.includes(`const readDisplay(value: Ssd1306Display): u8`),
			true,
		),
	];
};

const INVALID_MISSING_SOURCE = [
	"import { missing } from '@missing'",
	"",
	"const setup = () => {",
	"  missing()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");

const INVALID_ESCAPED_SOURCE = [
	"import { outside } from '@escaped'",
	"",
	"const setup = () => {",
	"  outside()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");

const INVALID_ABSOLUTE_SOURCE = [
	"import { outside } from '@absolute'",
	"",
	"const setup = () => {",
	"  outside()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");

const INVALID_PACKAGE_SOURCE = [
	"import { missing } from '@embedito95/no-such-package'",
	"",
	"const setup = () => {",
	"  missing()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");

const checkInvalidDiagnostic = (
	projectDirectory,
	fileName,
	source,
	expectedCode,
	expectedMessagePart,
) => {
	const documentPath = join(projectDirectory, fileName);
	writeSource(projectDirectory, fileName, source);
	const error = findErrorDiagnostic(
		computeDocumentDiagnostics(projectDirectory, documentPath, source),
	);
	return [
		expectEqual(
			`${fileName} reports ${expectedCode}`,
			error?.code,
			expectedCode,
		),
		expectEqual(
			`${fileName} explains the alias failure`,
			error?.message?.includes(expectedMessagePart) ?? false,
			true,
		),
	];
};

const captureBuildFailure = async (projectDirectory, entryFile) => {
	try {
		await runProcess(
			NODE_EXECUTABLE,
			[CLI_PATH, BUILD_COMMAND, ENTRY_OPTION, entryFile],
			{
				cwd: projectDirectory,
				env: { ...process.env, INIT_CWD: projectDirectory },
				encoding: UTF8,
			},
		);
		return null;
	} catch (error) {
		return error;
	}
};

const SYMLINK_UNAVAILABLE_CODES = new Set([
	"EPERM",
	"EACCES",
	"ENOSYS",
	"EOPNOTSUPP",
	"EINVAL",
	"EROFS",
]);

const createSymlinkForCheck = (target, linkPath) => {
	try {
		symlinkSync(target, linkPath, "dir");
		return null;
	} catch (error) {
		if (error?.code && SYMLINK_UNAVAILABLE_CODES.has(error.code)) {
			return error;
		}
		throw error;
	}
};

const checkSymlinkAliasContainment = (temporaryDirectory, projectDirectory) => {
	const outsideDirectory = join(temporaryDirectory, "outside-module");
	mkdirSync(outsideDirectory, { recursive: true });
	writeSource(outsideDirectory, "item.e95", "export const item = () => {}");
	const internalTarget = join(projectDirectory, "src", "link-target");
	mkdirSync(internalTarget, { recursive: true });
	writeSource(internalTarget, "item.e95", "export const item = () => {}");
	const escapedLinkPath = join(projectDirectory, "escaped-link");
	const internalLinkPath = join(projectDirectory, "src", "alias-link");
	const symlinkFailure =
		createSymlinkForCheck(outsideDirectory, escapedLinkPath) ??
		createSymlinkForCheck("link-target", internalLinkPath);
	if (symlinkFailure) {
		return [
			expectEqual(
				`LSP symlink alias containment: skipped (symlinks unavailable: ${symlinkFailure.code})`,
				true,
				true,
			),
		];
	}
	updateConfigurationAliases(projectDirectory, {
		escapedLink: "./escaped-link",
		internalLink: "./src/alias-link",
	});
	const escapedResults = checkInvalidDiagnostic(
		projectDirectory,
		"invalid_symlink_escape.e95",
		makeAliasImportSource("@escapedLink/item"),
		ERROR_CODE.moduleAliasOutsideProject,
		"Module alias '@escapedLink/item' escapes the project root",
	);
	const internalSource = makeAliasImportSource("@internalLink/item");
	const internalDocumentPath = join(
		projectDirectory,
		"valid_symlink_internal.e95",
	);
	writeSource(projectDirectory, "valid_symlink_internal.e95", internalSource);
	const internalErrors = computeDocumentDiagnostics(
		projectDirectory,
		internalDocumentPath,
		internalSource,
	).filter((diagnostic) => {
		return diagnostic.severity === 1;
	});
	return [
		...escapedResults,
		expectEqual(
			"LSP reports no diagnostics for an internal symlink alias",
			internalErrors
				.map((diagnostic) => {
					return diagnostic.code;
				})
				.join(","),
			"",
		),
	];
};

const checkCliAliasErrors = async (projectDirectory) => {
	const missingError = await captureBuildFailure(
		projectDirectory,
		"invalid_missing.e95",
	);
	const escapedError = await captureBuildFailure(
		projectDirectory,
		"invalid_escaped.e95",
	);
	return [
		expectEqual(
			"CLI build fails on a missing alias",
			missingError !== null,
			true,
		),
		expectEqual(
			"CLI build explains the missing alias",
			missingError?.stderr.includes("Cannot resolve module alias '@missing'") ??
				false,
			true,
		),
		expectEqual(
			"CLI build fails on an escaping alias",
			escapedError !== null,
			true,
		),
		expectEqual(
			"CLI build explains the escaping alias",
			escapedError?.stderr.includes(
				"Module alias '@escaped' escapes the project root",
			) ?? false,
			true,
		),
	];
};

const NO_ALIAS_IMPORT_SOURCE = [
	"const setup = () => {",
	"}",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");

const makeAliasImportSource = (source) => {
	return [
		`import { item } from '${source}'`,
		"",
		"const setup = () => {",
		"  item()",
		"}",
		"",
		"const main = () => {",
		"  setup()",
		"}",
		"",
		"main()",
	].join("\n");
};

export const runModulePathAliasChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), MODULE_PATH_ALIAS_TEMP_DIRECTORY_PREFIX),
	);
	const projectDirectory = await createProject(
		temporaryDirectory,
		PROJECT_PLATFORM,
	);

	try {
		writeValidProjectSources(projectDirectory);
		await buildProject(projectDirectory);
		const validResults = [
			...checkCodegen(projectDirectory),
			...(await checkValidLsp(projectDirectory)),
		];
		const symlinkResults = checkSymlinkAliasContainment(
			temporaryDirectory,
			projectDirectory,
		);
		updateConfigurationAliases(projectDirectory, {
			ui: "./src/ui",
			escaped: "../outside",
			absolute: "/tmp",
		});
		const invalidResults = [
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_missing.e95",
				INVALID_MISSING_SOURCE,
				ERROR_CODE.unknownModuleAlias,
				"Cannot resolve module alias '@missing'",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_escaped.e95",
				INVALID_ESCAPED_SOURCE,
				ERROR_CODE.moduleAliasOutsideProject,
				"Module alias '@escaped' escapes the project root",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_absolute.e95",
				INVALID_ABSOLUTE_SOURCE,
				ERROR_CODE.moduleAliasOutsideProject,
				"Module alias '@absolute' escapes the project root",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_package.e95",
				INVALID_PACKAGE_SOURCE,
				ERROR_CODE.unknownLibrary,
				"Unknown library '@embedito95/no-such-package'",
			),
			...(await checkCliAliasErrors(projectDirectory)),
		];
		updateConfigurationAliases(projectDirectory, {
			empty: "",
			numeric: 42,
			present: "./src/missing-target",
		});
		const invalidAliasResults = [
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_empty_alias.e95",
				makeAliasImportSource("@empty/item"),
				ERROR_CODE.invalidModuleAlias,
				"Invalid module alias '@empty/item'",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_numeric_alias.e95",
				makeAliasImportSource("@numeric/item"),
				ERROR_CODE.invalidModuleAlias,
				"Invalid module alias '@numeric/item'",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_missing_target.e95",
				makeAliasImportSource("@present"),
				ERROR_CODE.unknownModuleAlias,
				"Cannot resolve module alias '@present'",
			),
		];
		updateConfigurationAliases(projectDirectory, ["ui"]);
		const malformedArrayResults = [
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_aliases_array.e95",
				makeAliasImportSource("@ui/item"),
				ERROR_CODE.invalidModuleAliasConfig,
				"'aliases' must be an object mapping alias names to paths",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_aliases_array_no_alias_import.e95",
				NO_ALIAS_IMPORT_SOURCE,
				ERROR_CODE.invalidModuleAliasConfig,
				"'aliases' must be an object mapping alias names to paths",
			),
		];
		const malformedArrayCliError = await captureBuildFailure(
			projectDirectory,
			"invalid_missing.e95",
		);
		const malformedArrayCliResults = [
			expectEqual(
				"CLI build fails on malformed aliases configuration",
				malformedArrayCliError !== null,
				true,
			),
			expectEqual(
				"CLI build explains malformed aliases configuration",
				malformedArrayCliError?.stderr.includes(
					'Invalid "aliases" in config.json',
				) ?? false,
				true,
			),
		];
		updateConfigurationAliases(projectDirectory, "not-an-object");
		const malformedStringResults = [
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_aliases_string.e95",
				makeAliasImportSource("@ui/item"),
				ERROR_CODE.invalidModuleAliasConfig,
				"'aliases' must be an object mapping alias names to paths",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_aliases_string_no_alias_import.e95",
				NO_ALIAS_IMPORT_SOURCE,
				ERROR_CODE.invalidModuleAliasConfig,
				"'aliases' must be an object mapping alias names to paths",
			),
		];
		writeFileSync(join(projectDirectory, CONFIG_FILE), "{ not json", UTF8);
		const invalidJsonResults = [
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_config_json.e95",
				makeAliasImportSource("@ui/item"),
				ERROR_CODE.invalidModuleAliasConfig,
				"config.json is not valid JSON",
			),
			...checkInvalidDiagnostic(
				projectDirectory,
				"invalid_config_json_no_alias_import.e95",
				NO_ALIAS_IMPORT_SOURCE,
				ERROR_CODE.invalidModuleAliasConfig,
				"config.json is not valid JSON",
			),
		];
		const invalidJsonCliError = await captureBuildFailure(
			projectDirectory,
			"invalid_missing.e95",
		);
		const invalidJsonCliResults = [
			expectEqual(
				"CLI build fails on invalid config.json",
				invalidJsonCliError !== null,
				true,
			),
			expectEqual(
				"CLI build explains invalid config.json",
				invalidJsonCliError?.stderr.includes("config.json is not valid JSON") ??
					false,
				true,
			),
		];
		return [
			...validResults,
			...symlinkResults,
			...invalidResults,
			...invalidAliasResults,
			...malformedArrayResults,
			...malformedArrayCliResults,
			...malformedStringResults,
			...invalidJsonResults,
			...invalidJsonCliResults,
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
