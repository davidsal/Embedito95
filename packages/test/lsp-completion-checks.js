// Completion checks for the LSP surface the editor shows while importing a
// library. The document lives beside the registry sources so the completion
// step reads the real `libraries/eeprom/main.e95` exports instead of a fixture.
import { onCompletion } from "../lsp/src/server/completions/index.js";
import { expectEqual } from "./reporting.js";

const DOCUMENT_URI = new URL(
	"../registry/src/libraries/eeprom/main.e95",
	import.meta.url,
).href;
const PLATFORM_NAME = "arduino-nano";
// Loading the document from inside the console library lets the completion
// read the real `@embedito95/console` exports and its object-type surface.
const CONSOLE_DOCUMENT_URI = new URL(
	"../registry/src/core/console/main.e95",
	import.meta.url,
).href;
const CONSOLE_CONSTANT_NAME = "console";
const CONSOLE_LIBRARY_DETAIL = "@embedito95/console - Console";
const CONSOLE_LOG_SIGNATURE =
	"(data: string | char | u8 | i8 | u16 | i16 | u32 | i32 | u64 | i64 | f32 | f64 | boolean | null) => void";
const CONSOLE_IMPORT_SOURCE = "import { console } from '@embedito95/console'";
const SOURCE = "import { getCapacity, readEeprom } from '@embedito95/eeprom'";
const SOURCE_LINE = 0;
const BLOCK_LABEL_SUFFIX = "EepromBlock";
const READ_BLOCK_LABEL = "readEepromBlock";
const WRITE_BLOCK_LABEL = "writeEepromBlock";
const EXPECTED_BLOCK_LABELS = `${READ_BLOCK_LABEL}, ${WRITE_BLOCK_LABEL}`;
const EXPECTED_READ_BLOCK_DETAIL = "(address: u16, length: u16) => u8[]";
const UNRESOLVED_DOT_CASES = [
	{ description: "numeric literal dot", source: "const INTERVAL = 1000." },
	{ description: "enum member dot", source: "Pin.A0." },
	{ description: "function name dot", source: "blinkLed." },
	{ description: "void call dot", source: "setDigital(LED_BUILTIN, LOW)." },
	{ description: "object literal dot", source: "{." },
];

const PERSONA_DOT_LINE = "persona.";
const PERSONA_ADDRESS_DOT_LINE = "persona.address.";
const ANONYMOUS_SHAPE_SOURCE = [
	"const getPersona = () => { return { name: 'David', age: 31 } }",
	"const persona = getPersona()",
	PERSONA_DOT_LINE,
].join("\n");
const ANONYMOUS_SHAPE_LINE = 2;
const EXPECTED_PERSONA_LABELS = "age,name";
const NESTED_SHAPE_SOURCE = [
	"const getPersona = () => { return { name: 'David', address: { city: 'X' } } }",
	"const persona = getPersona()",
	PERSONA_ADDRESS_DOT_LINE,
].join("\n");
const EXPECTED_NESTED_LABELS = "city";
const TEMPLATE_NOMINAL_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	"const getPersona = (): Persona => { return { name: 'David', age: 31 } }",
	"const persona = getPersona()",
	"const value = `${persona.",
].join("\n");
const TEMPLATE_ANONYMOUS_SOURCE = [
	"const getPersona = () => { return { name: 'David', age: 31 } }",
	"const persona = getPersona()",
	"const value = `${persona.",
].join("\n");
const TEMPLATE_NESTED_SOURCE = [
	"const getPersona = () => { return { name: 'David', address: { city: 'X' } } }",
	"const persona = getPersona()",
	"const value = `${persona.address.",
].join("\n");
const TEMPLATE_PERSONA_DOT_LINE = "const value = `${persona.";
const TEMPLATE_PERSONA_ADDRESS_DOT_LINE = "const value = `${persona.address.";
const TEMPLATE_PREFIX_LINE = "const value = `${";
const TEMPLATE_PREFIXES = ["per", "pers"];
const TEMPLATE_CLOSED_MEMBER_LINE = `const value = \`\${persona.name}\``;
const INTERPOLATION_CLOSE_BRACE = "}";
const TEMPLATE_CLOSED_MEMBER_BRACE_INDEX = TEMPLATE_CLOSED_MEMBER_LINE.indexOf(
	INTERPOLATION_CLOSE_BRACE,
);
const OUTSIDE_TEMPLATE_MEMBER_LINE = "persona.name";
const TEMPLATE_DEFAULT_EXCLUDED_LABELS = ["age", "name"];

