// Checker cases for `callExpression` callees that are plain identifiers. A call
// is only valid when the name resolves to a function definition, a function
// reference or a function-typed parameter. Calling an integer, string, boolean,
// object, shape, enum, `AsyncTask<T>` or a variable that stores a function
// reference used to pass the checker and emit invalid C++ (or fail later in the
// lowered intermediate); these cases pin the source diagnostic at the callee.
// Sources run through the same `checkSource` pipeline the language server uses.
import { execFile } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	BUILD_DIRECTORY_NAME,
	CONFIG_FILE,
	ENTRY_OPTION,
	ERROR_CODE,
	formatDiagnosticMessage,
	JSON_INDENTATION,
	PROJECT_TYPE,
	SEVERITY,
	UTF8,
} from "embedito95-core";
import { ASYNC_TASK_DECLARATION } from "./async-task-type-parser-checks.js";
import {
	BUILD_COMMAND,
	CALL_TARGET_TEMP_DIRECTORY_PREFIX,
	CLI_PATH,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";
import {
	checkSource,
	createLibraries,
} from "./src/language/language-snapshot-harness.mjs";

const runProcess = promisify(execFile);

const TIMER_LIBRARY_NAME = "@embedito95/fake-timer";
const DEVICE_LIBRARY_NAME = "@embedito95/fake-device";
const CLOCK_LIBRARY_NAME = "@embedito95/fake-clock";
const TIME_LIBRARY_NAME = "@embedito95/time";
const BUILD_PLATFORM_NAME = "arduino-nano";

const LIBRARIES = createLibraries({
	knownLibraries: new Set([
		TIMER_LIBRARY_NAME,
		DEVICE_LIBRARY_NAME,
		CLOCK_LIBRARY_NAME,
		TIME_LIBRARY_NAME,
	]),
	libraryExports: {
		[TIMER_LIBRARY_NAME]: new Set(["sleep"]),
		[DEVICE_LIBRARY_NAME]: new Set(["getDevice"]),
		[CLOCK_LIBRARY_NAME]: new Set(["millis"]),
		[TIME_LIBRARY_NAME]: new Set(["getMillis"]),
	},
	libraryFunctions: {
		[TIMER_LIBRARY_NAME]: {
			sleep: {
				params: [{ name: "duration", type: "u32" }],
				returnType: "void",
			},
		},
		[DEVICE_LIBRARY_NAME]: {
			getDevice: { params: [], returnType: "Device" },
		},
		[CLOCK_LIBRARY_NAME]: {
			millis: { params: [], returnType: "u32" },
		},
		[TIME_LIBRARY_NAME]: {
			getMillis: { params: [], returnType: "u32" },
		},
	},
	libraryObjectTypes: {
		[DEVICE_LIBRARY_NAME]: {
			Device: {
				fields: { speed: { type: "u16" } },
				methods: {
					beginWrite: {
						params: [{ name: "value", type: "u16" }],
						returnType: "void",
					},
				},
			},
		},
	},
});

const TIMER_IMPORT = `import { sleep } from '${TIMER_LIBRARY_NAME}'`;
const DEVICE_IMPORT = `import { getDevice } from '${DEVICE_LIBRARY_NAME}'`;
const CLOCK_IMPORT = `import { millis } from '${CLOCK_LIBRARY_NAME}'`;
const CLOCK_ALIAS_IMPORT = `import { millis as clock } from '${CLOCK_LIBRARY_NAME}'`;

const PROGRAM_PREFIX = ASYNC_TASK_DECLARATION;
const CALLEE_LOCATION_MARKER = {
	integer: "n()",
	string: "text()",
	boolean: "flag()",
	nominal: "persona()",
	shape: "point()",
	enum: "level()",
	asyncTask: "persona()",
	localReference: "reference()",
	libraryReference: "reference()",
	shadowedParameter: "millis(1)",
	shadowedLocal: "millis(1)",
	shadowedAlias: "clock(1)",
};

const buildProgram = (topLevelLines, bodyLines) => {
	return [
		PROGRAM_PREFIX,
		...topLevelLines,
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		...bodyLines,
		"}",
		"main()",
	].join("\n");
};

const INTEGER_SOURCE = buildProgram(
	[],
	["    const n = 1", "    const m = n()"],
);

const STRING_SOURCE = buildProgram(
	[],
	['    const text = "hola"', "    text()"],
);

const BOOLEAN_SOURCE = buildProgram(
	[],
	["    const flag = true", "    flag()"],
);

const NOMINAL_SOURCE = buildProgram(
	[
		"type Persona = { name: string, age: i32 }",
		'const getPersona = (): Persona => { return { name: "ana", age: 3 } }',
	],
	["    const persona = getPersona()", "    persona()"],
);

const SHAPE_SOURCE = buildProgram(
	[],
	["    const point = { x: 1 }", "    point()"],
);

const ENUM_SOURCE = buildProgram(
	["enum Level { LOW, HIGH }"],
	["    const level: Level = Level.HIGH", "    level()"],
);

const ASYNC_TASK_SOURCE = buildProgram(
	['const getPersona = async () => { return { name: "ana" } }'],
	["    const persona = getPersona()", "    persona()"],
);

const LOCAL_REFERENCE_SOURCE = buildProgram(
	["const getPersona = () => { return 1 }"],
	["    const reference = getPersona", "    reference()"],
);

const LIBRARY_REFERENCE_SOURCE = buildProgram(
	[TIMER_IMPORT],
	["    const reference = sleep", "    reference()"],
);

const CALLBACK_PARAMETER_SOURCE = buildProgram(
	[
		"const run = (callback: (value: i16) => void) => { callback(2) }",
		"const handler = (value: i16) => {}",
	],
	["    run(handler)"],
);

const LOCAL_FUNCTION_SOURCE = buildProgram(
	["const helper = () => { return 1 }"],
	["    const answer = helper()"],
);

const LIBRARY_FUNCTION_SOURCE = buildProgram([TIMER_IMPORT], ["    sleep(1)"]);

// A local binding (a parameter, a local or an import alias) shadows an imported
// function of the same name. Calling the shadowing `i16` must report a non
// callable callee instead of silently emitting `millis(1)` in C++.
const SHADOWED_PARAMETER_SOURCE = buildProgram(
	[CLOCK_IMPORT, "const shadowWithParameter = (millis: i16) => { millis(1) }"],
	["    shadowWithParameter(1)"],
);

const SHADOWED_LOCAL_SOURCE = buildProgram(
	[CLOCK_IMPORT],
	["    const millis: i16 = 3", "    millis(1)"],
);

const SHADOWED_ALIAS_SOURCE = buildProgram(
	[CLOCK_ALIAS_IMPORT],
	["    const clock: i16 = 3", "    clock(1)"],
);

// A function-typed parameter with the import name is still callable: only the
// value shadows the import, and its own `(value: i16) => void` signature wins.
const SHADOWED_CALLBACK_PARAMETER_SOURCE = buildProgram(
	[
		CLOCK_IMPORT,
		"const runWithCallback = (millis: (value: i16) => void) => { millis(1) }",
		"const handler = (value: i16) => {}",
	],
	["    runWithCallback(handler)"],
);

const METHOD_SOURCE = buildProgram(
	[DEVICE_IMPORT],
	["    const bus = getDevice()", "    bus.beginWrite(60)"],
);

const positionOf = (source, marker) => {
	const index = source.indexOf(marker);
	const before = source.slice(0, index);
	const lines = before.split("\n");
	return `${lines.length}:${lines[lines.length - 1].length + 1}`;
};

const collectErrors = (source) => {
	return checkSource(source, LIBRARIES).errors;
};

const errorsWithCode = (errors, code) => {
	return errors.filter((error) => {
		return error.code === code;
	});
};

const findError = (errors) => {
	return errors.find((error) => {
		return (error.severity ?? SEVERITY.error) === SEVERITY.error;
	});
};

const formatLocation = (diagnostic) => {
	const start = diagnostic?.location?.start;
	return start ? `${start.line}:${start.column}` : "?";
};

const checkCallTargetCase = (label, source, errorCode, marker) => {
	const errors = collectErrors(source);
	const diagnostics = errorsWithCode(errors, errorCode);
	const diagnostic = diagnostics[0];
	const message = diagnostic ? formatDiagnosticMessage(diagnostic) : "";
	return [
		expectEqual(
			`${label} used as a callee reports ${errorCode}`,
			diagnostics.length,
			1,
		),
		expectEqual(
			`the ${label} callee error points at the callee`,
			formatLocation(diagnostic),
			positionOf(source, CALLEE_LOCATION_MARKER[marker]),
		),
		expectEqual(
			`the ${label} callee error is not a warning`,
			diagnostic?.severity,
			SEVERITY.error,
		),
		expectEqual(
			`the ${label} callee error names the callee`,
			message.includes(`'${diagnostic?.params?.name}'`),
			true,
		),
	];
};

const checkIntegerCallee = () => {
	return checkCallTargetCase(
		"an integer",
		INTEGER_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"integer",
	);
};

const checkStringCallee = () => {
	return checkCallTargetCase(
		"a string",
		STRING_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"string",
	);
};

const checkBooleanCallee = () => {
	return checkCallTargetCase(
		"a boolean",
		BOOLEAN_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"boolean",
	);
};

const checkNominalObjectCallee = () => {
	return checkCallTargetCase(
		"a nominal object",
		NOMINAL_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"nominal",
	);
};

const checkAnonymousShapeCallee = () => {
	const results = checkCallTargetCase(
		"an anonymous shape",
		SHAPE_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"shape",
	);
	const [diagnostic] = errorsWithCode(
		collectErrors(SHAPE_SOURCE),
		ERROR_CODE.callTargetNotCallable,
	);
	results.push(
		expectEqual(
			"the shape callee error reports the encoded shape type",
			diagnostic?.params?.type,
			"object:{x:i8}",
		),
	);
	return results;
};

const checkEnumCallee = () => {
	const results = checkCallTargetCase(
		"an enum value",
		ENUM_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"enum",
	);
	const [diagnostic] = errorsWithCode(
		collectErrors(ENUM_SOURCE),
		ERROR_CODE.callTargetNotCallable,
	);
	results.push(
		expectEqual(
			"the enum callee error reports the enum type",
			diagnostic?.params?.type,
			"Level",
		),
	);
	return results;
};

const checkAsyncTaskCallee = () => {
	const results = checkCallTargetCase(
		"an AsyncTask",
		ASYNC_TASK_SOURCE,
		ERROR_CODE.asyncTaskCall,
		"asyncTask",
	);
	const [diagnostic] = errorsWithCode(
		collectErrors(ASYNC_TASK_SOURCE),
		ERROR_CODE.asyncTaskCall,
	);
	const message = diagnostic ? formatDiagnosticMessage(diagnostic) : "";
	results.push(
		expectEqual(
			"the AsyncTask call error tells the author to await",
			message.includes("await") &&
				message.includes("const value = await persona"),
			true,
		),
	);
	return results;
};

const checkLocalFunctionReferenceCallee = () => {
	const results = checkCallTargetCase(
		"a local function reference",
		LOCAL_REFERENCE_SOURCE,
		ERROR_CODE.functionReferenceCall,
		"localReference",
	);
	const [diagnostic] = errorsWithCode(
		collectErrors(LOCAL_REFERENCE_SOURCE),
		ERROR_CODE.functionReferenceCall,
	);
	const message = diagnostic ? formatDiagnosticMessage(diagnostic) : "";
	results.push(
		expectEqual(
			"the local function reference error names the original function",
			message.includes("Call 'getPersona' directly"),
			true,
		),
	);
	return results;
};

const checkLibraryFunctionReferenceCallee = () => {
	const results = checkCallTargetCase(
		"a library function reference",
		LIBRARY_REFERENCE_SOURCE,
		ERROR_CODE.functionReferenceCall,
		"libraryReference",
	);
	const [diagnostic] = errorsWithCode(
		collectErrors(LIBRARY_REFERENCE_SOURCE),
		ERROR_CODE.functionReferenceCall,
	);
	const message = diagnostic ? formatDiagnosticMessage(diagnostic) : "";
	results.push(
		expectEqual(
			"the library function reference error names the original function",
			message.includes("Call 'sleep' directly"),
			true,
		),
	);
	return results;
};

const checkShadowedParameterCallee = () => {
	return checkCallTargetCase(
		"a shadowing i16 parameter",
		SHADOWED_PARAMETER_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"shadowedParameter",
	);
};

const checkShadowedLocalCallee = () => {
	return checkCallTargetCase(
		"a shadowing i16 local",
		SHADOWED_LOCAL_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"shadowedLocal",
	);
};

const checkShadowedAliasCallee = () => {
	return checkCallTargetCase(
		"a shadowing i16 local of an import alias",
		SHADOWED_ALIAS_SOURCE,
		ERROR_CODE.callTargetNotCallable,
		"shadowedAlias",
	);
};

const checkNoErrorCase = (label, source) => {
	const errors = collectErrors(source);
	const diagnostic = findError(errors);
	return [
		expectEqual(
			`${label} reports no error diagnostic`,
			diagnostic?.code,
			undefined,
		),
	];
};

const checkCallbackParameterCallable = () => {
	return checkNoErrorCase(
		"calling a function-typed parameter",
		CALLBACK_PARAMETER_SOURCE,
	);
};

const checkShadowedCallbackParameterCallable = () => {
	return checkNoErrorCase(
		"calling a function-typed parameter that shadows an import",
		SHADOWED_CALLBACK_PARAMETER_SOURCE,
	);
};

const checkLocalFunctionCall = () => {
	return checkNoErrorCase("calling a local function", LOCAL_FUNCTION_SOURCE);
};

const checkLibraryFunctionCall = () => {
	return checkNoErrorCase(
		"calling a library function",
		LIBRARY_FUNCTION_SOURCE,
	);
};

const checkMethodCall = () => {
	return checkNoErrorCase("calling a method", METHOD_SOURCE);
};

const writeProjectConfiguration = (projectDirectory) => {
	const configuration = {
		name: "arduino-nano",
		type: PROJECT_TYPE,
		platform: "arduino-nano",
		core: [],
		libraries: [],
	};
	mkdirSync(projectDirectory, { recursive: true });
	writeFileSync(
		join(projectDirectory, CONFIG_FILE),
		`${JSON.stringify(configuration, null, JSON_INDENTATION)}\n`,
		UTF8,
	);
};

const BUILD_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const n = 1",
	"    const m = n()",
	"}",
	"main()",
].join("\n");

