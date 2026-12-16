// The LSP package has no importable public entry point (`src/index.js` starts
// the language server), so the checks import the hover internals directly.
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	check,
	ERROR_CODE,
	formatDiagnosticMessage,
	parse,
	resolvePlatformTypes,
	SEVERITY,
	tokenize,
} from "embedito95-core";
import { onCompletion } from "../lsp/src/server/completions/index.js";
import { onHover } from "../lsp/src/server/hover/index.js";
import { loadLibrariesFromContext } from "../lsp/src/server/shared/libraries.js";
import { REGISTRY_LIBRARIES_DIRECTORY } from "./constants.js";
import { expectEqual } from "./reporting.js";
import { REPOSITORY_ROOT, TESTERS_DIRECTORY } from "./runner-harness.js";

const DOCUMENT_URI = "file:///tmp/embedito95-lsp-hover/main.e95";
const MATH_LIBRARY_FUNCTION_NAME = "arcSine";
const MATH_LIBRARY_PACKAGE_NAME = "@embedito95/math";
// A document URI inside the registry lets the hover load the real core library
// exports (it resolves the registry base from the document path), so the math
// signature and doc comment under test are the ones the editor shows.
const MATH_DOCUMENT_URI = pathToFileURL(
	join(
		REPOSITORY_ROOT,
		"packages",
		"registry",
		"src",
		"core",
		"math",
		"main.e95",
	),
).href;
const MATH_SOURCE = [
	"import { arcSine, bitMask } from '@embedito95/math'",
	"export const angle = arcSine(0.5)",
	"export const mask = bitMask(7)",
].join("\n");
const MATH_DECLARATION_SOURCE = readFileSync(
	join(
		REPOSITORY_ROOT,
		"packages",
		"registry",
		"src",
		"core",
		"math",
		"main.e95",
	),
	"utf8",
);
const MATH_OVERLOAD_SOURCE = [
	"import { square } from '@embedito95/math'",
	"const wide: f64 = 3.14159265358979",
	"const narrow: f32 = 3.1415927",
	"const wideResult = square(wide)",
	"const narrowResult = square(narrow)",
	"const literalResult = square(3)",
].join("\n");
const MATH_OVERLOAD_F64_PREFIX = "```e95\nconst wideResult: f64";
const MATH_OVERLOAD_F32_PREFIX = "```e95\nconst narrowResult: f32";
const MATH_OVERLOAD_LITERAL_PREFIX = "```e95\nconst literalResult: f32";
const MATH_INTEGER_OVERLOAD_SOURCE = [
	"import { clamp } from '@embedito95/math'",
	"const bigUnsigned: u32 = 3000000000",
	"const low: i32 = -5",
	"const high: i32 = 10",
	"const wideResult = clamp(bigUnsigned, 0, 10)",
	"const bigUnsignedResult = clamp(bigUnsigned, low, high)",
	"const smallResult = clamp(5, 0, 10)",
].join("\n");
const MATH_INTEGER_I64_PREFIX = "```e95\nconst wideResult: i64";
const MATH_INTEGER_BOUND_I64_PREFIX = "```e95\nconst bigUnsignedResult: i64";
const MATH_INTEGER_I32_PREFIX = "```e95\nconst smallResult: i32";
// A document inside the console core library loads the real
// `@embedito95/console` exports, so console hover/completions resolve the same
// library surface the editor sees in a host project.
const CONSOLE_DOCUMENT_URI = pathToFileURL(
	join(
		REPOSITORY_ROOT,
		"packages",
		"registry",
		"src",
		"core",
		"console",
		"main.e95",
	),
).href;
const CONSOLE_SOURCE = [
	"import { console } from '@embedito95/console'",
	'console.log("x")',
].join("\n");
const CONSOLE_LOG_DOC =
	"```e95\nlog: (data: string | char | u8 | i8 | u16 | i16 | u32 | i32 | u64 | i64 | f32 | f64 | boolean | null) => void\n```\n\nWrites one value followed by a line terminator.  \n@param data - Text, numeric, boolean or character value to write; `null`  \nwrites the literal text `null`";
const CONSOLE_CONSTANT_HOVER =
	"```e95\nconst console: Console\n```\n\nConsole bound to the standard output of the host platform.";
// A document inside the Arduino Nano project loads the AVR platform (word
// size 16), so the hover proves the editor and the codegen share the checker
// inference that widens `let` locals to the platform word type. The generated
// testers directory is gitignored, so fall back to the versioned project
// fixture when a fresh checkout has not created it yet.
const ASYNC_AVR_FIXTURE_PROJECT_DIRECTORY = join(
	REPOSITORY_ROOT,
	"packages",
	"test",
	"fixtures",
	"arduino-nano-lsp",
);
const ASYNC_AVR_PROJECT_DIRECTORY = existsSync(
	join(TESTERS_DIRECTORY, "config.json"),
)
	? TESTERS_DIRECTORY
	: ASYNC_AVR_FIXTURE_PROJECT_DIRECTORY;
const ASYNC_AVR_DOCUMENT_URI = pathToFileURL(
	join(ASYNC_AVR_PROJECT_DIRECTORY, "hover.e95"),
).href;
const ASYNC_NESTED_SOURCE = [
	"const fade = async () => {",
	"    let value = 0",
	"    let step = 1",
	"    while (value < 10) {",
	"        if (value > 0) {",
	"            if (step > 0) {",
	"                value = value + step",
	"            } else {",
	"                step = step + 1",
	"            }",
	"        }",
	"        value = value + step",
	"        step = step + value",
	"    }",
	"}",
].join("\n");

const ASYNC_TASK_DOCUMENT_URI = "file:///tmp/embedito95-lsp-async/main.e95";
const ASYNC_TASK_SOURCE = [
	"const getNumberAsync = async () => {",
	"    return 20",
	"}",
	"const task: AsyncTask<i8> = getNumberAsync()",
	"task.value",
	"task.completed",
	"const readTask = async (): AsyncTask => {",
	"    return 1",
	"}",
	"const readNumberAsync = async (): AsyncTask<i8> => {",
	"    return 1",
	"}",
].join("\n");
const ASYNC_TASK_ASSIGNMENT_DIAGNOSTIC_SOURCE = [
	"const getNumberAsync = async () => {",
	"    return 20",
	"}",
	"const n: i8 = getNumberAsync()",
].join("\n");
const ASYNC_TASK_AWAIT_DIAGNOSTIC_SOURCE = [
	"const getNumberAsync = async () => {",
	"    return 20",
	"}",
	"const readNumberAsync = async (): AsyncTask<i8> => {",
	"    const n: i8 = await getNumberAsync()",
	"    return n",
	"}",
].join("\n");
const ASYNC_TASK_INVALID_AWAIT_SOURCE = [
	"const readAsync = async () => {",
	"    const n: i8 = 20",
	"    await n",
	"}",
].join("\n");
const ASYNC_TASK_USER_GENERIC_SOURCE = "const x: Foo<i8> = 1";

const OBJECT_COMPLETION_SOURCE = [
	"type Reading = {",
	"    getValue: () => i8",
	"    value: i8",
	"}",
	"const reading: Reading = { getValue: () => 1, value: 1 }",
	"reading.",
].join("\n");
const OBJECT_COMPLETION_LABELS = "getValue,value";
// Narrowing is only observable through the receiver surface: inside the branch
// the nullable union collapses to its non-null member, while the wide union has
// no member surface outside it.
const NARROWED_STRING_COMPLETION_SOURCE = [
	"const inspect = (value: string | null): void => {",
	"    if (value != null) {",
	"        value.",
	"    }",
	"}",
].join("\n");
const NARROWED_OBJECT_COMPLETION_SOURCE = [
	"type Reading = {",
	"    getValue: () => i8",
	"    value: i8",
	"}",
	"const inspect = (reading: Reading | null): void => {",
	"    if (reading != null) {",
	"        reading.",
	"    }",
	"}",
].join("\n");
const WIDE_NULLABLE_OBJECT_COMPLETION_SOURCE = [
	"type Reading = {",
	"    getValue: () => i8",
	"}",
	"const inspect = (reading: Reading | null): void => {",
	"    reading.",
	"}",
].join("\n");
const FUNCTION_RECEIVER_COMPLETION_SOURCE = [
	"type Reading = {",
	"    getValue: () => i8",
	"    value: i8",
	"}",
	"const makeReading = (): Reading => {",
	"    return { getValue: () => 1, value: 1 }",
	"}",
	"makeReading().",
].join("\n");
const INDEX_RECEIVER_COMPLETION_SOURCE = [
	"type Reading = {",
	"    getValue: () => i8",
	"    value: i8",
	"}",
	"const readings: Reading[] = []",
	"readings[0].",
].join("\n");
const STRING_INDEX_RECEIVER_COMPLETION_SOURCE = [
	'const words: string[] = ["a"]',
	"words[0].",
].join("\n");
const CAST_RECEIVER_COMPLETION_SOURCE = [
	"const value: string | null = null",
	"(value as string).",
].join("\n");
// An indexed array is not an array literal: `bytes [0].` must resolve the
// element type rather than offer the array surface.
const INDEXED_ARRAY_FALSE_POSITIVE_SOURCE = [
	"const bytes: u8[] = [1, 2]",
	"bytes [0].",
].join("\n");
const ASYNC_TASK_COMPLETION_SOURCE = [
	"const getNumberAsync = async () => {",
	"    return 20",
	"}",
	"const task: AsyncTask<i8> = getNumberAsync()",
	"task.",
].join("\n");
const ASYNC_TASK_COMPLETION_LABELS = "completed,value";
const SSD1306_DOCUMENT_URI = pathToFileURL(
	join(
		REPOSITORY_ROOT,
		"packages",
		"registry",
		"src",
		"libraries",
		"ssd1306",
		"main.e95",
	),
).href;
const LIBRARY_FIELD_COMPLETION_SOURCE = [
	"const transport: DisplayTransport = { i2cChannel: 0, spiChannel: 0, chipSelectChannel: 0, dataCommandChannel: 0, usesSpi: false }",
	"transport.",
].join("\n");
const LIBRARY_FIELD_COMPLETION_LABELS =
	"i2cChannel,spiChannel,chipSelectChannel,dataCommandChannel,usesSpi";
const METHOD_COMPLETION_KIND = 3;
const FIELD_COMPLETION_KIND = 6;

const AVR_F64_DOCUMENT_URI = pathToFileURL(
	join(ASYNC_AVR_FIXTURE_PROJECT_DIRECTORY, "f64-hover.e95"),
).href;
const STM32_F64_FIXTURE_PROJECT_DIRECTORY = join(
	REPOSITORY_ROOT,
	"packages",
	"test",
	"fixtures",
	"stm32-bluepill-lsp",
);
const STM32_F64_DOCUMENT_URI = pathToFileURL(
	join(STM32_F64_FIXTURE_PROJECT_DIRECTORY, "f64-hover.e95"),
).href;
const F64_TYPE_NAME = "f64";
const INVENTED_TYPE_NAME = "f128";
const F64_SOURCE = [
	`const ratio: ${F64_TYPE_NAME} = 0.5`,
	`const total: ${F64_TYPE_NAME} = ratio + 0.25`,
].join("\n");
// The negative control keeps the same shape but uses a type no platform
// declares, so it must trip the checker's type diagnostics.
const INVENTED_TYPE_SOURCE = F64_SOURCE.replaceAll(
	F64_TYPE_NAME,
	INVENTED_TYPE_NAME,
);
const REGISTRY_PLATFORMS_DIRECTORY = join(
	REPOSITORY_ROOT,
	"packages",
	"registry",
	"src",
	"platforms",
);

const SOURCE = [
	"type Writer = {",
	"    write: (value: i16) => void",
	"}",
	"type Screen = {",
	"    paint: () => void",
	"}",
	"const getScreen = (writer: Writer): Screen => {",
	"    /** Paints the first byte. */",
	"    const paint = () => {",
	"        writer.write(1)",
	"    }",
	"    return { paint: paint }",
	"}",
	"const makeValue = (): i16 => {",
	"    const value: i16 = 2",
	"    return value",
	"}",
	"const writer: Writer = { write: (value: i16) => {} }",
	"const screen: Screen = getScreen(writer)",
	"screen.paint()",
].join("\n");

const FUNCTION_VALUE_SOURCE = [
	"const paint = () => { }",
	"const p = paint",
	"const getNumberAsync = async () => {",
	"    return 20",
	"}",
	"const asyncP = getNumberAsync",
	"const makeNumber = (): i16 => {",
	"    return 2",
	"}",
	"const count = makeNumber()",
	"const scalar: i16 = 1",
	"const badCall = scalar()",
	"const persona: AsyncTask<i16> = null",
	"const badTask = persona()",
].join("\n");

const MATH_FUNCTION_VALUE_SOURCE = [
	"import { clamp as limit } from '@embedito95/math'",
	"const constrained = limit",
].join("\n");

const ASYNC_LIBRARY_DOCUMENT_URI = pathToFileURL(
	join(
		REPOSITORY_ROOT,
		"packages",
		"registry",
		"src",
		"core",
		"async",
		"main.e95",
	),
).href;
const ASYNC_FUNCTION_VALUE_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const pause = sleep",
].join("\n");