const hasLabel = (completions, label) => {
	return completions.some((item) => {
		return item.label === label;
	});
};

const listsAnyLabel = (completions, labels) => {
	return labels.some((label) => {
		return hasLabel(completions, label);
	});
};

const listBlockLabels = (completions) => {
	return completions
		.map((completion) => {
			return completion.label;
		})
		.filter((label) => {
			return label.endsWith(BLOCK_LABEL_SUFFIX);
		})
		.sort()
		.join(", ");
};

const listSortedLabels = (completions) => {
	return completions
		.map((completion) => {
			return completion.label;
		})
		.sort()
		.join(",");
};

const countLabel = (completions, label) => {
	return completions.filter((item) => {
		return item.label === label;
	}).length;
};

const findCompletionItem = (completions, label) => {
	return completions.find((item) => {
		return item.label === label;
	});
};

const findCompletionDetail = (completions, label) => {
	const completion = completions.find((item) => {
		return item.label === label;
	});
	return completion?.detail ?? null;
};

const resolveEepromCompletions = () => {
	const documents = new Map([
		[DOCUMENT_URI, { uri: DOCUMENT_URI, getText: () => SOURCE }],
	]);
	return onCompletion(
		{
			textDocument: { uri: DOCUMENT_URI },
			position: { line: SOURCE_LINE, character: SOURCE.length },
		},
		documents,
		PLATFORM_NAME,
	);
};

const checkEepromBlockCompletions = () => {
	const completions = resolveEepromCompletions();
	return [
		expectEqual(
			"LSP completion of the eeprom import lists both block helpers",
			listBlockLabels(completions),
			EXPECTED_BLOCK_LABELS,
		),
		expectEqual(
			"LSP completion shows readEepromBlock returning u8[]",
			findCompletionDetail(completions, READ_BLOCK_LABEL),
			EXPECTED_READ_BLOCK_DETAIL,
		),
	];
};

const resolveCompletionsAt = (documentUri, source, line, character) => {
	const documents = new Map([
		[documentUri, { uri: documentUri, getText: () => source }],
	]);
	return onCompletion(
		{
			textDocument: { uri: documentUri },
			position: { line, character },
		},
		documents,
		PLATFORM_NAME,
	);
};

const checkUnresolvedDotCompletionsAreEmpty = () => {
	return UNRESOLVED_DOT_CASES.map(({ description, source }) => {
		const completions = resolveCompletionsAt(
			DOCUMENT_URI,
			source,
			SOURCE_LINE,
			source.length,
		);
		return expectEqual(
			`LSP completion after ${description} is empty`,
			completions.length,
			0,
		);
	});
};

const resolveConsoleExpressionCompletions = (prefix) => {
	const expressionLine = `const value = ${prefix}`;
	const source = [CONSOLE_IMPORT_SOURCE, expressionLine].join("\n");
	return resolveCompletionsAt(
		CONSOLE_DOCUMENT_URI,
		source,
		1,
		expressionLine.length,
	);
};

const CONSOLE_EXPRESSION_PREFIXES = ["con", "cons"];

const checkConsoleConstantCompletions = () => {
	return CONSOLE_EXPRESSION_PREFIXES.map((prefix) => {
		const completions = resolveConsoleExpressionCompletions(prefix);
		const completion = completions.find((item) => {
			return item.label === CONSOLE_CONSTANT_NAME;
		});
		return expectEqual(
			`LSP completion of the '${prefix}' expression prefix includes the console constant`,
			completion?.detail ?? null,
			CONSOLE_LIBRARY_DETAIL,
		);
	});
};

const checkConsoleConstantHasNoDuplicateImport = () => {
	const completions = resolveConsoleExpressionCompletions("cons");
	const completion = completions.find((item) => {
		return item.label === CONSOLE_CONSTANT_NAME;
	});
	return expectEqual(
		"LSP completion of an already-imported console constant adds no import edit",
		completion?.additionalTextEdits?.length ?? null,
		0,
	);
};

