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
	];
};