const FUNCTION_TYPE_SOURCE = [
	"const observe = (callback: () => void) => { callback() }",
	"const report = (callback: (value: i16) => void): i16 => {",
	"    callback(1)",
	"    return 2",
	"}",
	"const nested = (callback: (value: i16) => void) => {",
	"    const inner = () => { callback(2) }",
	"}",
].join("\n");

const findPosition = (source, marker, offset = 0) => {
	const index = source.indexOf(marker);
	const point = index + offset;
	const before = source.slice(0, point);
	const lines = before.split("\n");
	return {
		line: lines.length - 1,
		character: lines[lines.length - 1].length,
	};
};

const hoverInDocument = async (documentUri, source, position) => {
	const documents = new Map([
		[documentUri, { uri: documentUri, getText: () => source }],
	]);
	const hover = await onHover(
		{
			textDocument: { uri: documentUri },
			position,
		},
		documents,
	);
	return hover?.contents?.value ?? null;
};

const hoverAt = async (position) => {
	return hoverInDocument(DOCUMENT_URI, SOURCE, position);
};

const STRING_SOURCE = [
	'const text: string = "Hello"',
	"text.getCharacter(0)",
	"text.charAt(0)",
	"text.getSlice(0, 2)",
	'text.findTextFrom("l", 0)',
	'text.findLastTextFrom("l", 4)',
	'text.hasPrefix("He")',
	'text.hasSuffix("lo")',
	'text.matchesText("Hello")',
	'text.matchesTextIgnoringCase("hello")',
	"text.length()",
].join("\n");

const STRING_DIAGNOSTIC_SOURCE = [
	"const inspect = (text: string, flag: boolean): boolean => {",
	"    if (flag) {",
	'        if (text.hasPrefix("He")) {',
	'            return text.getSlice(1).matchesText("el")',
	"        }",
	"    }",
	"    return false",
	"}",
	'export const nested = inspect("Hello", true)',
].join("\n");

const STRING_TYPE_DIAGNOSTIC_SOURCE = [
	'const text: string = "Hello"',
	"export const badType = text.findTextFrom(1, 0)",
].join("\n");

const STRING_CHAINED_SOURCE = [
	'const text: string = "Hello"',
	'text.getSlice(0, 2).matchesText("He")',
].join("\n");

const STRING_PARAMETER_COMPLETION_SOURCE = [
	"const inspect = (text: string): void => {",
	"    text.",
	"}",
].join("\n");

const STRING_LOCAL_COMPLETION_SOURCE = [
	"const inspect = (): void => {",
	'    const text: string = "Hello"',
	"    text.",
	"}",
].join("\n");

const STRING_NESTED_COMPLETION_SOURCE = [
	"const inspect = (flag: boolean): void => {",
	"    if (flag) {",
	'        const text: string = "Hello"',
	"        text.",
	"    }",
	"}",
].join("\n");

const STRING_COMPLETION_LABELS =
	"length,push,pop,getCharacter,charAt,getSlice,findTextFrom,findLastTextFrom,hasPrefix,hasSuffix,matchesText,matchesTextIgnoringCase,setCharacter,appendText,replaceText,removeRange,trimWhitespace,toUpperCase,toLowerCase,parseInteger,parseFloat32,parseFloat64,toByteArray,toCharacterArray,reserveCapacity";

const ARRAY_COMPLETION_LABELS =
	"length,capacity,pop,push,reserve,shrink,truncate";

const ARRAY_SOURCE = [
	"/** Bytes read from the bus. */",
	"const bytes: u8[] = [1, 2]",
	"bytes.length()",
	"bytes.capacity()",
	"bytes.push(3)",
	"const numbers = [10, 20]",
	"numbers.length()",
	"const literalSize = [1, 2].length()",
	"const emptyCapacity = [].capacity()",
	"/** Greeting text. */",
	'const text: string = "Hello"',
	"text.length()",
	'"".length()',
	'"abc".length()',
].join("\n");

const ARRAY_METHOD_HOVER_CASES = [
	{
		description: "length of a typed array variable returns u16",
		marker: "bytes.length",
		offset: "bytes.".length,
		expected: "```e95\nlength: () => u16\n```",
	},
	{
		description: "capacity of a typed array variable returns u16",
		marker: "bytes.capacity",
		offset: "bytes.".length,
		expected: "```e95\ncapacity: () => u16\n```",
	},
	{
		description: "push of a typed array variable substitutes the element type",
		marker: "bytes.push",
		offset: "bytes.".length,
		expected: "```e95\npush: (value: u8) => void\n```",
	},
	{
		description: "length of an inferred array variable returns u16",
		marker: "numbers.length",
		offset: "numbers.".length,
		expected: "```e95\nlength: () => u16\n```",
	},
	{
		description: "length of an array literal receiver returns u16",
		marker: "[1, 2].length",
		offset: "[1, 2].".length,
		expected: "```e95\nlength: () => u16\n```",
	},
	{
		description: "capacity of an empty array literal receiver returns u16",
		marker: "[].capacity",
		offset: "[].".length,
		expected: "```e95\ncapacity: () => u16\n```",
	},
	{
		description: "length of a string literal receiver returns u16",
		marker: '"".length',
		offset: '"".'.length,
		expected: "```e95\nlength: () => u16\n```",
	},
	{
		description: "length of a non-empty string literal receiver returns u16",
		marker: '"abc".length',
		offset: '"abc".'.length,
		expected: "```e95\nlength: () => u16\n```",
	},
];

const ARRAY_VARIABLE_SOURCE = [
	"/** Bytes read from the bus. */",
	"const bytes: u8[] = [1, 2]",
	"/** Greeting text. */",
	'const text: string = "Hello"',
].join("\n");

const STRING_METHOD_HOVER_CASES = [
	{
		description: "getCharacter returns char from a u16 index",
		marker: "text.getCharacter(",
		expected: "```e95\ngetCharacter: (index: u16) => char\n```",
	},
	{
		description: "charAt returns char from a u16 index",
		marker: "text.charAt(",
		expected: "```e95\ncharAt: (index: u16) => char\n```",
	},
	{
		description: "getSlice returns string from two u16 bounds",
		marker: "text.getSlice(",
		expected: "```e95\ngetSlice: (start: u16, end: u16) => string\n```",
	},
	{
		description: "findTextFrom returns i16 from a string needle and u16 start",
		marker: "text.findTextFrom(",
		expected: "```e95\nfindTextFrom: (needle: string, from: u16) => i16\n```",
	},
	{
		description:
			"findLastTextFrom returns i16 from a string needle and u16 start",
		marker: "text.findLastTextFrom(",
		expected:
			"```e95\nfindLastTextFrom: (needle: string, from: u16) => i16\n```",
	},
	{
		description: "hasPrefix returns boolean from a string prefix",
		marker: "text.hasPrefix(",
		expected: "```e95\nhasPrefix: (prefix: string) => boolean\n```",
	},
	{
		description: "hasSuffix returns boolean from a string suffix",
		marker: "text.hasSuffix(",
		expected: "```e95\nhasSuffix: (suffix: string) => boolean\n```",
	},
	{
		description: "matchesText returns boolean from a string operand",
		marker: "text.matchesText(",
		expected: "```e95\nmatchesText: (other: string) => boolean\n```",
	},
	{
		description:
			"matchesTextIgnoringCase returns boolean from a string operand",
		marker: "text.matchesTextIgnoringCase(",
		expected:
			"```e95\nmatchesTextIgnoringCase: (other: string) => boolean\n```",
	},
];

const completeItemsAt = async (
	source,
	position,
	documentUri = DOCUMENT_URI,
) => {
	const documents = new Map([
		[documentUri, { uri: documentUri, getText: () => source }],
	]);
	return onCompletion(
		{
			textDocument: { uri: documentUri },
			position,
		},
		documents,
	);
};

const completeAt = async (source, position, documentUri = DOCUMENT_URI) => {
	const items = await completeItemsAt(source, position, documentUri);
	return items.map((item) => item.label).join(",");
};

const checkStringMethodHovers = () => {
	return Promise.all(
		STRING_METHOD_HOVER_CASES.map(async (testCase) => {
			const position = findPosition(
				STRING_SOURCE,
				testCase.marker,
				"text.".length,
			);
			const hover = await hoverInDocument(
				DOCUMENT_URI,
				STRING_SOURCE,
				position,
			);
			return expectEqual(
				`LSP hover at ${position.line}:${position.character} of a string method shows its signature (${testCase.description})`,
				hover,
				testCase.expected,
			);
		}),
	);
};

const checkChainedStringMethodHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		STRING_CHAINED_SOURCE,
		findPosition(STRING_CHAINED_SOURCE, "matchesText"),
	);
	return expectEqual(
		"LSP hover of a method chained on a string-returning call resolves the inner return type",
		hover,
		"```e95\nmatchesText: (other: string) => boolean\n```",
	);
};