const checkConsoleMemberCompletions = (memberPrefix) => {
	const memberLine = `${CONSOLE_CONSTANT_NAME}.${memberPrefix}`;
	const source = [CONSOLE_IMPORT_SOURCE, memberLine].join("\n");
	const completions = resolveCompletionsAt(
		CONSOLE_DOCUMENT_URI,
		source,
		1,
		memberLine.length,
	);
	const completion = completions.find((item) => {
		return item.label === "log";
	});
	return [
		expectEqual(
			`LSP completion after '${memberLine}' lists the log method`,
			completion?.label ?? null,
			"log",
		),
		expectEqual(
			`LSP completion after '${memberLine}' shows the log signature`,
			completion?.detail ?? null,
			CONSOLE_LOG_SIGNATURE,
		),
	];
};

const checkConsoleMemberCompletionList = () => {
	const memberLine = `${CONSOLE_CONSTANT_NAME}.`;
	const source = [CONSOLE_IMPORT_SOURCE, memberLine].join("\n");
	const completions = resolveCompletionsAt(
		CONSOLE_DOCUMENT_URI,
		source,
		1,
		memberLine.length,
	);
	return expectEqual(
		"LSP completion after 'console.' lists only the log method",
		completions
			.map((item) => {
				return item.label;
			})
			.join(","),
		"log",
	);
};

const checkAnonymousShapeMemberCompletions = () => {
	return [
		expectEqual(
			"LSP completion after 'persona.' lists the anonymous return shape fields",
			listSortedLabels(
				resolveCompletionsAt(
					DOCUMENT_URI,
					ANONYMOUS_SHAPE_SOURCE,
					ANONYMOUS_SHAPE_LINE,
					PERSONA_DOT_LINE.length,
				),
			),
			EXPECTED_PERSONA_LABELS,
		),
		expectEqual(
			"LSP completion after 'persona.address.' lists the nested anonymous shape fields",
			listSortedLabels(
				resolveCompletionsAt(
					DOCUMENT_URI,
					NESTED_SHAPE_SOURCE,
					ANONYMOUS_SHAPE_LINE,
					PERSONA_ADDRESS_DOT_LINE.length,
				),
			),
			EXPECTED_NESTED_LABELS,
		),
	];
};

const checkTemplateMemberCompletions = () => {
	return [
		expectEqual(
			"LSP completion after '${persona.' inside a template lists the nominal fields",
			listSortedLabels(
				resolveCompletionsAt(
					DOCUMENT_URI,
					TEMPLATE_NOMINAL_SOURCE,
					3,
					TEMPLATE_PERSONA_DOT_LINE.length,
				),
			),
			EXPECTED_PERSONA_LABELS,
		),
		expectEqual(
			"LSP completion after '${persona.' inside a template lists the anonymous shape fields",
			listSortedLabels(
				resolveCompletionsAt(
					DOCUMENT_URI,
					TEMPLATE_ANONYMOUS_SOURCE,
					2,
					TEMPLATE_PERSONA_DOT_LINE.length,
				),
			),
			EXPECTED_PERSONA_LABELS,
		),
		expectEqual(
			"LSP completion after '${persona.address.' inside a template lists the nested fields",
			listSortedLabels(
				resolveCompletionsAt(
					DOCUMENT_URI,
					TEMPLATE_NESTED_SOURCE,
					2,
					TEMPLATE_PERSONA_ADDRESS_DOT_LINE.length,
				),
			),
			EXPECTED_NESTED_LABELS,
		),
	];
};

const checkTemplateInterpolationPrefixCompletions = () => {
	return TEMPLATE_PREFIXES.map((prefix) => {
		const prefixLine = `${TEMPLATE_PREFIX_LINE}${prefix}`;
		const source = [
			"type Persona = { name: string, age: i32 }",
			"const getPersona = (): Persona => { return { name: 'David', age: 31 } }",
			"const persona = getPersona()",
			prefixLine,
		].join("\n");
		const completions = resolveCompletionsAt(
			DOCUMENT_URI,
			source,
			3,
			prefixLine.length,
		);
		return expectEqual(
			`LSP completion after '\${${prefix}' inside a template includes the persona variable`,
			hasLabel(completions, "persona"),
			true,
		);
	});
};

