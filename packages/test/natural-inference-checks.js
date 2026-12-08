// Natural inference for T-066:
// - `let/const x = null` without an annotation requires an explicit `T | null`
//   type (there is no `T` to infer from a bare `null`).
// - An anonymous object shape is NOT converted to a nominal type: assigning a
//   shape (or the variable holding it) to a declared type reports
//   `objectLiteralRequiresAnnotation`. The literal must be annotated at its
//   declaration/field/argument so codegen emits the target struct directly,
//   widening numeric fields losslessly (`i8 -> i16`) with no handle rebuild.
// - A `void` call is a statement, never an argument or a comparison operand.
import {
	check,
	ERROR_CODE,
	formatDiagnosticMessage,
	parse,
	shared,
	tokenize,
} from "embedito95-core";
import { computeDiagnostics } from "../lsp/src/diagnostics.js";
import { expectEqual } from "./reporting.js";

const WORD_SIZE = 16;
const NULL_ANNOTATION = ERROR_CODE.nullInitializerTypeAnnotation;
const VOID_ARGUMENT = ERROR_CODE.voidArgument;
const VOID_COMPARISON = ERROR_CODE.voidComparison;
const ANNOTATION_REQUIRED = ERROR_CODE.objectLiteralRequiresAnnotation;
const LSP_SEVERITY_ERROR = 1;

const SINK_PACKAGE = "@demo/sink";

const SINK_LIBRARIES = {
	knownLibraries: new Set([SINK_PACKAGE]),
	libraryExports: { [SINK_PACKAGE]: new Set(["sink"]) },
	libraryFunctions: {
		[SINK_PACKAGE]: {
			sink: {
				params: [{ name: "value", type: "i16" }],
				returnType: "void",
			},
		},
	},
};

const parseSource = (source) => {
	const { tokens } = tokenize(source);
	return parse(tokens, source);
};

const buildProgram = (bodyLines) => {
	return [
		...bodyLines,
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"}",
		"main()",
	].join("\n");
};

const analyze = (source, libraries = {}) => {
	const { ast } = parseSource(source);
	const { errors } = check(ast, {
		isLibrary: false,
		comments: [],
		source,
		wordSize: WORD_SIZE,
		...libraries,
	});
	return { ast, errors };
};

const generateProgram = (source, ast) => {
	return shared.generateCode({
		ast,
		sourceLines: source.split("\n"),
		platform: { specs: { wordSize: WORD_SIZE }, float64: "native" },
		libraryFunctions: {},
		libraryNamespaces: {},
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
	}).main;
};

const countByCode = (errors, code) => {
	return errors.filter((error) => {
		return error.code === code;
	}).length;
};

const findDiagnostic = (diagnostics, code) => {
	return diagnostics.find((diagnostic) => {
		return diagnostic.code === code;
	});
};

const countAssignmentMismatches = (declarations, bodyLine) => {
	return countByCode(
		analyze(buildTypeProgram(declarations, [bodyLine])).errors,
		ERROR_CODE.assignmentTypeMismatch,
	);
};

const checkLetNullRequiresAnnotation = () => {
	const source = buildProgram(["let missing = null"]);
	const { errors } = analyze(source);
	const diagnostic = errors.find((error) => {
		return error.code === NULL_ANNOTATION;
	});
	return [
		expectEqual(
			"`let x = null` reports exactly one missing type annotation",
			countByCode(errors, NULL_ANNOTATION),
			1,
		),
		expectEqual(
			"the null annotation diagnostic anchors on the variable name",
			diagnostic?.location?.start?.line,
			1,
		),
		expectEqual(
			"the null annotation diagnostic names the declaration kind",
			formatDiagnosticMessage(
				diagnostic ?? { code: NULL_ANNOTATION, params: {} },
			),
			"'missing' requires a type annotation: `null` does not provide a type. Write `let missing: T | null = null`.",
		),
	];
};

const checkConstNullRequiresAnnotation = () => {
	const source = buildProgram(["const missing = null"]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"`const x = null` reports the missing type annotation",
			countByCode(errors, NULL_ANNOTATION),
			1,
		),
	];
};

const checkAnnotatedNullIsAccepted = () => {
	const source = buildProgram([
		"let count: i16 | null = null",
		"const bytes: u8[] | null = null",
		"const name: string | null = null",
	]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"an annotated nullable declaration accepts `null`",
			countByCode(errors, NULL_ANNOTATION),
			0,
		),
	];
};

const checkNullOutsideDeclarationsIsAccepted = () => {
	const source = buildProgram([
		"type Box = { value: i16 | null }",
		"const build = (value: i16 | null): i16 | null => {",
		"    return value",
		"}",
		"const empty = () => {",
		"    return null",
		"}",
	]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"parameters, fields and `return null` are not flagged",
			countByCode(errors, NULL_ANNOTATION),
			0,
		),
	];
};

const checkNullAnnotationInEditor = async () => {
	const source = buildProgram(["let missing = null"]);
	const diagnostics = await computeDiagnostics(source, null, {}, false, true);
	const diagnostic = findDiagnostic(diagnostics, NULL_ANNOTATION);
	const start = diagnostic?.range?.start;
	return [
		expectEqual(
			"LSP shows the null annotation diagnostic in the editor",
			Boolean(diagnostic),
			true,
		),
		expectEqual(
			"LSP reports it as an error on the variable name",
			`${diagnostic?.severity}:${(start?.line ?? 0) + 1}:${(start?.character ?? 0) + 1}`,
			`${LSP_SEVERITY_ERROR}:1:5`,
		),
		expectEqual(
			"LSP uses the checker message",
			diagnostic?.message,
			formatDiagnosticMessage({
				code: NULL_ANNOTATION,
				params: { name: "missing", kind: "let" },
			}),
		),
	];
};

const READING_DECLARATIONS = [
	"type Packet = { sample: Reading }",
	"type Reading = { value: i16 | null, label: string }",
];