const checkStringMethodCompletions = async () => {
	const labels = await completeAt(
		['const text: string = "Hello"', "text."].join("\n"),
		{ line: 1, character: "text.".length },
	);
	return expectEqual(
		"LSP completions on a string receiver list the STRING_METHODS surface",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkStringParameterCompletions = async () => {
	const labels = await completeAt(STRING_PARAMETER_COMPLETION_SOURCE, {
		line: 1,
		character: "    text.".length,
	});
	return expectEqual(
		"LSP completions on a string parameter receiver list the STRING_METHODS surface",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkStringLocalCompletions = async () => {
	const labels = await completeAt(STRING_LOCAL_COMPLETION_SOURCE, {
		line: 2,
		character: "    text.".length,
	});
	return expectEqual(
		"LSP completions on a local string const receiver list the STRING_METHODS surface",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkStringNestedBlockCompletions = async () => {
	const labels = await completeAt(STRING_NESTED_COMPLETION_SOURCE, {
		line: 3,
		character: "        text.".length,
	});
	return expectEqual(
		"LSP completions on a string const inside a nested block list the STRING_METHODS surface",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkArrayMethodHovers = () => {
	return Promise.all(
		ARRAY_METHOD_HOVER_CASES.map(async (testCase) => {
			const position = findPosition(
				ARRAY_SOURCE,
				testCase.marker,
				testCase.offset,
			);
			const hover = await hoverInDocument(DOCUMENT_URI, ARRAY_SOURCE, position);
			return expectEqual(
				`LSP hover at ${position.line}:${position.character} of an array method shows its signature (${testCase.description})`,
				hover,
				testCase.expected,
			);
		}),
	);
};

const checkArrayVariableHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		ARRAY_VARIABLE_SOURCE,
		findPosition(ARRAY_VARIABLE_SOURCE, "const bytes", "const ".length),
	);
	return expectEqual(
		"LSP hover of a typed array variable shows its type and doc comment",
		hover,
		"```e95\nconst bytes: u8[]\n```\n\nBytes read from the bus.",
	);
};

const checkStringVariableHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		ARRAY_VARIABLE_SOURCE,
		findPosition(ARRAY_VARIABLE_SOURCE, "const text", "const ".length),
	);
	return expectEqual(
		"LSP hover of a string variable shows its type, value and doc comment",
		hover,
		'```e95\nconst text: string = "Hello"\n```\n\nGreeting text.',
	);
};

const checkArrayVariableCompletions = async () => {
	const labels = await completeAt(
		["const values: u8[] = [1, 2]", "values."].join("\n"),
		{ line: 1, character: "values.".length },
	);
	return expectEqual(
		"LSP completions on a typed array variable list the ARRAY_METHODS surface",
		labels,
		ARRAY_COMPLETION_LABELS,
	);
};

const checkArrayVariablePrefixCompletions = async () => {
	const labels = await completeAt(
		["const values: u8[] = [1, 2]", "values.pu"].join("\n"),
		{ line: 1, character: "values.pu".length },
	);
	return expectEqual(
		"LSP completions on an array variable prefix filter the array methods",
		labels,
		"push",
	);
};

const checkArrayLiteralCompletions = async () => {
	const labels = await completeAt("[].", {
		line: 0,
		character: "[].".length,
	});
	return expectEqual(
		"LSP completions on an array literal receiver list the ARRAY_METHODS surface",
		labels,
		ARRAY_COMPLETION_LABELS,
	);
};

const checkArrayLiteralPrefixCompletions = async () => {
	const labels = await completeAt("[].pu", {
		line: 0,
		character: "[].pu".length,
	});
	return expectEqual(
		"LSP completions on an array literal prefix filter the array methods",
		labels,
		"push",
	);
};

const checkStringLiteralCompletions = async () => {
	const labels = await completeAt('"".', {
		line: 0,
		character: '"".'.length,
	});
	return expectEqual(
		"LSP completions on a string literal receiver list the STRING_METHODS surface",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkStringLiteralPrefixCompletions = async () => {
	const labels = await completeAt('"".len', {
		line: 0,
		character: '"".len'.length,
	});
	return expectEqual(
		"LSP completions on a string literal prefix filter the string methods",
		labels,
		"length",
	);
};

const checkObjectVariableCompletions = async () => {
	const labels = await completeAt(OBJECT_COMPLETION_SOURCE, {
		line: 5,
		character: "reading.".length,
	});
	return expectEqual(
		"LSP completions on a user-defined object variable list its methods and fields",
		labels,
		OBJECT_COMPLETION_LABELS,
	);
};

const checkObjectCompletionItemDetails = async () => {
	const items = await completeItemsAt(OBJECT_COMPLETION_SOURCE, {
		line: 5,
		character: "reading.".length,
	});
	const method = items.find((item) => item.label === "getValue");
	const field = items.find((item) => item.label === "value");

	return Promise.all([
		expectEqual(
			"LSP object method completion reports the function kind",
			method?.kind,
			METHOD_COMPLETION_KIND,
		),
		expectEqual(
			"LSP object method completion reports its signature",
			method?.detail,
			"() => i8",
		),
		expectEqual(
			"LSP object field completion reports the field kind",
			field?.kind,
			FIELD_COMPLETION_KIND,
		),
		expectEqual(
			"LSP object field completion reports its type",
			field?.detail,
			"i8",
		),
	]);
};

const checkNarrowedStringCompletions = async () => {
	const labels = await completeAt(NARROWED_STRING_COMPLETION_SOURCE, {
		line: 2,
		character: "        value.".length,
	});
	return expectEqual(
		"LSP completions narrow a nullable string inside a null check",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkNarrowedObjectCompletions = async () => {
	const items = await completeItemsAt(NARROWED_OBJECT_COMPLETION_SOURCE, {
		line: 6,
		character: "        reading.".length,
	});
	const method = items.find((item) => item.label === "getValue");

	return Promise.all([
		expectEqual(
			"LSP completions narrow a nullable object inside a null check",
			items.map((item) => item.label).join(","),
			OBJECT_COMPLETION_LABELS,
		),
		expectEqual(
			"LSP narrowed object method completion reports the function kind",
			method?.kind,
			METHOD_COMPLETION_KIND,
		),
		expectEqual(
			"LSP narrowed object method completion reports its signature",
			method?.detail,
			"() => i8",
		),
	]);
};

const checkWideNullableObjectCompletions = async () => {
	const labels = await completeAt(WIDE_NULLABLE_OBJECT_COMPLETION_SOURCE, {
		line: 4,
		character: "    reading.".length,
	});
	return expectEqual(
		"LSP completions outside a null check do not expose narrowed members",
		labels.includes("getValue"),
		false,
	);
};

const checkFunctionReceiverCompletions = async () => {
	const items = await completeItemsAt(FUNCTION_RECEIVER_COMPLETION_SOURCE, {
		line: 7,
		character: "makeReading().".length,
	});
	const method = items.find((item) => item.label === "getValue");

	return Promise.all([
		expectEqual(
			"LSP completions on a call receiver use the function return type",
			items.map((item) => item.label).join(","),
			OBJECT_COMPLETION_LABELS,
		),
		expectEqual(
			"LSP call receiver method completion reports the function kind",
			method?.kind,
			METHOD_COMPLETION_KIND,
		),
		expectEqual(
			"LSP call receiver method completion reports its signature",
			method?.detail,
			"() => i8",
		),
	]);
};

const checkIndexReceiverCompletions = async () => {
	const items = await completeItemsAt(INDEX_RECEIVER_COMPLETION_SOURCE, {
		line: 5,
		character: "readings[0].".length,
	});
	const field = items.find((item) => item.label === "value");

	return Promise.all([
		expectEqual(
			"LSP completions on an index receiver use the array element type",
			items.map((item) => item.label).join(","),
			OBJECT_COMPLETION_LABELS,
		),
		expectEqual(
			"LSP index receiver field completion reports the field kind",
			field?.kind,
			FIELD_COMPLETION_KIND,
		),
		expectEqual(
			"LSP index receiver field completion reports its type",
			field?.detail,
			"i8",
		),
	]);
};

const checkStringIndexReceiverCompletions = async () => {
	const labels = await completeAt(STRING_INDEX_RECEIVER_COMPLETION_SOURCE, {
		line: 1,
		character: "words[0].".length,
	});
	return expectEqual(
		"LSP completions on a string array index receiver list the string surface",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkCastReceiverCompletions = async () => {
	const labels = await completeAt(CAST_RECEIVER_COMPLETION_SOURCE, {
		line: 1,
		character: "(value as string).".length,
	});
	return expectEqual(
		"LSP completions on a cast receiver use the cast target type",
		labels,
		STRING_COMPLETION_LABELS,
	);
};

const checkIndexedArrayFalsePositiveCompletions = async () => {
	const labels = await completeAt(INDEXED_ARRAY_FALSE_POSITIVE_SOURCE, {
		line: 1,
		character: "bytes [0].".length,
	});
	return expectEqual(
		"LSP completions on an indexed array receiver do not offer the array surface",
		labels.includes("capacity"),
		false,
	);
};

const checkAsyncTaskCompletions = async () => {
	const labels = await completeAt(ASYNC_TASK_COMPLETION_SOURCE, {
		line: 4,
		character: "task.".length,
	});
	return expectEqual(
		"LSP completions on an AsyncTask variable list the completed and value fields",
		labels,
		ASYNC_TASK_COMPLETION_LABELS,
	);
};

const checkLibraryFieldCompletions = async () => {
	const labels = await completeAt(
		LIBRARY_FIELD_COMPLETION_SOURCE,
		{ line: 1, character: "transport.".length },
		SSD1306_DOCUMENT_URI,
	);
	return expectEqual(
		"LSP completions on a library object type list its declared fields",
		labels,
		LIBRARY_FIELD_COMPLETION_LABELS,
	);
};

const collectDiagnostics = (source) => {
	const { tokens } = tokenize(source);
	const { ast, comments } = parse(tokens, source);
	const { errors } = check(ast, { isLibrary: true, comments });
	return errors;
};

const parseDiagnostics = (source) => {
	return collectDiagnostics(source).map((error) => {
		const start = error.location?.start;
		const position = start ? `${start.line}:${start.column}` : "?";
		return `${position} ${error.code} ${formatDiagnosticMessage(error)}`;
	});
};

const checkStringMethodNestedDiagnostics = () => {
	const diagnostics = parseDiagnostics(STRING_DIAGNOSTIC_SOURCE);
	return expectEqual(
		"LSP reports a string method arity error inside nested if blocks",
		diagnostics.join("\n"),
		"4:20 error.wrongArgumentCount 'text.getSlice' expects 2 argument(s) but got 1",
	);
};

const checkStringMethodArgumentTypeDiagnostics = () => {
	const diagnostics = parseDiagnostics(STRING_TYPE_DIAGNOSTIC_SOURCE);
	return expectEqual(
		"LSP reports a string method argument type mismatch",
		diagnostics.join("\n"),
		"2:42 error.argumentTypeMismatch Argument 'needle' expects type 'string' but literal 1 is 'u8'",
	);
};

const STRING_CHAR_AT_DIAGNOSTIC_SOURCE = [
	'const text = "Embedito95 "',
	"export const missing = text.charAt()",
	'export const wrongType = text.charAt("one")',
].join("\n");

const checkStringMethodNestedNoFalsePositives = () => {
	const diagnostics = parseDiagnostics(
		[
			"const inspect = (text: string, flag: boolean): boolean => {",
			"    if (flag) {",
			'        if (text.hasPrefix("He")) {',
			'            return text.getSlice(1, 3).matchesText("el")',
			"        }",
			"        if (text.getCharacter(0) == 'H') {",
			'            return text.findLastTextFrom("l", 4) == 3',
			"        }",
			"        if (text.charAt(0) == 'H') {",
			"            return text[0] == 'H'",
			"        }",
			"    }",
			"    return false",
			"}",
			'export const nested = inspect("Hello", true)',
		].join("\n"),
	);
	return expectEqual(
		"LSP reports no diagnostics for valid string calls inside nested if blocks",
		diagnostics.join("\n"),
		"",
	);
};

const checkStringCharAtIndexDiagnostics = () => {
	const diagnostics = parseDiagnostics(STRING_CHAR_AT_DIAGNOSTIC_SOURCE);
	return expectEqual(
		"LSP reports charAt arity and index type errors",
		diagnostics.join("\n"),
		"2:24 error.wrongArgumentCount 'text.charAt' expects 1 argument(s) but got 0\n3:38 error.argumentTypeMismatch Argument 'index' expects type 'u16' but 'one' is 'string'",
	);
};

const CONTEXTUAL_CAST_HOVER_SOURCE = [
	"const readSensor = (): i32 => { return 100 }",
	"const main = () => {",
	"    const sensorValue = readSensor()",
	"    const temperature = (sensorValue as i32 * 500 as f32) / 1023",
	"}",
].join("\n");

const checkContextualCastHoverAndDiagnostics = async () => {
	const diagnostics = parseDiagnostics(CONTEXTUAL_CAST_HOVER_SOURCE).filter(
		(diagnostic) => {
			return diagnostic.includes(ERROR_CODE.explicitFloatInIntContext);
		},
	);
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		CONTEXTUAL_CAST_HOVER_SOURCE,
		findPosition(
			CONTEXTUAL_CAST_HOVER_SOURCE,
			"const temperature",
			"const ".length,
		),
	);
	return [
		expectEqual(
			"LSP reports no explicitFloatInIntContext for `500 as f32` in an integer context",
			diagnostics.join("\n"),
			"",
		),
		expectEqual(
			"LSP hover shows the i32 type the codegen uses for `500 as f32` in an integer context",
			hover,
			"```e95\nconst temperature: i32\n```",
		),
	];
};

const TRUNCATION_HOVER_SOURCE = [
	"const funI = (x: i32) => { }",
	"const funF = (x: f32) => { }",
	"type Box = { count: i32, ratio: f32 }",
	"const run = () => {",
	"    funI(500 as f32)",
	"    funI(1.5)",
	"    funF(500 as f32)",
	"    let box: Box = { count: 0, ratio: 0 }",
	"    box.count = 500 as f32",
	"    box.count = 1.5",
	"}",
].join("\n");

const TRUNCATION_WARNING_SUFFIX =
	"\n\n⚠ the argument is `f32` and is truncated toward zero when stored as `i32`.";

const MEMBER_TRUNCATION_WARNING_SUFFIX = (name) => {
	return `\n\n⚠ \`${name}\` is \`f32\` and is truncated toward zero when stored as \`i32\`.`;
};

const DECLARATION_TRUNCATION_SOURCE = "const x: i16 = 1.5";

const hoverTruncationAt = async (source, marker, offset) => {
	return hoverInDocument(
		DOCUMENT_URI,
		source,
		findPosition(source, marker, offset),
	);
};

const checkFloatArgumentTruncationHover = async () => {
	const castArgumentHover = await hoverTruncationAt(
		TRUNCATION_HOVER_SOURCE,
		"funI(500 as f32)",
		"funI(".length,
	);
	const literalArgumentHover = await hoverTruncationAt(
		TRUNCATION_HOVER_SOURCE,
		"funI(1.5)",
		"funI(".length,
	);
	const floatParameterHover = await hoverTruncationAt(
		TRUNCATION_HOVER_SOURCE,
		"funF(500 as f32)",
		"funF(".length,
	);
	return [
		expectEqual(
			"LSP hover stays warning-free when exact `500 as f32` is passed to an i32 parameter",
			castArgumentHover,
			"```e95\nliteral i16 = 500\n```",
		),
		expectEqual(
			"LSP hover warns when the float literal 1.5 is passed to an i32 parameter",
			literalArgumentHover,
			`\`\`\`e95\nliteral f32 = 1.5\n\`\`\`${TRUNCATION_WARNING_SUFFIX}`,
		),
		expectEqual(
			"LSP hover keeps `500 as f32` warning-free for an f32 parameter",
			floatParameterHover,
			"```e95\nliteral i16 = 500\n```",
		),
	];
};

const checkFloatMemberAssignmentTruncationHover = async () => {
	const castMemberHover = await hoverTruncationAt(
		TRUNCATION_HOVER_SOURCE,
		"box.count = 500",
		"box.".length,
	);
	const literalMemberHover = await hoverTruncationAt(
		TRUNCATION_HOVER_SOURCE,
		"box.count = 1.5",
		"box.".length,
	);
	return [
		expectEqual(
			"LSP hover stays warning-free when exact `500 as f32` is stored in an i32 property",
			castMemberHover,
			"```e95\ncount: i32\n```",
		),
		expectEqual(
			"LSP hover warns when the float literal 1.5 is stored in an i32 property",
			literalMemberHover,
			`\`\`\`e95\ncount: i32\n\`\`\`${MEMBER_TRUNCATION_WARNING_SUFFIX("box.count")}`,
		),
	];
};

const RETURN_INFERENCE_HOVER_SOURCE = [
	"type Reading = { value: i16 | null }",
	"type Sample = { celsius: f32 | null, wide: f64 | null }",
	"const fallbackValue = (reading: Reading) => { return reading.value ?? -1 }",
	"const describe = (reading: Reading) => {",
	"    if (reading.value == null) {",
	"        return -1",
	"    }",
	"    return reading.value + 10",
	"}",
	"const celsiusValue = (sample: Sample) => {",
	"    if (sample.celsius == null) {",
	"        return 0.0",
	"    }",
	"    return sample.celsius",
	"}",
	"const wideValue = (sample: Sample) => {",
	"    if (sample.wide == null) {",
	"        return 0.0",
	"    }",
	"    return sample.wide",
	"}",
].join("\n");

const hoverReturnInferenceAt = async (marker) => {
	return hoverInDocument(
		DOCUMENT_URI,
		RETURN_INFERENCE_HOVER_SOURCE,
		findPosition(RETURN_INFERENCE_HOVER_SOURCE, marker, "const ".length),
	);
};

const checkReturnInferenceHover = async () => {
	const nullishHover = await hoverReturnInferenceAt("const fallbackValue");
	const widenedHover = await hoverReturnInferenceAt("const describe");
	const floatHover = await hoverReturnInferenceAt("const celsiusValue");
	const wideHover = await hoverReturnInferenceAt("const wideValue");
	return [
		expectEqual(
			"LSP hover infers the `??` return type from the member and fallback",
			nullishHover,
			"```e95\nconst fallbackValue: (reading: Reading) => i16\n```",
		),
		expectEqual(
			"LSP hover widens the literal branch to the member return type",
			widenedHover,
			"```e95\nconst describe: (reading: Reading) => i16\n```",
		),
		expectEqual(
			"LSP hover resolves a narrowed f32 member return type",
			floatHover,
			"```e95\nconst celsiusValue: (sample: Sample) => f32\n```",
		),
		expectEqual(
			"LSP hover resolves a narrowed f64 member return type",
			wideHover,
			"```e95\nconst wideValue: (sample: Sample) => f64\n```",
		),
	];
};

const RETURN_INFERENCE_LOCAL_HOVER_SOURCE = [
	"type Reading = { value: i16 | null }",
	"type Packet = { sample: Reading }",
	"const nullish = (reading: Reading) => {",
	"    const merged = reading.value ?? -1",
	"    return merged",
	"}",
	"const widen = (a: i16) => {",
	"    const picked = a > 0 ? -1 : a",
	"    return picked",
	"}",
	"const build = () => {",
	'    const reading = { value: 5, label: "ok" }',
	"    const packet: Packet = { sample: reading }",
	"    return packet",
	"}",
].join("\n");

const hoverReturnInferenceLocalAt = async (marker, offset) => {
	return hoverInDocument(
		DOCUMENT_URI,
		RETURN_INFERENCE_LOCAL_HOVER_SOURCE,
		findPosition(RETURN_INFERENCE_LOCAL_HOVER_SOURCE, marker, offset),
	);
};

const checkReturnInferenceLocalHover = async () => {
	const mergedHover = await hoverReturnInferenceLocalAt(
		"const merged",
		"const ".length,
	);
	const pickedHover = await hoverReturnInferenceLocalAt(
		"const picked",
		"const ".length,
	);
	const packetHover = await hoverReturnInferenceLocalAt(
		"const packet",
		"const ".length,
	);
	const nullishSignatureHover = await hoverReturnInferenceLocalAt(
		"const nullish",
		"const ".length,
	);
	const widenSignatureHover = await hoverReturnInferenceLocalAt(
		"const widen",
		"const ".length,
	);
	return [
		expectEqual(
			"LSP hover of a local bound to `??` shows the merged i16 type",
			mergedHover,
			"```e95\nconst merged: i16\n```",
		),
		expectEqual(
			"LSP hover of a local bound to a ternary union shows the widened i16 type",
			pickedHover,
			"```e95\nconst picked: i16\n```",
		),
		expectEqual(
			"LSP hover of a structural object literal shows the declared target type",
			packetHover,
			"```e95\nconst packet: Packet\n```",
		),
		expectEqual(
			"LSP hover of the `??` function signature shows the inferred i16 return",
			nullishSignatureHover,
			"```e95\nconst nullish: (reading: Reading) => i16\n```",
		),
		expectEqual(
			"LSP hover of the union function signature shows the widened i16 return",
			widenSignatureHover,
			"```e95\nconst widen: (a: i16) => i16\n```",
		),
	];
};

const checkDeclarationTruncationHover = async () => {
	const hover = await hoverTruncationAt(
		DECLARATION_TRUNCATION_SOURCE,
		"const x",
		"const ".length,
	);
	return expectEqual(
		"LSP hover warns when a float literal is truncated into an i16 declaration",
		hover,
		"```e95\nconst x: i16 = 1.5\n```\n\n⚠ `x` is `f32` and is truncated toward zero when stored as `i16`.",
	);
};

const CAST_LOSS_HOVER_SOURCE = [
	"type Box = { count: i8, put: (value: i8) => void }",
	"type Forwarder = { forward: () => void, put: (value: i8) => void }",
	"const take = (value: u8) => { }",
	"const takeFloat = (value: f32) => { }",
	"const takeWide = (value: u32) => { }",
	"const INTERVAL = 1000",
	"const run = () => {",
	"    let box: Box = { count: 0, put: (value: i8) => { } }",
	"    let wide: f64 = 0",
	"    let forwarder: Forwarder = { forward: () => { this.put(wide) }, put: (value: i8) => { } }",
	"    let signed: i16 = 0",
	"    let big: u16 = 0",
	"    box.put(wide)",
	"    take(signed)",
	"    takeFloat(wide)",
	"    take(big)",
	"    takeWide(INTERVAL)",
	"}",
].join("\n");

const countWarningLines = (hover) => {
	return hover.split("⚠").length - 1;
};

const checkCastLossReasonHover = async () => {
	const methodArgumentHover = await hoverTruncationAt(
		CAST_LOSS_HOVER_SOURCE,
		"box.put(wide)",
		"box.put(".length,
	);
	const signHover = await hoverTruncationAt(
		CAST_LOSS_HOVER_SOURCE,
		"take(signed)",
		"take(".length,
	);
	const precisionHover = await hoverTruncationAt(
		CAST_LOSS_HOVER_SOURCE,
		"takeFloat(wide)",
		"takeFloat(".length,
	);
	const rangeHover = await hoverTruncationAt(
		CAST_LOSS_HOVER_SOURCE,
		"take(big)",
		"take(".length,
	);
	const selfMethodHover = await hoverTruncationAt(
		CAST_LOSS_HOVER_SOURCE,
		"this.put(wide)",
		"this.put(".length,
	);
	const constantHover = await hoverTruncationAt(
		CAST_LOSS_HOVER_SOURCE,
		"takeWide(INTERVAL)",
		"takeWide(".length,
	);
	return [
		expectEqual(
			"LSP hover reports a truncation for a method argument cast from f64 to i8",
			methodArgumentHover,
			"```e95\nlet wide: f64 = 0\n```\n\n⚠ `wide` is `f64` and is truncated toward zero when stored as `i8`.",
		),
		expectEqual(
			"a single conversion produces a single hover warning line",
			countWarningLines(methodArgumentHover),
			1,
		),
		expectEqual(
			"LSP hover reports a lost sign when an i16 argument is stored in u8",
			signHover,
			"```e95\nlet signed: i16 = 0\n```\n\n⚠ `signed` is `i16` and may lose its sign when stored as `u8`.",
		),
		expectEqual(
			"LSP hover reports precision loss when an f64 argument is stored in f32",
			precisionHover,
			"```e95\nlet wide: f64 = 0\n```\n\n⚠ `wide` is `f64` and may lose precision when stored as `f32`.",
		),
		expectEqual(
			"LSP hover reports a range loss when a u16 argument is stored in u8",
			rangeHover,
			"```e95\nlet big: u16 = 0\n```\n\n⚠ `big` is `u16` and does not fit in `u8`; it may wrap.",
		),
		expectEqual(
			"LSP hover reports a truncation for a `this.method` argument",
			selfMethodHover,
			"```e95\nlet wide: f64 = 0\n```\n\n⚠ `wide` is `f64` and is truncated toward zero when stored as `i8`.",
		),
		expectEqual(
			"LSP hover stays warning-free when a const value fits the numeric parameter",
			constantHover,
			"```e95\nconst INTERVAL: i16 = 1000\n```",
		),
		expectEqual(
			"the warning-free const hover has no warning line",
			countWarningLines(constantHover),
			0,
		),
	];
};

const MATH_WIDTH_ARGUMENT_SOURCE = [
	"import { square, absolute, clamp, clampFloat } from '@embedito95/math'",
	"const wideF64: f64 = 3.14159265358979",
	"const wholeI32: i32 = 5",
	"const wideU32: u32 = 3000000000",
	"const squareWide = square(wideF64)",
	"const squareWhole = square(wholeI32)",
	"const absoluteWide = absolute(wideU32)",
	"const clampWide = clamp(wideU32, 0, 10)",
	"const clampFloatWide = clampFloat(wideF64, 0.0, 1.0)",
].join("\n");

const PARAMETER_CAST_HOVER_SOURCE = [
	"const takeU8 = (value: u8) => { }",
	"const takeF32 = (value: f32) => { }",
	"const run = (wide: i32) => { takeU8(wide) }",
	"const runFloat = (ratio: f64) => { takeF32(ratio) }",
].join("\n");

const CONSTANT_FLOAT_HOVER_SOURCE = [
	"const exactI32: i32 = 5",
	"const bigI32: i32 = 16777217",
	"const fromExact: f32 = exactI32",
	"const fromBig: f32 = bigI32",
].join("\n");

const RANGE_REASON_HOVER_SOURCE = [
	"const takeU8 = (value: u8) => { }",
	"takeU8(1000)",
	"const knownI32: i32 = 1000",
	"const narrowed: u8 = knownI32",
	"const negativeI16: i16 = -5",
	"takeU8(negativeI16)",
].join("\n");

const checkMathWidthArgumentHover = async () => {
	const squareWideHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_WIDTH_ARGUMENT_SOURCE,
		findPosition(
			MATH_WIDTH_ARGUMENT_SOURCE,
			"square(wideF64)",
			"square(".length,
		),
	);
	const squareWholeHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_WIDTH_ARGUMENT_SOURCE,
		findPosition(
			MATH_WIDTH_ARGUMENT_SOURCE,
			"square(wholeI32)",
			"square(".length,
		),
	);
	const absoluteHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_WIDTH_ARGUMENT_SOURCE,
		findPosition(
			MATH_WIDTH_ARGUMENT_SOURCE,
			"absolute(wideU32)",
			"absolute(".length,
		),
	);
	const clampHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_WIDTH_ARGUMENT_SOURCE,
		findPosition(
			MATH_WIDTH_ARGUMENT_SOURCE,
			"clamp(wideU32, 0, 10)",
			"clamp(".length,
		),
	);
	const clampFloatHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_WIDTH_ARGUMENT_SOURCE,
		findPosition(
			MATH_WIDTH_ARGUMENT_SOURCE,
			"clampFloat(wideF64, 0.0, 1.0)",
			"clampFloat(".length,
		),
	);
	return [
		expectEqual(
			"LSP hover stays warning-free for a f64 math argument on the selected f64 overload",
			countWarningLines(squareWideHover),
			0,
		),
		expectEqual(
			"LSP hover stays warning-free for a whole i32 math argument",
			countWarningLines(squareWholeHover),
			0,
		),
		expectEqual(
			"LSP hover stays warning-free for a u32 absolute argument on the selected i64 overload",
			countWarningLines(absoluteHover),
			0,
		),
		expectEqual(
			"LSP hover stays warning-free for a u32 clamp argument on the selected i64 overload",
			countWarningLines(clampHover),
			0,
		),
		expectEqual(
			"LSP hover stays warning-free for a f64 clampFloat argument",
			countWarningLines(clampFloatHover),
			0,
		),
	];
};

const checkParameterCastHover = async () => {
	const integerHover = await hoverInDocument(
		DOCUMENT_URI,
		PARAMETER_CAST_HOVER_SOURCE,
		findPosition(PARAMETER_CAST_HOVER_SOURCE, "(wide: i32)", "(wi".length),
	);
	const floatHover = await hoverInDocument(
		DOCUMENT_URI,
		PARAMETER_CAST_HOVER_SOURCE,
		findPosition(PARAMETER_CAST_HOVER_SOURCE, "(ratio: f64)", "(ra".length),
	);
	return [
		expectEqual(
			"LSP hover of an i32 parameter passed to u8 reports the sign loss",
			integerHover,
			"```e95\nwide: i32\n```\n\n⚠ `wide` is `i32` and may lose its sign when stored as `u8`.",
		),
		expectEqual(
			"LSP hover of a f64 parameter passed to f32 reports the precision loss",
			floatHover,
			"```e95\nratio: f64\n```\n\n⚠ `ratio` is `f64` and may lose precision when stored as `f32`.",
		),
	];
};

const checkConstantIntegerFloatHover = async () => {
	const exactHover = await hoverInDocument(
		DOCUMENT_URI,
		CONSTANT_FLOAT_HOVER_SOURCE,
		findPosition(CONSTANT_FLOAT_HOVER_SOURCE, "fromExact", "const ".length),
	);
	const inexactHover = await hoverInDocument(
		DOCUMENT_URI,
		CONSTANT_FLOAT_HOVER_SOURCE,
		findPosition(CONSTANT_FLOAT_HOVER_SOURCE, "fromBig", "const ".length),
	);
	return [
		expectEqual(
			"LSP hover stays warning-free when an integer constant is exact in f32",
			exactHover,
			"```e95\nconst fromExact: f32 = 5\n```",
		),
		expectEqual(
			"LSP hover warns when an integer constant is not exact in f32",
			inexactHover,
			"```e95\nconst fromBig: f32 = 16777216\n```\n\n⚠ `fromBig` is `i32` and may lose precision when stored as `f32`.",
		),
	];
};

const OBJECT_FLOAT_PRECISION_HOVER_SOURCE = [
	"type Reading = { value: f32 | null, wide: f64 | null }",
	"const make = () => {",
	"    const reading: Reading = { value: 1.123456789012345, wide: 9007199254740993 }",
	"}",
].join("\n");

const checkObjectFloatPrecisionHover = async () => {
	const decimalHover = await hoverInDocument(
		DOCUMENT_URI,
		OBJECT_FLOAT_PRECISION_HOVER_SOURCE,
		findPosition(OBJECT_FLOAT_PRECISION_HOVER_SOURCE, "value: 1.123", 0),
	);
	const largeIntegerHover = await hoverInDocument(
		DOCUMENT_URI,
		OBJECT_FLOAT_PRECISION_HOVER_SOURCE,
		findPosition(OBJECT_FLOAT_PRECISION_HOVER_SOURCE, "wide: 9007", 0),
	);
	return [
		expectEqual(
			"LSP hover warns about a non-exact f32 decimal in a nullable field",
			decimalHover,
			"```e95\nvalue: f32 | null\n```\n\n⚠ `value` is `f64` and may lose precision when stored as `f32 | null`.",
		),
		expectEqual(
			"LSP hover warns about a non-exact f64 integer from its raw lexeme",
			largeIntegerHover,
			"```e95\nwide: f64 | null\n```\n\n⚠ `wide` is `i64` and may lose precision when stored as `f64 | null`.",
		),
	];
};

// The precision warning follows the lexeme's exact value, not its inferred
// type: `3.4e38` and `9007199254740993.0` are inexact even though they infer as
// `f32`, while `1.5` and `9007199254740992.0` are exact.
const DECIMAL_EXACTNESS_HOVER_SOURCE = [
	"type Reading = { value: f32 | null, wide: f64 | null }",
	"const make = () => {",
	"    const reading: Reading = { value: 3.4e38, wide: 9007199254740993.0 }",
	"    const exact: Reading = { value: 1.5, wide: 9007199254740992.0 }",
	"}",
].join("\n");

const checkDecimalExactnessHover = async () => {
	const inexactF32Hover = await hoverInDocument(
		DOCUMENT_URI,
		DECIMAL_EXACTNESS_HOVER_SOURCE,
		findPosition(DECIMAL_EXACTNESS_HOVER_SOURCE, "value: 3.4e38", 0),
	);
	const inexactF64Hover = await hoverInDocument(
		DOCUMENT_URI,
		DECIMAL_EXACTNESS_HOVER_SOURCE,
		findPosition(DECIMAL_EXACTNESS_HOVER_SOURCE, "wide: 9007199254740993.0", 0),
	);
	const exactF32Hover = await hoverInDocument(
		DOCUMENT_URI,
		DECIMAL_EXACTNESS_HOVER_SOURCE,
		findPosition(
			DECIMAL_EXACTNESS_HOVER_SOURCE,
			"exact: Reading = { value: 1.5",
			"exact: Reading = { ".length,
		),
	);
	const exactF64Hover = await hoverInDocument(
		DOCUMENT_URI,
		DECIMAL_EXACTNESS_HOVER_SOURCE,
		findPosition(DECIMAL_EXACTNESS_HOVER_SOURCE, "wide: 9007199254740992.0", 0),
	);
	return [
		expectEqual(
			"LSP hover warns about an inexact `f32` exponent lexeme",
			inexactF32Hover,
			"```e95\nvalue: f32 | null\n```\n\n⚠ `value` is `f32` and may lose precision when stored as `f32 | null`.",
		),
		expectEqual(
			"LSP hover warns about an inexact `f64` decimal integer lexeme",
			inexactF64Hover,
			"```e95\nwide: f64 | null\n```\n\n⚠ `wide` is `f32` and may lose precision when stored as `f64 | null`.",
		),
		expectEqual(
			"LSP hover stays warning-free for an exact `f32` decimal",
			exactF32Hover,
			"```e95\nvalue: f32 | null\n```",
		),
		expectEqual(
			"LSP hover stays warning-free for an exact `f64` decimal integer",
			exactF64Hover,
			"```e95\nwide: f64 | null\n```",
		),
	];
};

const NEGATIVE_OBJECT_FLOAT_HOVER_SOURCE = [
	"type Reading = { value: f32 | null, wide: f64 | null }",
	"const make = () => {",
	"    const reading: Reading = { value: -16777217, wide: -9007199254740993 }",
	"    const exact: Reading = { value: -16777216, wide: -9007199254740992 }",
	"}",
].join("\n");

const checkNegativeObjectFloatHover = async () => {
	const exactLosesPrecisionHover = await hoverInDocument(
		DOCUMENT_URI,
		NEGATIVE_OBJECT_FLOAT_HOVER_SOURCE,
		findPosition(NEGATIVE_OBJECT_FLOAT_HOVER_SOURCE, "value: -16777217", 0),
	);
	const exactF64Hover = await hoverInDocument(
		DOCUMENT_URI,
		NEGATIVE_OBJECT_FLOAT_HOVER_SOURCE,
		findPosition(
			NEGATIVE_OBJECT_FLOAT_HOVER_SOURCE,
			"const exact: Reading = { value: -16777216",
			"const exact: Reading = { ".length,
		),
	);
	const inexactF64Hover = await hoverInDocument(
		DOCUMENT_URI,
		NEGATIVE_OBJECT_FLOAT_HOVER_SOURCE,
		findPosition(
			NEGATIVE_OBJECT_FLOAT_HOVER_SOURCE,
			"wide: -9007199254740993",
			0,
		),
	);
	return [
		expectEqual(
			"LSP hover warns about a non-exact negative f32 integer",
			exactLosesPrecisionHover,
			"```e95\nvalue: f32 | null\n```\n\n⚠ `value` is `i32` and may lose precision when stored as `f32 | null`.",
		),
		expectEqual(
			"LSP hover stays warning-free for an exact negative f32 integer",
			exactF64Hover,
			"```e95\nvalue: f32 | null\n```",
		),
		expectEqual(
			"LSP hover warns about a non-exact negative f64 integer",
			inexactF64Hover,
			"```e95\nwide: f64 | null\n```\n\n⚠ `wide` is `i64` and may lose precision when stored as `f64 | null`.",
		),
	];
};

const checkKnownValueRangeReasonHover = async () => {
	const literalHover = await hoverInDocument(
		DOCUMENT_URI,
		RANGE_REASON_HOVER_SOURCE,
		findPosition(RANGE_REASON_HOVER_SOURCE, "takeU8(1000)", "takeU8(".length),
	);
	const constHover = await hoverInDocument(
		DOCUMENT_URI,
		RANGE_REASON_HOVER_SOURCE,
		findPosition(RANGE_REASON_HOVER_SOURCE, "narrowed", "const ".length),
	);
	const negativeConstantHover = await hoverInDocument(
		DOCUMENT_URI,
		RANGE_REASON_HOVER_SOURCE,
		findPosition(
			RANGE_REASON_HOVER_SOURCE,
			"takeU8(negativeI16)",
			"takeU8(".length,
		),
	);
	return [
		expectEqual(
			"LSP hover reports a range loss for a known literal that does not fit u8",
			literalHover,
			"```e95\nliteral i16 = 1000\n```\n\n⚠ the argument is `i16` and does not fit in `u8`; it may wrap.",
		),
		expectEqual(
			"LSP hover reports a range loss for a known const that does not fit u8",
			constHover,
			"```e95\nconst narrowed: u8 = 1000\n```\n\n⚠ `narrowed` is `i32` and does not fit in `u8`; it may wrap.",
		),
		expectEqual(
			"LSP hover reports a sign loss for a negative constant stored in u8",
			negativeConstantHover,
			"```e95\nconst negativeI16: i16 = -5\n```\n\n⚠ `negativeI16` is `i16` and may lose its sign when stored as `u8`.",
		),
	];
};

const SELF_AND_OBJECT_FIELD_HOVER_SOURCE = [
	"type Counter = { count: u8, bump: (value: i16) => void }",
	"type Level = { level: u8 }",
	"const run = () => {",
	"    let wideValue: i16 = 200",
	"    let counter: Counter = { count: 0, bump: (value: i16) => { this.count = value } }",
	"    const narrowed: Level = { level: wideValue }",
	"    counter.bump(wideValue)",
	"}",
].join("\n");

const checkSelfAndObjectFieldCastHover = async () => {
	const selfFieldHover = await hoverInDocument(
		DOCUMENT_URI,
		SELF_AND_OBJECT_FIELD_HOVER_SOURCE,
		findPosition(
			SELF_AND_OBJECT_FIELD_HOVER_SOURCE,
			"this.count = value",
			"this.".length,
		),
	);
	const objectFieldHover = await hoverInDocument(
		DOCUMENT_URI,
		SELF_AND_OBJECT_FIELD_HOVER_SOURCE,
		findPosition(SELF_AND_OBJECT_FIELD_HOVER_SOURCE, "level: wideValue", 0),
	);
	return [
		expectEqual(
			"LSP hover does not resolve a member through the implicit `this` receiver",
			selfFieldHover,
			null,
		),
		expectEqual(
			"LSP hover warns when an object initializer stores a wider value",
			objectFieldHover,
			"```e95\nlevel: u8\n```\n\n⚠ `level` is `i16` and may lose its sign when stored as `u8`.",
		),
	];
};

const AWAIT_ARGUMENT_HOVER_SOURCE = [
	"const fetchNumber = async (): AsyncTask<i32> => { return 300 }",
	"const fetchByte = async (): AsyncTask<u8> => { return 1 }",
	"const take = (value: u8) => { }",
	"const run = async () => {",
	"    take(await fetchNumber())",
	"    take(await fetchByte())",
	"}",
].join("\n");

const AWAIT_ARGUMENT_WARNING_SUFFIX =
	"\n\n⚠ the argument is `i32` and may lose its sign when stored as `u8`.";

const checkAwaitArgumentCastHover = async () => {
	const awaitKeywordHover = await hoverInDocument(
		ASYNC_TASK_DOCUMENT_URI,
		AWAIT_ARGUMENT_HOVER_SOURCE,
		findPosition(
			AWAIT_ARGUMENT_HOVER_SOURCE,
			"take(await fetchNumber())",
			"take(".length,
		),
	);
	const awaitedFunctionHover = await hoverInDocument(
		ASYNC_TASK_DOCUMENT_URI,
		AWAIT_ARGUMENT_HOVER_SOURCE,
		findPosition(
			AWAIT_ARGUMENT_HOVER_SOURCE,
			"take(await fetchNumber())",
			"take(await ".length,
		),
	);
	const fittingAwaitHover = await hoverInDocument(
		ASYNC_TASK_DOCUMENT_URI,
		AWAIT_ARGUMENT_HOVER_SOURCE,
		findPosition(
			AWAIT_ARGUMENT_HOVER_SOURCE,
			"take(await fetchByte())",
			"take(".length,
		),
	);
	return [
		expectEqual(
			"LSP hover of an `await` argument reports the conversion loss",
			awaitKeywordHover,
			`\`\`\`e95\nawait: i32\n\`\`\`${AWAIT_ARGUMENT_WARNING_SUFFIX}`,
		),
		expectEqual(
			"LSP hover of the awaited function also reports the conversion loss",
			awaitedFunctionHover,
			`\`\`\`e95\nconst fetchNumber: () => AsyncTask<i32>\n\`\`\`${AWAIT_ARGUMENT_WARNING_SUFFIX}`,
		),
		expectEqual(
			"LSP hover of an `await` whose type fits the parameter stays warning-free",
			fittingAwaitHover,
			"```e95\nawait: u8\n```",
		),
	];
};

const hoverAsyncTaskAt = async (marker, offset = 0) => {
	return hoverInDocument(
		ASYNC_TASK_DOCUMENT_URI,
		ASYNC_TASK_SOURCE,
		findPosition(ASYNC_TASK_SOURCE, marker, offset),
	);
};

const checkAsyncFunctionHover = async () => {
	const hover = await hoverAsyncTaskAt("const getNumberAsync", "const ".length);
	return expectEqual(
		"LSP hover of an async function wraps its inferred return in AsyncTask",
		hover,
		"```e95\nconst getNumberAsync: () => AsyncTask<i8>\n```",
	);
};

const checkAsyncTaskVariableHover = async () => {
	const hover = await hoverAsyncTaskAt("const task", "const ".length);
	return expectEqual(
		"LSP hover of an AsyncTask-annotated variable keeps the type argument",
		hover,
		"```e95\nconst task: AsyncTask<i8>\n```",
	);
};

const checkAsyncTaskFieldHover = async () => {
	const valueHover = await hoverAsyncTaskAt("task.value", "task.".length);
	const completedHover = await hoverAsyncTaskAt(
		"task.completed",
		"task.".length,
	);
	return [
		expectEqual(
			"LSP hover of the AsyncTask value field shows the task payload type",
			valueHover,
			"```e95\nvalue: i8\n```",
		),
		expectEqual(
			"LSP hover of the AsyncTask completed field shows boolean",
			completedHover,
			"```e95\ncompleted: boolean\n```",
		),
	];
};

const checkAsyncAnnotatedFunctionHover = async () => {
	const hover = await hoverAsyncTaskAt("const readTask", "const ".length);
	return expectEqual(
		"LSP hover of an async function annotated AsyncTask adds no type argument",
		hover,
		"```e95\nconst readTask: () => AsyncTask\n```",
	);
};

const checkAsyncTaskAnnotatedFunctionHover = async () => {
	const hover = await hoverAsyncTaskAt(
		"const readNumberAsync",
		"const ".length,
	);
	return expectEqual(
		"LSP hover of an async function annotated AsyncTask<i8> keeps one type argument",
		hover,
		"```e95\nconst readNumberAsync: () => AsyncTask<i8>\n```",
	);
};

const checkAsyncTaskAssignmentDiagnostic = () => {
	return expectEqual(
		"LSP reports assigning an AsyncTask result without await",
		parseDiagnostics(ASYNC_TASK_ASSIGNMENT_DIAGNOSTIC_SOURCE).join("\n"),
		"4:15 error.assignmentTypeMismatch Cannot assign 'AsyncTask<i8>' value to 'n' of type 'i8'.",
	);
};

const checkAsyncTaskDiagnosticSeverity = () => {
	const severities = collectDiagnostics(
		ASYNC_TASK_ASSIGNMENT_DIAGNOSTIC_SOURCE,
	).map((error) => {
		return error.severity;
	});
	return expectEqual(
		"LSP reports the AsyncTask assignment mismatch as an error",
		severities.join(","),
		String(SEVERITY.error),
	);
};

const checkAsyncTaskAwaitDiagnostic = () => {
	return expectEqual(
		"LSP reports no diagnostics when await unwraps AsyncTask<i8>",
		parseDiagnostics(ASYNC_TASK_AWAIT_DIAGNOSTIC_SOURCE).join("\n"),
		"",
	);
};

const checkInvalidAwaitDiagnostic = () => {
	return expectEqual(
		"LSP reports awaiting a non-AsyncTask value",
		parseDiagnostics(ASYNC_TASK_INVALID_AWAIT_SOURCE).join("\n"),
		"3:11 error.invalidAwaitTarget 'await' can only be used with an 'AsyncTask' value, got 'i8'",
	);
};

const checkTypeArgumentsDiagnostic = () => {
	return expectEqual(
		"LSP rejects type arguments on a non-AsyncTask type",
		parseDiagnostics(ASYNC_TASK_USER_GENERIC_SOURCE).join("\n"),
		[
			"1:10 error.typeArgumentsNotAllowed Type parameters are not supported on 'Foo': only 'AsyncTask' accepts type arguments",
			"1:10 error.unknownType Unknown type 'Foo<i8>'",
		].join("\n"),
	);
};

const checkLocalClosureHover = async () => {
	const hover = await hoverAt(
		findPosition(SOURCE, "const paint", "const ".length),
	);
	return expectEqual(
		"LSP hover of a local closure shows its callable signature and doc comment",
		hover,
		"```e95\npaint: () => void\n```\n\nPaints the first byte.",
	);
};

const checkLocalFunctionValueHover = async () => {
	const syncHover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_VALUE_SOURCE,
		findPosition(FUNCTION_VALUE_SOURCE, "const p = paint", "const ".length),
	);
	const asyncHover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_VALUE_SOURCE,
		findPosition(FUNCTION_VALUE_SOURCE, "const asyncP", "const ".length),
	);
	return [
		expectEqual(
			"LSP hover of a variable bound to a local function shows its callable signature",
			syncHover,
			"```e95\nconst p: () => void\n```",
		),
		expectEqual(
			"LSP hover of a variable bound to an async local function wraps the return in AsyncTask",
			asyncHover,
			"```e95\nconst asyncP: () => AsyncTask<i8>\n```",
		),
	];
};

const checkLibraryFunctionValueHover = async () => {
	const mathHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_FUNCTION_VALUE_SOURCE,
		findPosition(
			MATH_FUNCTION_VALUE_SOURCE,
			"const constrained",
			"const ".length,
		),
	);
	const asyncHover = await hoverInDocument(
		ASYNC_LIBRARY_DOCUMENT_URI,
		ASYNC_FUNCTION_VALUE_SOURCE,
		findPosition(ASYNC_FUNCTION_VALUE_SOURCE, "const pause", "const ".length),
	);
	return [
		expectEqual(
			"LSP hover of a variable bound to an aliased library function shows its signature",
			mathHover,
			"```e95\nconst constrained: (value: i32, minimum: i32, maximum: i32) => i32\n```",
		),
		expectEqual(
			"LSP hover of a variable bound to a library async function shows its parameters and task return",
			asyncHover,
			"```e95\nconst pause: (milliseconds?: u32 = 0) => AsyncTask\n```",
		),
	];
};

const MATH_FIELD_FUNCTION_SOURCE = [
	"import { bitMask } from '@embedito95/math'",
	"const holder = { run: bitMask }",
].join("\n");

const checkLibraryFunctionFieldHover = async () => {
	const hover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_FIELD_FUNCTION_SOURCE,
		findPosition(MATH_FIELD_FUNCTION_SOURCE, "run:", 0),
	);
	return expectEqual(
		"LSP hover of an object field bound to an imported function shows its real signature",
		hover?.includes("run: (bitIndex: u8) => u32"),
		true,
	);
};

const checkFunctionCallValueHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_VALUE_SOURCE,
		findPosition(FUNCTION_VALUE_SOURCE, "const count", "const ".length),
	);
	return expectEqual(
		"LSP hover of a variable bound to a function call keeps the call result type",
		hover,
		"```e95\nconst count: i16\n```",
	);
};

const checkNonCallableCallHover = async () => {
	const scalarHover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_VALUE_SOURCE,
		findPosition(FUNCTION_VALUE_SOURCE, "const badCall", "const ".length),
	);
	const taskHover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_VALUE_SOURCE,
		findPosition(FUNCTION_VALUE_SOURCE, "const badTask", "const ".length),
	);
	return [
		expectEqual(
			"LSP hover of a call to a scalar value shows no type instead of the word type",
			scalarHover,
			null,
		),
		expectEqual(
			"LSP hover of a call to an AsyncTask value shows no type instead of the word type",
			taskHover,
			null,
		),
	];
};

const checkLocalVariableHover = async () => {
	const hover = await hoverAt(
		findPosition(SOURCE, "const value", "const ".length),
	);
	return expectEqual(
		"LSP hover of a local variable keeps its declared type",
		hover,
		"```e95\nconst value: i16 = 2\n```",
	);
};

const checkParameterHover = async () => {
	const hover = await hoverAt(findPosition(SOURCE, "(writer: Writer)", 1));
	return expectEqual(
		"LSP hover of a parameter keeps its declared type",
		hover,
		"```e95\nwriter: Writer\n```",
	);
};

const checkFunctionTypeParameterHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_TYPE_SOURCE,
		findPosition(FUNCTION_TYPE_SOURCE, "callback: (value", 0),
	);
	return expectEqual(
		"LSP hover of a callback parameter shows its function type",
		hover,
		"```e95\ncallback: (value: i16) => void\n```",
	);
};

const checkFunctionTypeParameterScopingHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_TYPE_SOURCE,
		findPosition(FUNCTION_TYPE_SOURCE, "callback(1)", 0),
	);
	return expectEqual(
		"LSP hover of a callback parameter ignores same-named parameters from other functions",
		hover,
		"```e95\ncallback: (value: i16) => void\n```",
	);
};

const checkFunctionTypeNestedParameterHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_TYPE_SOURCE,
		findPosition(FUNCTION_TYPE_SOURCE, "callback(2)", 0),
	);
	return expectEqual(
		"LSP hover of a callback used inside a nested function keeps the enclosing parameter type",
		hover,
		"```e95\ncallback: (value: i16) => void\n```",
	);
};

const checkFunctionTypeSignatureHover = async () => {
	const hover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_TYPE_SOURCE,
		findPosition(FUNCTION_TYPE_SOURCE, "const report", "const ".length),
	);
	return expectEqual(
		"LSP hover of a function with a typed callback parameter shows its signature",
		hover,
		"```e95\nconst report: (callback: (value: i16) => void) => i16\n```",
	);
};