const checkTemplateClosedAccessCompletions = () => {
	const closedSource = [
		"type Persona = { name: string, age: i32 }",
		"const getPersona = (): Persona => { return { name: 'David', age: 31 } }",
		"const persona = getPersona()",
		TEMPLATE_CLOSED_MEMBER_LINE,
	].join("\n");
	const closedMemberCompletions = resolveCompletionsAt(
		DOCUMENT_URI,
		closedSource,
		3,
		TEMPLATE_CLOSED_MEMBER_LINE.length,
	);
	return [
		expectEqual(
			`LSP completion before the interpolation close brace of '\${persona.name}' lists the field`,
			listSortedLabels(
				resolveCompletionsAt(
					DOCUMENT_URI,
					closedSource,
					3,
					TEMPLATE_CLOSED_MEMBER_BRACE_INDEX,
				),
			),
			"name",
		),
		expectEqual(
			`LSP completion after a completed '\${persona.name}' lists no member fields`,
			listsAnyLabel(closedMemberCompletions, TEMPLATE_DEFAULT_EXCLUDED_LABELS),
			false,
		),
		expectEqual(
			"LSP completion after 'persona.name' outside a template still lists the field",
			listSortedLabels(
				resolveCompletionsAt(
					DOCUMENT_URI,
					[
						"type Persona = { name: string, age: i32 }",
						"const getPersona = (): Persona => { return { name: 'David', age: 31 } }",
						"const persona = getPersona()",
						OUTSIDE_TEMPLATE_MEMBER_LINE,
					].join("\n"),
					3,
					OUTSIDE_TEMPLATE_MEMBER_LINE.length,
				),
			),
			"name",
		),
	];
};

// `this` has no implicit receiver in e95, so a `this.` access inside an object
// literal, a closure or a factory must not offer the members of the self type.
const IMPLICIT_RECEIVER_COMPLETION_SOURCES = [
	{
		description: "inside an object literal function",
		source: [
			"type Counter = { count: i16, read: () => i16 }",
			"const makeCounter = (): Counter => {",
			"    return { count: 0, read: (): i16 => { return this. } }",
			"}",
		].join("\n"),
		line: 2,
		character: "    return { count: 0, read: (): i16 => { return this.".length,
	},
	{
		description: "inside a closure body",
		source: [
			"type Counter = { count: i16 }",
			"const read = (counter: Counter): i16 => {",
			"    return this.",
			"}",
		].join("\n"),
		line: 2,
		character: "    return this.".length,
	},
];

const checkImplicitReceiverCompletionsAreEmpty = () => {
	return IMPLICIT_RECEIVER_COMPLETION_SOURCES.map(
		({ description, source, line, character }) => {
			const completions = resolveCompletionsAt(
				DOCUMENT_URI,
				source,
				line,
				character,
			);
			return expectEqual(
				`LSP completions after 'this.' ${description} are empty`,
				completions.length,
				0,
			);
		},
	);
};

const MODULE_DECLARATION_COMPLETION_SOURCE = [
	"const paint = () => {}",
	"const makeScreen = () => {",
	"    const screen = { draw: () => { pai } }",
	"    return screen",
	"}",
].join("\n");

const checkModuleDeclarationCompletionsInsideClosure = () => {
	const completions = resolveCompletionsAt(
		DOCUMENT_URI,
		MODULE_DECLARATION_COMPLETION_SOURCE,
		2,
		"    const screen = { draw: () => { pai".length,
	);
	return expectEqual(
		"LSP completions inside an object literal function still offer module declarations",
		hasLabel(completions, "paint"),
		true,
	);
};

const SCOPE_SOURCE = [
	"const fun1 = () => {",
	"    const persona = 1",
	"}",
	"const fun2 = () => {",
	"    const persona = 2",
	"    const check = 0",
	"}",
	"const main = () => {",
	"    const persona = 3",
	"    const local = 0",
	"}",
].join("\n");
const SCOPE_FUN2_LINE = 5;
const SCOPE_MAIN_LINE = 9;
const SCOPE_MAIN_FUN2_CHARACTER = "    const check = 0".length;
const SCOPE_MAIN_LOCAL_CHARACTER = "    const local = 0".length;
const SCOPE_NO_PERSONA_SOURCE = [
	"const fun1 = () => {",
	"    const persona = 1",
	"}",
	"const fun2 = () => {",
	"    const persona = 2",
	"}",
	"const main = () => {",
	"    const local = 0",
	"}",
].join("\n");
const SCOPE_NO_PERSONA_MAIN_LINE = 7;
const SCOPE_NO_PERSONA_MAIN_CHARACTER = "    const local = 0".length;

