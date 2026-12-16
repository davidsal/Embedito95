// LSP diagnostics checks. Covers parser error-recovery (each malformed statement
// reports a single root-cause parse error and still returns a traversable AST)
// and diagnostic priority (the earliest local error wins over entry-global
// errors, one visible error per file). Diagnostics come from
// `computeDiagnostics`, the same pipeline the language server runs.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	AST_NODE,
	ERROR_CODE,
	excludeLibrary,
	formatDiagnosticMessage,
	parse,
	tokenize,
	UTF8,
	walk,
} from "embedito95-core";
import { computeDiagnostics } from "../lsp/src/diagnostics.js";
import {
	findEnclosingLibraryConfig,
	findProjectRoot,
	loadLibrariesFromContext,
	withLocalModules,
} from "../lsp/src/server/shared/libraries.js";
import { ASYNC_TASK_DECLARATION } from "./async-task-type-parser-checks.js";
import { SNAPSHOT_STATUS } from "./constants.js";
import { expectEqual } from "./reporting.js";
import {
	CORE_LIBRARY_DIRECTORY,
	createLibraries,
} from "./src/language/language-snapshot-harness.mjs";

const LSP_SEVERITY = {
	error: 1,
	warning: 2,
	info: 3,
	hint: 4,
};

const LSP_SEVERITY_NAMES = {
	[LSP_SEVERITY.error]: "error",
	[LSP_SEVERITY.warning]: "warning",
	[LSP_SEVERITY.info]: "info",
	[LSP_SEVERITY.hint]: "hint",
};

const ERROR_SEVERITY_LABEL = LSP_SEVERITY_NAMES[LSP_SEVERITY.error];

const TYPE_MISMATCH_SOURCE = 'const x: u8 = "hola";';
const UNKNOWN_MEMBER_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	'const getPersona = (): Persona => { return { name: "ana", age: 30 } }',
	"const probando = (value: string) => {}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probando(persona.nom)",
	"}",
].join("\n");
const INFERRED_UNKNOWN_MEMBER_SOURCE = [
	'const getPersona = () => { return { name: "ana", age: 30 } }',
	"const probando = (value: string) => {}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probando(persona.nom)",
	"}",
].join("\n");
const ASYNC_TASK_MEMBER_ACCESS_SOURCE = [
	ASYNC_TASK_DECLARATION,
	'const getPersona = async () => { return { name: "David", age: 31 } }',
	"const consume = (value: string) => {}",
	"const test = async () => {",
	"    const persona = getPersona()",
	"    consume(persona.name)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    test()",
	"}",
	"main()",
].join("\n");
const ASYNC_TASK_ARGUMENT_SOURCE = [
	ASYNC_TASK_DECLARATION,
	'const getPersona = async () => { return { name: "David", age: 31 } }',
	"type Persona = { name: string, age: i32 }",
	"const consume = (value: Persona) => { return value.name }",
	"const test = async () => {",
	"    const persona = getPersona()",
	"    consume(persona)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    test()",
	"}",
	"main()",
].join("\n");
const CALL_TARGET_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const n = 1",
	"    const m = n()",
	"}",
	"main()",
].join("\n");
const SHADOW_LIBRARY_PACKAGE = "@embedito95/fake-clock";
const SHADOW_LIBRARIES = createLibraries({
	knownLibraries: new Set([SHADOW_LIBRARY_PACKAGE]),
	libraryExports: { [SHADOW_LIBRARY_PACKAGE]: new Set(["millis"]) },
	libraryFunctions: {
		[SHADOW_LIBRARY_PACKAGE]: {
			millis: { params: [], returnType: "u32" },
		},
	},
});
const SHADOWED_PARAMETER_CALL_SOURCE = [
	`import { millis } from '${SHADOW_LIBRARY_PACKAGE}'`,
	"const shadowWithParameter = (millis: i16) => {",
	"    millis(1)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    shadowWithParameter(1)",
	"}",
	"main()",
].join("\n");
const REPEATED_FUNCTION_NAME_PARAMETER_SOURCE = [
	"const f = (f: i16) => {",
	"    return f",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    f(1)",
	"}",
	"main()",
].join("\n");
const BLOCK_SHADOW_SOURCE = [
	`import { millis } from '${SHADOW_LIBRARY_PACKAGE}'`,
	"const addOne = (value: u32): u32 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    if (millis() > 0) {",
	"        const millis: u32 = 3",
	"        addOne(millis)",
	"    }",
	"}",
	"main()",
].join("\n");
const IMPORTED_REFERENCE_FIELD_SOURCE = [
	`import { millis } from '${SHADOW_LIBRARY_PACKAGE}'`,
	"const addOne = (value: u32): u32 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const reader = { read: millis }",
	"    addOne(reader.read())",
	"}",
	"main()",
].join("\n");
const UNCONVERTIBLE_INTERPOLATION_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	'const getPersona = (): Persona => { return { name: "ana", age: 30 } }',
	"const probando = (value: string) => {}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probando(`${persona}`)",
	"}",
].join("\n");
const SETUP_ONLY_SOURCE = "const setup = () => {}";
const EMPTY_SOURCE = "";
const EMPTY_ARRAY_INTERPOLATION_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const valor = `${[]}`",
	"}",
].join("\n");
const NUMBER_ARRAY_INTERPOLATION_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const valor = `${[1, 2]}`",
	"}",
].join("\n");
const SELF_MEMBER_INTERPOLATION_SOURCE = [
	"type Labeled = { value: i32, text: string, describe: () => string }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	'    const item: Labeled = { value: 1, text: "x",',
	"        describe: () => { return `${this.text}-${this.value}-${this.describe()}` } }",
	"}",
].join("\n");
const SHADOWED_FUNCTION_INTERPOLATION_SOURCE = [
	"const peek = () => { return 1 }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const probando = (peek: i32) => { const valor = `${peek}` }",
	"}",
].join("\n");
const LOCAL_ERROR_LINE_FIVE_SOURCE = [
	"const setup = () => {}",
	"",
	"",
	"",
	'const broken: u8 = "hola";',
].join("\n");
const TWO_UNUSED_CONSTANTS_SOURCE = [
	"const first = 1;",
	"const second = 2;",
].join("\n");
const UNUSED_PARAMETER_SOURCE = [
	"const setup = () => {}",
	"const f = (unused: i32) => { return 1 }",
	"const main = () => {",
	"    setup()",
	"    f(1)",
	"}",
].join("\n");
const SHADOWED_UNUSED_LOCAL_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	'const getPersona = (): Persona => { return { name: "ana", age: 30 } }',
	"const other = () => {",
	"    const persona = 1",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = 2",
	`    const value = \`\${persona}\``,
	"}",
].join("\n");
const TWO_LOCAL_ERRORS_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"setup()",
	'const first: u8 = "hola";',
	'const second: u8 = "mundo";',
	"}",
].join("\n");
const TWO_LOCAL_ERRORS_SAME_LINE_SOURCE = [
	"const setup = () => {}",
	'const main = () => { setup(); const first: u8 = "hola"; const second: u8 = "mundo"; }',
].join("\n");
const MISSING_SETUP_CALL_WITH_LOCAL_ERROR_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	'const broken: u8 = "hola";',
	"}",
].join("\n");
const MISSING_SETUP_CALL_ONLY_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"}",
].join("\n");
const ENTRY_POINT_NOT_CALLED_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
].join("\n");
const EXPECTED_TYPE_MISMATCH_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.assignmentTypeMismatch,
	params: { rhsType: "string", name: "x", type: "u8" },
});
const EXPECTED_UNKNOWN_MEMBER_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.unknownMember,
	params: { name: "nom", type: "Persona" },
});
const EXPECTED_INFERRED_UNKNOWN_MEMBER_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.unknownMember,
	params: { name: "nom", type: "object:{name:string;age:i8}" },
});
const EXPECTED_ASYNC_TASK_MEMBER_ACCESS_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.asyncTaskMemberAccess,
	params: { name: "name", type: "AsyncTask<object:{name:string;age:i8}>" },
});
const EXPECTED_ASYNC_TASK_ARGUMENT_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.asyncTaskArgument,
	params: {
		name: "value",
		expected: "Persona",
		actual: "AsyncTask<object:{name:string;age:i8}>",
	},
});
const EXPECTED_CALL_TARGET_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.callTargetNotCallable,
	params: { name: "n", type: "i8" },
});
const EXPECTED_UNCONVERTIBLE_INTERPOLATION_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.unconvertibleTemplateExpression,
	params: { type: "Persona" },
});
const EXPECTED_UNCONVERTIBLE_ARRAY_INTERPOLATION_MESSAGE =
	formatDiagnosticMessage({
		code: ERROR_CODE.unconvertibleTemplateExpression,
		params: { type: "array" },
	});