const checkReturnedObjectHover = async () => {
	const hover = await hoverAt(
		findPosition(SOURCE, "const screen", "const ".length),
	);
	return expectEqual(
		"LSP hover of the returned object shows the declared type",
		hover,
		"```e95\nconst screen: Screen\n```",
	);
};

const checkReturnedMethodHover = async () => {
	const hover = await hoverAt(
		findPosition(SOURCE, "screen.paint", "screen.".length),
	);
	return expectEqual(
		"LSP hover of the returned method shows its signature",
		hover,
		"```e95\npaint: () => void\n```",
	);
};

const checkLibraryMathFunctionHover = async () => {
	const hover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_SOURCE,
		findPosition(MATH_SOURCE, "arcSine", 0),
	);
	return expectEqual(
		"LSP hover of a math function shows its signature and domain doc",
		hover,
		"```e95\nconst arcSine(value: f32): f32\n```\n\nReturns the angle in radians whose sine is the given value.  \nValues outside the [-1, 1] domain follow the C library rules and yield NaN.  \n@param value - Sine value to invert.  \n@returns The angle in radians, or NaN outside the domain, at the selected width.",
	);
};

const checkLibraryMathOverloadHover = async () => {
	const f64Hover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_OVERLOAD_SOURCE,
		findPosition(MATH_OVERLOAD_SOURCE, "wideResult", 0),
	);
	const f32Hover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_OVERLOAD_SOURCE,
		findPosition(MATH_OVERLOAD_SOURCE, "narrowResult", 0),
	);
	const literalHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_OVERLOAD_SOURCE,
		findPosition(MATH_OVERLOAD_SOURCE, "literalResult", 0),
	);
	const wideIntegerHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_INTEGER_OVERLOAD_SOURCE,
		findPosition(MATH_INTEGER_OVERLOAD_SOURCE, "wideResult", 0),
	);
	const boundIntegerHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_INTEGER_OVERLOAD_SOURCE,
		findPosition(MATH_INTEGER_OVERLOAD_SOURCE, "bigUnsignedResult", 0),
	);
	const smallIntegerHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_INTEGER_OVERLOAD_SOURCE,
		findPosition(MATH_INTEGER_OVERLOAD_SOURCE, "smallResult", 0),
	);

	return [
		expectEqual(
			"LSP hover picks the f64 math overload for an f64 argument",
			f64Hover?.startsWith(MATH_OVERLOAD_F64_PREFIX),
			true,
		),
		expectEqual(
			"LSP hover picks the f32 math overload for an f32 argument",
			f32Hover?.startsWith(MATH_OVERLOAD_F32_PREFIX),
			true,
		),
		expectEqual(
			"LSP hover keeps f32 for an integer literal math argument",
			literalHover?.startsWith(MATH_OVERLOAD_LITERAL_PREFIX),
			true,
		),
		expectEqual(
			"LSP hover picks the i64 math overload for a large u32 argument",
			wideIntegerHover?.startsWith(MATH_INTEGER_I64_PREFIX),
			true,
		),
		expectEqual(
			"LSP hover keeps i64 when a u32 has two i32 bound arguments",
			boundIntegerHover?.startsWith(MATH_INTEGER_BOUND_I64_PREFIX),
			true,
		),
		expectEqual(
			"LSP hover keeps i32 for small math arguments",
			smallIntegerHover?.startsWith(MATH_INTEGER_I32_PREFIX),
			true,
		),
	];
};

const checkMathWidthFamilyHover = async () => {
	const declarationHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_DECLARATION_SOURCE,
		findPosition(MATH_DECLARATION_SOURCE, "const clamp", "const ".length),
	);
	const callHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_INTEGER_OVERLOAD_SOURCE,
		findPosition(
			MATH_INTEGER_OVERLOAD_SOURCE,
			"clamp(bigUnsigned, low, high)",
			0,
		),
	);
	return [
		expectEqual(
			"LSP hover of a math declaration shows the single family declaration",
			declarationHover?.includes(
				"const clamp: (value: i32 | i64 | u32, minimum: i32 | i64 | u32, maximum: i32 | i64 | u32) => i32 | i64 | u32",
			),
			true,
		),
		expectEqual(
			"LSP hover of a math call shows the selected width",
			callHover?.startsWith(
				"```e95\nconst clamp(value: i64, minimum: i64, maximum: i64): i64",
			),
			true,
		),
	];
};

const checkLibraryMathBitHelperHover = async () => {
	const hover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		MATH_SOURCE,
		findPosition(MATH_SOURCE, "bitMask", 0),
	);
	return expectEqual(
		"LSP hover of a bit helper shows its signature and range doc",
		hover,
		"```e95\nconst bitMask(bitIndex: u8): u32\n```\n\nReturns an unsigned value with only the requested bit set.  \nA u32 has 32 bits, so indices 32 and above return 0.  \n@param bitIndex - Zero-based index of the bit to set.  \n@returns A mask with the bit set, or 0 when the index is out of range.",
	);
};

const checkConsoleConstantHover = async () => {
	const hover = await hoverInDocument(
		CONSOLE_DOCUMENT_URI,
		CONSOLE_SOURCE,
		findPosition(CONSOLE_SOURCE, "console.log", 0),
	);
	return expectEqual(
		"LSP hover of the imported console constant shows its type and doc comment",
		hover,
		CONSOLE_CONSTANT_HOVER,
	);
};

const checkConsoleLogMemberHover = async () => {
	const hover = await hoverInDocument(
		CONSOLE_DOCUMENT_URI,
		CONSOLE_SOURCE,
		findPosition(CONSOLE_SOURCE, ".log", 1),
	);
	return expectEqual(
		"LSP hover of console.log shows the member signature and doc comment",
		hover,
		CONSOLE_LOG_DOC,
	);
};