const checkScopedCompletions = () => {
	const fun2Completions = resolveCompletionsAt(
		DOCUMENT_URI,
		SCOPE_SOURCE,
		SCOPE_FUN2_LINE,
		SCOPE_MAIN_FUN2_CHARACTER,
	);
	const mainCompletions = resolveCompletionsAt(
		DOCUMENT_URI,
		SCOPE_SOURCE,
		SCOPE_MAIN_LINE,
		SCOPE_MAIN_LOCAL_CHARACTER,
	);
	const mainWithoutPersona = resolveCompletionsAt(
		DOCUMENT_URI,
		SCOPE_NO_PERSONA_SOURCE,
		SCOPE_NO_PERSONA_MAIN_LINE,
		SCOPE_NO_PERSONA_MAIN_CHARACTER,
	);
	return [
		expectEqual(
			"LSP completions inside fun2 list fun2's own persona once",
			countLabel(fun2Completions, "persona"),
			1,
		),
		expectEqual(
			"LSP completions inside fun2 do not leak main locals",
			hasLabel(fun2Completions, "local"),
			false,
		),
		expectEqual(
			"LSP completions in main list main's own persona once",
			countLabel(mainCompletions, "persona"),
			1,
		),
		expectEqual(
			"LSP completions in main do not leak fun1/fun2 locals",
			hasLabel(mainCompletions, "check"),
			false,
		),
		expectEqual(
			"LSP completions in main without a local persona do not list function locals",
			countLabel(mainWithoutPersona, "persona"),
			0,
		),
	];
};

const PARAMETER_SCOPE_SOURCE = [
	"const sample = (param: i8) => {",
	"    const local = 1",
	"    const value = local",
	"}",
].join("\n");
const PARAMETER_SCOPE_LINE = 2;
const PARAMETER_SCOPE_CHARACTER = "    const value = local".length;

const checkParameterScopeCompletions = () => {
	const completions = resolveCompletionsAt(
		DOCUMENT_URI,
		PARAMETER_SCOPE_SOURCE,
		PARAMETER_SCOPE_LINE,
		PARAMETER_SCOPE_CHARACTER,
	);
	return [
		expectEqual(
			"LSP completions list a function parameter once",
			countLabel(completions, "param"),
			1,
		),
		expectEqual(
			"LSP parameter completion reports the parameter detail",
			findCompletionDetail(completions, "param"),
			"parameter",
		),
		expectEqual(
			"LSP completions list a local variable once in its own scope",
			countLabel(completions, "local"),
			1,
		),
		expectEqual(
			"LSP completions list the enclosing anonymous function once",
			countLabel(completions, "sample"),
			1,
		),
		expectEqual(
			"LSP anonymous function completion reports the function kind",
			findCompletionItem(completions, "sample")?.kind,
			3,
		),
	];
};

const NESTED_ANONYMOUS_SOURCE = [
	"const outer = () => {",
	"    const inner = () => {",
	"        return 1",
	"    }",
	"    const other = 0",
	"}",
].join("\n");
const NESTED_ANONYMOUS_LINE = 4;
const NESTED_ANONYMOUS_CHARACTER = "    const other = 0".length;

const checkNestedAnonymousFunctionCompletions = () => {
	const completions = resolveCompletionsAt(
		DOCUMENT_URI,
		NESTED_ANONYMOUS_SOURCE,
		NESTED_ANONYMOUS_LINE,
		NESTED_ANONYMOUS_CHARACTER,
	);
	return [
		expectEqual(
			"LSP completions list a nested anonymous function once",
			countLabel(completions, "inner"),
			1,
		),
		expectEqual(
			"LSP nested anonymous function completion reports the function detail",
			findCompletionDetail(completions, "inner"),
			"function",
		),
	];
};

const TWO_ANONYMOUS_PERSONA_SOURCE = [
	"const first = () => {",
	"    const persona = 1",
	"    return persona",
	"}",
	"const second = () => {",
	"    const persona = 2",
	"    return persona",
	"}",
	"const main = () => {",
	"    const local = 0",
	"}",
].join("\n");
const FIRST_PERSONA_LINE = 2;
const SECOND_PERSONA_LINE = 6;
const TWO_ANONYMOUS_MAIN_LINE = 9;
const RETURN_PERSONA_CHARACTER = "    return persona".length;
const TWO_ANONYMOUS_MAIN_CHARACTER = "    const local = 0".length;