const EXPECTED_MISSING_MAIN_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.missingRequiredFunction,
	params: { name: "main" },
});
const EXPECTED_MISSING_SETUP_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.missingRequiredFunction,
	params: { name: "setup" },
});
const EXPECTED_MISSING_SETUP_CALL_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.missingSetupCall,
	params: {},
});
const EXPECTED_ENTRY_POINT_NOT_CALLED_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.entryPointNotCalled,
	params: { name: "main" },
});
const EXPECTED_EOF_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.unexpectedEof,
	params: {},
});
const SHORTHAND_PROPERTY_SOURCE = [
	"type Screen = { paint: () => void }",
	"const getScreen = (): Screen => {",
	"    const paint = () => {}",
	"    return { paint }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const screen = getScreen()",
	"    screen.paint()",
	"}",
	"main()",
].join("\n");
const FUNCTION_FIELD_MISMATCH_SOURCE = [
	"type Handler = { onEvent: (value: i16) => i16 }",
	"const first = (value: i16): i16 => { return value }",
	"const second = (value: i16) => {}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const handler: Handler = { onEvent: first }",
	"    handler.onEvent = second",
	"}",
	"main()",
].join("\n");
const TYPE_MEMBER_EXPRESSION_SOURCE = [
	"type Pair = {",
	"    value: i16 1",
	"    next: i16",
	"}",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const pair: Pair = { value: 1, next: 2 }",
	"    consume(pair.next)",
	"}",
	"main()",
].join("\n");
const PAREN_TYPE_MEMBER_EXPRESSION_SOURCE = [
	"type Bad = {",
	"    value: i16 (left +",
	"        right)",
	"    next: i16",
	"}",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const bad: Bad = { value: 1, next: 2 }",
	"    consume(bad.next)",
	"}",
	"main()",
].join("\n");
const MISSING_PAREN_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 (left + 1",
	"    next: i16",
	"}",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const bad: Bad = { value: 1, next: 2 }",
	"    consume(bad.next)",
	"}",
	"main()",
].join("\n");
const EXTRA_PAREN_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 1)",
	"    next: i16",
	"}",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const bad: Bad = { value: 1, next: 2 }",
	"    consume(bad.next)",
	"}",
	"main()",
].join("\n");
const NESTED_BRACE_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 (left + { nested: 1}",
	"const after = 1",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const bad: Bad = { value: 1 }",
	"    consume(bad.value)",
	"    consume(after)",
	"}",
	"main()",
].join("\n");
const MISMATCHED_PAREN_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 (left + 1]",
	"    next: i16",
	"}",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const bad: Bad = { value: 1, next: 2 }",
	"    consume(bad.next)",
	"}",
	"main()",
].join("\n");
const MISMATCHED_BRACKET_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 1 [left + 1)",
	"    next: i16",
	"}",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const bad: Bad = { value: 1, next: 2 }",
	"    consume(bad.next)",
	"}",
	"main()",
].join("\n");
const NESTED_BRACE_ORPHAN_PAREN_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 (left + { nested: 1",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main())",
].join("\n");
const NESTED_BRACE_ORPHAN_CONST_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 (left + { nested: 1",
	"}",
	"const value = 1)",
	"const consume = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    consume(value)",
	"}",
	"main()",
].join("\n");
const IDENTIFIER_STATEMENT_ORPHAN_TYPE_MEMBER_SOURCE = [
	"type Bad = {",
	"    value: i16 (left + { nested: 1",
	"}",
	"main())",
].join("\n");
const EXPECTED_SHORTHAND_PROPERTY_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.shorthandPropertyNotSupported,
	params: { name: "paint" },
});
const EXPECTED_FUNCTION_FIELD_MISMATCH_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.functionFieldSignatureMismatch,
	params: {
		name: "handler.onEvent",
		expected: "(value: i16) => i16",
		actual: "(i16) => void",
		detail: "return type (expected 'i16', found 'void')",
	},
});
const EXPECTED_TYPE_MEMBER_BODY_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.typeMemberBodyNotSupported,
	params: {},
});
const NESTED_FUNCTION_FIELD_MISMATCH_SOURCE = [
	"type Header = { fun: (value: i16) => i16 }",
	"type Nested = { inner: Header }",
	"const first = (value: i16): i16 => { return value }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const nested: Nested = { inner: { fun: first } }",
	"    nested.inner.fun = (): i16 => { return 0 }",
	"}",
	"main()",
].join("\n");
const FUNCTION_FIELD_RHS_MATCH_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const first = { callback: (value: i16): i16 => { return value } }",
	"    const second = { callback: (value: i16): i16 => { return value } }",
	"    first.callback = second.callback",
	"}",
	"main()",
].join("\n");
const FUNCTION_FIELD_RHS_MISMATCH_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const first = { callback: (value: i16): i16 => { return value } }",
	"    const second = { callback: (): i16 => { return 0 } }",
	"    first.callback = second.callback",
	"}",
	"main()",
].join("\n");
const PARENTHESIZED_FUNCTION_FIELD_RHS_MATCH_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const first = { callback: (value: i16): i16 => { return value } }",
	"    const second = { callback: (value: i16): i16 => { return value } }",
	"    first.callback = (second.callback)",
	"}",
	"main()",
].join("\n");
const PARENTHESIZED_FUNCTION_FIELD_RHS_MISMATCH_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const first = { callback: (value: i16): i16 => { return value } }",
	"    const second = { callback: (): i16 => { return 0 } }",
	"    first.callback = (second.callback)",
	"}",
	"main()",
].join("\n");
const EXPECTED_NESTED_FUNCTION_FIELD_MISMATCH_MESSAGE = formatDiagnosticMessage(
	{
		code: ERROR_CODE.functionFieldSignatureMismatch,
		params: {
			name: "nested.inner.fun",
			expected: "(value: i16) => i16",
			actual: "() => i16",
			detail: "parameter count (expected 1, found 0)",
		},
	},
);
const EXPECTED_FUNCTION_FIELD_RHS_MISMATCH_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.functionFieldSignatureMismatch,
	params: {
		name: "first.callback",
		expected: "(i16) => i16",
		actual: "() => i16",
		detail: "parameter count (expected 1, found 0)",
	},
});

const THIS_READ_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const value = this.x",
	"}",
	"main()",
].join("\n");
const ANONYMOUS_RETURN_TYPE_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const adder = {",
	"        apply: (value: i16) => {",
	"            const local: i16 = value",
	"            return local",
	"        }",
	"    }",
	"    adder.apply(7)",
	"}",
	"main()",
].join("\n");
const ANONYMOUS_CAPTURE_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const offset: i16 = 3",
	"    const adder = {",
	"        apply: (value: i16): i16 => { return value + offset }",
	"    }",
	"    adder.apply(5)",
	"}",
	"main()",
].join("\n");
const ANONYMOUS_SELF_REFERENCE_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const holder = {",
	"        value: 3,",
	"        read: (): i16 => { return holder.value }",
	"    }",
	"    holder.read()",
	"}",
	"main()",
].join("\n");
const VALID_ANONYMOUS_FUNCTION_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const adder = { apply: (value: i16): i16 => { return value + 1 } }",
	"    adder.apply(3)",
	"}",
	"main()",
].join("\n");
const EXPECTED_THIS_NOT_SUPPORTED_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.thisNotSupported,
	params: {},
});
const EXPECTED_ANONYMOUS_RETURN_TYPE_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.anonymousObjectFunctionReturnTypeRequired,
	params: { property: "apply" },
});
const EXPECTED_ANONYMOUS_CAPTURE_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.anonymousObjectFunctionCapture,
	params: { property: "apply" },
});
const EXPECTED_ANONYMOUS_SELF_REFERENCE_MESSAGE = formatDiagnosticMessage({
	code: ERROR_CODE.anonymousObjectFunctionSelfReference,
	params: { property: "read", name: "holder" },
});

const renderFullRange = (diagnostic) => {
	if (!diagnostic) {
		return "none";
	}
	const start = diagnostic.range.start;
	const end = diagnostic.range.end;
	return `${start.line + 1}:${start.character + 1}-${end.line + 1}:${end.character + 1}`;
};

const MISSING_IMPORT_BRACE_SOURCE = "import { X";
const MISSING_IMPORT_BRACE_TRAILING_SOURCE = [
	"import { X",
	"const setup = () => {}",
].join("\n");
const DANGLING_MEMBER_TEMPLATE_SOURCE = `const a = \`\${persona.}\``;
const DANGLING_MEMBER_STATEMENT_SOURCE = [
	"const nombre = persona.",
	"const otro = 1",
].join("\n");
const FOUND_DOT = '"."';
const MISSING_IF_PARENTHESIS_SOURCE = "if (1 {}) {}";
const NESTED_MISSING_IF_PARENTHESIS_SOURCE = [
	"if (1) {",
	"    if (2 {}) {}",
	"}",
].join("\n");

const EXPECTED_IMPORT_BRACE = '"}"';
const EXPECTED_IF_PARENTHESIS = '")"';
const FOUND_KEYWORD = "keyword";
const FOUND_LEFT_BRACE = '"{"';

const parseSource = (source) => {
	const { tokens, errors: lexErrors } = tokenize(source);
	return { lexErrors, ...parse(tokens) };
};

const formatUnexpectedToken = ({ expected, found }) => {
	return formatDiagnosticMessage({
		code: ERROR_CODE.unexpectedToken,
		params: { expected, found },
	});
};

const renderDiagnostic = (diagnostic) => {
	const start = diagnostic.range.start;
	const severity = LSP_SEVERITY_NAMES[diagnostic.severity] ?? "unknown";
	return `${start.line + 1}:${start.character + 1} ${severity} ${diagnostic.code} ${diagnostic.message}`;
};

