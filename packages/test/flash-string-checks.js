// T-068: module-level unannotated `const text = "..."` literals lower to the
// read-only `core_string::FlashString` type. The checker, codegen and LSP must
// reject mutation (index assignment and String mutators) while keeping the
// read-only accessors, and an explicit `: string` annotation must keep the
// mutable String surface.
import { execFile } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
	BUILD_DIRECTORY_NAME,
	CONFIG_FILE,
	check,
	ERROR_CODE,
	formatDiagnosticMessage,
	JSON_INDENTATION,
	parse,
	tokenize,
	UTF8,
} from "embedito95-core";
import { platforms } from "embedito95-registry/platforms";
import { computeDiagnostics } from "../lsp/src/diagnostics.js";
import { onCompletion } from "../lsp/src/server/completions/index.js";
import { onHover } from "../lsp/src/server/hover/index.js";
import {
	loadLibrariesFromContext,
	withLocalModules,
} from "../lsp/src/server/shared/libraries.js";
import {
	BUILD_COMMAND,
	CLI_PATH,
	FLASH_STRING_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
	SNAPSHOT_STATUS,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const DOCUMENT_URI = "file:///tmp/embedito95-flash-string/main.e95";
const PROJECT_PLATFORM = "arduino-nano";
const runProcess = promisify(execFile);

const parseDiagnostics = (source) => {
	const { tokens } = tokenize(source);
	const { ast, comments } = parse(tokens, source);
	const { errors } = check(ast, { isLibrary: true, comments });
	return errors
		.filter((error) => (error.severity ?? 0) === 0)
		.map((error) => {
			const start = error.location?.start;
			const position = start ? `${start.line}:${start.column}` : "?";
			return `${position} ${error.code} ${formatDiagnosticMessage(error)}`;
		});
};

const readOnlyAccessSource = [
	'const text = "abc"',
	"export const readIndex = (index: u16): char => {",
	"    return text[index]",
	"}",
	"export const readLength = (): u16 => {",
	"    return text.length()",
	"}",
	"export const readCharAt = (index: u16): char => {",
	"    return text.charAt(index)",
	"}",
	"export const readGetCharacter = (index: u16): char => {",
	"    return text.getCharacter(index)",
	"}",
].join("\n");

const indexMutationSource = [
	'const text = "abc"',
	"export const mutate = () => {",
	"    text[0] = 'x'",
	"}",
].join("\n");

const mutatorSource = [
	'const text = "abc"',
	"export const push = () => {",
	"    text.push('x')",
	"}",
	"export const setCharacter = () => {",
	"    text.setCharacter(0, 'x')",
	"}",
	"export const appendText = () => {",
	'    text.appendText("x")',
	"}",
	"export const getSlice = () => {",
	"    return text.getSlice(0, 1)",
	"}",
].join("\n");

const mutableStringSource = [
	"export const mutate = (text: string) => {",
	"    text[0] = 'x'",
	"    text.push('!')",
	"    text.setCharacter(0, 'y')",
	'    const local: string = "hi"',
	"    local[0] = 'a'",
	"    local.push('!')",
	"}",
].join("\n");

const annotatedTopLevelStringSource = [
	'const text: string = "abc"',
	"export const mutate = () => {",
	"    text[0] = 'x'",
	"    text.push('!')",
	"    text.setCharacter(0, 'y')",
	"}",
].join("\n");

const nonLiteralStringConstSource = [
	'const source: string = "abc"',
	"export const makeText = (): string => {",
	'    return "xyz"',
	"}",
	"const fromCall = makeText()",
	"const slice = source.getSlice(1, 3)",
	'const annotated: string = "hi"',
	"const copy = annotated",
	"export const mutate = () => {",
	"    fromCall.push('!')",
	"    fromCall[0] = 'x'",
	"    slice.push('!')",
	"    slice[0] = 'x'",
	"    copy.push('!')",
	"    copy[0] = 'x'",
	"}",
].join("\n");

const lspDiagnosticSource = [
	'const text = "abc"',
	"export const mutate = () => {",
	"    text[0] = 'x'",
	"}",
].join("\n");

const flashCompletionSource = ['const text = "abc"', "text."].join("\n");
const mutableCompletionSource = ['const text: string = "abc"', "text."].join(
	"\n",
);

const flashHoverSource = [
	'const text = "abc"',
	"text.length()",
	"text.charAt(0)",
	"text.getCharacter(0)",
	"text.push('x')",
].join("\n");

const COPY_FLASH_STRING_SOURCE = [
	'const text = "abc"',
	"const copy = text",
	"export const mutate = () => {",
	"    copy.push('!')",
	"    copy[0] = 'x'",
	"}",
].join("\n");

const ENTRY_SOURCE = [
	"import { Pin, PinMode, setMode, setAnalog } from '@embedito95/gpio'",
	"type Box = {",
	"    names: string[]",
	"    groups: string[][]",
	"}",
	'const text = "abc"',
	'const box: Box = { names: [text, "x"], groups: [[text]] }',
	"const matrix: string[][] = [[text]]",
	"const takesGroups = (groups: string[][]) => {",
	"    groups[0].push('!')",
	"}",
	"const makeGroups = (): string[][] => {",
	"    return [[text]]",
	"}",
	'const mutable: string = "hello"',
	"const sliced = mutable.getSlice(0, 2)",
	"const copyText = text",
	'const words: string[] = [text, "x"]',
	"const pushedWords: string[] = []",
	"const takesString = (value: string) => {",
	"    value.push('!')",
	"}",
	"const returnsString = (): string => {",
	"    return text",
	"}",
	"const setup = () => {",
	"    setMode(Pin.3, PinMode.OUTPUT)",
	"    mutable.push('!')",
	"    mutable.setCharacter(0, 'x')",
	"    sliced.push('z')",
	"    copyText.push('!')",
	"    takesString(text)",
	"    const returned = returnsString()",
	"    returned.push('.')",
	"    let assigned: string = text",
	"    assigned = text",
	"    assigned.push('?')",
	"    words[0] = text",
	"    pushedWords.push(text)",
	"    box.names.push(text)",
	"    matrix[0] = [text]",
	"    matrix.push([text])",
	"    box.groups.push([text])",
	"    takesGroups([[text]])",
	"    const returnedGroups = makeGroups()",
	"    returnedGroups[0].push('?')",
	"    setAnalog(Pin.3, text[0] as u8)",
	"}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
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

const hoverAt = async (source, marker, offset) => {
	const documents = new Map([
		[DOCUMENT_URI, { uri: DOCUMENT_URI, getText: () => source }],
	]);
	const hover = await onHover(
		{
			textDocument: { uri: DOCUMENT_URI },
			position: findPosition(source, marker, offset),
		},
		documents,
	);
	return hover?.contents?.value ?? null;
};

const completeAt = async (source, line, character) => {
	const documents = new Map([
		[DOCUMENT_URI, { uri: DOCUMENT_URI, getText: () => source }],
	]);
	const items = await onCompletion(
		{
			textDocument: { uri: DOCUMENT_URI },
			position: { line, character },
		},
		documents,
	);
	return items.map((item) => item.label).join(",");
};

const checkReadOnlyAccess = () => {
	const diagnostics = parseDiagnostics(readOnlyAccessSource);
	return expectEqual(
		"FlashString read-only index, length, charAt and getCharacter are accepted",
		diagnostics.join("\n"),
		"",
	);
};

const checkIndexMutationRejected = () => {
	const diagnostics = parseDiagnostics(indexMutationSource);
	return expectEqual(
		"FlashString index assignment is rejected as read-only",
		diagnostics.join("\n"),
		"3:5 error.readOnlyFlashString Cannot modify 'text[…]': a FlashString is read-only. Copy it into a string first.",
	);
};

const checkMutatorsRejected = () => {
	const diagnostics = parseDiagnostics(mutatorSource).join("\n");
	return [
		expectEqual(
			"FlashString push is rejected as read-only",
			diagnostics.includes(
				"3:10 error.readOnlyFlashString Cannot modify 'text.push': a FlashString is read-only. Copy it into a string first.",
			),
			true,
		),
		expectEqual(
			"FlashString setCharacter is rejected as read-only",
			diagnostics.includes(
				"6:10 error.readOnlyFlashString Cannot modify 'text.setCharacter': a FlashString is read-only. Copy it into a string first.",
			),
			true,
		),
		expectEqual(
			"FlashString appendText is rejected as read-only",
			diagnostics.includes(
				"9:10 error.readOnlyFlashString Cannot modify 'text.appendText': a FlashString is read-only. Copy it into a string first.",
			),
			true,
		),
		expectEqual(
			"Methods FlashString does not implement are rejected as undefined",
			diagnostics.includes(
				"12:17 error.undefinedMethod 'text.getSlice' is not a method of type 'FlashString'",
			),
			true,
		),
	];
};

const checkMutableStringCompatible = () => {
	return [
		expectEqual(
			"Mutable string parameters and locals keep index assignment and mutators",
			parseDiagnostics(mutableStringSource).join("\n"),
			"",
		),
		expectEqual(
			"An explicit top-level ': string' annotation keeps the mutable String surface",
			parseDiagnostics(annotatedTopLevelStringSource).join("\n"),
			"",
		),
		expectEqual(
			"Module string consts from calls, slices and identifiers stay mutable String",
			parseDiagnostics(nonLiteralStringConstSource).join("\n"),
			"",
		),
		expectEqual(
			"Copying a FlashString yields a mutable String",
			parseDiagnostics(COPY_FLASH_STRING_SOURCE).join("\n"),
			"",
		),
	];
};

const checkLspDiagnostics = async () => {
	const diagnostics = await computeDiagnostics(
		lspDiagnosticSource,
		null,
		{},
		true,
		false,
	);
	const error = diagnostics.find((diagnostic) => {
		return diagnostic.severity === 1;
	});
	return [
		expectEqual(
			"LSP reports a read-only FlashString index assignment",
			error?.code,
			ERROR_CODE.readOnlyFlashString,
		),
		expectEqual(
			"LSP read-only FlashString message explains the rejection",
			error?.message?.includes("FlashString is read-only") ?? false,
			true,
		),
	];
};

const checkLspHoverAndCompletions = async () => {
	const lengthHover = await hoverAt(flashHoverSource, "text.length(", 5);
	const charAtHover = await hoverAt(flashHoverSource, "text.charAt(", 5);
	const getCharacterHover = await hoverAt(
		flashHoverSource,
		"text.getCharacter(",
		5,
	);
	const pushHover = await hoverAt(flashHoverSource, "text.push(", 5);
	const flashLabels = await completeAt(
		flashCompletionSource,
		1,
		"text.".length,
	);
	const mutableLabels = await completeAt(
		mutableCompletionSource,
		1,
		"text.".length,
	);
	return [
		expectEqual(
			"LSP hover on FlashString length returns u16",
			lengthHover,
			"```e95\nlength: () => u16\n```",
		),
		expectEqual(
			"LSP hover on FlashString charAt returns char",
			charAtHover,
			"```e95\ncharAt: (index: u16) => char\n```",
		),
		expectEqual(
			"LSP hover on FlashString getCharacter returns char",
			getCharacterHover,
			"```e95\ngetCharacter: (index: u16) => char\n```",
		),
		expectEqual(
			"LSP hover does not offer the FlashString mutator push",
			Boolean(pushHover?.includes("push:")),
			false,
		),
		expectEqual(
			"LSP completions on a FlashString list only the read-only accessors",
			flashLabels,
			"length,getCharacter,charAt",
		),
		expectEqual(
			"LSP completions on a mutable String still include the full surface",
			mutableLabels.includes("push") &&
				mutableLabels.includes("setCharacter") &&
				mutableLabels.includes("length"),
			true,
		),
	];
};

const checkCodegen = async (temporaryDirectory) => {
	const projectDirectory = await createProject(
		temporaryDirectory,
		PROJECT_PLATFORM,
	);
	mkdirSync(projectDirectory, { recursive: true });
	writeFileSync(join(projectDirectory, "main.e95"), ENTRY_SOURCE, UTF8);
	await runProcess(NODE_EXECUTABLE, [CLI_PATH, BUILD_COMMAND], {
		cwd: projectDirectory,
		env: { ...process.env, INIT_CWD: projectDirectory },
		encoding: UTF8,
	});
	const generatedSource = readFileSync(
		join(
			projectDirectory,
			BUILD_DIRECTORY_NAME,
			PROJECT_PLATFORM,
			`${PROJECT_PLATFORM}.ino`,
		),
		UTF8,
	);
	return [
		expectEqual(
			"Unannotated module string const lowers to _E95_FLASH_STRING",
			generatedSource.includes('_E95_FLASH_STRING(text, "abc")'),
			true,
		),
		expectEqual(
			"Annotated module string const lowers to a mutable core_string::String",
			generatedSource.includes(
				'core_string::String mutable = core_string::String("hello");',
			) && !generatedSource.includes("const core_string::String mutable"),
			true,
		),
		expectEqual(
			"Mutable module string keeps its mutator calls in codegen",
			generatedSource.includes("mutable.push(") &&
				generatedSource.includes("mutable.setCharacter("),
			true,
		),
		expectEqual(
			"A module string const initialized by an expression lowers to core_string::String",
			generatedSource.includes(
				"core_string::String sliced = mutable.getSlice(0, 2);",
			) && generatedSource.includes("sliced.push("),
			true,
		),
		expectEqual(
			"An expression-initialized string const is never wrapped in _E95_FLASH_STRING",
			generatedSource.includes("_E95_FLASH_STRING(sliced") ||
				generatedSource.includes('"mutable.getSlice'),
			false,
		),
		expectEqual(
			"A FlashString copy lowers to a mutable core_string::String",
			generatedSource.includes("core_string::String copyText =") &&
				!generatedSource.includes("_E95_FLASH_STRING(copyText"),
			true,
		),
		expectEqual(
			"Passing a FlashString to a string parameter materializes a String",
			generatedSource.includes("takesString(core_string::String(text));"),
			true,
		),
		expectEqual(
			"Returning a FlashString from a string function materializes a String",
			generatedSource.includes("return core_string::String(text);"),
			true,
		),
		expectEqual(
			"Declaring a string from a FlashString materializes a String",
			generatedSource.includes(
				"core_string::String assigned = core_string::String(text);",
			),
			true,
		),
		expectEqual(
			"Assigning a FlashString to a string materializes a String",
			generatedSource.includes("assigned = core_string::String(text);"),
			true,
		),
		expectEqual(
			"Array literals materialize FlashString elements into Strings",
			generatedSource.includes(
				'core_array::Array<core_string::String> words = { core_string::String(text), "x" };',
			),
			true,
		),
		expectEqual(
			"Array methods materialize FlashString arguments into Strings",
			generatedSource.includes("pushedWords.push(core_string::String(text));"),
			true,
		),
		expectEqual(
			"Array element assignments materialize FlashString values into Strings",
			generatedSource.includes("words[0] = core_string::String(text);"),
			true,
		),
		expectEqual(
			"Object field array literals materialize FlashString elements and avoid global F()",
			generatedSource.includes(
				'core_array::Array<core_string::String>(core_string::String(text), core_string::String("x"))',
			) && !generatedSource.includes('F("x")'),
			true,
		),
		expectEqual(
			"Array method calls on object fields materialize FlashString arguments",
			generatedSource.includes("box.names.push(core_string::String(text));"),
			true,
		),
		expectEqual(
			"Nested array literals in object fields materialize FlashString leaves",
			generatedSource.includes(
				"core_array::Array<core_array::Array<core_string::String>> groups;",
			) &&
				generatedSource.includes(
					"core_array::Array<core_array::Array<core_string::String>>(core_array::Array<core_string::String>(core_string::String(text)))",
				),
			true,
		),
		expectEqual(
			"Nested array literals passed to array methods materialize FlashString leaves",
			generatedSource.includes("matrix.push({ core_string::String(text) });") &&
				generatedSource.includes(
					"box.groups.push({ core_string::String(text) });",
				),
			true,
		),
		expectEqual(
			"Nested array literal arguments materialize FlashString leaves",
			generatedSource.includes(
				"takesGroups({ { core_string::String(text) } });",
			),
			true,
		),
		expectEqual(
			"Nested array literal assignments materialize FlashString leaves",
			generatedSource.includes(
				"matrix[0] = core_array::Array<core_string::String>(core_string::String(text));",
			),
			true,
		),
		expectEqual(
			"Returned nested array literals materialize FlashString leaves",
			generatedSource.includes(
				"return core_array::Array<core_array::Array<core_string::String>>(core_array::Array<core_string::String>(core_string::String(text)));",
			),
			true,
		),
	];
};

const MESSAGES_MODULE_SOURCE = [
	'export const greeting = "hello"',
	'export const mutableGreeting: string = "mutable"',
	"export const copyGreeting = greeting",
	"export const greet = (): string => {",
	"    return greeting",
	"}",
].join("\n");

const LOCAL_MODULE_SOURCE = 'export const localText = "byte"';

const FORWARD_MODULE_SOURCE = [
	"import { greeting } from './messages'",
	"export const forwardedCopy = greeting",
].join("\n");

const MODULE_VALID_SOURCE = [
	"import { greeting, mutableGreeting, copyGreeting, greet } from '@messages'",
	"import { forwardedCopy } from '@/forward'",
	"import { localText } from './local'",
	"const topAliasCopy = greeting",
	"const topRelativeCopy = localText",
	"const topForwardCopy = forwardedCopy",
	"const setup = () => {",
	"    const length = greeting.length()",
	"    const first = greeting.charAt(0)",
	"    const indexed = greeting[0]",
	"    mutableGreeting.push('!')",
	"    copyGreeting.push('!')",
	"    forwardedCopy.push('.')",
	"    topAliasCopy.push('!')",
	"    topRelativeCopy.push('?')",
	"    topForwardCopy.push(':')",
	"    const localCopy = localText",
	"    localCopy.push('?')",
	"    const back = greet()",
	"    back.push('.')",
	"    let assigned: string = localText",
	"    assigned = localText",
	"    assigned.push('!')",
	"}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const MODULE_ALIAS_MUTATOR_SOURCE = [
	"import { greeting } from '@messages'",
	"const mutate = () => {",
	"    greeting.push('x')",
	"}",
].join("\n");

const MODULE_ALIAS_INDEX_SOURCE = [
	"import { greeting } from '@messages'",
	"const mutate = () => {",
	"    greeting[0] = 'x'",
	"}",
].join("\n");

const MODULE_RELATIVE_MUTATOR_SOURCE = [
	"import { localText } from './local'",
	"const mutate = () => {",
	"    localText.setCharacter(0, 'x')",
	"}",
].join("\n");

const MODULE_HOVER_SOURCE = [
	"import { greeting } from '@messages'",
	"greeting.length()",
	"greeting.charAt(0)",
].join("\n");

const MODULE_COMPLETION_SOURCE = [
	"import { greeting } from '@messages'",
	"greeting.",
].join("\n");

const MODULE_MUTABLE_COMPLETION_SOURCE = [
	"import { forwardedCopy } from '@/forward'",
	"forwardedCopy.",
].join("\n");

const writeProjectSource = (projectDirectory, relativePath, source) => {
	const targetPath = join(projectDirectory, relativePath);
	mkdirSync(dirname(targetPath), { recursive: true });
	writeFileSync(targetPath, source, UTF8);
};

const configureAlias = (projectDirectory, aliases) => {
	const configurationPath = join(projectDirectory, CONFIG_FILE);
	const configuration = JSON.parse(readFileSync(configurationPath, UTF8));
	configuration.aliases = aliases;
	writeFileSync(
		configurationPath,
		`${JSON.stringify(configuration, null, JSON_INDENTATION)}\n`,
		UTF8,
	);
};

const resolvePlatform = () => {
	return platforms.find((candidate) => {
		return candidate.name === PROJECT_PLATFORM;
	});
};

const computeModuleDiagnostics = (projectDirectory, source) => {
	const documentPath = join(projectDirectory, "main.e95");
	const libraries = withLocalModules(
		loadLibrariesFromContext(projectDirectory),
		documentPath,
	);
	return computeDiagnostics(source, resolvePlatform(), libraries, false, true);
};

const moduleErrorDiagnostics = (projectDirectory, source) => {
	return computeModuleDiagnostics(projectDirectory, source).filter(
		(diagnostic) => {
			return diagnostic.severity === 1;
		},
	);
};

const moduleDocumentUri = (projectDirectory) => {
	return pathToFileURL(join(projectDirectory, "main.e95")).href;
};

const moduleHoverAt = async (projectDirectory, source, marker, offset) => {
	const uri = moduleDocumentUri(projectDirectory);
	const documents = new Map([[uri, { uri, getText: () => source }]]);
	const hover = await onHover(
		{
			textDocument: { uri },
			position: findPosition(source, marker, offset),
		},
		documents,
	);
	return hover?.contents?.value ?? "";
};

const moduleCompletionAt = async (
	projectDirectory,
	source,
	line,
	character,
) => {
	const uri = moduleDocumentUri(projectDirectory);
	const documents = new Map([[uri, { uri, getText: () => source }]]);
	const items = await onCompletion(
		{
			textDocument: { uri },
			position: { line, character },
		},
		documents,
	);
	return items.map((item) => item.label);
};

const checkLocalModuleImports = async (temporaryDirectory) => {
	const projectDirectory = await createProject(
		join(temporaryDirectory, "modules"),
		PROJECT_PLATFORM,
	);
	writeProjectSource(
		projectDirectory,
		"src/messages.e95",
		MESSAGES_MODULE_SOURCE,
	);
	writeProjectSource(projectDirectory, "local.e95", LOCAL_MODULE_SOURCE);
	writeProjectSource(
		projectDirectory,
		"src/forward.e95",
		FORWARD_MODULE_SOURCE,
	);
	configureAlias(projectDirectory, { messages: "./src/messages" });
	writeProjectSource(projectDirectory, "main.e95", MODULE_VALID_SOURCE);

	const validErrors = moduleErrorDiagnostics(
		projectDirectory,
		MODULE_VALID_SOURCE,
	);
	const aliasErrors = moduleErrorDiagnostics(
		projectDirectory,
		MODULE_ALIAS_MUTATOR_SOURCE,
	);
	const aliasIndexErrors = moduleErrorDiagnostics(
		projectDirectory,
		MODULE_ALIAS_INDEX_SOURCE,
	);
	const relativeErrors = moduleErrorDiagnostics(
		projectDirectory,
		MODULE_RELATIVE_MUTATOR_SOURCE,
	);
	const lengthHover = await moduleHoverAt(
		projectDirectory,
		MODULE_HOVER_SOURCE,
		"greeting.length(",
		9,
	);
	const charAtHover = await moduleHoverAt(
		projectDirectory,
		MODULE_HOVER_SOURCE,
		"greeting.charAt(",
		9,
	);
	const completionLabels = await moduleCompletionAt(
		projectDirectory,
		MODULE_COMPLETION_SOURCE,
		1,
		"greeting.".length,
	);
	const mutableCompletionLabels = await moduleCompletionAt(
		projectDirectory,
		MODULE_MUTABLE_COMPLETION_SOURCE,
		1,
		"forwardedCopy.".length,
	);
	await runProcess(NODE_EXECUTABLE, [CLI_PATH, BUILD_COMMAND], {
		cwd: projectDirectory,
		env: { ...process.env, INIT_CWD: projectDirectory },
		encoding: UTF8,
	});
	const generatedSource = readFileSync(
		join(
			projectDirectory,
			BUILD_DIRECTORY_NAME,
			PROJECT_PLATFORM,
			`${PROJECT_PLATFORM}.ino`,
		),
		UTF8,
	);
	const moduleHeader = readFileSync(
		join(
			projectDirectory,
			BUILD_DIRECTORY_NAME,
			PROJECT_PLATFORM,
			"modules",
			"messages",
			"mod_messages.h",
		),
		UTF8,
	);
	const moduleSource = readFileSync(
		join(
			projectDirectory,
			BUILD_DIRECTORY_NAME,
			PROJECT_PLATFORM,
			"modules",
			"messages",
			"mod_messages.cpp",
		),
		UTF8,
	);
	const moduleBuild = `${moduleHeader}\n${moduleSource}`;
	const forwardHeader = readFileSync(
		join(
			projectDirectory,
			BUILD_DIRECTORY_NAME,
			PROJECT_PLATFORM,
			"modules",
			"forward",
			"mod_forward.h",
		),
		UTF8,
	);
	const forwardSource = readFileSync(
		join(
			projectDirectory,
			BUILD_DIRECTORY_NAME,
			PROJECT_PLATFORM,
			"modules",
			"forward",
			"mod_forward.cpp",
		),
		UTF8,
	);
	const forwardBuild = `${forwardHeader}\n${forwardSource}`;
	return [
		expectEqual(
			"Local module FlashString imports allow read access and mutable copies",
			validErrors
				.map((diagnostic) => {
					return diagnostic.code;
				})
				.join(","),
			"",
		),
		expectEqual(
			"Alias-imported FlashString rejects mutators",
			aliasErrors[0]?.code,
			ERROR_CODE.readOnlyFlashString,
		),
		expectEqual(
			"Alias-imported FlashString rejects index assignment",
			aliasIndexErrors[0]?.code,
			ERROR_CODE.readOnlyFlashString,
		),
		expectEqual(
			"Relative-imported FlashString rejects setters",
			relativeErrors[0]?.code,
			ERROR_CODE.readOnlyFlashString,
		),
		expectEqual(
			"LSP hover resolves read-only accessors on an imported FlashString",
			lengthHover.includes("length: () => u16") &&
				charAtHover.includes("charAt: (index: u16) => char"),
			true,
		),
		expectEqual(
			"LSP completions on an imported FlashString hide mutators",
			completionLabels.includes("length") &&
				completionLabels.includes("getCharacter") &&
				completionLabels.includes("charAt") &&
				!completionLabels.includes("push"),
			true,
		),
		expectEqual(
			"Exported literal module const still lowers to _E95_FLASH_STRING",
			moduleBuild.includes('_E95_FLASH_STRING(greeting, "hello")'),
			true,
		),
		expectEqual(
			"Exported FlashString copy lowers to mutable core_string::String",
			moduleBuild.includes("core_string::String copyGreeting ="),
			true,
		),
		expectEqual(
			"An annotated module const stays a mutable String across files",
			moduleBuild.includes(
				'core_string::String mutableGreeting = core_string::String("mutable");',
			) && generatedSource.includes("mod_messages::mutableGreeting.push("),
			true,
		),
		expectEqual(
			"Imported FlashString is materialized in its string return",
			moduleBuild.includes("return core_string::String(greeting);"),
			true,
		),
		expectEqual(
			"Imported FlashString is materialized when assigned to string",
			generatedSource.includes(
				"assigned = core_string::String(mod_local::localText);",
			),
			true,
		),
		expectEqual(
			"LSP completions on an exported copy from a FlashString keep mutators",
			mutableCompletionLabels.includes("push") &&
				mutableCompletionLabels.includes("setCharacter") &&
				mutableCompletionLabels.includes("length"),
			true,
		),
		expectEqual(
			"Top-level alias copy from a FlashString materializes a String",
			generatedSource.includes(
				"core_string::String topAliasCopy = core_string::String(mod_messages::greeting);",
			),
			true,
		),
		expectEqual(
			"Top-level relative copy from a FlashString materializes a String",
			generatedSource.includes(
				"core_string::String topRelativeCopy = core_string::String(mod_local::localText);",
			),
			true,
		),
		expectEqual(
			"Intermediate module copy from an imported FlashString materializes a String",
			forwardBuild.includes(
				"core_string::String forwardedCopy = core_string::String(mod_messages::greeting);",
			),
			true,
		),
		expectEqual(
			"Export-copy metadata is mutable across modules",
			generatedSource.includes("mod_forward::forwardedCopy.push(") &&
				generatedSource.includes(
					"core_string::String topForwardCopy = mod_forward::forwardedCopy;",
				),
			true,
		),
	];
};

export const runFlashStringChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), FLASH_STRING_TEMP_DIRECTORY_PREFIX),
	);
	try {
		return [
			checkReadOnlyAccess(),
			checkIndexMutationRejected(),
			...checkMutatorsRejected(),
			...checkMutableStringCompatible(),
			...(await checkLspDiagnostics()),
			...(await checkLspHoverAndCompletions()),
			...(await checkCodegen(temporaryDirectory)),
			...(await checkLocalModuleImports(temporaryDirectory)),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};

if (process.argv[1]?.endsWith("flash-string-checks.js")) {
	const results = await runFlashStringChecks();
	for (const result of results) {
		if (result.status !== SNAPSHOT_STATUS.match) {
			process.stdout.write(
				`FAIL ${result.label}\nexpected: ${JSON.stringify(result.expected)}\nactual:   ${JSON.stringify(result.actual)}\n`,
			);
		}
	}
	const passed = results.filter(
		(result) => result.status === SNAPSHOT_STATUS.match,
	).length;
	process.stdout.write(`flash-string: PASS ${passed}/${results.length}\n`);
	if (passed !== results.length) {
		process.exitCode = 1;
	}
}