const checkTwoAnonymousFunctionScopes = () => {
	const firstCompletions = resolveCompletionsAt(
		DOCUMENT_URI,
		TWO_ANONYMOUS_PERSONA_SOURCE,
		FIRST_PERSONA_LINE,
		RETURN_PERSONA_CHARACTER,
	);
	const secondCompletions = resolveCompletionsAt(
		DOCUMENT_URI,
		TWO_ANONYMOUS_PERSONA_SOURCE,
		SECOND_PERSONA_LINE,
		RETURN_PERSONA_CHARACTER,
	);
	const mainCompletions = resolveCompletionsAt(
		DOCUMENT_URI,
		TWO_ANONYMOUS_PERSONA_SOURCE,
		TWO_ANONYMOUS_MAIN_LINE,
		TWO_ANONYMOUS_MAIN_CHARACTER,
	);
	return [
		expectEqual(
			"LSP completions in the first anonymous function list its persona once",
			countLabel(firstCompletions, "persona"),
			1,
		),
		expectEqual(
			"LSP completions in the second anonymous function list its persona once",
			countLabel(secondCompletions, "persona"),
			1,
		),
		expectEqual(
			"LSP completions in main do not list either anonymous function's persona",
			countLabel(mainCompletions, "persona"),
			0,
		),
	];
};

const ANONYMOUS_DETAIL_SOURCE = [
	'const getPersona = () => { return { name: "David", age: 31 } }',
	"const persona = getPersona()",
	"persona.",
].join("\n");
const ANONYMOUS_DETAIL_LINE = 2;
const ANONYMOUS_DETAIL_CHARACTER = "persona.".length;
const ANONYMOUS_PARTIAL_SOURCE = [
	'const getPersona = () => { return { name: "David", age: 31 } }',
	"const persona = getPersona()",
	"persona.na",
].join("\n");
const ANONYMOUS_PARTIAL_CHARACTER = "persona.na".length;

const checkAnonymousShapeDetails = () => {
	const items = resolveCompletionsAt(
		DOCUMENT_URI,
		ANONYMOUS_DETAIL_SOURCE,
		ANONYMOUS_DETAIL_LINE,
		ANONYMOUS_DETAIL_CHARACTER,
	);
	const partialCompletions = resolveCompletionsAt(
		DOCUMENT_URI,
		ANONYMOUS_PARTIAL_SOURCE,
		ANONYMOUS_DETAIL_LINE,
		ANONYMOUS_PARTIAL_CHARACTER,
	);
	return [
		expectEqual(
			"LSP anonymous shape completion shows name: string",
			findCompletionDetail(items, "name"),
			"string",
		),
		expectEqual(
			"LSP anonymous shape completion shows age: i8",
			findCompletionDetail(items, "age"),
			"i8",
		),
		expectEqual(
			"LSP anonymous shape partial prefix lists only name",
			listSortedLabels(partialCompletions),
			"name",
		),
		expectEqual(
			"LSP anonymous shape partial prefix keeps the name detail",
			findCompletionDetail(partialCompletions, "name"),
			"string",
		),
	];
};

const NULLABLE_ANONYMOUS_SOURCE = [
	"const maybePersona = (flag: boolean) => {",
	"    if (flag) {",
	'        return { name: "David", age: 31 }',
	"    }",
	"    return null",
	"}",
	"const inspect = (flag: boolean) => {",
	"    const persona = maybePersona(flag)",
	"    if (persona != null) {",
	"        const value = persona.",
	"    }",
	"    const other = persona.",
	"}",
].join("\n");
const NULLABLE_ANONYMOUS_INSIDE_LINE = 9;
const NULLABLE_ANONYMOUS_OUTSIDE_LINE = 11;
const NULLABLE_ANONYMOUS_INSIDE_CHARACTER = "        const value = persona."
	.length;
const NULLABLE_ANONYMOUS_OUTSIDE_CHARACTER = "    const other = persona."
	.length;