const findErrorDiagnostic = (diagnostics) => {
	return diagnostics.find((diagnostic) => {
		return diagnostic.severity === LSP_SEVERITY.error;
	});
};

const countErrorDiagnostics = (diagnostics) => {
	return diagnostics.filter((diagnostic) => {
		return diagnostic.severity === LSP_SEVERITY.error;
	}).length;
};

const countWarningDiagnostics = (diagnostics) => {
	return diagnostics.filter((diagnostic) => {
		return diagnostic.severity === LSP_SEVERITY.warning;
	}).length;
};

const computeEntryDiagnostics = (source) => {
	return computeDiagnostics(source, null, {}, false, true);
};

const makeNodeCounter = (nodeType, counts) => {
	return (node) => {
		if (node.type === nodeType) {
			counts.total++;
		}
	};
};

const countNodesOfType = (ast, nodeType) => {
	const counts = { total: 0 };
	const countNode = makeNodeCounter(nodeType, counts);
	walk(ast, { enter: countNode });
	return counts.total;
};

const checkMissingImportBraceReportsSingleError = () => {
	const { lexErrors, ast, errors } = parseSource(MISSING_IMPORT_BRACE_SOURCE);
	const parseError = errors[0];
	return expectEqual(
		"parser reports only the missing import brace",
		[
			lexErrors.length,
			errors.length,
			parseError?.code,
			formatDiagnosticMessage(parseError ?? {}),
			ast.body.length,
			ast.body[0]?.type,
			ast.body[0]?.specifiers.length,
		].join("|"),
		[
			0,
			1,
			ERROR_CODE.unexpectedEof,
			EXPECTED_EOF_MESSAGE,
			1,
			AST_NODE.importDeclaration,
			1,
		].join("|"),
	);
};

const checkMissingImportBraceLspDiagnostic = async () => {
	const diagnostics = await computeDiagnostics(
		MISSING_IMPORT_BRACE_SOURCE,
		null,
		{},
		false,
		true,
	);
	const diagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows one diagnostic for an unterminated import",
		[
			countErrorDiagnostics(diagnostics),
			diagnostic ? renderDiagnostic(diagnostic) : "none",
		].join("|"),
		[
			1,
			`1:8 ${ERROR_SEVERITY_LABEL} ${ERROR_CODE.unexpectedEof} ${EXPECTED_EOF_MESSAGE}`,
		].join("|"),
	);
};

const checkMissingImportBraceKeepsTrailingStatement = () => {
	const { lexErrors, ast, errors } = parseSource(
		MISSING_IMPORT_BRACE_TRAILING_SOURCE,
	);
	const parseError = errors[0];
	const trailingStatement = ast.body[1];
	return expectEqual(
		"parser reports the missing import brace and keeps the trailing statement",
		[
			lexErrors.length,
			errors.length,
			parseError?.code,
			formatUnexpectedToken(parseError?.params ?? {}),
			parseError?.location?.start?.line,
			parseError?.location?.start?.column,
			ast.body.length,
			ast.body[0]?.type,
			ast.body[0]?.specifiers.length,
			trailingStatement?.type,
			trailingStatement?.kind,
			trailingStatement?.declarations[0]?.init?.type,
		].join("|"),
		[
			0,
			1,
			ERROR_CODE.unexpectedToken,
			formatUnexpectedToken({
				expected: EXPECTED_IMPORT_BRACE,
				found: FOUND_KEYWORD,
			}),
			1,
			8,
			2,
			AST_NODE.importDeclaration,
			1,
			AST_NODE.variableDeclaration,
			"const",
			AST_NODE.functionExpression,
		].join("|"),
	);
};

const checkMissingImportBraceTrailingStatementLspDiagnostic = async () => {
	const diagnostics = await computeDiagnostics(
		MISSING_IMPORT_BRACE_TRAILING_SOURCE,
		null,
		{},
		false,
		true,
	);
	const diagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows one diagnostic at the import line and keeps the trailing statement",
		[
			countErrorDiagnostics(diagnostics),
			diagnostic ? renderDiagnostic(diagnostic) : "none",
		].join("|"),
		[
			1,
			`1:8 ${ERROR_SEVERITY_LABEL} ${ERROR_CODE.unexpectedToken} ${formatUnexpectedToken(
				{
					expected: EXPECTED_IMPORT_BRACE,
					found: FOUND_KEYWORD,
				},
			)}`,
		].join("|"),
	);
};

const checkMissingIfParenthesisReportsSingleError = () => {
	const { lexErrors, ast, errors } = parseSource(MISSING_IF_PARENTHESIS_SOURCE);
	const parseError = errors[0];
	const ifStatement = ast.body[0];
	return expectEqual(
		"parser reports only the missing if parenthesis",
		[
			lexErrors.length,
			errors.length,
			parseError?.code,
			formatUnexpectedToken(parseError?.params ?? {}),
			ast.body.length,
			ifStatement?.type,
			ifStatement?.consequent?.type,
			ifStatement?.consequent?.body.length,
		].join("|"),
		[
			0,
			1,
			ERROR_CODE.unexpectedToken,
			formatUnexpectedToken({
				expected: EXPECTED_IF_PARENTHESIS,
				found: FOUND_LEFT_BRACE,
			}),
			1,
			AST_NODE.ifStatement,
			AST_NODE.blockStatement,
			0,
		].join("|"),
	);
};

const checkMissingIfParenthesisLspDiagnostic = async () => {
	const diagnostics = await computeDiagnostics(
		MISSING_IF_PARENTHESIS_SOURCE,
		null,
		{},
		false,
		true,
	);
	const diagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows one diagnostic for a missing if parenthesis",
		[
			countErrorDiagnostics(diagnostics),
			diagnostic ? renderDiagnostic(diagnostic) : "none",
		].join("|"),
		[
			1,
			`1:7 ${ERROR_SEVERITY_LABEL} ${ERROR_CODE.unexpectedToken} ${formatUnexpectedToken(
				{
					expected: EXPECTED_IF_PARENTHESIS,
					found: FOUND_LEFT_BRACE,
				},
			)}`,
		].join("|"),
	);
};

const checkNestedMissingIfParenthesis = () => {
	const { errors, ast } = parseSource(NESTED_MISSING_IF_PARENTHESIS_SOURCE);
	const parseError = errors[0];
	return expectEqual(
		"parser recovers inside a nested if without cascading",
		[
			errors.length,
			formatUnexpectedToken(parseError?.params ?? {}),
			countNodesOfType(ast, AST_NODE.ifStatement),
			countNodesOfType(ast, AST_NODE.blockStatement),
		].join("|"),
		[
			1,
			formatUnexpectedToken({
				expected: EXPECTED_IF_PARENTHESIS,
				found: FOUND_LEFT_BRACE,
			}),
			2,
			2,
		].join("|"),
	);
};

const checkParserAlwaysReturnsTraversableAst = () => {
	const malformedSources = [
		")",
		"}",
		"if (",
		"import {",
		"switch (1) { 1 }",
		"if (1) {",
	];
	const results = malformedSources.map((source) => {
		const { ast, errors } = parseSource(source);
		return `${Array.isArray(ast.body)}:${errors.length > 0}`;
	});
	return expectEqual(
		"parser terminates and returns an AST for malformed statements",
		results.join("|"),
		malformedSources.map(() => "true:true").join("|"),
	);
};

const checkValidSourceStillParses = () => {
	const { errors, ast } = parseSource('import { X } from "lib"');
	return expectEqual(
		"parser keeps accepting a complete import declaration",
		[errors.length, ast.body[0]?.type].join("|"),
		[0, AST_NODE.importDeclaration].join("|"),
	);
};

const checkLocalTypeErrorHasPriorityOverMissingSetup = () => {
	const diagnostics = computeEntryDiagnostics(TYPE_MISMATCH_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows the local type error instead of the missing setup error",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.assignmentTypeMismatch,
			EXPECTED_TYPE_MISMATCH_MESSAGE,
			"1:15",
		].join("|"),
	);
};

const checkUnknownMemberLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(UNKNOWN_MEMBER_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows an unknown object member at the property location",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.unknownMember, EXPECTED_UNKNOWN_MEMBER_MESSAGE, "8:22"].join(
			"|",
		),
	);
};

const checkUnconvertibleInterpolationLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		UNCONVERTIBLE_INTERPOLATION_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows an unconvertible template interpolation at the expression location",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.unconvertibleTemplateExpression,
			EXPECTED_UNCONVERTIBLE_INTERPOLATION_MESSAGE,
			"8:17",
		].join("|"),
	);
};