// The module function and the shadowing parameter share the name, so the call
// must resolve to the local `i16` and fail before codegen instead of emitting
// `millis(1)` in C++.
const SHADOWED_BUILD_SOURCE = [
	"const millis = (): i16 => { return 1 }",
	"const shadowWithParameter = (millis: i16) => { millis(1) }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    shadowWithParameter(1)",
	"}",
	"main()",
].join("\n");

// A parameter that shadows a real imported library function: the build must
// fail before codegen instead of emitting `getMillis(1)`.
const SHADOWED_IMPORT_SOURCE = [
	`import { getMillis } from '${TIME_LIBRARY_NAME}'`,
	"const shadowWithParameter = (getMillis: i16) => { getMillis(1) }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    shadowWithParameter(1)",
	"}",
	"main()",
].join("\n");

const runBuild = async (projectDirectory) => {
	try {
		await runProcess(
			NODE_EXECUTABLE,
			[CLI_PATH, BUILD_COMMAND, ENTRY_OPTION, "main.e95"],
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

const checkBuildFailsWithSource = async ({
	label,
	source,
	diagnosticFragment,
}) => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), CALL_TARGET_TEMP_DIRECTORY_PREFIX),
	);
	const projectDirectory = join(temporaryDirectory, "arduino-nano");
	try {
		writeProjectConfiguration(projectDirectory);
		writeFileSync(join(projectDirectory, "main.e95"), source, UTF8);
		const buildError = await runBuild(projectDirectory);
		const stderr = buildError?.stderr ?? "";
		return [
			expectEqual(`${label} fails the build`, buildError !== null, true),
			expectEqual(
				`${label} reports the checker diagnostic instead of emitting C++`,
				stderr.includes(diagnosticFragment),
				true,
			),
			expectEqual(
				`${label} writes no artifact`,
				existsSync(join(projectDirectory, BUILD_DIRECTORY_NAME)),
				false,
			),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};

const checkBuildFailsBeforeCodegen = async () => {
	return checkBuildFailsWithSource({
		label: "calling a non-callable variable",
		source: BUILD_SOURCE,
		diagnosticFragment: "Cannot call 'n'",
	});
};

const checkShadowedBuildFailsBeforeCodegen = async () => {
	return checkBuildFailsWithSource({
		label: "calling a shadowing parameter",
		source: SHADOWED_BUILD_SOURCE,
		diagnosticFragment: "Cannot call 'millis'",
	});
};

const checkShadowedImportBuildFailsBeforeCodegen = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), CALL_TARGET_TEMP_DIRECTORY_PREFIX),
	);
	try {
		const projectDirectory = await createProject(
			temporaryDirectory,
			BUILD_PLATFORM_NAME,
		);
		writeFileSync(
			join(projectDirectory, "main.e95"),
			SHADOWED_IMPORT_SOURCE,
			UTF8,
		);
		const buildError = await runBuild(projectDirectory);
		const stderr = buildError?.stderr ?? "";
		const diagnostics = errorsWithCode(
			collectErrors(SHADOWED_IMPORT_SOURCE),
			ERROR_CODE.callTargetNotCallable,
		);
		return [
			expectEqual(
				"calling an i16 that shadows an imported function fails the build",
				buildError !== null,
				true,
			),
			expectEqual(
				"the shadowed import reports the checker diagnostic instead of emitting C++",
				stderr.includes("Cannot call 'getMillis'"),
				true,
			),
			expectEqual(
				"the checker reports callTargetNotCallable for the shadowed import",
				diagnostics.length,
				1,
			),
			expectEqual(
				"the shadowed import build writes no artifact",
				existsSync(join(projectDirectory, BUILD_DIRECTORY_NAME)),
				false,
			),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};

export const runCallTargetChecks = async () => {
	return [
		...checkIntegerCallee(),
		...checkStringCallee(),
		...checkBooleanCallee(),
		...checkNominalObjectCallee(),
		...checkAnonymousShapeCallee(),
		...checkEnumCallee(),
		...checkAsyncTaskCallee(),
		...checkLocalFunctionReferenceCallee(),
		...checkLibraryFunctionReferenceCallee(),
		...checkShadowedParameterCallee(),
		...checkShadowedLocalCallee(),
		...checkShadowedAliasCallee(),
		...checkCallbackParameterCallable(),
		...checkShadowedCallbackParameterCallable(),
		...checkLocalFunctionCall(),
		...checkLibraryFunctionCall(),
		...checkMethodCall(),
		...(await checkBuildFailsBeforeCodegen()),
		...(await checkShadowedBuildFailsBeforeCodegen()),
		...(await checkShadowedImportBuildFailsBeforeCodegen()),
	];
};