const checkNullableAnonymousShapeCompletions = () => {
	const insideItems = resolveCompletionsAt(
		DOCUMENT_URI,
		NULLABLE_ANONYMOUS_SOURCE,
		NULLABLE_ANONYMOUS_INSIDE_LINE,
		NULLABLE_ANONYMOUS_INSIDE_CHARACTER,
	);
	const outsideItems = resolveCompletionsAt(
		DOCUMENT_URI,
		NULLABLE_ANONYMOUS_SOURCE,
		NULLABLE_ANONYMOUS_OUTSIDE_LINE,
		NULLABLE_ANONYMOUS_OUTSIDE_CHARACTER,
	);
	return [
		expectEqual(
			"LSP completions narrow a nullable anonymous shape inside a null check",
			listSortedLabels(insideItems),
			EXPECTED_PERSONA_LABELS,
		),
		expectEqual(
			"LSP narrowed nullable anonymous shape keeps typed details",
			`${findCompletionDetail(insideItems, "name")}/${findCompletionDetail(insideItems, "age")}`,
			"string/i8",
		),
		expectEqual(
			"LSP completions outside a null check expose no nullable anonymous shape members",
			outsideItems.length,
			0,
		),
	];
};

const ARRAY_LITERAL_PUSH_SOURCE = "const value = [1, 2].";
const ARRAY_LITERAL_PUSH_CHARACTER = ARRAY_LITERAL_PUSH_SOURCE.length;

const checkArrayLiteralPushDetail = () => {
	const items = resolveCompletionsAt(
		DOCUMENT_URI,
		ARRAY_LITERAL_PUSH_SOURCE,
		0,
		ARRAY_LITERAL_PUSH_CHARACTER,
	);
	return [
		expectEqual(
			"LSP array literal completion reports the push method kind",
			findCompletionItem(items, "push")?.kind,
			3,
		),
		expectEqual(
			"LSP array literal completion infers the element type in push detail",
			findCompletionDetail(items, "push"),
			"(value: i16) => void",
		),
	];
};

const MULTILINE_RECEIVER_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	'const getPersona = (): Persona => { return { name: "David", age: 31 } }',
	"const persona = getPersona()",
	"const value = persona",
	"  .na",
].join("\n");
const MULTILINE_RECEIVER_LINE = 4;
const MULTILINE_RECEIVER_CHARACTER = "  .na".length;
const MULTILINE_DOT_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	'const getPersona = (): Persona => { return { name: "David", age: 31 } }',
	"const persona = getPersona()",
	"const value = persona",
	"  .",
].join("\n");
const MULTILINE_DOT_CHARACTER = "  .".length;

const checkMultilineReceiverCompletions = () => {
	const partialItems = resolveCompletionsAt(
		DOCUMENT_URI,
		MULTILINE_RECEIVER_SOURCE,
		MULTILINE_RECEIVER_LINE,
		MULTILINE_RECEIVER_CHARACTER,
	);
	const dotItems = resolveCompletionsAt(
		DOCUMENT_URI,
		MULTILINE_DOT_SOURCE,
		MULTILINE_RECEIVER_LINE,
		MULTILINE_DOT_CHARACTER,
	);
	return [
		expectEqual(
			"LSP completions resolve a receiver split across lines with a partial prefix",
			listSortedLabels(partialItems),
			"name",
		),
		expectEqual(
			"LSP multiline receiver partial completion keeps the field detail",
			findCompletionDetail(partialItems, "name"),
			"string",
		),
		expectEqual(
			"LSP completions resolve a multiline receiver followed by a trailing dot",
			listSortedLabels(dotItems),
			EXPECTED_PERSONA_LABELS,
		),
	];
};

const MULTILINE_TEMPLATE_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	'const getPersona = (): Persona => { return { name: "David", age: 31 } }',
	"const persona = getPersona()",
	"const value = `${",
	"  persona.na",
].join("\n");
const MULTILINE_TEMPLATE_LINE = 4;
const MULTILINE_TEMPLATE_PARTIAL_CHARACTER = "  persona.na".length;
const MULTILINE_TEMPLATE_DOT_SOURCE = [
	"type Persona = { name: string, age: i32 }",
	'const getPersona = (): Persona => { return { name: "David", age: 31 } }',
	"const persona = getPersona()",
	"const value = `${",
	"  persona.",
].join("\n");
const MULTILINE_TEMPLATE_DOT_CHARACTER = "  persona.".length;