const checkCompoundLiteralInterpolationLspDiagnostic = () => {
	const emptyArrayDiagnostics = computeEntryDiagnostics(
		EMPTY_ARRAY_INTERPOLATION_SOURCE,
	);
	const numberArrayDiagnostics = computeEntryDiagnostics(
		NUMBER_ARRAY_INTERPOLATION_SOURCE,
	);
	const emptyArrayError = findErrorDiagnostic(emptyArrayDiagnostics);
	const numberArrayError = findErrorDiagnostic(numberArrayDiagnostics);
	const renderRange = (diagnostic) => {
		if (!diagnostic) {
			return "none";
		}
		const start = diagnostic.range.start;
		const end = diagnostic.range.end;
		return `${start.line + 1}:${start.character + 1}-${end.line + 1}:${end.character + 1}`;
	};
	return expectEqual(
		"LSP shows unannotated array interpolations at the expression range",
		[
			countErrorDiagnostics(emptyArrayDiagnostics),
			emptyArrayError?.code,
			emptyArrayError?.message,
			renderRange(emptyArrayError),
			countErrorDiagnostics(numberArrayDiagnostics),
			numberArrayError?.code,
			numberArrayError?.message,
			renderRange(numberArrayError),
		].join("|"),
		[
			1,
			ERROR_CODE.unconvertibleTemplateExpression,
			EXPECTED_UNCONVERTIBLE_ARRAY_INTERPOLATION_MESSAGE,
			"4:22-4:23",
			1,
			ERROR_CODE.unconvertibleTemplateExpression,
			EXPECTED_UNCONVERTIBLE_ARRAY_INTERPOLATION_MESSAGE,
			"4:22-4:27",
		].join("|"),
	);
};

const checkConvertibleInterpolationLspDiagnostics = () => {
	const sources = [
		SELF_MEMBER_INTERPOLATION_SOURCE,
		SHADOWED_FUNCTION_INTERPOLATION_SOURCE,
	];
	const counts = sources.map((source) => {
		return computeEntryDiagnostics(source).filter((diagnostic) => {
			return diagnostic.code === ERROR_CODE.unconvertibleTemplateExpression;
		}).length;
	});
	return expectEqual(
		"LSP does not flag this.<field>, this.<method>() or shadowed function names as unconvertible",
		counts.join("|"),
		"0|0",
	);
};

const checkInferredUnknownMemberLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(INFERRED_UNKNOWN_MEMBER_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows an unknown member of an inferred anonymous shape at the property location",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.unknownMember,
			EXPECTED_INFERRED_UNKNOWN_MEMBER_MESSAGE,
			"7:22",
		].join("|"),
	);
};

const checkAsyncTaskMemberAccessLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ASYNC_TASK_MEMBER_ACCESS_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows an un-awaited AsyncTask member access at the property location",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}-${errorDiagnostic.range.end.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.asyncTaskMemberAccess,
			EXPECTED_ASYNC_TASK_MEMBER_ACCESS_MESSAGE,
			"9:21-25",
		].join("|"),
	);
};

const checkAsyncTaskArgumentLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ASYNC_TASK_ARGUMENT_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows an un-awaited AsyncTask argument at the source argument",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}-${errorDiagnostic.range.end.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.asyncTaskArgument,
			EXPECTED_ASYNC_TASK_ARGUMENT_MESSAGE,
			"10:13-20",
		].join("|"),
	);
};

const checkCallTargetLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(CALL_TARGET_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows a call on a non-callable variable at the callee",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}-${errorDiagnostic.range.end.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.callTargetNotCallable,
			EXPECTED_CALL_TARGET_MESSAGE,
			"5:15-16",
		].join("|"),
	);
};

const checkShadowedParameterCallLspDiagnostic = async () => {
	const diagnostics = await computeDiagnostics(
		SHADOWED_PARAMETER_CALL_SOURCE,
		null,
		SHADOW_LIBRARIES,
		false,
		true,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows a call on the shadowing parameter at the callee",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}-${errorDiagnostic.range.end.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.callTargetNotCallable, LSP_SEVERITY.error, "3:5-11"].join(
			"|",
		),
	);
};

const checkRepeatedFunctionNameParameterLspDiagnostic = async () => {
	const diagnostics = await computeDiagnostics(
		REPEATED_FUNCTION_NAME_PARAMETER_SOURCE,
		null,
		{},
		false,
		true,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows a parameter that repeats the function name at the parameter range",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}-${errorDiagnostic.range.end.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.duplicateDeclaration, LSP_SEVERITY.error, "1:12-13"].join(
			"|",
		),
	);
};

const checkBlockShadowLspDiagnostics = async () => {
	const diagnostics = await computeDiagnostics(
		BLOCK_SHADOW_SOURCE,
		null,
		SHADOW_LIBRARIES,
		false,
		true,
	);
	return expectEqual(
		"LSP reports no diagnostic when a block-local shadows an import",
		countErrorDiagnostics(diagnostics),
		0,
	);
};

const checkImportedReferenceFieldLspDiagnostics = async () => {
	const diagnostics = await computeDiagnostics(
		IMPORTED_REFERENCE_FIELD_SOURCE,
		null,
		SHADOW_LIBRARIES,
		false,
		true,
	);
	return expectEqual(
		"LSP reports no diagnostic for an imported function used as a literal field",
		countErrorDiagnostics(diagnostics),
		0,
	);
};

const checkDanglingMemberParserErrorKeepsNextStatement = () => {
	const templateResult = parseSource(DANGLING_MEMBER_TEMPLATE_SOURCE);
	const templateError = templateResult.errors[0];
	const statementResult = parseSource(DANGLING_MEMBER_STATEMENT_SOURCE);
	const statementError = statementResult.errors[0];
	const trailingStatement = statementResult.ast.body[1];
	return expectEqual(
		"parser reports a dangling member at the dot and keeps the next statement",
		[
			templateResult.errors.length,
			templateError?.code,
			formatUnexpectedToken(templateError?.params ?? {}),
			`${templateError?.location?.start?.line}:${templateError?.location?.start?.column}`,
			statementResult.errors.length,
			statementError?.code,
			formatUnexpectedToken(statementError?.params ?? {}),
			`${statementError?.location?.start?.line}:${statementError?.location?.start?.column}`,
			trailingStatement?.type,
			trailingStatement?.declarations?.[0]?.id?.name,
		].join("|"),
		[
			1,
			ERROR_CODE.unexpectedToken,
			formatUnexpectedToken({ expected: "identifier", found: FOUND_DOT }),
			"1:21",
			1,
			ERROR_CODE.unexpectedToken,
			formatUnexpectedToken({ expected: "identifier", found: FOUND_DOT }),
			"1:23",
			AST_NODE.variableDeclaration,
			"otro",
		].join("|"),
	);
};