const checkRegistryLibrariesWithoutVersion = () => {
	const libraries = loadLibrariesFromContext(REGISTRY_LIBRARIES_DIRECTORY);
	const mathFunctions =
		libraries.libraryFunctions[MATH_LIBRARY_PACKAGE_NAME] ?? {};

	return [
		expectEqual(
			"LSP loads a registry library whose config has no version",
			libraries.knownLibraries.has(MATH_LIBRARY_PACKAGE_NAME),
			true,
		),
		expectEqual(
			"LSP exposes functions for a registry library whose config has no version",
			Object.hasOwn(mathFunctions, MATH_LIBRARY_FUNCTION_NAME),
			true,
		),
	];
};

const checkAsyncLocalVariableHover = async () => {
	const hover = await hoverInDocument(
		ASYNC_AVR_DOCUMENT_URI,
		ASYNC_NESTED_SOURCE,
		findPosition(ASYNC_NESTED_SOURCE, "let value", "let ".length),
	);
	return expectEqual(
		"LSP hover of an async local widens to the AVR word type shared with the codegen",
		hover,
		"```e95\nlet value: i16 = 0\n```",
	);
};

const checkAsyncLocalNestedDiagnostics = () => {
	const diagnostics = parseDiagnostics(ASYNC_NESTED_SOURCE);
	return expectEqual(
		"LSP reports no diagnostics for async locals inside nested if blocks",
		diagnostics.join("\n"),
		"",
	);
};

const checkF64Hover = async (documentUri, platformName) => {
	const hover = await hoverInDocument(
		documentUri,
		F64_SOURCE,
		findPosition(F64_SOURCE, "const ratio", "const ".length),
	);
	return expectEqual(
		`LSP hover types an f64 declaration on ${platformName}`,
		hover,
		"```e95\nconst ratio: f64 = 0.5\n```",
	);
};

const loadPlatform = async (platformName) => {
	const platformModule = await import(
		pathToFileURL(join(REGISTRY_PLATFORMS_DIRECTORY, `${platformName}.js`)).href
	);
	return platformModule.platform;
};

const isTypeAvailabilityDiagnostic = (error) => {
	return (
		error.code === ERROR_CODE.unknownType ||
		error.code === ERROR_CODE.unsupportedType
	);
};

const collectTypeDiagnostics = (source, platformTypes) => {
	const { tokens } = tokenize(source);
	const { ast, comments } = parse(tokens, source);
	// Match the real editor context (entry document, not a library) so the
	// checker enforces `platformTypes` via `unsupportedType`.
	const { errors } = check(ast, { comments, platformTypes });
	return errors.filter(isTypeAvailabilityDiagnostic);
};

// The hover text is rebuilt from the annotation, so it passes even when the
// platform does not expose `f64`. Assert the platform type set itself and re-run
// the same checker the LSP uses with the real platform types, plus a control
// with an invented type to prove the harness can detect the failure.
const checkF64Availability = async (platformName) => {
	const platformTypes = resolvePlatformTypes(await loadPlatform(platformName));
	const listedType = platformTypes.has(F64_TYPE_NAME) ? F64_TYPE_NAME : "";
	const availability = expectEqual(
		`Platform ${platformName} declares f64 in its type set`,
		listedType,
		F64_TYPE_NAME,
	);
	const diagnostics = collectTypeDiagnostics(F64_SOURCE, platformTypes);
	const noFalsePositive = expectEqual(
		`LSP reports no type diagnostic for f64 on ${platformName}`,
		diagnostics
			.map((error) => {
				return `${error.code} ${formatDiagnosticMessage(error)}`;
			})
			.join("\n"),
		"",
	);
	const controlDiagnostics = collectTypeDiagnostics(
		INVENTED_TYPE_SOURCE,
		platformTypes,
	);
	const control = expectEqual(
		`LSP reports an unknown type for the invented annotation on ${platformName}`,
		controlDiagnostics
			.map((error) => {
				return error.code;
			})
			.join("\n"),
		[ERROR_CODE.unknownType, ERROR_CODE.unknownType].join("\n"),
	);
	return [availability, noFalsePositive, control];
};

const IMPLICIT_RECEIVER_HOVER_SOURCE = [
	"type Counter = { count: u8, bump: (value: i16) => void }",
	"const run = () => {",
	"    let counter: Counter = { count: 0, bump: (value: i16) => { this.count = value } }",
	"    const snapshot = this",
	"}",
].join("\n");

const checkImplicitReceiverHoverIsEmpty = async () => {
	const bareThisHover = await hoverInDocument(
		DOCUMENT_URI,
		IMPLICIT_RECEIVER_HOVER_SOURCE,
		findPosition(
			IMPLICIT_RECEIVER_HOVER_SOURCE,
			"const snapshot = this",
			"const snapshot = ".length,
		),
	);
	const memberHover = await hoverInDocument(
		DOCUMENT_URI,
		IMPLICIT_RECEIVER_HOVER_SOURCE,
		findPosition(
			IMPLICIT_RECEIVER_HOVER_SOURCE,
			"this.count = value",
			"this.".length,
		),
	);
	return [
		expectEqual(
			"LSP hover of a bare `this` resolves nothing",
			bareThisHover,
			null,
		),
		expectEqual(
			"LSP hover of a `this.member` access does not resolve the self type",
			memberHover,
			null,
		),
	];
};

const NARROWED_OBJECT_HOVER_SOURCE = [
	"type Reading = {",
	"    getValue: () => i8",
	"    value: i8",
	"}",
	"const inspect = (reading: Reading | null): void => {",
	"    if (reading != null) {",
	"        const inside = reading.getValue()",
	"    }",
	"    const outside = reading.getValue()",
	"}",
].join("\n");

const checkNarrowedMemberHover = async () => {
	const insideHover = await hoverInDocument(
		DOCUMENT_URI,
		NARROWED_OBJECT_HOVER_SOURCE,
		findPosition(
			NARROWED_OBJECT_HOVER_SOURCE,
			"const inside = reading.getValue",
			"const inside = reading.".length,
		),
	);
	const outsideHover = await hoverInDocument(
		DOCUMENT_URI,
		NARROWED_OBJECT_HOVER_SOURCE,
		findPosition(
			NARROWED_OBJECT_HOVER_SOURCE,
			"const outside = reading.getValue",
			"const outside = reading.".length,
		),
	);
	return [
		expectEqual(
			"LSP hover narrows a nullable member inside a null check",
			insideHover,
			"```e95\ngetValue: () => i8\n```",
		),
		expectEqual(
			"LSP hover outside a null check exposes no nullable member",
			outsideHover,
			null,
		),
	];
};

const DEFAULT_PARAMETER_HOVER_SOURCE = [
	"const scale = (factor: i8 = 2): i8 => {",
	"    return factor",
	"}",
	"const result = scale()",
].join("\n");
const TYPED_METHOD_MEMBER_HOVER_SOURCE = [
	"type Counter = {",
	"    add: (amount: i8, step: u8) => void",
	"}",
].join("\n");

const checkUnifiedParameterFormattingHover = async () => {
	const functionHover = await hoverInDocument(
		DOCUMENT_URI,
		DEFAULT_PARAMETER_HOVER_SOURCE,
		findPosition(
			DEFAULT_PARAMETER_HOVER_SOURCE,
			"const scale",
			"const ".length,
		),
	);
	const methodHover = await hoverInDocument(
		DOCUMENT_URI,
		TYPED_METHOD_MEMBER_HOVER_SOURCE,
		findPosition(TYPED_METHOD_MEMBER_HOVER_SOURCE, "add: (", "    ".length),
	);
	return [
		expectEqual(
			"LSP function hover formats optional default parameters consistently",
			functionHover,
			"```e95\nconst scale: (factor?: i8 = 2) => i8\n```",
		),
		expectEqual(
			"LSP object method hover formats typed parameters consistently",
			methodHover,
			"```e95\nadd: (amount: i8, step: u8) => void\n```",
		),
	];
};

const LEXICAL_SHADOW_HOVER_SOURCE = [
	"/** Outer. */",
	"const persona: i8 = 1",
	"const main = () => {",
	"    /** Inner. */",
	'    const persona: string = "x"',
	"    if (true) {",
	"        /** Deep. */",
	"        const persona: boolean = false",
	"        useDeep(persona)",
	"    }",
	"    useMid(persona)",
	"}",
	"useOuter(persona)",
].join("\n");

const checkLexicalShadowingHover = async () => {
	const deepHover = await hoverInDocument(
		DOCUMENT_URI,
		LEXICAL_SHADOW_HOVER_SOURCE,
		findPosition(
			LEXICAL_SHADOW_HOVER_SOURCE,
			"useDeep(persona)",
			"useDeep(".length,
		),
	);
	const midHover = await hoverInDocument(
		DOCUMENT_URI,
		LEXICAL_SHADOW_HOVER_SOURCE,
		findPosition(
			LEXICAL_SHADOW_HOVER_SOURCE,
			"useMid(persona)",
			"useMid(".length,
		),
	);
	const outerHover = await hoverInDocument(
		DOCUMENT_URI,
		LEXICAL_SHADOW_HOVER_SOURCE,
		findPosition(
			LEXICAL_SHADOW_HOVER_SOURCE,
			"useOuter(persona)",
			"useOuter(".length,
		),
	);
	return [
		expectEqual(
			"LSP hover resolves a nested block local over an outer local",
			deepHover,
			"```e95\nconst persona: boolean = false\n```\n\nDeep.",
		),
		expectEqual(
			"LSP hover resolves a function local over a module const",
			midHover,
			'```e95\nconst persona: string = "x"\n```\n\nInner.',
		),
		expectEqual(
			"LSP hover resolves a module const outside shadowing scopes",
			outerHover,
			"```e95\nconst persona: i8 = 1\n```\n\nOuter.",
		),
	];
};

const FUNCTION_SHADOW_HOVER_SOURCE = [
	"const choose = (value: i8): i8 => {",
	"    return value",
	"}",
	"const main = () => {",
	"    const choose = (value: string): string => {",
	"        return value",
	"    }",
	"    const alias = choose",
	'    return choose("x")',
	"}",
].join("\n");

const NON_CALLABLE_SHADOW_HOVER_SOURCE = [
	"const choose = (value: i8): i8 => {",
	"    return value",
	"}",
	"const main = () => {",
	'    const choose: string = "x"',
	"    const result = choose(1)",
	"    return result",
	"}",
].join("\n");

const PARAMETER_SHADOW_HOVER_SOURCE = [
	"const scope = (persona: u8) => {",
	"    if (true) {",
	"        const persona: f32 = 1.0",
	"        use(persona)",
	"    }",
	"    use(persona)",
	"}",
].join("\n");

const checkLexicalFunctionShadowingHover = async () => {
	const aliasHover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_SHADOW_HOVER_SOURCE,
		findPosition(
			FUNCTION_SHADOW_HOVER_SOURCE,
			"const alias = choose",
			"const ".length,
		),
	);
	const callHover = await hoverInDocument(
		DOCUMENT_URI,
		FUNCTION_SHADOW_HOVER_SOURCE,
		findPosition(
			FUNCTION_SHADOW_HOVER_SOURCE,
			'return choose("x")',
			"return ".length,
		),
	);
	const nonCallableHover = await hoverInDocument(
		DOCUMENT_URI,
		NON_CALLABLE_SHADOW_HOVER_SOURCE,
		findPosition(
			NON_CALLABLE_SHADOW_HOVER_SOURCE,
			"const result = choose(1)",
			"const ".length,
		),
	);
	return [
		expectEqual(
			"LSP hover of an alias to a shadowed local function shows the local signature",
			aliasHover,
			"```e95\nconst alias: (value: string) => string\n```",
		),
		expectEqual(
			"LSP hover of a call to a shadowed local function shows the local signature",
			callHover,
			"```e95\nchoose: (value: string) => string\n```",
		),
		expectEqual(
			"LSP hover of a call to a non-callable local binding shadowing a function shows no type",
			nonCallableHover,
			null,
		),
	];
};

const LIBRARY_PARAMETER_SHADOW_HOVER_SOURCE = [
	"import { bitMask } from '@embedito95/math'",
	"const read = (bitMask: string): string => {",
	"    return bitMask",
	"}",
].join("\n");

const RECOMMENDATION_MODULE_SOURCE = [
	"export const helper = (value: i8): i8 => {",
	"    return value",
	"}",
	"export const bitMask = (value: string): string => {",
	"    return value",
	"}",
].join("\n");
const RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE = [
	'import { helper } from "./mod"',
	"const read = (helper: string): string => {",
	"    return helper",
	"}",
].join("\n");
const RECOMMENDATION_ENTRY_SHADOW_IMPORT_SOURCE = [
	'import { bitMask } from "./mod"',
	'const result = bitMask("x")',
].join("\n");
const HOVER_SHADOW_TEMP_DIRECTORY_PREFIX = "embedito95-lsp-hover-shadow-";