const checkMultilineTemplateInterpolationCompletions = () => {
	const partialItems = resolveCompletionsAt(
		DOCUMENT_URI,
		MULTILINE_TEMPLATE_SOURCE,
		MULTILINE_TEMPLATE_LINE,
		MULTILINE_TEMPLATE_PARTIAL_CHARACTER,
	);
	const dotItems = resolveCompletionsAt(
		DOCUMENT_URI,
		MULTILINE_TEMPLATE_DOT_SOURCE,
		MULTILINE_TEMPLATE_LINE,
		MULTILINE_TEMPLATE_DOT_CHARACTER,
	);
	return [
		expectEqual(
			"LSP completions repair a multiline template interpolation with a partial member",
			listSortedLabels(partialItems),
			"name",
		),
		expectEqual(
			"LSP multiline template partial member keeps the field detail",
			findCompletionDetail(partialItems, "name"),
			"string",
		),
		expectEqual(
			"LSP completions repair a multiline template interpolation with a trailing dot",
			listSortedLabels(dotItems),
			EXPECTED_PERSONA_LABELS,
		),
	];
};

const TYPED_MEMBER_DETAIL_SOURCE = [
	"type Profile = {",
	"    read: (pin: i8, count: u8) => string",
	"    label?: string",
	"}",
	'const profile: Profile = { read: (pin: i8, count: u8) => { return "x" }, label: "y" }',
	"profile.",
].join("\n");
const TYPED_MEMBER_DETAIL_LINE = 5;
const TYPED_MEMBER_DETAIL_CHARACTER = "profile.".length;

const checkUnifiedMemberCompletionDetails = () => {
	const items = resolveCompletionsAt(
		DOCUMENT_URI,
		TYPED_MEMBER_DETAIL_SOURCE,
		TYPED_MEMBER_DETAIL_LINE,
		TYPED_MEMBER_DETAIL_CHARACTER,
	);
	return [
		expectEqual(
			"LSP method completion detail includes parameter types",
			findCompletionDetail(items, "read"),
			"(pin: i8, count: u8) => string",
		),
		expectEqual(
			"LSP optional field completion detail preserves | null",
			findCompletionDetail(items, "label"),
			"string | null",
		),
	];
};

const ASYNC_TASK_DETAIL_SOURCE = [
	"const getNumberAsync = async () => {",
	"    return 20",
	"}",
	"const task: AsyncTask<i8> = getNumberAsync()",
	"task.",
].join("\n");
const ASYNC_TASK_DETAIL_LINE = 4;
const ASYNC_TASK_DETAIL_CHARACTER = "task.".length;

const checkAsyncTaskCompletionSurface = () => {
	const items = resolveCompletionsAt(
		DOCUMENT_URI,
		ASYNC_TASK_DETAIL_SOURCE,
		ASYNC_TASK_DETAIL_LINE,
		ASYNC_TASK_DETAIL_CHARACTER,
	);
	return [
		expectEqual(
			"LSP AsyncTask completions expose completed and value",
			listSortedLabels(items),
			"completed,value",
		),
		expectEqual(
			"LSP AsyncTask completed field reports boolean detail",
			findCompletionDetail(items, "completed"),
			"boolean",
		),
		expectEqual(
			"LSP AsyncTask value field reports the unwrapped payload detail",
			findCompletionDetail(items, "value"),
			"i8",
		),
	];
};

export const runLspCompletionChecks = () => {
	return [
		...checkEepromBlockCompletions(),
		...checkUnresolvedDotCompletionsAreEmpty(),
		...checkConsoleConstantCompletions(),
		checkConsoleConstantHasNoDuplicateImport(),
		checkConsoleMemberCompletionList(),
		...checkConsoleMemberCompletions(""),
		...checkConsoleMemberCompletions("lo"),
		...checkAnonymousShapeMemberCompletions(),
		...checkTemplateMemberCompletions(),
		...checkTemplateInterpolationPrefixCompletions(),
		...checkTemplateClosedAccessCompletions(),
		...checkImplicitReceiverCompletionsAreEmpty(),
		checkModuleDeclarationCompletionsInsideClosure(),
		...checkScopedCompletions(),
		...checkParameterScopeCompletions(),
		...checkNestedAnonymousFunctionCompletions(),
		...checkTwoAnonymousFunctionScopes(),
		...checkAnonymousShapeDetails(),
		...checkNullableAnonymousShapeCompletions(),
		...checkArrayLiteralPushDetail(),
		...checkMultilineReceiverCompletions(),
		...checkMultilineTemplateInterpolationCompletions(),
		...checkUnifiedMemberCompletionDetails(),
		...checkAsyncTaskCompletionSurface(),
	];
};