const buildReadingProgram = (bodyLines) => {
	return [
		...READING_DECLARATIONS,
		'const reading = { value: 5, label: "ok" }',
		...bodyLines,
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
};

const buildTypeProgram = (declarations, bodyLines) => {
	return [
		...declarations,
		...bodyLines,
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
};

// A member read (`makeHolder().reading`) or a call result (`makeShape()`) whose
// type is only known through the call-aware resolver must be rejected just like
// a plain identifier holding a shape: rebuilding the anonymous struct into the
// nominal one would emit invalid C++ (`makeHolder()->reading`).
const ARRAY_SHAPE_DECLARATIONS = [
	...READING_DECLARATIONS,
	'const makeHolder = () => { return { reading: { value: 1, label: "x" } } }',
	'const makeShape = () => { return { value: 1, label: "x" } }',
	'const shape = { value: 1, label: "x" }',
];

const buildArrayShapeProgram = (bodyLine) => {
	return buildTypeProgram(ARRAY_SHAPE_DECLARATIONS, [bodyLine]);
};

// An array typed with a nominal element type must reject shape elements that
// are not object literals: the identifier, member read or call result holds an
// anonymous struct that is never rebuilt, so emitting `Array<Object<Reading>>`
// from it would not compile. Nested arrays recurse into the element type.
const checkArrayShapeElementRequiresAnnotation = () => {
	const identifier = analyze(
		buildArrayShapeProgram("const list: Reading[] = [shape]"),
	);
	const member = analyze(
		buildArrayShapeProgram("const list: Reading[] = [makeHolder().reading]"),
	);
	const call = analyze(
		buildArrayShapeProgram("const list: Reading[] = [makeShape()]"),
	);
	const nested = analyze(
		buildArrayShapeProgram("const list: Reading[][] = [[shape]]"),
	);
	const identifierDiagnostic = findDiagnostic(
		identifier.errors,
		ANNOTATION_REQUIRED,
	);
	return [
		expectEqual(
			"an identifier shape element in a nominal array is rejected",
			countByCode(identifier.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"the identifier element diagnostic anchors on the element",
			identifierDiagnostic?.location?.start?.line,
			6,
		),
		expectEqual(
			"the identifier element diagnostic names the nominal element type",
			formatDiagnosticMessage(
				identifierDiagnostic ?? { code: ANNOTATION_REQUIRED, params: {} },
			),
			formatDiagnosticMessage({
				code: ANNOTATION_REQUIRED,
				params: { type: "Reading" },
			}),
		),
		expectEqual(
			"a member shape element in a nominal array is rejected",
			countByCode(member.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"a call shape element in a nominal array is rejected",
			countByCode(call.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"a shape element in a nested nominal array is rejected",
			countByCode(nested.errors, ANNOTATION_REQUIRED),
			1,
		),
	];
};

const checkAnnotatedArrayElementEmitsTargetStruct = () => {
	const source = buildTypeProgram(READING_DECLARATIONS, [
		'const reading: Reading = { value: 1, label: "ok" }',
		"const list: Reading[] = [reading]",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"an annotated nominal array element is accepted",
			countByCode(errors, ANNOTATION_REQUIRED),
			0,
		),
		expectEqual(
			"the nominal array keeps its declared element type",
			main.includes(
				"core_array::Array<core_object::Object<Reading>> list = { reading }",
			),
			true,
		),
		expectEqual(
			"the accepted array never emits the anonymous shape",
			main.includes("_AnonymousObject"),
			false,
		),
	];
};

const checkMemberAssignmentShapeRequiresAnnotation = () => {
	const source = buildTypeProgram(READING_DECLARATIONS, [
		'const shape = { value: 1, label: "x" }',
		"const mutate = (packet: Packet) => { packet.sample = shape }",
	]);
	const { errors } = analyze(source);
	const diagnostic = findDiagnostic(errors, ANNOTATION_REQUIRED);
	return [
		expectEqual(
			"a shape assigned to a nominal member is rejected",
			countByCode(errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"the member assignment diagnostic anchors on the assigned value",
			diagnostic?.location?.start?.line,
			4,
		),
		expectEqual(
			"the member assignment diagnostic names the nominal type",
			formatDiagnosticMessage(
				diagnostic ?? { code: ANNOTATION_REQUIRED, params: {} },
			),
			formatDiagnosticMessage({
				code: ANNOTATION_REQUIRED,
				params: { type: "Reading" },
			}),
		),
	];
};

const checkIndexAssignmentShapeRequiresAnnotation = () => {
	const source = buildTypeProgram(READING_DECLARATIONS, [
		'const shape = { value: 1, label: "x" }',
		"const mutate = (list: Reading[]) => { list[0] = shape }",
	]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"a shape assigned to a nominal array index is rejected",
			countByCode(errors, ANNOTATION_REQUIRED),
			1,
		),
	];
};

const checkMemberAndIndexAssignmentsAreAccepted = () => {
	const source = buildTypeProgram(READING_DECLARATIONS, [
		'const reading: Reading = { value: 1, label: "ok" }',
		"const mutate = (packet: Packet, list: Reading[]) => {",
		"    packet.sample = reading",
		"    list[0] = reading",
		"}",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"assigning a nominal value to a member/index is accepted",
			countByCode(errors, ANNOTATION_REQUIRED),
			0,
		),
		expectEqual(
			"a nominal member assignment is emitted as a direct copy",
			main.includes("packet->sample = reading;"),
			true,
		),
		expectEqual(
			"a nominal index assignment is emitted as a direct copy",
			main.includes("list[0] = reading;"),
			true,
		),
	];
};

const checkMemberAssignmentTypeMismatch = () => {
	const declarations = [
		"type Counter = { count: i16 }",
		"const counter: Counter = { count: 0 }",
	];
	const mismatch = analyze(
		buildTypeProgram(declarations, [
			'const mutate = () => { counter.count = "no" }',
		]),
	);
	const accepted = analyze(
		buildTypeProgram(declarations, [
			"const mutate = () => { counter.count = 3 }",
		]),
	);
	return [
		expectEqual(
			"an incompatible value assigned to a typed member is rejected",
			countByCode(mismatch.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
		expectEqual(
			"a compatible value assigned to a typed member is accepted",
			countByCode(accepted.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
	];
};

const checkArrayAndMemberShapeDiagnosticsInEditor = async () => {
	const arraySource = buildArrayShapeProgram("const list: Reading[] = [shape]");
	const memberSource = buildTypeProgram(READING_DECLARATIONS, [
		'const shape = { value: 1, label: "x" }',
		"const mutate = (packet: Packet) => { packet.sample = shape }",
	]);
	const arrayDiagnostic = findDiagnostic(
		await computeDiagnostics(arraySource, null, {}, false, true),
		ANNOTATION_REQUIRED,
	);
	const memberDiagnostic = findDiagnostic(
		await computeDiagnostics(memberSource, null, {}, false, true),
		ANNOTATION_REQUIRED,
	);
	return [
		expectEqual(
			"LSP shows the array element annotation error",
			arrayDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the array element error on the element",
			arrayDiagnostic?.range?.start?.line,
			5,
		),
		expectEqual(
			"LSP shows the member assignment annotation error",
			memberDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the member assignment error on the value",
			memberDiagnostic?.range?.start?.line,
			3,
		),
	];
};

const checkShapeThroughCallOrMemberRequiresAnnotation = () => {
	const declarations = [
		...READING_DECLARATIONS,
		'const makeHolder = () => { return { reading: { value: 1, label: "x" } } }',
		'const makeShape = () => { return { value: 1, label: "x" } }',
	];
	const memberField = analyze(
		buildTypeProgram(declarations, [
			"const packet: Packet = { sample: makeHolder().reading }",
		]),
	);
	const memberDeclaration = analyze(
		buildTypeProgram(declarations, [
			"const direct: Reading = makeHolder().reading",
		]),
	);
	const callDeclaration = analyze(
		buildTypeProgram(declarations, ["const direct: Reading = makeShape()"]),
	);
	const identifierDeclaration = analyze(
		buildTypeProgram(declarations, [
			'const sampleShape = { value: 1, label: "x" }',
			"const direct: Reading = sampleShape",
		]),
	);
	const fieldDiagnostic = findDiagnostic(
		memberField.errors,
		ANNOTATION_REQUIRED,
	);
	const declarationDiagnostic = findDiagnostic(
		memberDeclaration.errors,
		ANNOTATION_REQUIRED,
	);
	return [
		expectEqual(
			"a shape read through a call is rejected in a nominal field",
			countByCode(memberField.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"the member field diagnostic anchors on the assigned value",
			fieldDiagnostic?.location?.start?.line,
			5,
		),
		expectEqual(
			"a shape read through a call is rejected in a nominal declaration",
			countByCode(memberDeclaration.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"the member declaration diagnostic anchors on the declaration",
			declarationDiagnostic?.location?.start?.line,
			5,
		),
		expectEqual(
			"a call returning a shape is rejected in a nominal declaration",
			countByCode(callDeclaration.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"a plain identifier shape still reports exactly one diagnostic",
			countByCode(identifierDeclaration.errors, ANNOTATION_REQUIRED),
			1,
		),
	];
};

// A nullable nominal parameter (`Reading | null`) stores the non-nullable
// `Reading`, so a shape argument must be rejected there too; otherwise the call
// is emitted as `take(s)` with `nullable<Object<Reading>>` against a
// `_AnonymousObject`, which does not compile.
const checkNullableShapeArgumentRequiresAnnotation = () => {
	const source = buildTypeProgram(READING_DECLARATIONS, [
		"const take = (value: Reading | null) => {}",
		'const sample = { value: 1, label: "x" }',
		"const run = () => { take(sample) }",
	]);
	const { errors } = analyze(source);
	const diagnostic = findDiagnostic(errors, ANNOTATION_REQUIRED);
	return [
		expectEqual(
			"a shape passed to a nullable nominal parameter is rejected",
			countByCode(errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"the nullable parameter diagnostic anchors on the argument",
			diagnostic?.location?.start?.line,
			5,
		),
		expectEqual(
			"the nullable parameter diagnostic names the nominal type",
			formatDiagnosticMessage(
				diagnostic ?? { code: ANNOTATION_REQUIRED, params: {} },
			),
			formatDiagnosticMessage({
				code: ANNOTATION_REQUIRED,
				params: { type: "Reading" },
			}),
		),
	];
};

const checkShapeFieldRequiresAnnotation = () => {
	const source = buildReadingProgram([
		"const packet: Packet = { sample: reading }",
	]);
	const { errors } = analyze(source);
	const diagnostic = findDiagnostic(errors, ANNOTATION_REQUIRED);
	return [
		expectEqual(
			"a shape value assigned to a nominal field is rejected",
			countByCode(errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"the shape field diagnostic anchors on the assigned value",
			diagnostic?.location?.start?.line,
			4,
		),
		expectEqual(
			"the shape field diagnostic suggests annotating the literal",
			formatDiagnosticMessage(
				diagnostic ?? { code: ANNOTATION_REQUIRED, params: {} },
			),
			formatDiagnosticMessage({
				code: ANNOTATION_REQUIRED,
				params: { type: "Reading" },
			}),
		),
	];
};

const checkShapeAssignmentAndArgumentRequireAnnotation = () => {
	const assignment = analyze(
		buildReadingProgram(["const direct: Reading = reading"]),
	);
	const argument = analyze(
		buildReadingProgram([
			"const take = (value: Reading): i16 | null => { return value.value }",
			"const use = () => { take(reading) }",
		]),
	);
	return [
		expectEqual(
			"a shape value assigned to a nominal variable is rejected",
			countByCode(assignment.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"a shape value passed to a nominal parameter is rejected",
			countByCode(argument.errors, ANNOTATION_REQUIRED),
			1,
		),
	];
};

const ACTION_DECLARATIONS = ["type Action = { run: () => void }"];

const buildActionProgram = (actionDeclaration, useLine) => {
	return [
		...ACTION_DECLARATIONS,
		actionDeclaration,
		useLine,
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
};

const checkMethodShapeRequiresAnnotation = () => {
	const shape = analyze(
		buildActionProgram(
			"const action = { run: () => {} }",
			"const use: Action = action",
		),
	);
	const annotated = analyze(
		buildActionProgram(
			"const action: Action = { run: () => {} }",
			"const use: Action = action",
		),
	);
	return [
		expectEqual(
			"a shape with a method assigned to a nominal type is rejected",
			countByCode(shape.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"the same shape annotated at its declaration is accepted",
			countByCode(annotated.errors, ANNOTATION_REQUIRED),
			0,
		),
	];
};

const checkAnnotatedLiteralEmitsTargetStruct = () => {
	const source = [
		...READING_DECLARATIONS,
		'const reading: Reading = { value: 5, label: "ok" }',
		'const packet: Packet = { sample: { value: 5, label: "ok" } }',
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	const annotatedReadingLine =
		main.split("\n").find((line) => line.includes("Object<Reading> reading")) ??
		"";
	return [
		expectEqual(
			"the annotated literal is accepted",
			countByCode(errors, ANNOTATION_REQUIRED),
			0,
		),
		expectEqual(
			"the annotated declaration emits the target struct directly",
			main.includes(
				'core_object::Object<Reading> reading = core_object::Object<Reading>(Reading{ nullable<i16>{ false, 5 }, "ok" })',
			),
			true,
		),
		expectEqual(
			"the annotated field literal emits the nested target struct directly",
			main.includes(
				'core_object::Object<Packet> packet = core_object::Object<Packet>(Packet{ core_object::Object<Reading>(Reading{ nullable<i16>{ false, 5 }, "ok" }) })',
			),
			true,
		),
		expectEqual(
			"the annotated literal widens `i8` to `i16`",
			annotatedReadingLine.includes("nullable<i16>{ false, 5 }") &&
				!annotatedReadingLine.includes("i8"),
			true,
		),
		expectEqual(
			"the annotated literal does not rebuild the handle or allocate",
			!main.includes("Ref::emplace") && !main.includes("malloc"),
			true,
		),
		expectEqual(
			"the annotated literal never emits `i8` storage",
			!main.includes("i8 value"),
			true,
		),
	];
};

const checkShapeDiagnosticsInEditor = async () => {
	const source = buildReadingProgram([
		"const packet: Packet = { sample: reading }",
	]);
	const diagnostics = await computeDiagnostics(source, null, {}, false, true);
	const diagnostic = findDiagnostic(diagnostics, ANNOTATION_REQUIRED);
	return [
		expectEqual(
			"LSP shows the missing annotation in the editor",
			Boolean(diagnostic),
			true,
		),
		expectEqual(
			"LSP reports the missing annotation as an error",
			diagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP uses the checker message",
			diagnostic?.message,
			formatDiagnosticMessage({
				code: ANNOTATION_REQUIRED,
				params: { type: "Reading" },
			}),
		),
	];
};

// MT25 — one generic assignability rule covers every destination. These cases
// exercise the five blockers: method values, null array elements, non-literal
// primitive elements, nested shape arrays and member/index assignments.
const checkMethodValueRequiresFunction = () => {
	const nullMethod = analyze(
		buildActionProgram(
			"const action: Action = { run: null }",
			"const use = () => { action.run() }",
		),
	);
	const literalMethod = analyze(
		buildActionProgram(
			"const action: Action = { run: 5 }",
			"const use = () => { action.run() }",
		),
	);
	const functionMethod = analyze(
		buildActionProgram(
			"const action: Action = { run: () => {} }",
			"const use = () => { action.run() }",
		),
	);
	return [
		expectEqual(
			"`null` is rejected as a method value",
			countByCode(nullMethod.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"a non-function literal is rejected as a method value",
			countByCode(literalMethod.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"a function expression is accepted as a method value",
			countByCode(functionMethod.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
	];
};

// Regressions from MT25: `char` and `string` are distinct storage types. A
// `string` value in a `char` field (or `char[]` element) must be rejected, and
// each type still accepts itself.
const CHAR_STRING_DECLARATIONS = ["type Box = { c: char }"];

const checkCharAndStringAreNotInterchangeable = () => {
	const stringVariableField = analyze(
		buildTypeProgram(CHAR_STRING_DECLARATIONS, [
			'const text = "x"',
			"const box: Box = { c: text }",
		]),
	);
	const stringLiteralField = analyze(
		buildTypeProgram(CHAR_STRING_DECLARATIONS, ['const box: Box = { c: "x" }']),
	);
	const stringInCharArray = analyze(
		buildTypeProgram([], ['const text = "x"', "const list: char[] = [text]"]),
	);
	const charField = analyze(
		buildTypeProgram(CHAR_STRING_DECLARATIONS, [
			"const letter: char = 'a'",
			"const box: Box = { c: letter }",
		]),
	);
	const charArray = analyze(
		buildTypeProgram(
			[],
			["const letter: char = 'a'", "const list: char[] = [letter]"],
		),
	);
	const stringField = analyze(
		buildTypeProgram(
			["type Label = { text: string }"],
			['const text = "x"', "const label: Label = { text: text }"],
		),
	);
	return [
		expectEqual(
			"a `string` variable in a `char` field is rejected",
			countByCode(
				stringVariableField.errors,
				ERROR_CODE.objectFieldTypeMismatch,
			),
			1,
		),
		expectEqual(
			"a `string` literal in a `char` field is rejected",
			countByCode(
				stringLiteralField.errors,
				ERROR_CODE.objectFieldTypeMismatch,
			),
			1,
		),
		expectEqual(
			"a `string` variable in a `char[]` element is rejected",
			countByCode(stringInCharArray.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
		expectEqual(
			"a `char` value in a `char` field is accepted",
			countByCode(charField.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"a `char` value in a `char[]` element is accepted",
			countByCode(charArray.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
		expectEqual(
			"a `string` value in a `string` field is accepted",
			countByCode(stringField.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
	];
};

// Regression from MT25: a variable holding a known non-function value cannot
// fill a method slot. It would emit `Action{ n }` for a function-pointer field.
// Callbacks, function variables and aliases stay accepted.
const checkMethodAnnotatedWithNonFunctionVariable = () => {
	const numeric = analyze(
		buildActionProgram("const n = 5", "const action: Action = { run: n }"),
	);
	const boolean = analyze(
		buildActionProgram(
			"const flag = true",
			"const action: Action = { run: flag }",
		),
	);
	const text = analyze(
		buildActionProgram(
			'const text = "x"',
			"const action: Action = { run: text }",
		),
	);
	const functionVariable = analyze(
		buildActionProgram(
			"const run = () => {}",
			"const action: Action = { run: run }",
		),
	);
	const functionAlias = analyze(
		buildActionProgram(
			"const run = () => {}",
			"const alias = run",
			"const action: Action = { run: alias }",
		),
	);
	return [
		expectEqual(
			"a numeric variable is rejected as a method value",
			countByCode(numeric.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"a boolean variable is rejected as a method value",
			countByCode(boolean.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"a string variable is rejected as a method value",
			countByCode(text.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"a function variable is accepted as a method value",
			countByCode(functionVariable.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"a function alias is accepted as a method value",
			countByCode(functionAlias.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
	];
};

const HANDLER_DECLARATIONS = ["type Handler = { run: (value: i16) => i16 }"];

const buildHandlerProgram = (bodyLines) => {
	return [
		...HANDLER_DECLARATIONS,
		...bodyLines,
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
};

// F-532: a method slot lowers to a C function pointer, so an inline method (and
// the method of a factory-returned literal) must match the declared signature
// exactly. The checker compares the inline parameters and its declared return
// type; an unannotated return stays inferred by the return pass. A mismatching
// slot is reported before codegen, so the invalid C++ (`i16 (*run)(i16)` fed by
// an `i16 run(u8)`) is never produced as an accepted program.
const checkMethodSlotSignatureMismatch = () => {
	const literalWrongSource = buildHandlerProgram([
		"const handler: Handler = { run: (value: u8) => { return value } }",
	]);
	const literalWrong = analyze(literalWrongSource);
	const literalRightSource = buildHandlerProgram([
		"const handler: Handler = { run: (value: i16) => { return value } }",
	]);
	const literalRight = analyze(literalRightSource);
	const literalReturnWrong = analyze(
		buildHandlerProgram([
			"const handler: Handler = { run: (value: i16): u8 => { return value } }",
		]),
	);
	const factoryWrong = analyze(
		buildHandlerProgram([
			"const makeHandler = (): Handler => {",
			"    return { run: (value: u8) => { return value } }",
			"}",
			"const handler: Handler = makeHandler()",
		]),
	);
	const factoryRight = analyze(
		buildHandlerProgram([
			"const makeHandler = (): Handler => {",
			"    return { run: (value: i16) => { return value } }",
			"}",
			"const handler: Handler = makeHandler()",
		]),
	);
	const callbackTernary = analyze(
		buildHandlerProgram([
			"const runA = (value: i16): i16 => { return value }",
			"const runB = (value: i16): i16 => { return value }",
			"const flag: boolean = true",
			"const picked = flag ? runA : runB",
			"const handler: Handler = { run: picked }",
		]),
	);
	const generatedRight = generateProgram(literalRightSource, literalRight.ast);
	return [
		expectEqual(
			"an inline method with a wrong parameter type is rejected",
			countByCode(literalWrong.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"the inline method mismatch anchors on the function value",
			findDiagnostic(literalWrong.errors, ERROR_CODE.objectFieldTypeMismatch)
				?.location?.start?.line,
			2,
		),
		expectEqual(
			"an inline method with the declared signature is accepted",
			countByCode(literalRight.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"the accepted inline method emits the declared parameter type",
			generatedRight.includes("[](i16 value)"),
			true,
		),
		expectEqual(
			"an inline method with a wrong declared return type is rejected",
			countByCode(
				literalReturnWrong.errors,
				ERROR_CODE.objectFieldTypeMismatch,
			),
			1,
		),
		expectEqual(
			"a factory-returned method with a wrong parameter type is rejected",
			countByCode(factoryWrong.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"the factory method mismatch anchors on the returned method value",
			findDiagnostic(factoryWrong.errors, ERROR_CODE.objectFieldTypeMismatch)
				?.location?.start?.line,
			3,
		),
		expectEqual(
			"a factory-returned method with the declared signature is accepted",
			countByCode(factoryRight.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"a ternary of compatible function references stays accepted",
			countByCode(callbackTernary.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
	];
};

const checkMethodSlotSignatureDiagnosticsInEditor = async () => {
	const wrongSource = buildHandlerProgram([
		"const handler: Handler = { run: (value: u8) => { return value } }",
	]);
	const rightSource = buildHandlerProgram([
		"const handler: Handler = { run: (value: i16) => { return value } }",
	]);
	const wrong = findDiagnostic(
		await computeDiagnostics(wrongSource, null, {}, false, true),
		ERROR_CODE.objectFieldTypeMismatch,
	);
	const right = findDiagnostic(
		await computeDiagnostics(rightSource, null, {}, false, true),
		ERROR_CODE.objectFieldTypeMismatch,
	);
	return [
		expectEqual(
			"LSP shows the inline method signature mismatch",
			wrong?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the inline method signature mismatch on the function value",
			wrong?.range?.start?.line,
			1,
		),
		expectEqual(
			"LSP hides the diagnostic for a matching inline method",
			right,
			undefined,
		),
	];
};

// MT38: a method slot filled by a NAMED function reference (a local arrow, a
// `const` alias or an imported function) must resolve the referenced signature
// and match it against the slot exactly. The variable resolver drops function
// types, so before this the reference stayed unresolved and the literal was
// accepted, emitting a C++ function pointer of the wrong signature
// (`i16 (*run)(i16)` fed by an `i16 run(u8)`) that `clang++` rejects. The
// mismatch is reported by the checker, so `cli build` aborts before writing the
// invalid artifact; the accepted reference still emits the literal.
const HANDLER_LIBRARY_PACKAGE = "@demo/handlers";

const HANDLER_LIBRARIES = {
	knownLibraries: new Set([HANDLER_LIBRARY_PACKAGE]),
	libraryExports: {
		[HANDLER_LIBRARY_PACKAGE]: new Set(["runWide", "runExact"]),
	},
	libraryFunctions: {
		[HANDLER_LIBRARY_PACKAGE]: {
			runWide: {
				params: [{ name: "value", type: "u8" }],
				returnType: "i16",
			},
			runExact: {
				params: [{ name: "value", type: "i16" }],
				returnType: "i16",
			},
		},
	},
};

const buildImportedHandlerProgram = (bodyLines) => {
	return [
		`import { runWide, runExact } from '${HANDLER_LIBRARY_PACKAGE}'`,
		...HANDLER_DECLARATIONS,
		...bodyLines,
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
};

const checkMethodSlotReferenceSignatureMismatch = () => {
	const localWrong = analyze(
		buildHandlerProgram([
			"const runLocal = (value: u8) => { return value }",
			"const handler: Handler = { run: runLocal }",
		]),
	);
	const localRightSource = buildHandlerProgram([
		"const runLocal = (value: i16) => { return value }",
		"const handler: Handler = { run: runLocal }",
	]);
	const localRight = analyze(localRightSource);
	const aliasWrong = analyze(
		buildHandlerProgram([
			"const runLocal = (value: u8) => { return value }",
			"const alias = runLocal",
			"const handler: Handler = { run: alias }",
		]),
	);
	const aliasRight = analyze(
		buildHandlerProgram([
			"const runLocal = (value: i16) => { return value }",
			"const alias = runLocal",
			"const handler: Handler = { run: alias }",
		]),
	);
	const importedWrong = analyze(
		buildImportedHandlerProgram(["const handler: Handler = { run: runWide }"]),
		HANDLER_LIBRARIES,
	);
	const importedRight = analyze(
		buildImportedHandlerProgram(["const handler: Handler = { run: runExact }"]),
		HANDLER_LIBRARIES,
	);
	const factoryWrong = analyze(
		buildHandlerProgram([
			"const runLocal = (value: u8) => { return value }",
			"const makeHandler = (): Handler => {",
			"    return { run: runLocal }",
			"}",
			"const handler: Handler = makeHandler()",
		]),
	);
	const acceptedCode = generateProgram(localRightSource, localRight.ast);
	return [
		expectEqual(
			"a named reference with a wrong parameter type is rejected",
			countByCode(localWrong.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"the named reference mismatch anchors on the referenced identifier",
			findDiagnostic(localWrong.errors, ERROR_CODE.objectFieldTypeMismatch)
				?.location?.start?.line,
			3,
		),
		expectEqual(
			"a named reference with the declared signature is accepted",
			countByCode(localRight.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"an incompatible alias reference is rejected",
			countByCode(aliasWrong.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"the alias mismatch anchors on the referenced identifier",
			findDiagnostic(aliasWrong.errors, ERROR_CODE.objectFieldTypeMismatch)
				?.location?.start?.line,
			4,
		),
		expectEqual(
			"a compatible alias reference is accepted",
			countByCode(aliasRight.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"an incompatible imported function reference is rejected",
			countByCode(importedWrong.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"a compatible imported function reference is accepted",
			countByCode(importedRight.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"a factory-returned named reference with a wrong signature is rejected",
			countByCode(factoryWrong.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"the accepted named reference emits the literal with the function",
			acceptedCode.includes("Handler{ runLocal }"),
			true,
		),
	];
};

const checkMethodSlotReferenceSignatureDiagnosticsInEditor = async () => {
	const wrongSource = buildHandlerProgram([
		"const runLocal = (value: u8) => { return value }",
		"const handler: Handler = { run: runLocal }",
	]);
	const rightSource = buildHandlerProgram([
		"const runLocal = (value: i16) => { return value }",
		"const handler: Handler = { run: runLocal }",
	]);
	const wrong = findDiagnostic(
		await computeDiagnostics(wrongSource, null, {}, false, true),
		ERROR_CODE.objectFieldTypeMismatch,
	);
	const right = findDiagnostic(
		await computeDiagnostics(rightSource, null, {}, false, true),
		ERROR_CODE.objectFieldTypeMismatch,
	);
	return [
		expectEqual(
			"LSP shows the named reference signature mismatch",
			wrong?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the named reference mismatch on the identifier",
			wrong?.range?.start?.line,
			2,
		),
		expectEqual(
			"LSP hides the diagnostic for a matching named reference",
			right,
			undefined,
		),
	];
};

// validation as any other literal, so a non-function method value reports ONE
// diagnostic. The closure pass used to add a second `assignmentTypeMismatch`
// for the same value; asserting the total of both codes keeps it from coming
// back.
const checkClosureMethodValueReportsSingleDiagnostic = () => {
	const source = buildTypeProgram(
		[
			"type ClosureScreen = { paint: () => void }",
			"const makeClosureScreen = (): ClosureScreen => {",
			"    const value: i16 = 1",
			"    return { paint: value }",
			"}",
			"const closureScreen: ClosureScreen = makeClosureScreen()",
		],
		[],
	);
	const { errors } = analyze(source);
	const methodMismatches = errors.filter((error) => {
		return (
			error.code === ERROR_CODE.objectFieldTypeMismatch ||
			error.code === ERROR_CODE.assignmentTypeMismatch
		);
	});
	return [
		expectEqual(
			"a non-function method value in a closure factory reports one diagnostic",
			methodMismatches.length,
			1,
		),
		expectEqual(
			"the single closure method diagnostic is objectFieldTypeMismatch",
			countByCode(errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"the closure method value no longer reports assignmentTypeMismatch",
			countByCode(errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
	];
};

const checkArrayElementAssignability = () => {
	const nullElement = analyze(
		buildTypeProgram(READING_DECLARATIONS, ["const list: Reading[] = [null]"]),
	);
	const nullablePrimitive = analyze(
		buildTypeProgram(
			[
				...READING_DECLARATIONS,
				'const reading: Reading = { value: 1, label: "x" }',
			],
			["const list: i16[] = [reading.value]"],
		),
	);
	const validPrimitive = analyze(
		buildTypeProgram(
			["type Sample = { value: i16 }", "const sample: Sample = { value: 1 }"],
			["const list: i16[] = [sample.value]"],
		),
	);
	const validArray = analyze(
		buildTypeProgram(READING_DECLARATIONS, [
			'const list: Reading[] = [{ value: 1, label: "x" }]',
		]),
	);
	return [
		expectEqual(
			"`null` is rejected in a non-nullable nominal array",
			countByCode(nullElement.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
		expectEqual(
			"a nullable primitive element is rejected in a non-nullable array",
			countByCode(nullablePrimitive.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
		expectEqual(
			"a non-nullable primitive member element is accepted",
			countByCode(validPrimitive.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
		expectEqual(
			"an annotated nominal array literal stays accepted",
			countByCode(validArray.errors, ERROR_CODE.objectFieldTypeMismatch) +
				countByCode(validArray.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
	];
};

const checkCharArrayLiteralElementTypes = () => {
	const stringElement = analyze(
		buildTypeProgram([], ['const chars: char[] = ["x"]']),
	);
	const numericElement = analyze(
		buildTypeProgram([], ["const chars: char[] = [65]"]),
	);
	const charLiteralSource = buildTypeProgram(
		[],
		["const chars: char[] = ['a']"],
	);
	const charLiteral = analyze(charLiteralSource);
	const charLiteralCode = generateProgram(charLiteralSource, charLiteral.ast);
	const charVariable = analyze(
		buildTypeProgram(
			[],
			["const letter: char = 'a'", "const chars: char[] = [letter]"],
		),
	);
	const plainNumericChar = analyze(
		buildTypeProgram([], ["const letter: char = 65"]),
	);
	return [
		expectEqual(
			"a string literal in a `char[]` element is rejected",
			countByCode(stringElement.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
		expectEqual(
			"a numeric literal in a `char[]` element is rejected",
			countByCode(numericElement.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
		expectEqual(
			"a `char` literal in a `char[]` element is accepted",
			countByCode(charLiteral.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
		expectEqual(
			"a `char` variable in a `char[]` element is accepted",
			countByCode(charVariable.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
		expectEqual(
			"a `char` literal keeps its character form in the generated array",
			charLiteralCode.includes("Array<char> chars = { 'a' };"),
			true,
		),
		expectEqual(
			"cross-check: a numeric literal to a plain `char` stays rejected",
			countByCode(plainNumericChar.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
	];
};

const checkArrayElementTypeInvariance = () => {
	const narrowed = analyze(
		buildTypeProgram(
			[],
			["const narrow: i8[] = [1]", "const wide: i16[] = narrow"],
		),
	);
	const sameType = analyze(
		buildTypeProgram(
			[],
			["const base: i16[] = [1]", "const copy: i16[] = base"],
		),
	);
	const literal = analyze(
		buildTypeProgram([], ["const values: i16[] = [1, 2]"]),
	);
	const alias = analyze(
		buildTypeProgram(
			["type Row = { value: i16 }", "const row: Row = { value: 1 }"],
			["const rows: Row[] = [row]", "const copy: Row[] = rows"],
		),
	);
	return [
		expectEqual(
			"an `i8[]` is rejected in an `i16[]` destination (arrays are invariant)",
			countByCode(narrowed.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
		expectEqual(
			"an `i16[]` into an `i16[]` is accepted",
			countByCode(sameType.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
		expectEqual(
			"an `i16[]` literal stays accepted",
			countByCode(literal.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
		expectEqual(
			"an object-typed array copy with the same element type is accepted",
			countByCode(alias.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
	];
};

const checkNestedShapeArrayRequiresAnnotation = () => {
	const declarations = [
		...READING_DECLARATIONS,
		'const shapes = [{ value: 1, label: "x" }]',
		'const reading: Reading = { value: 1, label: "x" }',
	];
	const shapeVariable = analyze(
		buildTypeProgram(declarations, ["const grid: Reading[][] = [shapes]"]),
	);
	const nestedLiteral = analyze(
		buildTypeProgram(declarations, [
			'const grid: Reading[][] = [[{ value: 1, label: "x" }]]',
		]),
	);
	const annotatedSource = buildTypeProgram(declarations, [
		"const grid: Reading[][] = [[reading]]",
	]);
	const annotated = analyze(annotatedSource);
	const cpp = generateProgram(annotatedSource, annotated.ast);
	return [
		expectEqual(
			"a shape array variable in a nested nominal array needs an annotation",
			countByCode(shapeVariable.errors, ANNOTATION_REQUIRED),
			1,
		),
		expectEqual(
			"a contextually typed nested literal stays accepted",
			countByCode(nestedLiteral.errors, ANNOTATION_REQUIRED),
			0,
		),
		expectEqual(
			"an annotated nested nominal array is accepted",
			countByCode(annotated.errors, ANNOTATION_REQUIRED),
			0,
		),
		expectEqual(
			"the accepted nested array never emits the anonymous shape",
			cpp.includes("_AnonymousObject"),
			false,
		),
	];
};

const checkNonLiteralAssignmentTargets = () => {
	const declarations = [
		"type Counter = { value: i16 }",
		"const counter: Counter = { value: 0 }",
		"const list: i16[] = [1, 2]",
		"const shape = { value: 1 }",
		"const flag = true",
		"const numbers: i16[] = [3]",
		"const reference = () => { return 1 }",
	];
	return [
		expectEqual(
			"a shape assigned to a numeric member is rejected",
			countAssignmentMismatches(
				declarations,
				"const mutate = () => { counter.value = shape }",
			),
			1,
		),
		expectEqual(
			"a boolean assigned to a numeric member is rejected",
			countAssignmentMismatches(
				declarations,
				"const mutate = () => { counter.value = flag }",
			),
			1,
		),
		expectEqual(
			"an array assigned to a numeric member is rejected",
			countAssignmentMismatches(
				declarations,
				"const mutate = () => { counter.value = numbers }",
			),
			1,
		),
		expectEqual(
			"a function assigned to a numeric member is rejected",
			countAssignmentMismatches(
				declarations,
				"const mutate = () => { counter.value = reference }",
			),
			1,
		),
		expectEqual(
			"a boolean assigned to a numeric index is rejected",
			countAssignmentMismatches(
				declarations,
				"const mutate = () => { list[0] = flag }",
			),
			1,
		),
		expectEqual(
			"a numeric value assigned to a member stays accepted",
			countAssignmentMismatches(
				declarations,
				"const mutate = () => { counter.value = 3 }",
			),
			0,
		),
		expectEqual(
			"a numeric value assigned to an index stays accepted",
			countAssignmentMismatches(
				declarations,
				"const mutate = () => { list[0] = 3 }",
			),
			0,
		),
	];
};

const checkAssignabilityDiagnosticsInEditor = async () => {
	const methodSource = buildActionProgram(
		"const action: Action = { run: null }",
		"const use = () => { action.run() }",
	);
	const arraySource = buildTypeProgram(READING_DECLARATIONS, [
		"const list: Reading[] = [null]",
	]);
	const methodDiagnostic = findDiagnostic(
		await computeDiagnostics(methodSource, null, {}, false, true),
		ERROR_CODE.objectFieldTypeMismatch,
	);
	const arrayDiagnostic = findDiagnostic(
		await computeDiagnostics(arraySource, null, {}, false, true),
		ERROR_CODE.assignmentTypeMismatch,
	);
	return [
		expectEqual(
			"LSP shows the invalid method value",
			methodDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the invalid method value on the value",
			methodDiagnostic?.range?.start?.line,
			1,
		),
		expectEqual(
			"LSP shows the invalid null array element",
			arrayDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the null array element on the element",
			arrayDiagnostic?.range?.start?.line,
			2,
		),
	];
};

const checkVoidArgumentToUserFunction = () => {
	const source = buildProgram([
		"const nothing = () => {}",
		"const consume = (value: i16) => {}",
		"const run = () => { consume(nothing()) }",
	]);
	const statementOnly = buildProgram([
		"const nothing = () => {}",
		"const run = () => { nothing() }",
	]);
	const { errors } = analyze(source);
	const statementErrors = analyze(statementOnly).errors;
	return [
		expectEqual(
			"a void call cannot be passed to a user function",
			countByCode(errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"a void call as a standalone statement is allowed",
			countByCode(statementErrors, VOID_ARGUMENT),
			0,
		),
	];
};

const checkVoidArgumentToLibraryFunction = () => {
	const source = [
		`import { sink } from '${SINK_PACKAGE}'`,
		"const nothing = () => {}",
		"const run = () => { sink(nothing()) }",
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
	const { errors } = analyze(source, SINK_LIBRARIES);
	return [
		expectEqual(
			"a void call cannot be passed to a library function",
			countByCode(errors, VOID_ARGUMENT),
			1,
		),
	];
};

const checkAsyncCallIsNotVoidArgument = () => {
	const source = buildProgram([
		"const work = async () => {}",
		"const consume = (value: i16) => {}",
		"const run = () => { consume(work()) }",
	]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"an async task call is not reported as a void argument",
			countByCode(errors, VOID_ARGUMENT),
			0,
		),
	];
};

const checkVoidComparison = () => {
	const source = buildProgram([
		"const nothing = () => {}",
		"const compare = (): boolean => {",
		"    return nothing() > 1",
		"}",
		"const run = () => { nothing() }",
	]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"a void call cannot be used as a comparison operand",
			countByCode(errors, VOID_COMPARISON),
			1,
		),
		expectEqual(
			"the void statement inside `run` is not reported",
			countByCode(errors, VOID_ARGUMENT) + countByCode(errors, VOID_COMPARISON),
			1,
		),
	];
};

const checkVoidCallbackArgument = () => {
	const source = buildProgram([
		"const consume = (value: i16) => {}",
		"const invoke = (callback: () => void) => { consume(callback()) }",
		"const alias: () => void = () => {}",
		"const runAlias = () => { consume(alias()) }",
	]);
	const { errors } = analyze(source);
	const diagnostics = errors.filter((error) => {
		return error.code === VOID_ARGUMENT;
	});
	return [
		expectEqual(
			"a void callback call cannot be passed to a user function",
			diagnostics.length,
			2,
		),
		expectEqual(
			"the void callback diagnostic anchors on the parameter call",
			diagnostics[0]?.location?.start?.line,
			2,
		),
		expectEqual(
			"a function-typed local is resolved through its annotation",
			diagnostics[1]?.location?.start?.line,
			4,
		),
	];
};

const checkVoidMethodArgument = () => {
	const source = buildProgram([
		"type Holder = { run: () => void }",
		"const consume = (value: i16) => {}",
		"const holder: Holder = { run: () => {} }",
		"const use = () => { consume(holder.run()) }",
	]);
	const { errors } = analyze(source);
	const diagnostics = errors.filter((error) => {
		return error.code === VOID_ARGUMENT;
	});
	return [
		expectEqual(
			"a void method call cannot be passed to a user function",
			diagnostics.length,
			1,
		),
		expectEqual(
			"the void method diagnostic anchors on the method call",
			diagnostics[0]?.location?.start?.line,
			4,
		),
	];
};

const checkVoidMethodComparison = () => {
	const source = buildProgram([
		"type Holder = { run: () => void }",
		"const holder: Holder = { run: () => {} }",
		"const compare = (): boolean => {",
		"    return holder.run() > 1",
		"}",
	]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"a void method call cannot be used as a comparison operand",
			countByCode(errors, VOID_COMPARISON),
			1,
		),
	];
};

const checkVoidCallbackAndMethodValueReturns = () => {
	const source = buildProgram([
		"type Sensor = { read: () => i16, reset: () => void }",
		"const consume = (value: i16) => {}",
		"const sensor: Sensor = { read: () => { return 1 }, reset: () => {} }",
		"const invoke = (callback: () => i16) => { consume(callback()) }",
		"const work = async () => {}",
		"const use = () => { consume(sensor.read()) }",
		"const useAsync = () => { consume(work()) }",
	]);
	const { errors } = analyze(source);
	return [
		expectEqual(
			"a callback with a value return is not treated as void",
			countByCode(errors, VOID_ARGUMENT) + countByCode(errors, VOID_COMPARISON),
			0,
		),
	];
};

// MT19 — `void` flows through `await` and array literals. Awaiting an async
// call that yields no value (`AsyncTask`) is a void expression, so consuming it
// as an argument is rejected exactly like a plain void call. A task with a real
// payload (`AsyncTask<i16>`) is a value and must keep compiling.
const checkVoidAwaitArgument = () => {
	const voidSource = buildProgram([
		"const work = async () => {}",
		"const consume = (value: i16) => {}",
		"const run = async () => { consume(await work()) }",
	]);
	const valueSource = buildProgram([
		"const produce = async () => { return 1 }",
		"const consume = (value: i16) => {}",
		"const run = async () => { consume(await produce()) }",
	]);
	const { errors } = analyze(voidSource);
	const value = analyze(valueSource);
	const cpp = generateProgram(valueSource, value.ast);
	return [
		expectEqual(
			"awaiting an async call with no value is a void argument",
			countByCode(errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"awaiting an async call with a value is not a void argument",
			countByCode(value.errors, VOID_ARGUMENT),
			0,
		),
		expectEqual(
			"the awaited async value is consumed as a value in C++",
			cpp.includes("consume(produce())") && !cpp.includes("void produce()"),
			true,
		),
	];
};

// Core timer awaits are lowered to a plain `null` value instead of a child task,
// so `consume(await sleep(ms))` is a real (nullable) value, not a void argument.
// The same holds for a wrapper that forwards its only parameter to a timer.
const checkInlineTimerAwaitIsNotVoid = () => {
	const directSource = [
		"import { sleep } from '@embedito95/async'",
		"const consume = (value: u8 | null) => {}",
		"const run = async () => { consume(await sleep(100)) }",
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
	const wrapperSource = [
		"import { sleep } from '@embedito95/async'",
		"const wait = async (milliseconds: u32) => { await sleep(milliseconds) }",
		"const consume = (value: u8 | null) => {}",
		"const run = async () => { consume(await wait(50)) }",
		"const setup = () => {}",
		"const main = () => { setup() }",
		"main()",
	].join("\n");
	const direct = analyze(directSource);
	const wrapper = analyze(wrapperSource);
	return [
		expectEqual(
			"an awaited core timer is a null value, not a void argument",
			countByCode(direct.errors, VOID_ARGUMENT),
			0,
		),
		expectEqual(
			"an awaited timer wrapper is a null value, not a void argument",
			countByCode(wrapper.errors, VOID_ARGUMENT),
			0,
		),
	];
};

const checkVoidArrayElement = () => {
	const voidSource = buildProgram([
		"const nothing = () => {}",
		"const values: i16[] = [nothing()]",
	]);
	const valueSource = buildProgram(["const values: i16[] = [1, 2]"]);
	const { errors } = analyze(voidSource);
	const value = analyze(valueSource);
	const cpp = generateProgram(valueSource, value.ast);
	return [
		expectEqual(
			"a void call as an array element is rejected",
			countByCode(errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"a valued array element is not reported as void",
			countByCode(value.errors, VOID_ARGUMENT),
			0,
		),
		expectEqual(
			"the valued array still emits its literal elements",
			cpp.includes("core_array::Array<i16> values = { 1, 2 }"),
			true,
		),
	];
};

// MT20 — a method call on an inline object literal resolves its receiver shape,
// so a void method result is caught even without a named variable.
const checkVoidInlineLiteralMethodArgument = () => {
	const voidSource = buildProgram([
		"const consume = (value: i16) => {}",
		"const run = () => { consume({ run: () => {} }.run()) }",
	]);
	const valueSource = buildProgram([
		"const consume = (value: i16) => {}",
		"const run = () => { consume({ run: () => { return 1 } }.run()) }",
	]);
	const { errors } = analyze(voidSource);
	const value = analyze(valueSource);
	return [
		expectEqual(
			"a void method call on an inline literal is rejected as an argument",
			countByCode(errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"a valued method call on an inline literal is not reported",
			countByCode(value.errors, VOID_ARGUMENT),
			0,
		),
	];
};

const checkVoidInlineLiteralMethodComparison = () => {
	const voidSource = buildProgram([
		"const compare = (): boolean => {",
		"    return { run: () => {} }.run() > 1",
		"}",
	]);
	const valueSource = buildProgram([
		"const compare = (): boolean => {",
		"    return { run: () => { return 1 } }.run() > 1",
		"}",
	]);
	const { errors } = analyze(voidSource);
	const value = analyze(valueSource);
	return [
		expectEqual(
			"a void method call on an inline literal cannot be compared",
			countByCode(errors, VOID_COMPARISON),
			1,
		),
		expectEqual(
			"a valued method call on an inline literal can be compared",
			countByCode(value.errors, VOID_COMPARISON),
			0,
		),
	];
};

const checkVoidAwaitAndInlineDiagnosticsInEditor = async () => {
	const awaitSource = buildProgram([
		"const work = async () => {}",
		"const consume = (value: i16) => {}",
		"const run = async () => { consume(await work()) }",
	]);
	const inlineSource = buildProgram([
		"const consume = (value: i16) => {}",
		"const run = () => { consume({ run: () => {} }.run()) }",
	]);
	const awaitDiagnostic = findDiagnostic(
		await computeDiagnostics(awaitSource, null, {}, false, true),
		VOID_ARGUMENT,
	);
	const inlineDiagnostic = findDiagnostic(
		await computeDiagnostics(inlineSource, null, {}, false, true),
		VOID_ARGUMENT,
	);
	return [
		expectEqual(
			"LSP shows the awaited void argument in the editor",
			awaitDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the awaited void argument on its await expression",
			awaitDiagnostic?.range?.start?.line,
			2,
		),
		expectEqual(
			"LSP shows the inline literal void argument in the editor",
			inlineDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the inline literal void argument on its method call",
			inlineDiagnostic?.range?.start?.line,
			1,
		),
	];
};

const checkVoidCallbackDiagnosticsInEditor = async () => {
	const callbackSource = buildProgram([
		"const consume = (value: i16) => {}",
		"const invoke = (callback: () => void) => { consume(callback()) }",
	]);
	const methodSource = buildProgram([
		"type Holder = { run: () => void }",
		"const consume = (value: i16) => {}",
		"const holder: Holder = { run: () => {} }",
		"const use = () => { consume(holder.run()) }",
	]);
	const callbackDiagnostic = findDiagnostic(
		await computeDiagnostics(callbackSource, null, {}, false, true),
		VOID_ARGUMENT,
	);
	const methodDiagnostic = findDiagnostic(
		await computeDiagnostics(methodSource, null, {}, false, true),
		VOID_ARGUMENT,
	);
	return [
		expectEqual(
			"LSP shows the void callback argument in the editor",
			callbackDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the void callback argument on its call",
			callbackDiagnostic?.range?.start?.line,
			1,
		),
		expectEqual(
			"LSP shows the void method argument in the editor",
			methodDiagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the void method argument on its call",
			methodDiagnostic?.range?.start?.line,
			3,
		),
	];
};

// MT26 — `void` is detected in ANY subexpression, not only the immediate child:
// a void `await` nested inside a binary expression or an array element is still
// consumed as a value and must be rejected, anchored on the offending operand.
const checkVoidCompoundArgument = () => {
	const trailingSource = buildProgram([
		"const work = async () => {}",
		"const consume = (value: i16) => {}",
		"const run = async () => { consume((await work()) + 1) }",
	]);
	const leadingSource = buildProgram([
		"const work = async () => {}",
		"const consume = (value: i16) => {}",
		"const run = async () => { consume(1 + (await work())) }",
	]);
	const valueSource = buildProgram([
		"const work = async () => { return 1 }",
		"const consume = (value: i16) => {}",
		"const run = async () => { consume((await work()) * 0 + 5) }",
	]);
	const trailing = analyze(trailingSource);
	const leading = analyze(leadingSource);
	const value = analyze(valueSource);
	const trailingDiagnostic = findDiagnostic(trailing.errors, VOID_ARGUMENT);
	return [
		expectEqual(
			"a void await in a trailing binary operand is a void argument",
			countByCode(trailing.errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"a void await in a leading binary operand is a void argument",
			countByCode(leading.errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"the compound void argument anchors on the await expression",
			trailingDiagnostic?.location?.start?.line,
			3,
		),
		expectEqual(
			"a binary expression built on a valued await is not void",
			countByCode(value.errors, VOID_ARGUMENT),
			0,
		),
	];
};

const checkVoidCompoundArrayElement = () => {
	const voidSource = buildProgram([
		"const work = async () => {}",
		"const values: i16[] = [(await work()) + 1]",
	]);
	const valueSource = buildProgram([
		"const work = async () => { return 1 }",
		"const values: i16[] = [(await work()) + 1]",
	]);
	const { errors } = analyze(voidSource);
	const value = analyze(valueSource);
	const diagnostic = findDiagnostic(errors, VOID_ARGUMENT);
	return [
		expectEqual(
			"a void await in a compound array element is a void argument",
			countByCode(errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"the compound array element anchors on the await expression",
			diagnostic?.location?.start?.line,
			2,
		),
		expectEqual(
			"a compound array element built on a valued await is not void",
			countByCode(value.errors, VOID_ARGUMENT),
			0,
		),
	];
};

// A method call on a NESTED member of an inline literal has no variable to read
// its type from; the receiver must be resolved through the literal's nested
// shape so both void checks and comparisons see the method's return type.
const checkVoidNestedLiteralReceiver = () => {
	const voidArgument = analyze(
		buildProgram([
			"const consume = (value: i16) => {}",
			"const run = () => { consume({ nested: { run: () => {} } }.nested.run()) }",
		]),
	);
	const valueArgument = analyze(
		buildProgram([
			"const consume = (value: i16) => {}",
			"const run = () => { consume({ nested: { run: () => { return 1 } } }.nested.run()) }",
		]),
	);
	const voidComparison = analyze(
		buildProgram([
			"const compare = (): boolean => {",
			"    return { nested: { run: () => {} } }.nested.run() > 1",
			"}",
		]),
	);
	const valueComparison = analyze(
		buildProgram([
			"const compare = (): boolean => {",
			"    return { nested: { run: () => { return 1 } } }.nested.run() > 1",
			"}",
		]),
	);
	const diagnostic = findDiagnostic(voidArgument.errors, VOID_ARGUMENT);
	return [
		expectEqual(
			"a void method on a nested literal receiver is a void argument",
			countByCode(voidArgument.errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"the nested literal void argument anchors on the method call",
			diagnostic?.location?.start?.line,
			2,
		),
		expectEqual(
			"a valued method on a nested literal receiver is not void",
			countByCode(valueArgument.errors, VOID_ARGUMENT),
			0,
		),
		expectEqual(
			"a void method on a nested literal receiver cannot be compared",
			countByCode(voidComparison.errors, VOID_COMPARISON),
			1,
		),
		expectEqual(
			"a valued method on a nested literal receiver can be compared",
			countByCode(valueComparison.errors, VOID_COMPARISON),
			0,
		),
	];
};

const checkVoidCompoundDiagnosticsInEditor = async () => {
	const source = buildProgram([
		"const work = async () => {}",
		"const consume = (value: i16) => {}",
		"const run = async () => { consume((await work()) + 1) }",
	]);
	const diagnostic = findDiagnostic(
		await computeDiagnostics(source, null, {}, false, true),
		VOID_ARGUMENT,
	);
	return [
		expectEqual(
			"LSP shows the compound void argument in the editor",
			diagnostic?.severity,
			LSP_SEVERITY_ERROR,
		),
		expectEqual(
			"LSP anchors the compound void argument on the await expression",
			diagnostic?.range?.start?.line,
			2,
		),
	];
};

const COMPOUND_RHS_DECLARATIONS = [
	...READING_DECLARATIONS,
	"type CompoundShape = { value: i16 }",
];

const buildCompoundRhsProgram = (bodyLines) => {
	return buildTypeProgram(COMPOUND_RHS_DECLARATIONS, [
		"const apply = (reading: Reading, shape: CompoundShape, list: i16[]) => {",
		...bodyLines,
		"}",
	]);
};

// A compound assignment (`+= -= *= /= %=`) writes the result back into the
// destination, so its RHS must pass the same assignability rule as `=`: a
// string, a nominal struct or an array cannot be added to a numeric target, and
// a constant value beyond the target range is reported. Accepting them would
// emit C++ that does not compile.
const checkCompoundAssignmentValidatesRhs = () => {
	const incompatible = analyze(
		buildCompoundRhsProgram([
			"    let count: i16 = 1",
			'    count += "a"',
			"    count += shape",
			"    count += list",
		]),
	);
	const overflow = analyze(
		buildCompoundRhsProgram(["    let small: u8 = 1", "    small += 300"]),
	);
	const accepted = analyze(
		buildCompoundRhsProgram([
			"    let count: i16 = 1",
			"    count += 2",
			"    list[0] += 1",
			"    let ratio: f32 = 1.0",
			"    ratio += 0.5",
		]),
	);
	return [
		expectEqual(
			"a compound assignment rejects string, struct and array RHS values",
			countByCode(incompatible.errors, ERROR_CODE.assignmentTypeMismatch),
			3,
		),
		expectEqual(
			"a compound assignment reports a literal beyond the target range",
			countByCode(overflow.errors, ERROR_CODE.valueOutOfRange),
			1,
		),
		expectEqual(
			"compatible compound assignments are accepted",
			countByCode(accepted.errors, ERROR_CODE.assignmentTypeMismatch),
			0,
		),
		expectEqual(
			"compatible compound assignments stay in range",
			countByCode(accepted.errors, ERROR_CODE.valueOutOfRange),
			0,
		),
	];
};

// Inside the narrowing the nullable member is guaranteed present, so the
// compound assignment must read/write the payload (`reading->value.value`),
// never the bare `nullable<i16>` storage (no `operator+=`).
const checkCompoundAssignmentNarrowedMemberCodegen = () => {
	const source = buildCompoundRhsProgram([
		"    if (reading.value != null) {",
		"        reading.value += 1",
		"    }",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"a compound assignment to a narrowed nullable member is accepted",
			countByCode(errors, ERROR_CODE.assignmentTypeMismatch) +
				countByCode(errors, ERROR_CODE.nullableOperation),
			0,
		),
		expectEqual(
			"codegen unwraps the nullable payload on the compound assignment",
			main.includes("reading->value.value += 1;"),
			true,
		),
		expectEqual(
			"codegen never writes through the bare nullable on the compound assignment",
			main.includes("reading->value += 1;"),
			false,
		),
	];
};

// A compound assignment to a nullable member outside the narrowing cannot be
// lowered safely: the value may be null and `nullable<T>` has no `operator+=`.
// It is rejected instead of emitting invalid C++.
const checkCompoundAssignmentRejectsUnnarrowedNullableMember = () => {
	const source = buildCompoundRhsProgram(["    reading.value += 1"]);
	const { errors } = analyze(source);
	const diagnostic = findDiagnostic(errors, ERROR_CODE.nullableOperation);
	return [
		expectEqual(
			"a compound assignment to a nullable member outside narrowing is rejected",
			countByCode(errors, ERROR_CODE.nullableOperation),
			1,
		),
		expectEqual(
			"the nullable compound diagnostic anchors on the member target",
			diagnostic?.location?.start?.line,
			5,
		),
	];
};

// MT32 — a compound assignment writes back into the target, so the target type
// must support the operator, not only the RHS. An array/object/void target has
// no `operator<op>=` in C++ and is rejected instead of emitting invalid code.
const checkCompoundAssignmentRequiresOperatorSupport = () => {
	const unsupported = analyze(
		buildCompoundRhsProgram(["    list += list", "    shape += shape"]),
	);
	const stringSubtract = analyze(
		buildCompoundRhsProgram(['    let text: string = "a"', '    text -= "b"']),
	);
	const acceptedSource = buildCompoundRhsProgram([
		"    let count: i16 = 1",
		"    count += 2",
		"    let ratio: f32 = 1.0",
		"    ratio += 0.5",
		'    let text: string = "a"',
		'    text += "b"',
	]);
	const accepted = analyze(acceptedSource);
	const main = generateProgram(acceptedSource, accepted.ast);
	const diagnostic = findDiagnostic(
		unsupported.errors,
		ERROR_CODE.nonNumericOperand,
	);
	return [
		expectEqual(
			"a compound assignment rejects array and object targets",
			countByCode(unsupported.errors, ERROR_CODE.nonNumericOperand),
			2,
		),
		expectEqual(
			"the compound target diagnostic anchors on the destination",
			diagnostic?.location?.start?.line,
			5,
		),
		expectEqual(
			"a string target only supports the += operator",
			countByCode(stringSubtract.errors, ERROR_CODE.nonNumericOperand),
			1,
		),
		expectEqual(
			"numeric and string += targets are accepted",
			countByCode(accepted.errors, ERROR_CODE.nonNumericOperand) +
				countByCode(accepted.errors, ERROR_CODE.assignmentTypeMismatch) +
				countByCode(accepted.errors, ERROR_CODE.valueOutOfRange),
			0,
		),
		expectEqual(
			"codegen keeps the numeric compound assignment",
			main.includes("count += 2;"),
			true,
		),
		expectEqual(
			"codegen keeps the string += assignment",
			main.includes('text += "b";'),
			true,
		),
	];
};

// MT33 — an array literal argument is contextually typed by the parameter's
// element type, so each element goes through the same element-assignability
// rule as a declaration/field. `send([300])` must reject the element instead of
// emitting `send({ 300 })`.
const ARRAY_ARGUMENT_SINK = "const send = (values: u8[]) => {}";

const checkArrayLiteralArgumentsValidateElements = () => {
	const invalid = analyze(
		buildTypeProgram(
			[ARRAY_ARGUMENT_SINK],
			["const run = () => { send([300]) }"],
		),
	);
	const acceptedSource = buildTypeProgram(
		[ARRAY_ARGUMENT_SINK],
		[
			"const run = () => { send([1, 2]) }",
			"const runWith = (value: u8) => { send([value]) }",
		],
	);
	const accepted = analyze(acceptedSource);
	const main = generateProgram(acceptedSource, accepted.ast);
	const diagnostic = findDiagnostic(invalid.errors, ERROR_CODE.valueOutOfRange);
	return [
		expectEqual(
			"an out-of-range array literal argument is rejected",
			countByCode(invalid.errors, ERROR_CODE.valueOutOfRange),
			1,
		),
		expectEqual(
			"the array literal argument diagnostic anchors on the element",
			diagnostic?.location?.start?.line,
			2,
		),
		expectEqual(
			"valid array literal arguments are accepted",
			countByCode(accepted.errors, ERROR_CODE.valueOutOfRange) +
				countByCode(accepted.errors, ERROR_CODE.argumentTypeMismatch),
			0,
		),
		expectEqual(
			"codegen keeps the valid array literal argument",
			main.includes("send({ 1, 2 });"),
			true,
		),
	];
};

const checkArrayLiteralMethodArgumentsValidateElements = () => {
	const declarations = ["type Sink = { send: (values: u8[]) => void }"];
	const invalid = analyze(
		buildTypeProgram(declarations, [
			"const run = (sink: Sink) => { sink.send([300]) }",
		]),
	);
	const accepted = analyze(
		buildTypeProgram(declarations, [
			"const run = (sink: Sink) => { sink.send([1, 2]) }",
		]),
	);
	return [
		expectEqual(
			"an out-of-range array literal method argument is rejected",
			countByCode(invalid.errors, ERROR_CODE.valueOutOfRange),
			1,
		),
		expectEqual(
			"a valid array literal method argument is accepted",
			countByCode(accepted.errors, ERROR_CODE.valueOutOfRange) +
				countByCode(accepted.errors, ERROR_CODE.argumentTypeMismatch),
			0,
		),
	];
};

// MT34 — an inline function stored in a numeric (non-function) field is a type
// mismatch; a function-typed field keeps accepting it.
const FUNCTION_FIELD_DECLARATIONS = [
	"type NumericBox = { value: i16 }",
	"type CallbackBox = { value: () => void }",
];

const checkFunctionValueInNumericField = () => {
	const invalid = analyze(
		buildTypeProgram(FUNCTION_FIELD_DECLARATIONS, [
			"const box: NumericBox = { value: () => {} }",
		]),
	);
	const accepted = analyze(
		buildTypeProgram(FUNCTION_FIELD_DECLARATIONS, [
			"const box: CallbackBox = { value: () => {} }",
		]),
	);
	const arrayInvalid = analyze(
		buildTypeProgram([], ["const values: i16[] = [() => {}]"]),
	);
	const diagnostic = findDiagnostic(
		invalid.errors,
		ERROR_CODE.objectFieldTypeMismatch,
	);
	return [
		expectEqual(
			"a function value in a numeric field is rejected",
			countByCode(invalid.errors, ERROR_CODE.objectFieldTypeMismatch),
			1,
		),
		expectEqual(
			"the numeric field diagnostic names the field",
			diagnostic?.params?.field,
			"value",
		),
		expectEqual(
			"a function value in a function field is accepted",
			countByCode(accepted.errors, ERROR_CODE.objectFieldTypeMismatch),
			0,
		),
		expectEqual(
			"a function value in a numeric array element is rejected",
			countByCode(arrayInvalid.errors, ERROR_CODE.assignmentTypeMismatch),
			1,
		),
	];
};

// MT35 — the void walk descends into index receivers and object literal values.
const VOID_WALK_DECLARATIONS = [
	"type Box = { field: i16 }",
	"const nothing = () => {}",
	"const consumeNumber = (value: i16) => {}",
	"const consumeBox = (value: Box) => {}",
];

const checkVoidIndexAndObjectLiteralValues = () => {
	const indexSource = buildTypeProgram(VOID_WALK_DECLARATIONS, [
		"const run = () => { consumeNumber(nothing()[0]) }",
	]);
	const objectSource = buildTypeProgram(VOID_WALK_DECLARATIONS, [
		"const run = () => { consumeBox({ field: nothing() }) }",
	]);
	const valueSource = buildTypeProgram(VOID_WALK_DECLARATIONS, [
		"const run = () => { consumeNumber([1, 2][0]) }",
		"const runBox = () => { consumeBox({ field: 1 }) }",
	]);
	const index = analyze(indexSource);
	const object = analyze(objectSource);
	const value = analyze(valueSource);
	const indexDiagnostic = findDiagnostic(index.errors, VOID_ARGUMENT);
	return [
		expectEqual(
			"a void call indexed as an argument is a void argument",
			countByCode(index.errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"the void index diagnostic anchors on the call",
			indexDiagnostic?.location?.start?.line,
			5,
		),
		expectEqual(
			"a void call in an object literal value is a void argument",
			countByCode(object.errors, VOID_ARGUMENT),
			1,
		),
		expectEqual(
			"non-void index and object literal values are accepted",
			countByCode(value.errors, VOID_ARGUMENT),
			0,
		),
	];
};

export const runNaturalInferenceChecks = async () => {
	return [
		...checkLetNullRequiresAnnotation(),
		...checkConstNullRequiresAnnotation(),
		...checkAnnotatedNullIsAccepted(),
		...checkNullOutsideDeclarationsIsAccepted(),
		...(await checkNullAnnotationInEditor()),
		...checkShapeFieldRequiresAnnotation(),
		...checkShapeAssignmentAndArgumentRequireAnnotation(),
		...checkArrayShapeElementRequiresAnnotation(),
		...checkAnnotatedArrayElementEmitsTargetStruct(),
		...checkMemberAssignmentShapeRequiresAnnotation(),
		...checkIndexAssignmentShapeRequiresAnnotation(),
		...checkMemberAndIndexAssignmentsAreAccepted(),
		...checkMemberAssignmentTypeMismatch(),
		...checkMethodValueRequiresFunction(),
		...checkMethodSlotSignatureMismatch(),
		...(await checkMethodSlotSignatureDiagnosticsInEditor()),
		...checkMethodSlotReferenceSignatureMismatch(),
		...(await checkMethodSlotReferenceSignatureDiagnosticsInEditor()),
		...checkCharAndStringAreNotInterchangeable(),
		...checkMethodAnnotatedWithNonFunctionVariable(),
		...checkClosureMethodValueReportsSingleDiagnostic(),
		...checkArrayElementAssignability(),
		...checkCharArrayLiteralElementTypes(),
		...checkArrayElementTypeInvariance(),
		...checkNestedShapeArrayRequiresAnnotation(),
		...checkNonLiteralAssignmentTargets(),
		...(await checkAssignabilityDiagnosticsInEditor()),
		...(await checkArrayAndMemberShapeDiagnosticsInEditor()),
		...checkShapeThroughCallOrMemberRequiresAnnotation(),
		...checkNullableShapeArgumentRequiresAnnotation(),
		...checkMethodShapeRequiresAnnotation(),
		...checkAnnotatedLiteralEmitsTargetStruct(),
		...(await checkShapeDiagnosticsInEditor()),
		...checkVoidArgumentToUserFunction(),
		...checkVoidArgumentToLibraryFunction(),
		...checkAsyncCallIsNotVoidArgument(),
		...checkVoidComparison(),
		...checkVoidCallbackArgument(),
		...checkVoidMethodArgument(),
		...checkVoidMethodComparison(),
		...checkVoidCallbackAndMethodValueReturns(),
		...(await checkVoidCallbackDiagnosticsInEditor()),
		...checkVoidAwaitArgument(),
		...checkInlineTimerAwaitIsNotVoid(),
		...checkVoidArrayElement(),
		...checkVoidInlineLiteralMethodArgument(),
		...checkVoidInlineLiteralMethodComparison(),
		...(await checkVoidAwaitAndInlineDiagnosticsInEditor()),
		...checkVoidCompoundArgument(),
		...checkVoidCompoundArrayElement(),
		...checkVoidNestedLiteralReceiver(),
		...(await checkVoidCompoundDiagnosticsInEditor()),
		...checkCompoundAssignmentValidatesRhs(),
		...checkCompoundAssignmentNarrowedMemberCodegen(),
		...checkCompoundAssignmentRejectsUnnarrowedNullableMember(),
		...checkCompoundAssignmentRequiresOperatorSupport(),
		...checkArrayLiteralArgumentsValidateElements(),
		...checkArrayLiteralMethodArgumentsValidateElements(),
		...checkFunctionValueInNumericField(),
		...checkVoidIndexAndObjectLiteralValues(),
	];
};