const checkRecommendationShadowHover = async () => {
	const libraryParameterHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		LIBRARY_PARAMETER_SHADOW_HOVER_SOURCE,
		findPosition(
			LIBRARY_PARAMETER_SHADOW_HOVER_SOURCE,
			"return bitMask",
			"return ".length,
		),
	);
	const projectDirectory = mkdtempSync(
		join(tmpdir(), HOVER_SHADOW_TEMP_DIRECTORY_PREFIX),
	);
	try {
		const modulePath = join(projectDirectory, "mod.e95");
		const shadowParameterPath = join(projectDirectory, "shadow_param.e95");
		const shadowImportPath = join(projectDirectory, "shadow_import.e95");
		writeFileSync(modulePath, RECOMMENDATION_MODULE_SOURCE, "utf8");
		writeFileSync(
			shadowParameterPath,
			RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE,
			"utf8",
		);
		writeFileSync(
			shadowImportPath,
			RECOMMENDATION_ENTRY_SHADOW_IMPORT_SOURCE,
			"utf8",
		);
		const moduleParameterHover = await hoverInDocument(
			pathToFileURL(shadowParameterPath).href,
			RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE,
			findPosition(
				RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE,
				"return helper",
				"return ".length,
			),
		);
		const importShadowHover = await hoverInDocument(
			pathToFileURL(shadowImportPath).href,
			RECOMMENDATION_ENTRY_SHADOW_IMPORT_SOURCE,
			findPosition(
				RECOMMENDATION_ENTRY_SHADOW_IMPORT_SOURCE,
				'bitMask("x")',
				0,
			),
		);
		return [
			expectEqual(
				"LSP hover of a parameter shadowing a library function shows the parameter type",
				libraryParameterHover,
				"```e95\nbitMask: string\n```",
			),
			expectEqual(
				"LSP hover of a parameter shadowing a local module function shows the parameter type",
				moduleParameterHover,
				"```e95\nhelper: string\n```",
			),
			expectEqual(
				"LSP hover of an import shadowing a library function shows the imported signature",
				importShadowHover,
				"```e95\nconst bitMask(value: string): string\n```",
			),
		];
	} finally {
		rmSync(projectDirectory, { recursive: true, force: true });
	}
};

const checkParameterShadowingHover = async () => {
	const innerHover = await hoverInDocument(
		DOCUMENT_URI,
		PARAMETER_SHADOW_HOVER_SOURCE,
		findPosition(
			PARAMETER_SHADOW_HOVER_SOURCE,
			"        use(persona)",
			"        use(".length,
		),
	);
	const outerHover = await hoverInDocument(
		DOCUMENT_URI,
		PARAMETER_SHADOW_HOVER_SOURCE,
		findPosition(
			PARAMETER_SHADOW_HOVER_SOURCE,
			"    }\n    use(persona)",
			"    }\n    use(".length,
		),
	);
	return [
		expectEqual(
			"LSP hover resolves a block local over a shadowed parameter",
			innerHover,
			"```e95\nconst persona: f32 = 1\n```",
		),
		expectEqual(
			"LSP hover returns to the outer parameter after the shadowing block",
			outerHover,
			"```e95\npersona: u8\n```",
		),
	];
};

const IMPORTED_ENUM_SHADOW_HOVER_SOURCE = [
	'import { Pin } from "@embedito95/gpio"',
	"const main = () => {",
	"    const Pin = 1",
	"    const pin: Pin = 1",
	"    return pin",
	"}",
].join("\n");

const LOCAL_TYPE_SHADOW_HOVER_SOURCE = [
	"const main = () => {",
	"    type Persona = { name: string }",
	"    const Persona = 1",
	'    const item: Persona = { name: "x" }',
	"    return item",
	"}",
].join("\n");

const MODULE_TYPE_SHADOW_HOVER_SOURCE = [
	"type Persona = { name: string }",
	"const main = () => {",
	"    const Persona = 1",
	'    const item: Persona = { name: "x" }',
	"    return item",
	"}",
].join("\n");

const checkTypeReferenceHover = async () => {
	const importedEnumHover = await hoverInDocument(
		MATH_DOCUMENT_URI,
		IMPORTED_ENUM_SHADOW_HOVER_SOURCE,
		findPosition(
			IMPORTED_ENUM_SHADOW_HOVER_SOURCE,
			"    const pin: Pin = 1",
			"    const pin: ".length,
		),
	);
	const localTypeHover = await hoverInDocument(
		DOCUMENT_URI,
		LOCAL_TYPE_SHADOW_HOVER_SOURCE,
		findPosition(
			LOCAL_TYPE_SHADOW_HOVER_SOURCE,
			"    const item: Persona",
			"    const item: ".length,
		),
	);
	const moduleTypeHover = await hoverInDocument(
		DOCUMENT_URI,
		MODULE_TYPE_SHADOW_HOVER_SOURCE,
		findPosition(
			MODULE_TYPE_SHADOW_HOVER_SOURCE,
			"    const item: Persona",
			"    const item: ".length,
		),
	);
	return [
		expectEqual(
			"LSP hover of an imported enum annotation resolves the enum over a local value homonym",
			importedEnumHover,
			"```e95\nenum Pin\n```\n\nAvailable pins",
		),
		expectEqual(
			"LSP hover of a local type annotation resolves the type over a local value homonym",
			localTypeHover,
			"```e95\ntype Persona = {\n    name: string\n}\n```",
		),
		expectEqual(
			"LSP hover of a module type annotation resolves the type over a local value homonym",
			moduleTypeHover,
			"```e95\ntype Persona = {\n    name: string\n}\n```",
		),
	];
};

const OWN_TYPE_REFERENCE_HOVER_SOURCE = [
	"type Persona = { name: string }",
	"type Wrapper = { owner?: Persona, tags: Persona[] }",
	"type Box<T = null> = { value: T }",
	"const list: Persona[] = []",
	"const task: AsyncTask<Persona> = null",
	"const nested: AsyncTask<Persona[]> = null",
	"const maybe: Persona | null = null",
	"const read = (p: Persona): Persona[] => { return [] }",
	"const callback: (item: Persona) => Persona = null",
	"const main = () => {",
	"    const Persona = 1",
	"    const shadowList: Persona[] = []",
	"    return shadowList",
	"}",
].join("\n");

const OWN_TYPE_REFERENCE_HOVER_EXPECTED =
	"```e95\ntype Persona = {\n    name: string\n}\n```";

const checkOwnTypeReferenceHover = async () => {
	const lines = OWN_TYPE_REFERENCE_HOVER_SOURCE.split("\n");
	const cases = [
		{
			label: "LSP hover of an own type in an optional object field",
			line: 1,
			text: "owner?: Persona",
			cursorText: "Persona",
			expected: "```e95\nowner: Persona | null\n```",
		},
		{
			label: "LSP hover of an own type in an array object field",
			line: 1,
			text: "tags: Persona[]",
			cursorText: "Persona",
			expected: "```e95\ntags: Persona[]\n```",
		},
		{
			label: "LSP hover of an own type in an array annotation",
			line: 3,
			text: "const list: Persona[]",
			cursorText: "Persona",
		},
		{
			label: "LSP hover of an own type in a generic argument",
			line: 4,
			text: "const task: AsyncTask<Persona>",
			cursorText: "Persona",
		},
		{
			label: "LSP hover of an own type in a nested generic array",
			line: 5,
			text: "const nested: AsyncTask<Persona[]>",
			cursorText: "Persona",
		},
		{
			label: "LSP hover of an own type in a nullable union",
			line: 6,
			text: "const maybe: Persona | null",
			cursorText: "Persona",
		},
		{
			label: "LSP hover of an own type in a function parameter",
			line: 7,
			text: "const read = (p: Persona)",
			cursorText: "Persona",
		},
		{
			label: "LSP hover of an own type in a function return array",
			line: 7,
			text: "): Persona[] =>",
			cursorText: "Persona",
		},
		{
			label: "LSP hover of an own type in a function type parameter",
			line: 8,
			text: "callback: (item: Persona)",
			cursorText: "Persona",
		},
		{
			label: "LSP hover of an own type in a function type return",
			line: 8,
			text: ") => Persona = null",
			cursorText: "Persona",
		},
		{
			label:
				"LSP hover of an own type in an array annotation with a shadowing local value",
			line: 11,
			text: "const shadowList: Persona[]",
			cursorText: "Persona",
		},
	];
	const results = [];
	for (const testCase of cases) {
		const sourceLine = lines[testCase.line];
		const segmentStart = sourceLine.indexOf(testCase.text);
		const position = {
			line: testCase.line,
			character: segmentStart + testCase.text.indexOf(testCase.cursorText) + 1,
		};
		const hover = await hoverInDocument(
			DOCUMENT_URI,
			OWN_TYPE_REFERENCE_HOVER_SOURCE,
			position,
		);
		results.push(
			expectEqual(
				testCase.label,
				hover,
				testCase.expected ?? OWN_TYPE_REFERENCE_HOVER_EXPECTED,
			),
		);
	}
	return results;
};

export const runLspHoverChecks = async () => {
	return [
		await checkLocalClosureHover(),
		...(await checkLocalFunctionValueHover()),
		...(await checkLibraryFunctionValueHover()),
		await checkLibraryFunctionFieldHover(),
		await checkFunctionCallValueHover(),
		...(await checkNonCallableCallHover()),
		await checkLocalVariableHover(),
		await checkAsyncLocalVariableHover(),
		checkAsyncLocalNestedDiagnostics(),
		await checkF64Hover(AVR_F64_DOCUMENT_URI, "arduino-nano"),
		await checkF64Hover(STM32_F64_DOCUMENT_URI, "stm32-bluepill"),
		...(await checkF64Availability("arduino-nano")),
		...(await checkF64Availability("stm32-bluepill")),
		await checkParameterHover(),
		await checkFunctionTypeParameterHover(),
		await checkFunctionTypeParameterScopingHover(),
		await checkFunctionTypeNestedParameterHover(),
		await checkFunctionTypeSignatureHover(),
		await checkReturnedObjectHover(),
		await checkReturnedMethodHover(),
		...(await checkStringMethodHovers()),
		await checkChainedStringMethodHover(),
		await checkStringMethodCompletions(),
		await checkStringParameterCompletions(),
		await checkStringLocalCompletions(),
		await checkStringNestedBlockCompletions(),
		...(await checkArrayMethodHovers()),
		await checkArrayVariableHover(),
		await checkStringVariableHover(),
		await checkArrayVariableCompletions(),
		await checkArrayVariablePrefixCompletions(),
		await checkArrayLiteralCompletions(),
		await checkArrayLiteralPrefixCompletions(),
		await checkStringLiteralCompletions(),
		await checkStringLiteralPrefixCompletions(),
		await checkObjectVariableCompletions(),
		...(await checkObjectCompletionItemDetails()),
		await checkNarrowedStringCompletions(),
		...(await checkNarrowedObjectCompletions()),
		await checkWideNullableObjectCompletions(),
		...(await checkFunctionReceiverCompletions()),
		...(await checkIndexReceiverCompletions()),
		await checkStringIndexReceiverCompletions(),
		await checkCastReceiverCompletions(),
		await checkIndexedArrayFalsePositiveCompletions(),
		await checkAsyncTaskCompletions(),
		...(await checkNarrowedMemberHover()),
		...(await checkUnifiedParameterFormattingHover()),
		...(await checkLexicalShadowingHover()),
		...(await checkLexicalFunctionShadowingHover()),
		...(await checkParameterShadowingHover()),
		...(await checkTypeReferenceHover()),
		...(await checkOwnTypeReferenceHover()),
		...(await checkRecommendationShadowHover()),
		await checkLibraryFieldCompletions(),
		checkStringMethodNestedDiagnostics(),
		checkStringMethodArgumentTypeDiagnostics(),
		checkStringCharAtIndexDiagnostics(),
		checkStringMethodNestedNoFalsePositives(),
		...(await checkContextualCastHoverAndDiagnostics()),
		...(await checkFloatArgumentTruncationHover()),
		...(await checkFloatMemberAssignmentTruncationHover()),
		await checkDeclarationTruncationHover(),
		...(await checkReturnInferenceHover()),
		...(await checkReturnInferenceLocalHover()),
		...(await checkCastLossReasonHover()),
		...(await checkMathWidthArgumentHover()),
		...(await checkParameterCastHover()),
		...(await checkConstantIntegerFloatHover()),
		...(await checkObjectFloatPrecisionHover()),
		...(await checkDecimalExactnessHover()),
		...(await checkNegativeObjectFloatHover()),
		...(await checkKnownValueRangeReasonHover()),
		...(await checkSelfAndObjectFieldCastHover()),
		...(await checkImplicitReceiverHoverIsEmpty()),
		...(await checkAwaitArgumentCastHover()),
		await checkAsyncFunctionHover(),
		await checkAsyncTaskVariableHover(),
		...(await checkAsyncTaskFieldHover()),
		await checkAsyncAnnotatedFunctionHover(),
		await checkAsyncTaskAnnotatedFunctionHover(),
		checkAsyncTaskAssignmentDiagnostic(),
		checkAsyncTaskDiagnosticSeverity(),
		checkAsyncTaskAwaitDiagnostic(),
		checkInvalidAwaitDiagnostic(),
		checkTypeArgumentsDiagnostic(),
		await checkLibraryMathFunctionHover(),
		...(await checkLibraryMathOverloadHover()),
		...(await checkMathWidthFamilyHover()),
		await checkLibraryMathBitHelperHover(),
		await checkConsoleConstantHover(),
		await checkConsoleLogMemberHover(),
		...checkRegistryLibrariesWithoutVersion(),
	];
};