const checkDanglingMemberLspDiagnostic = async () => {
	const templateDiagnostics = await computeDiagnostics(
		DANGLING_MEMBER_TEMPLATE_SOURCE,
		null,
		{},
		false,
		true,
	);
	const templateError = findErrorDiagnostic(templateDiagnostics);
	const statementDiagnostics = await computeDiagnostics(
		DANGLING_MEMBER_STATEMENT_SOURCE,
		null,
		{},
		false,
		true,
	);
	const statementError = findErrorDiagnostic(statementDiagnostics);
	return expectEqual(
		"LSP shows a dangling member syntax error at the dot",
		[
			countErrorDiagnostics(templateDiagnostics),
			templateError?.code,
			templateError?.message,
			templateError
				? `${templateError.range.start.line + 1}:${templateError.range.start.character + 1}`
				: "none",
			countErrorDiagnostics(statementDiagnostics),
			statementError?.code,
			statementError?.message,
			statementError
				? `${statementError.range.start.line + 1}:${statementError.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.unexpectedToken,
			formatUnexpectedToken({ expected: "identifier", found: FOUND_DOT }),
			"1:21",
			1,
			ERROR_CODE.unexpectedToken,
			formatUnexpectedToken({ expected: "identifier", found: FOUND_DOT }),
			"1:23",
		].join("|"),
	);
};

const checkMissingRequiredFunctionStillShownWithoutLocalErrors = () => {
	const setupOnlyDiagnostics = computeEntryDiagnostics(SETUP_ONLY_SOURCE);
	const setupOnlyError = findErrorDiagnostic(setupOnlyDiagnostics);
	const emptyDiagnostics = computeEntryDiagnostics(EMPTY_SOURCE);
	const emptyError = findErrorDiagnostic(emptyDiagnostics);
	return expectEqual(
		"LSP keeps reporting the missing entry function when there is no local error",
		[
			countErrorDiagnostics(setupOnlyDiagnostics),
			setupOnlyError?.code,
			setupOnlyError?.message,
			countErrorDiagnostics(emptyDiagnostics),
			emptyError?.code,
			emptyError?.message,
		].join("|"),
		[
			1,
			ERROR_CODE.missingRequiredFunction,
			EXPECTED_MISSING_MAIN_MESSAGE,
			1,
			ERROR_CODE.missingRequiredFunction,
			EXPECTED_MISSING_SETUP_MESSAGE,
		].join("|"),
	);
};

const checkLocalErrorOnLineFiveHasPriorityOverMissingMain = () => {
	const diagnostics = computeEntryDiagnostics(LOCAL_ERROR_LINE_FIVE_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows the local error on line five instead of the missing main error",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.assignmentTypeMismatch,
			formatDiagnosticMessage({
				code: ERROR_CODE.assignmentTypeMismatch,
				params: { rhsType: "string", name: "broken", type: "u8" },
			}),
			"5:20",
		].join("|"),
	);
};

const checkEarliestLocalErrorByLineIsVisible = () => {
	const diagnostics = computeEntryDiagnostics(TWO_LOCAL_ERRORS_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows the earliest local error by line when there are several local errors",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.assignmentTypeMismatch,
			formatDiagnosticMessage({
				code: ERROR_CODE.assignmentTypeMismatch,
				params: { rhsType: "string", name: "first", type: "u8" },
			}),
			"4:19",
		].join("|"),
	);
};

const checkEarliestLocalErrorByColumnIsVisible = () => {
	const diagnostics = computeEntryDiagnostics(
		TWO_LOCAL_ERRORS_SAME_LINE_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows the earliest local error by column when several errors share a line",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.assignmentTypeMismatch,
			formatDiagnosticMessage({
				code: ERROR_CODE.assignmentTypeMismatch,
				params: { rhsType: "string", name: "first", type: "u8" },
			}),
			"2:49",
		].join("|"),
	);
};

const checkLocalErrorHasPriorityOverMissingSetupCall = () => {
	const diagnostics = computeEntryDiagnostics(
		MISSING_SETUP_CALL_WITH_LOCAL_ERROR_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP shows the local error instead of the missing setup call error",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.assignmentTypeMismatch,
			formatDiagnosticMessage({
				code: ERROR_CODE.assignmentTypeMismatch,
				params: { rhsType: "string", name: "broken", type: "u8" },
			}),
			"3:20",
		].join("|"),
	);
};

const checkMissingSetupCallShownWithoutLocalErrors = () => {
	const diagnostics = computeEntryDiagnostics(MISSING_SETUP_CALL_ONLY_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP falls back to the missing setup call error without local errors",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
		].join("|"),
		[1, ERROR_CODE.missingSetupCall, EXPECTED_MISSING_SETUP_CALL_MESSAGE].join(
			"|",
		),
	);
};

const checkEntryPointNotCalledLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ENTRY_POINT_NOT_CALLED_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports the uncalled entry point error at the main declaration",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.entryPointNotCalled,
			EXPECTED_ENTRY_POINT_NOT_CALLED_MESSAGE,
			"2:7",
		].join("|"),
	);
};

const checkExactlyOneVisibleErrorPerFile = () => {
	const sources = [
		TYPE_MISMATCH_SOURCE,
		SETUP_ONLY_SOURCE,
		EMPTY_SOURCE,
		LOCAL_ERROR_LINE_FIVE_SOURCE,
		TWO_UNUSED_CONSTANTS_SOURCE,
	];
	const errorCounts = sources.map((source) => {
		return countErrorDiagnostics(computeEntryDiagnostics(source));
	});
	return expectEqual(
		"LSP shows exactly one visible error per file",
		errorCounts.join("|"),
		sources.map(() => 1).join("|"),
	);
};

const checkWarningsAreAllEmitted = () => {
	const diagnostics = computeEntryDiagnostics(TWO_UNUSED_CONSTANTS_SOURCE);
	const warningCodes = diagnostics
		.filter((diagnostic) => {
			return diagnostic.severity === LSP_SEVERITY.warning;
		})
		.map((diagnostic) => {
			return diagnostic.code;
		});
	return expectEqual(
		"LSP keeps emitting every warning while showing one error",
		[
			countWarningDiagnostics(diagnostics),
			warningCodes.join(","),
			countErrorDiagnostics(diagnostics),
		].join("|"),
		[2, `${ERROR_CODE.unusedConstant},${ERROR_CODE.unusedConstant}`, 1].join(
			"|",
		),
	);
};

const checkShadowedUnusedLocalLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(SHADOWED_UNUSED_LOCAL_SOURCE);
	const unusedConstants = diagnostics.filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.unusedConstant;
	});
	const otherDeclarationLine = 3;
	const mainDeclarationLine = 8;
	const otherDeclarationShown = unusedConstants.some((diagnostic) => {
		return diagnostic.range.start.line === otherDeclarationLine;
	});
	const mainDeclarationShown = unusedConstants.some((diagnostic) => {
		return diagnostic.range.start.line === mainDeclarationLine;
	});
	return expectEqual(
		"LSP keeps the unused warning for a local shadowed by a used homonym",
		[unusedConstants.length, otherDeclarationShown, mainDeclarationShown].join(
			"|",
		),
		"2|true|false",
	);
};

const checkUnusedParameterLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(UNUSED_PARAMETER_SOURCE);
	const unusedParameters = diagnostics.filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.unusedParameter;
	});
	const [diagnostic] = unusedParameters;
	return expectEqual(
		"LSP shows the unused parameter warning at the parameter range",
		[
			unusedParameters.length,
			diagnostic?.severity,
			diagnostic?.range.start.line,
			diagnostic?.range.start.character,
		].join("|"),
		[1, LSP_SEVERITY.warning, 1, 11].join("|"),
	);
};

const checkCoreLibraryDocumentHasNoDuplicateDeclaration = async () => {
	const libraryDirectory = join(CORE_LIBRARY_DIRECTORY, "math");
	const documentPath = join(libraryDirectory, "main.e95");
	const source = readFileSync(documentPath, UTF8);
	const packageName =
		findEnclosingLibraryConfig(libraryDirectory)?.package ?? null;
	const libraries = excludeLibrary(
		loadLibrariesFromContext(libraryDirectory),
		packageName,
	);
	const diagnostics = await computeDiagnostics(
		source,
		null,
		{ ...libraries, libraryPackage: packageName },
		true,
		false,
	);
	return expectEqual(
		"LSP does not report duplicateDeclaration when the core math file is opened",
		diagnostics.filter((diagnostic) => {
			return diagnostic.code === ERROR_CODE.duplicateDeclaration;
		}).length,
		0,
	);
};

const LSP_PROJECT_DIRECTORY = fileURLToPath(
	new URL("./testers/multitasking", import.meta.url),
);
const PROJECT_CORE_PACKAGES = ["@embedito95/async", "@embedito95/gpio"];
const PROJECT_INSTALLED_PACKAGES = ["@embedito95/dht22", "@embedito95/ssd1306"];
const checkProjectSourceDocumentResolvesLibraries = async () => {
	const sourceDirectory = join(LSP_PROJECT_DIRECTORY, "src");
	const documentPath = join(sourceDirectory, "climate.e95");
	const source = readFileSync(documentPath, UTF8);
	const projectRoot = findProjectRoot(sourceDirectory);
	const libraries = withLocalModules(
		loadLibrariesFromContext(sourceDirectory),
		documentPath,
	);
	const diagnostics = await computeDiagnostics(
		source,
		null,
		libraries,
		false,
		false,
	);
	const allPackages = [...PROJECT_CORE_PACKAGES, ...PROJECT_INSTALLED_PACKAGES];
	return expectEqual(
		"LSP resolves project core and installed libraries for a document inside src",
		[
			projectRoot === LSP_PROJECT_DIRECTORY,
			...allPackages.map((packageName) => {
				return libraries.knownLibraries.has(packageName);
			}),
			countDiagnosticsWithCode(diagnostics, ERROR_CODE.unknownLibrary),
			countErrorDiagnostics(diagnostics),
		].join("|"),
		[
			true,
			...allPackages.map(() => {
				return true;
			}),
			0,
			0,
		].join("|"),
	);
};

const checkProjectRootDocumentResolvesLibraries = () => {
	const projectRoot = findProjectRoot(LSP_PROJECT_DIRECTORY);
	const libraries = loadLibrariesFromContext(LSP_PROJECT_DIRECTORY);
	return expectEqual(
		"LSP keeps resolving project libraries from the project root",
		[
			projectRoot === LSP_PROJECT_DIRECTORY,
			libraries.knownLibraries.has("@embedito95/gpio"),
			libraries.knownLibraries.has("@embedito95/dht22"),
		].join("|"),
		[true, true, true].join("|"),
	);
};

const checkProjectLibraryDocumentResolvesProjectRoot = () => {
	const libraryDirectory = join(LSP_PROJECT_DIRECTORY, "libraries", "dht22");
	const projectRoot = findProjectRoot(libraryDirectory);
	const libraries = loadLibrariesFromContext(libraryDirectory);
	return expectEqual(
		"LSP keeps resolving an installed library document to its enclosing project",
		[
			projectRoot === LSP_PROJECT_DIRECTORY,
			libraries.knownLibraries.has("@embedito95/gpio"),
			libraries.knownLibraries.has("@embedito95/time"),
		].join("|"),
		[true, true, true].join("|"),
	);
};

const checkShorthandPropertyLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(SHORTHAND_PROPERTY_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	const cascadingCodes = [
		ERROR_CODE.unsupportedLocalClosure,
		ERROR_CODE.duplicateDeclaration,
		ERROR_CODE.unreachableCode,
	];
	const cascadingCount = diagnostics.filter((diagnostic) => {
		return cascadingCodes.includes(diagnostic.code);
	}).length;
	return expectEqual(
		"LSP reports one shorthand diagnostic without a closure cascade",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
			errorDiagnostic?.severity,
			cascadingCount,
		].join("|"),
		[
			1,
			ERROR_CODE.shorthandPropertyNotSupported,
			EXPECTED_SHORTHAND_PROPERTY_MESSAGE,
			"4:14-4:19",
			LSP_SEVERITY.error,
			0,
		].join("|"),
	);
};

const checkFunctionFieldSignatureLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(FUNCTION_FIELD_MISMATCH_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports one function-field signature mismatch at the assigned value",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
			errorDiagnostic?.severity,
		].join("|"),
		[
			1,
			ERROR_CODE.functionFieldSignatureMismatch,
			EXPECTED_FUNCTION_FIELD_MISMATCH_MESSAGE,
			"8:23-8:29",
			LSP_SEVERITY.error,
		].join("|"),
	);
};

const checkTypeMemberExpressionLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(TYPE_MEMBER_EXPRESSION_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports one type-member body diagnostic without a cascade",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
			errorDiagnostic?.severity,
		].join("|"),
		[
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			EXPECTED_TYPE_MEMBER_BODY_MESSAGE,
			"2:16-2:17",
			LSP_SEVERITY.error,
		].join("|"),
	);
};

const checkParenTypeMemberExpressionLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		PAREN_TYPE_MEMBER_EXPRESSION_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports one parenthesized type-member body diagnostic without a cascade",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
			errorDiagnostic?.severity,
		].join("|"),
		[
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			EXPECTED_TYPE_MEMBER_BODY_MESSAGE,
			"2:16-3:15",
			LSP_SEVERITY.error,
		].join("|"),
	);
};

const checkUnbalancedDelimiterTypeMemberLspDiagnostic = () => {
	const missingDiagnostics = computeEntryDiagnostics(
		MISSING_PAREN_TYPE_MEMBER_SOURCE,
	);
	const extraDiagnostics = computeEntryDiagnostics(
		EXTRA_PAREN_TYPE_MEMBER_SOURCE,
	);
	const missingDiagnostic = findErrorDiagnostic(missingDiagnostics);
	const extraDiagnostic = findErrorDiagnostic(extraDiagnostics);
	return expectEqual(
		"LSP reports a single type-member body diagnostic for an unclosed or an extra delimiter",
		[
			countErrorDiagnostics(missingDiagnostics),
			missingDiagnostic?.code,
			renderFullRange(missingDiagnostic),
			countErrorDiagnostics(extraDiagnostics),
			extraDiagnostic?.code,
			renderFullRange(extraDiagnostic),
		].join("|"),
		[
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			"2:16-2:25",
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			"2:16-2:18",
		].join("|"),
	);
};

const collectTopLevelVariableNames = (ast) => {
	return ast.body
		.filter((node) => {
			return node.type === AST_NODE.variableDeclaration;
		})
		.map((node) => {
			return node.declarations[0]?.id?.name;
		});
};

const checkNestedBraceTypeMemberLspDiagnostic = () => {
	const nestedDiagnostics = computeEntryDiagnostics(
		NESTED_BRACE_TYPE_MEMBER_SOURCE,
	);
	const mismatchedParenDiagnostics = computeEntryDiagnostics(
		MISMATCHED_PAREN_TYPE_MEMBER_SOURCE,
	);
	const mismatchedBracketDiagnostics = computeEntryDiagnostics(
		MISMATCHED_BRACKET_TYPE_MEMBER_SOURCE,
	);
	const nestedError = findErrorDiagnostic(nestedDiagnostics);
	const mismatchedParenError = findErrorDiagnostic(mismatchedParenDiagnostics);
	const mismatchedBracketError = findErrorDiagnostic(
		mismatchedBracketDiagnostics,
	);
	const nestedAst = parseSource(NESTED_BRACE_TYPE_MEMBER_SOURCE).ast;
	const mismatchedParenAst = parseSource(
		MISMATCHED_PAREN_TYPE_MEMBER_SOURCE,
	).ast;
	const mismatchedBracketAst = parseSource(
		MISMATCHED_BRACKET_TYPE_MEMBER_SOURCE,
	).ast;
	return expectEqual(
		"LSP reports one type-member body diagnostic for a nested brace or a mismatched delimiter without swallowing the rest",
		[
			countErrorDiagnostics(nestedDiagnostics),
			nestedError?.code,
			collectTopLevelVariableNames(nestedAst).join(","),
			countErrorDiagnostics(mismatchedParenDiagnostics),
			mismatchedParenError?.code,
			collectTopLevelVariableNames(mismatchedParenAst).join(","),
			countErrorDiagnostics(mismatchedBracketDiagnostics),
			mismatchedBracketError?.code,
			collectTopLevelVariableNames(mismatchedBracketAst).join(","),
		].join("|"),
		[
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			"after,consume,setup,main",
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			"consume,setup,main",
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			"consume,setup,main",
		].join("|"),
	);
};

const countDiagnosticsWithCode = (diagnostics, code) => {
	return diagnostics.filter((diagnostic) => {
		return diagnostic.code === code;
	}).length;
};

const checkOrphanDelimiterTypeMemberLspDiagnostic = () => {
	const orphanParenDiagnostics = computeEntryDiagnostics(
		NESTED_BRACE_ORPHAN_PAREN_TYPE_MEMBER_SOURCE,
	);
	const orphanConstDiagnostics = computeEntryDiagnostics(
		NESTED_BRACE_ORPHAN_CONST_TYPE_MEMBER_SOURCE,
	);
	const orphanParenError = findErrorDiagnostic(orphanParenDiagnostics);
	const orphanConstError = findErrorDiagnostic(orphanConstDiagnostics);
	const orphanParenParse = parseSource(
		NESTED_BRACE_ORPHAN_PAREN_TYPE_MEMBER_SOURCE,
	);
	const orphanConstParse = parseSource(
		NESTED_BRACE_ORPHAN_CONST_TYPE_MEMBER_SOURCE,
	);
	return expectEqual(
		"LSP reports one type-member body diagnostic without an unexpected EOF when a later orphan delimiter exists",
		[
			countErrorDiagnostics(orphanParenDiagnostics),
			orphanParenError?.code,
			orphanParenError?.severity,
			renderFullRange(orphanParenError),
			countDiagnosticsWithCode(
				orphanParenParse.errors,
				ERROR_CODE.typeMemberBodyNotSupported,
			),
			countDiagnosticsWithCode(
				orphanParenParse.errors,
				ERROR_CODE.unexpectedEof,
			),
			collectTopLevelVariableNames(orphanParenParse.ast).join(","),
			countErrorDiagnostics(orphanConstDiagnostics),
			orphanConstError?.code,
			orphanConstError?.severity,
			renderFullRange(orphanConstError),
			countDiagnosticsWithCode(
				orphanConstParse.errors,
				ERROR_CODE.typeMemberBodyNotSupported,
			),
			countDiagnosticsWithCode(
				orphanConstParse.errors,
				ERROR_CODE.unexpectedEof,
			),
			collectTopLevelVariableNames(orphanConstParse.ast).join(","),
		].join("|"),
		[
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			LSP_SEVERITY.error,
			"2:16-2:35",
			1,
			0,
			"setup,main",
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			LSP_SEVERITY.error,
			"2:16-2:35",
			1,
			0,
			"value,consume,setup,main",
		].join("|"),
	);
};

const checkIdentifierStatementOrphanTypeMemberLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		IDENTIFIER_STATEMENT_ORPHAN_TYPE_MEMBER_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	const parseResult = parseSource(
		IDENTIFIER_STATEMENT_ORPHAN_TYPE_MEMBER_SOURCE,
	);
	return expectEqual(
		"LSP keeps the type and a following 'main()' statement when an orphan delimiter appears",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			renderFullRange(errorDiagnostic),
			countDiagnosticsWithCode(
				parseResult.errors,
				ERROR_CODE.typeMemberBodyNotSupported,
			),
			countDiagnosticsWithCode(parseResult.errors, ERROR_CODE.unexpectedEof),
			parseResult.ast.body
				.map((node) => {
					return node.type;
				})
				.join(","),
		].join("|"),
		[
			1,
			ERROR_CODE.typeMemberBodyNotSupported,
			LSP_SEVERITY.error,
			"2:16-2:35",
			1,
			0,
			`${AST_NODE.typeDeclaration},${AST_NODE.expressionStatement},${AST_NODE.expressionStatement}`,
		].join("|"),
	);
};

const checkNestedFunctionFieldSignatureLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		NESTED_FUNCTION_FIELD_MISMATCH_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP resolves a nested receiver when reporting a function-field mismatch",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.functionFieldSignatureMismatch,
			EXPECTED_NESTED_FUNCTION_FIELD_MISMATCH_MESSAGE,
			"8:35",
		].join("|"),
	);
};

const checkFunctionFieldRhsCopyLspDiagnostic = () => {
	const matchingDiagnostics = computeEntryDiagnostics(
		FUNCTION_FIELD_RHS_MATCH_SOURCE,
	);
	const mismatchDiagnostics = computeEntryDiagnostics(
		FUNCTION_FIELD_RHS_MISMATCH_SOURCE,
	);
	const mismatchDiagnostic = findErrorDiagnostic(mismatchDiagnostics);
	return expectEqual(
		"LSP accepts a copied function field with the same signature and rejects a different one",
		[
			countErrorDiagnostics(matchingDiagnostics),
			countErrorDiagnostics(mismatchDiagnostics),
			mismatchDiagnostic?.code,
			mismatchDiagnostic?.message,
			mismatchDiagnostic
				? `${mismatchDiagnostic.range.start.line + 1}:${mismatchDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			0,
			1,
			ERROR_CODE.functionFieldSignatureMismatch,
			EXPECTED_FUNCTION_FIELD_RHS_MISMATCH_MESSAGE,
			"6:22",
		].join("|"),
	);
};

const checkParenthesizedFunctionFieldRhsCopyLspDiagnostic = () => {
	const matchingDiagnostics = computeEntryDiagnostics(
		PARENTHESIZED_FUNCTION_FIELD_RHS_MATCH_SOURCE,
	);
	const mismatchDiagnostics = computeEntryDiagnostics(
		PARENTHESIZED_FUNCTION_FIELD_RHS_MISMATCH_SOURCE,
	);
	const mismatchDiagnostic = findErrorDiagnostic(mismatchDiagnostics);
	return expectEqual(
		"LSP resolves a parenthesized copied function field and rejects a different signature",
		[
			countErrorDiagnostics(matchingDiagnostics),
			countErrorDiagnostics(mismatchDiagnostics),
			mismatchDiagnostic?.code,
			mismatchDiagnostic?.message,
			mismatchDiagnostic
				? `${mismatchDiagnostic.range.start.line + 1}:${mismatchDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			0,
			1,
			ERROR_CODE.functionFieldSignatureMismatch,
			EXPECTED_FUNCTION_FIELD_RHS_MISMATCH_MESSAGE,
			"6:22",
		].join("|"),
	);
};

const checkThisNotSupportedLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(THIS_READ_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports `this` as a single error at the this token",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
		].join("|"),
		[
			1,
			ERROR_CODE.thisNotSupported,
			LSP_SEVERITY.error,
			EXPECTED_THIS_NOT_SUPPORTED_MESSAGE,
			"4:19-4:23",
		].join("|"),
	);
};

const checkAnonymousFunctionReturnTypeLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ANONYMOUS_RETURN_TYPE_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports an uninferable anonymous function return type on the property",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
		].join("|"),
		[
			1,
			ERROR_CODE.anonymousObjectFunctionReturnTypeRequired,
			LSP_SEVERITY.error,
			EXPECTED_ANONYMOUS_RETURN_TYPE_MESSAGE,
			"5:9-9:6",
		].join("|"),
	);
};

const checkAnonymousFunctionCaptureLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ANONYMOUS_CAPTURE_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports a captured local in an anonymous function on the property",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
		].join("|"),
		[
			1,
			ERROR_CODE.anonymousObjectFunctionCapture,
			LSP_SEVERITY.error,
			EXPECTED_ANONYMOUS_CAPTURE_MESSAGE,
			"6:9-7:6",
		].join("|"),
	);
};

const checkAnonymousFunctionSelfReferenceLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ANONYMOUS_SELF_REFERENCE_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports a self reference in an anonymous function on the property",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			errorDiagnostic?.message,
			renderFullRange(errorDiagnostic),
		].join("|"),
		[
			1,
			ERROR_CODE.anonymousObjectFunctionSelfReference,
			LSP_SEVERITY.error,
			EXPECTED_ANONYMOUS_SELF_REFERENCE_MESSAGE,
			"6:9-7:6",
		].join("|"),
	);
};

const checkValidAnonymousFunctionsHaveNoDiagnostics = () => {
	const diagnostics = computeEntryDiagnostics(VALID_ANONYMOUS_FUNCTION_SOURCE);
	return expectEqual(
		"LSP reports no diagnostic for a valid anonymous function literal",
		countErrorDiagnostics(diagnostics),
		0,
	);
};

const NARROWING_CALL_MUTATION_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const clear = (target: Reading) => { target.value = null }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	"        clear(reading)",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use({ value: null })",
	"}",
	"main()",
].join("\n");

const MEMBER_NARROWING_ACCEPTED_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use({ value: null })",
	"}",
	"main()",
].join("\n");

const checkNarrowedMemberArgumentHasNoLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(MEMBER_NARROWING_ACCEPTED_SOURCE);
	return expectEqual(
		"LSP shows no diagnostic for a narrowed member argument",
		countErrorDiagnostics(diagnostics),
		0,
	);
};

const MEMBER_NARROWING_REJECTED_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading) => {",
	"    take(reading.value)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use({ value: null })",
	"}",
	"main()",
].join("\n");

const checkNullableMemberArgumentLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(MEMBER_NARROWING_REJECTED_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports a nullable member argument outside narrowing",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, LSP_SEVERITY.error, "4:10"].join("|"),
	);
};

const MEMBER_NARROWING_METHOD_SOURCE = [
	"type Reading = { value: f32 | null }",
	"type Sink = { put: (value: f32) => void }",
	"const use = (reading: Reading, sink: Sink) => {",
	"    if (reading.value != null) {",
	"        sink.put(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use({ value: null }, { put: (value: f32) => { return } })",
	"}",
	"main()",
].join("\n");

const checkNarrowedMemberMethodArgumentHasNoLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(MEMBER_NARROWING_METHOD_SOURCE);
	return expectEqual(
		"LSP shows no diagnostic for a narrowed member method argument",
		countErrorDiagnostics(diagnostics),
		0,
	);
};

const checkNarrowingCallMutationLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(NARROWING_CALL_MUTATION_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports the member as nullable again after a call mutates its receiver",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.message,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[
			1,
			ERROR_CODE.argumentTypeMismatch,
			formatDiagnosticMessage({
				code: ERROR_CODE.argumentTypeMismatch,
				params: {
					name: "value",
					expected: "f32",
					actual: "f32 | null",
					value: "reading.value",
				},
			}),
			"7:14",
		].join("|"),
	);
};

const ARRAY_ANNOTATION_LSP_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    const columns: u8 = []",
	"}",
	"setup()",
	"main()",
].join("\n");

const ARRAY_ARGUMENT_LSP_SOURCE = [
	"type Port = { sendLine: (data: u8) => void }",
	"const use = (port: Port, columns: u8[]) => {",
	"    port.sendLine(columns)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkArrayAnnotationLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ARRAY_ANNOTATION_LSP_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports an array literal stored in a scalar annotation",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.arrayLiteralRequiresArrayType, "3:25"].join("|"),
	);
};

const checkArrayArgumentLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(ARRAY_ARGUMENT_LSP_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports an array argument passed to a non-array parameter",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "3:19"].join("|"),
	);
};

const EMPTY_ARRAY_RETURN_LSP_SOURCE = [
	"const read = (): u8 => { return [] }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkEmptyArrayReturnLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(EMPTY_ARRAY_RETURN_LSP_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports an empty array return against a scalar annotation",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.arrayLiteralRequiresArrayType, "1:33"].join("|"),
	);
};

const CAST_ARRAY_ANNOTATION_LSP_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    const columns: u8 = [] as u8",
	"}",
	"setup()",
	"main()",
].join("\n");

const checkCastArrayAnnotationLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(CAST_ARRAY_ANNOTATION_LSP_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports a cast array literal stored in a scalar annotation",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.arrayLiteralRequiresArrayType, "3:25"].join("|"),
	);
};

const PARENTHESIZED_ARRAY_ARGUMENT_LSP_SOURCE = [
	"type Port = { sendLine: (data: u8) => void }",
	"const use = (port: Port) => {",
	"    port.sendLine(([]))",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkParenthesizedArrayArgumentLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		PARENTHESIZED_ARRAY_ARGUMENT_LSP_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports a parenthesized array argument passed to a non-array parameter",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "3:20"].join("|"),
	);
};

const TERNARY_ARRAY_RETURN_LSP_SOURCE = [
	"const read = (flag: boolean): u8 => { return flag ? [] : [] }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkTernaryArrayReturnLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(TERNARY_ARRAY_RETURN_LSP_SOURCE);
	return expectEqual(
		"LSP reports a ternary array branch returned against a scalar annotation",
		[
			countErrorDiagnostics(diagnostics),
			findErrorDiagnostic(diagnostics)?.code,
		].join("|"),
		[1, ERROR_CODE.arrayLiteralRequiresArrayType].join("|"),
	);
};

export const runLspDiagnosticsChecks = async () => {
	return [
		checkArrayAnnotationLspDiagnostic(),
		checkArrayArgumentLspDiagnostic(),
		checkEmptyArrayReturnLspDiagnostic(),
		checkCastArrayAnnotationLspDiagnostic(),
		checkParenthesizedArrayArgumentLspDiagnostic(),
		checkTernaryArrayReturnLspDiagnostic(),
		checkMissingImportBraceReportsSingleError(),
		await checkMissingImportBraceLspDiagnostic(),
		checkMissingImportBraceKeepsTrailingStatement(),
		await checkMissingImportBraceTrailingStatementLspDiagnostic(),
		checkMissingIfParenthesisReportsSingleError(),
		await checkMissingIfParenthesisLspDiagnostic(),
		checkNestedMissingIfParenthesis(),
		checkParserAlwaysReturnsTraversableAst(),
		checkValidSourceStillParses(),
		checkLocalTypeErrorHasPriorityOverMissingSetup(),
		checkUnknownMemberLspDiagnostic(),
		checkInferredUnknownMemberLspDiagnostic(),
		checkAsyncTaskMemberAccessLspDiagnostic(),
		checkAsyncTaskArgumentLspDiagnostic(),
		checkCallTargetLspDiagnostic(),
		await checkShadowedParameterCallLspDiagnostic(),
		await checkRepeatedFunctionNameParameterLspDiagnostic(),
		await checkBlockShadowLspDiagnostics(),
		await checkImportedReferenceFieldLspDiagnostics(),
		checkShorthandPropertyLspDiagnostic(),
		checkFunctionFieldSignatureLspDiagnostic(),
		checkTypeMemberExpressionLspDiagnostic(),
		checkParenTypeMemberExpressionLspDiagnostic(),
		checkUnbalancedDelimiterTypeMemberLspDiagnostic(),
		checkNestedBraceTypeMemberLspDiagnostic(),
		checkOrphanDelimiterTypeMemberLspDiagnostic(),
		checkIdentifierStatementOrphanTypeMemberLspDiagnostic(),
		checkNestedFunctionFieldSignatureLspDiagnostic(),
		checkFunctionFieldRhsCopyLspDiagnostic(),
		checkParenthesizedFunctionFieldRhsCopyLspDiagnostic(),
		checkThisNotSupportedLspDiagnostic(),
		checkAnonymousFunctionReturnTypeLspDiagnostic(),
		checkAnonymousFunctionCaptureLspDiagnostic(),
		checkAnonymousFunctionSelfReferenceLspDiagnostic(),
		checkValidAnonymousFunctionsHaveNoDiagnostics(),
		checkUnconvertibleInterpolationLspDiagnostic(),
		checkCompoundLiteralInterpolationLspDiagnostic(),
		checkConvertibleInterpolationLspDiagnostics(),
		checkDanglingMemberParserErrorKeepsNextStatement(),
		await checkDanglingMemberLspDiagnostic(),
		checkMissingRequiredFunctionStillShownWithoutLocalErrors(),
		checkLocalErrorOnLineFiveHasPriorityOverMissingMain(),
		checkEarliestLocalErrorByLineIsVisible(),
		checkEarliestLocalErrorByColumnIsVisible(),
		checkLocalErrorHasPriorityOverMissingSetupCall(),
		checkMissingSetupCallShownWithoutLocalErrors(),
		checkEntryPointNotCalledLspDiagnostic(),
		checkNarrowingCallMutationLspDiagnostic(),
		checkNarrowedMemberArgumentHasNoLspDiagnostic(),
		checkNullableMemberArgumentLspDiagnostic(),
		checkNarrowedMemberMethodArgumentHasNoLspDiagnostic(),
		checkShadowResumeLspDiagnostic(),
		checkCapturedClosureLspDiagnostic(),
		checkCapturedBreakLoopLspDiagnostic(),
		checkCallbackParameterLspDiagnostic(),
		checkWrapperLspDiagnostic(),
		checkReturnedReceiverLspDiagnostic(),
		checkNarrowedMemberNullableParameterLspDiagnostic(),
		checkNestedNullableObjectLiteralLspDiagnostics(),
		checkUnrelatedCallKeepsNarrowingLspDiagnostic(),
		checkExactlyOneVisibleErrorPerFile(),
		checkWarningsAreAllEmitted(),
		checkShadowedUnusedLocalLspDiagnostic(),
		checkUnusedParameterLspDiagnostic(),
		await checkCoreLibraryDocumentHasNoDuplicateDeclaration(),
		await checkProjectSourceDocumentResolvesLibraries(),
		checkProjectRootDocumentResolvesLibraries(),
		checkProjectLibraryDocumentResolvesProjectRoot(),
	];
};

const SHADOW_RESUME_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading, other: Reading) => {",
	"    if (reading.value != null) {",
	"        if (true) {",
	"            const reading = other",
	"            take(reading.value)",
	"        }",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use({ value: null }, { value: null })",
	"}",
	"main()",
].join("\n");

const checkShadowResumeLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(SHADOW_RESUME_DIAGNOSTIC_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports only the read inside the shadow block; the one after is narrowed",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "7:18"].join("|"),
	);
};

const CAPTURED_CLOSURE_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        clear()",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use()",
	"}",
	"main()",
].join("\n");

const checkCapturedClosureLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		CAPTURED_CLOSURE_DIAGNOSTIC_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports the member as nullable after a capturing closure call",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "10:14"].join("|"),
	);
};

const CAPTURED_BREAK_LOOP_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const use = () => {",
	"    if (reading.value == null) {",
	"        return",
	"    } else {",
	"        while (true) {",
	"            clear()",
	"            break",
	"        }",
	"    }",
	"    take(reading.value)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use()",
	"}",
	"main()",
].join("\n");

const checkCapturedBreakLoopLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		CAPTURED_BREAK_LOOP_DIAGNOSTIC_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports the member as nullable after a captured write before break",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "16:10"].join("|"),
	);
};

const UNRELATED_CALL_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const log = (message: string): void => { return }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	'        log("ok")',
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use({ value: null })",
	"}",
	"main()",
].join("\n");

const checkUnrelatedCallKeepsNarrowingLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(UNRELATED_CALL_DIAGNOSTIC_SOURCE);
	return expectEqual(
		"LSP shows no diagnostic for a member narrowed across an unrelated call",
		countErrorDiagnostics(diagnostics),
		0,
	);
};

const CALLBACK_PARAMETER_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const each = (callback: () => void): void => {",
	"    if (reading.value != null) {",
	"        callback()",
	"        take(reading.value)",
	"    }",
	"    return",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    each(clear)",
	"}",
	"main()",
].join("\n");

const checkCallbackParameterLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		CALLBACK_PARAMETER_DIAGNOSTIC_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports the member as nullable after an indirect callback call",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "10:14"].join("|"),
	);
};

const WRAPPER_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const wrapper = () => {",
	"    clear()",
	"}",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        wrapper()",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use()",
	"}",
	"main()",
].join("\n");

const checkWrapperLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(WRAPPER_DIAGNOSTIC_SOURCE);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports the member as nullable after a wrapper call",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "13:14"].join("|"),
	);
};

const RETURNED_RECEIVER_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const getReader = (): Reading => {",
	"    return reading",
	"}",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        const alias = getReader()",
	"        alias.value = null",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use()",
	"}",
	"main()",
].join("\n");

const checkReturnedReceiverLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		RETURNED_RECEIVER_DIAGNOSTIC_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(diagnostics);
	return expectEqual(
		"LSP reports the member as nullable after a returned-receiver alias",
		[
			countErrorDiagnostics(diagnostics),
			errorDiagnostic?.code,
			errorDiagnostic
				? `${errorDiagnostic.range.start.line + 1}:${errorDiagnostic.range.start.character + 1}`
				: "none",
		].join("|"),
		[1, ERROR_CODE.argumentTypeMismatch, "11:14"].join("|"),
	);
};

const NULLABLE_PARAMETER_DIAGNOSTIC_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const takeNullable = (value: f32 | null): void => { return }",
	"const reading: Reading = { value: null }",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        takeNullable(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    use()",
	"}",
	"main()",
].join("\n");

const checkNarrowedMemberNullableParameterLspDiagnostic = () => {
	const diagnostics = computeEntryDiagnostics(
		NULLABLE_PARAMETER_DIAGNOSTIC_SOURCE,
	);
	return expectEqual(
		"LSP shows no diagnostic for a narrowed member into a nullable parameter",
		countErrorDiagnostics(diagnostics),
		0,
	);
};

const NESTED_NULLABLE_OBJECT_POSITIVE_SOURCE = [
	"type Inner = { value: i16 | null }",
	"type Outer = { inner: Inner | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const outer: Outer = { inner: { value: 5 as i16 } }",
	"}",
	"main()",
].join("\n");

const NESTED_NULLABLE_OBJECT_NEGATIVE_SOURCE = [
	"type Inner = { value: i16 }",
	"type Outer = { inner: Inner | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	'    const outer: Outer = { inner: { value: "bad" } }',
	"}",
	"main()",
].join("\n");

const checkNestedNullableObjectLiteralLspDiagnostics = () => {
	const positiveDiagnostics = computeEntryDiagnostics(
		NESTED_NULLABLE_OBJECT_POSITIVE_SOURCE,
	);
	const negativeDiagnostics = computeEntryDiagnostics(
		NESTED_NULLABLE_OBJECT_NEGATIVE_SOURCE,
	);
	const errorDiagnostic = findErrorDiagnostic(negativeDiagnostics);
	return expectEqual(
		"LSP accepts a nested literal in a nullable object field and rejects an invalid inner field",
		[
			countErrorDiagnostics(positiveDiagnostics),
			countErrorDiagnostics(negativeDiagnostics),
			errorDiagnostic?.code,
			errorDiagnostic?.severity,
			renderFullRange(errorDiagnostic),
		].join("|"),
		[
			0,
			1,
			ERROR_CODE.objectFieldTypeMismatch,
			LSP_SEVERITY.error,
			"6:37-6:51",
		].join("|"),
	);
};

const reportResults = (results) => {
	for (const result of results) {
		const status = result.status === SNAPSHOT_STATUS.match ? "PASS" : "FAIL";
		process.stdout.write(`${status} ${result.label}\n`);
		if (result.status !== SNAPSHOT_STATUS.match) {
			process.stderr.write(
				`  expected ${JSON.stringify(result.expected)}\n  actual   ${JSON.stringify(result.actual)}\n`,
			);
		}
	}
	return results.filter((result) => {
		return result.status !== SNAPSHOT_STATUS.match;
	}).length;
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const results = await runLspDiagnosticsChecks();
	process.exit(reportResults(results) > 0 ? 1 : 0);
}
