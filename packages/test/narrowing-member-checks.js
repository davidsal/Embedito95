// Member-path narrowing: `obj.campo` must narrow exactly like an identifier
// after `== null`/`!= null`, both in the checker (no false argumentTypeMismatch
// inside the narrowed branch) and in codegen (the nullable storage is unwrapped
// with `.value`). Reassigning the field invalidates the narrowing, and outside
// the region the nullable type still rejects a non-null parameter.
import { check, parse, shared, tokenize } from "embedito95-core";
import { expectEqual } from "./reporting.js";

const WORD_SIZE = 16;
const ARGUMENT_TYPE_MISMATCH = "error.argumentTypeMismatch";
const INCOMPATIBLE_RETURN_TYPES = "error.incompatibleReturnTypes";
const RETURN_TYPE_MISMATCH = "error.returnTypeMismatch";
const ASSIGNMENT_TYPE_MISMATCH = "error.assignmentTypeMismatch";
const NON_NUMERIC_OPERAND = "error.nonNumericOperand";
const THIS_NOT_SUPPORTED = "error.thisNotSupported";

const DECLARATIONS = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => {",
	"    return value",
	"}",
];

const BUFFER_DECLARATIONS = [
	"type Buffer = { data: u8[] | null }",
	"const sum = (data: u8[]): u16 => {",
	"    return 0",
	"}",
];

const parseSource = (source) => {
	const { tokens } = tokenize(source);
	return parse(tokens, source);
};

const buildProgram = (bodyLines) => {
	return buildProgramWith(DECLARATIONS, bodyLines, "reading", "Reading");
};

const buildProgramWith = (
	declarations,
	bodyLines,
	parameterName,
	typeName,
	returnType,
) => {
	const signature = returnType
		? `const use = (${parameterName}: ${typeName}): ${returnType} => {`
		: `const use = (${parameterName}: ${typeName}) => {`;
	return [
		...declarations,
		signature,
		...bodyLines,
		"}",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"}",
		"main()",
	].join("\n");
};

const buildUseProgram = (declarations, parameterList, bodyLines) => {
	return [
		...declarations,
		`const use = (${parameterList}) => {`,
		...bodyLines,
		"}",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"}",
		"main()",
	].join("\n");
};

const analyze = (source) => {
	const { ast } = parseSource(source);
	const { errors } = check(ast, {
		isLibrary: false,
		comments: [],
		source,
		wordSize: WORD_SIZE,
	});
	return { ast, errors };
};

const countByCode = (errors, code) => {
	return errors.filter((error) => {
		return error.code === code;
	}).length;
};

const countArgumentMismatches = (errors) => {
	return countByCode(errors, ARGUMENT_TYPE_MISMATCH);
};

const generateProgram = (source, ast) => {
	const generated = shared.generateCode({
		ast,
		sourceLines: source.split("\n"),
		platform: { specs: { wordSize: WORD_SIZE }, float64: "native" },
		libraryFunctions: {},
		libraryNamespaces: {},
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
	});
	return generated.main;
};

const checkNarrowedConsequentAcceptsMember = () => {
	const source = buildProgram([
		"    if (reading.value != null) {",
		"        take(reading.value)",
		"    }",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"'obj.field != null' narrows the member in the then branch",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the narrowed member value",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

const checkNarrowedAlternateAcceptsMember = () => {
	const source = buildProgram([
		"    if (reading.value == null) {",
		"        take(reading.value)",
		"    } else {",
		"        take(reading.value)",
		"    }",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"'obj.field == null' narrows the member only in the else branch",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen unwraps the narrowed else branch",
			main.includes("take(reading->value.value);"),
			true,
		),
		expectEqual(
			"codegen keeps the nullable member in the non-narrowed then branch",
			main.includes("take(reading->value);"),
			true,
		),
	];
};

const checkNarrowingInvalidatedByReassignment = () => {
	const source = buildProgram([
		"    if (reading.value != null) {",
		"        reading.value = null",
		"        take(reading.value)",
		"    }",
	]);
	const { errors } = analyze(source);
	return expectEqual(
		"reassigning the member invalidates its narrowing",
		countArgumentMismatches(errors),
		1,
	);
};

const checkReassignedNarrowedMemberAssignsBare = () => {
	const source = buildProgram([
		"    if (reading.value == null) {",
		"        take(0)",
		"    } else {",
		"        take(reading.value)",
		"        reading.value = 1.5",
		"    }",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"reassigning a narrowed member produces no argument mismatches",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen still reads the narrowed member before reassigning it",
			main.includes("take(reading->value.value);"),
			true,
		),
		expectEqual(
			"codegen assigns the bare nullable member on '='",
			main.includes("reading->value = nullable<f32>{ false, 1.5f };"),
			true,
		),
		expectEqual(
			"codegen never assigns through the narrowed '.value'",
			main.includes("reading->value.value ="),
			false,
		),
	];
};

const checkNarrowingUnderNegation = () => {
	const source = buildProgram([
		"    if (!(reading.value == null)) {",
		"        take(reading.value)",
		"    }",
	]);
	const { errors } = analyze(source);
	return expectEqual(
		"'!(obj.field == null)' narrows the member like a positive test",
		countArgumentMismatches(errors),
		0,
	);
};

const checkUnnarrowedMemberStillRejected = () => {
	const source = buildProgram(["    take(reading.value)"]);
	const { errors } = analyze(source);
	return expectEqual(
		"a nullable member outside any narrowing still reports the mismatch",
		countArgumentMismatches(errors),
		1,
	);
};

const checkNarrowedReturnTypeAcceptsMember = () => {
	const source = buildProgramWith(
		DECLARATIONS,
		[
			"    if (reading.value != null) {",
			"        return reading.value",
			"    }",
			"    return 0.0",
		],
		"reading",
		"Reading",
		"f32",
	);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"returning a narrowed member produces no return-type errors",
			countByCode(errors, INCOMPATIBLE_RETURN_TYPES) +
				countByCode(errors, RETURN_TYPE_MISMATCH),
			0,
		),
		expectEqual(
			"codegen unwraps the narrowed member on return",
			main.includes("return reading->value.value;"),
			true,
		),
	];
};

const checkUnnarrowedReturnTypeStillRejected = () => {
	const source = buildProgramWith(
		DECLARATIONS,
		["    return reading.value"],
		"reading",
		"Reading",
		"f32",
	);
	const { errors } = analyze(source);
	return expectEqual(
		"returning a nullable member outside any narrowing still reports a mismatch",
		countByCode(errors, RETURN_TYPE_MISMATCH),
		1,
	);
};

const checkNarrowedMemberArithmetic = () => {
	const source = buildProgram([
		"    if (reading.value != null) {",
		"        take(reading.value + 1.0)",
		"    }",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"arithmetic on a narrowed member sees the non-null type",
			countByCode(errors, NON_NUMERIC_OPERAND),
			0,
		),
		expectEqual(
			"codegen unwraps the narrowed member inside arithmetic",
			main.includes("take((reading->value.value + 1.0f));"),
			true,
		),
	];
};

const checkUnnarrowedMemberArithmeticStillRejected = () => {
	const source = buildProgram(["    take(reading.value + 1.0)"]);
	const { errors } = analyze(source);
	return expectEqual(
		"arithmetic on a nullable member outside any narrowing still reports a non-numeric operand",
		countByCode(errors, NON_NUMERIC_OPERAND),
		1,
	);
};

const checkNarrowedArrayMemberArgument = () => {
	const source = buildProgramWith(
		BUFFER_DECLARATIONS,
		["    if (buffer.data != null) {", "        sum(buffer.data)", "    }"],
		"buffer",
		"Buffer",
	);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"a narrowed nullable array member is accepted by the array parameter",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the narrowed nullable array member",
			main.includes("sum(buffer->data.value);"),
			true,
		),
	];
};

const checkUnnarrowedArrayMemberArgumentStillRejected = () => {
	const source = buildProgramWith(
		BUFFER_DECLARATIONS,
		["    sum(buffer.data)"],
		"buffer",
		"Buffer",
	);
	const { errors } = analyze(source);
	return expectEqual(
		"a nullable array member outside any narrowing still reports the mismatch",
		countArgumentMismatches(errors),
		1,
	);
};

const RECEPTOR_ALIAS_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading, other: Reading) => {",
	"    if (reading.value != null) {",
	"        reading = other",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkReceptorAliasInvalidatesMember = () => {
	const { ast, errors } = analyze(RECEPTOR_ALIAS_SOURCE);
	const main = generateProgram(RECEPTOR_ALIAS_SOURCE, ast);
	return [
		expectEqual(
			"reassigning the receiver invalidates its narrowed member path",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen stops unwrapping the member path after the receiver is reassigned",
			main.includes("take(reading->value);"),
			true,
		),
		expectEqual(
			"codegen never unwraps a mutated receiver's member",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const CALL_MUTATION_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const clear = (target: Reading) => {",
	"    target.value = null",
	"}",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	"        clear(reading)",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkCallMutationInvalidatesMember = () => {
	const { ast, errors } = analyze(CALL_MUTATION_SOURCE);
	const main = generateProgram(CALL_MUTATION_SOURCE, ast);
	return [
		expectEqual(
			"passing the receiver to a call invalidates its narrowed member path",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen stops unwrapping the member after a mutating call",
			main.includes("take(reading->value);"),
			true,
		),
		expectEqual(
			"codegen never unwraps the member after a mutating call",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const SHADOWING_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading, other: Reading) => {",
	"    if (reading.value != null) {",
	"        if (true) {",
	"            const reading = other",
	"            take(reading.value)",
	"        }",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkShadowingStopsMemberNarrowing = () => {
	const { ast, errors } = analyze(SHADOWING_SOURCE);
	const main = generateProgram(SHADOWING_SOURCE, ast);
	return [
		expectEqual(
			"a nested binding that shadows the receiver is not narrowed",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap a shadowed receiver's member",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const NESTED_PATH_DECLARATIONS = [
	"type Leaf = { value: f32 | null }",
	"type Middle = { leaf: Leaf }",
	"type Root = { middle: Middle }",
];

const NESTED_PATH_SOURCE = [
	...NESTED_PATH_DECLARATIONS,
	"const take = (value: f32): f32 => { return value }",
	"const use = (root: Root) => {",
	"    if (root.middle.leaf.value != null) {",
	"        take(root.middle.leaf.value)",
	"        root.middle.leaf = root.middle.leaf",
	"        take(root.middle.leaf.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkNestedPathPrefixInvalidation = () => {
	const { ast } = analyze(NESTED_PATH_SOURCE);
	const main = generateProgram(NESTED_PATH_SOURCE, ast);
	return [
		expectEqual(
			"codegen unwraps a nested member path while narrowed",
			main.includes("take(root->middle->leaf->value.value);"),
			true,
		),
		expectEqual(
			"assigning a prefix of a nested path invalidates it",
			main.includes("take(root->middle->leaf->value);"),
			true,
		),
	];
};

const ALIAS_MUTATOR_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	"        const alias = reading",
	"        alias.value = null",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkAliasCopyInvalidatesMember = () => {
	const { ast, errors } = analyze(ALIAS_MUTATOR_SOURCE);
	const main = generateProgram(ALIAS_MUTATOR_SOURCE, ast);
	return [
		expectEqual(
			"copying the receiver into an alias invalidates its narrowed member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen stops unwrapping the member after the alias copy",
			main.includes("take(reading->value);"),
			true,
		),
		expectEqual(
			"codegen never unwraps a member that an alias can mutate",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const CALLBACK_READ_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const eachReader = (callback: (reading: Reading) => i16): void => { return }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	"        eachReader((reading: Reading): i16 => { return take(reading.value) })",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkNestedCallbackDoesNotInheritMemberNarrowing = () => {
	const { ast, errors } = analyze(CALLBACK_READ_SOURCE);
	const main = generateProgram(CALLBACK_READ_SOURCE, ast);
	return [
		expectEqual(
			"a callback parameter does not inherit the outer member narrowing",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member read through the callback parameter",
			main.includes("return take(reading->value);"),
			true,
		),
		expectEqual(
			"the outer read after the callback keeps its narrowing",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

const NESTED_PATH_RETURN_SOURCE = [
	...NESTED_PATH_DECLARATIONS,
	"const take = (value: f32): f32 => { return value }",
	"const use = (root: Root): f32 => {",
	"    return root.middle.leaf.value",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkNestedPathReturnTypeRejected = () => {
	const { errors } = analyze(NESTED_PATH_RETURN_SOURCE);
	return expectEqual(
		"a nested member path outside narrowing still mismatches the return type",
		countByCode(errors, RETURN_TYPE_MISMATCH),
		1,
	);
};

const NESTED_PATH_NARROWED_RETURN_SOURCE = [
	...NESTED_PATH_DECLARATIONS,
	"const take = (value: f32): f32 => { return value }",
	"const use = (root: Root): f32 => {",
	"    if (root.middle.leaf.value != null) {",
	"        return root.middle.leaf.value",
	"    }",
	"    return 0.0",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkNestedPathNarrowedReturn = () => {
	const { ast, errors } = analyze(NESTED_PATH_NARROWED_RETURN_SOURCE);
	const main = generateProgram(NESTED_PATH_NARROWED_RETURN_SOURCE, ast);
	return [
		expectEqual(
			"a narrowed nested member path satisfies the return type",
			countByCode(errors, RETURN_TYPE_MISMATCH),
			0,
		),
		expectEqual(
			"codegen unwraps a narrowed nested member path on return",
			main.includes("return root->middle->leaf->value.value;"),
			true,
		),
	];
};

const NESTED_PATH_ARGUMENT_SOURCE = [
	...NESTED_PATH_DECLARATIONS,
	"const take = (value: f32): f32 => { return value }",
	"const use = (root: Root) => {",
	"    take(root.middle.leaf.value)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkNestedPathArgumentRejected = () => {
	const { errors } = analyze(NESTED_PATH_ARGUMENT_SOURCE);
	return expectEqual(
		"a nested member path outside narrowing still mismatches the argument type",
		countArgumentMismatches(errors),
		1,
	);
};

const NESTED_PATH_NARROWED_ARGUMENT_SOURCE = [
	...NESTED_PATH_DECLARATIONS,
	"const take = (value: f32): f32 => { return value }",
	"const use = (root: Root) => {",
	"    if (root.middle.leaf.value != null) {",
	"        take(root.middle.leaf.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkNestedPathNarrowedArgument = () => {
	const { ast, errors } = analyze(NESTED_PATH_NARROWED_ARGUMENT_SOURCE);
	const main = generateProgram(NESTED_PATH_NARROWED_ARGUMENT_SOURCE, ast);
	return [
		expectEqual(
			"a narrowed nested member path is accepted by the argument",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps a narrowed nested member path as an argument",
			main.includes("take(root->middle->leaf->value.value);"),
			true,
		),
	];
};

// A stateful closure lowers a captured handle to a `self-><field>` member. The
// reachable form of a "receiver field" narrowing is therefore a captured
// `Reading` inside the closure: `reading.value` narrows exactly like a local
// member path, even though codegen emits it through `self`.
const CLOSURE_CAPTURED_FIELD_SOURCE = [
	"type Reading = { value: f32 | null }",
	"type Holder = { read: () => f32 }",
	"const take = (value: f32): f32 => { return value }",
	"const make = (reading: Reading): Holder => {",
	"    return {",
	"        read: () => {",
	"            if (reading.value != null) {",
	"                return take(reading.value)",
	"            }",
	"            return take(reading.value)",
	"        }",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkClosureCapturedFieldNarrowing = () => {
	const { ast, errors } = analyze(CLOSURE_CAPTURED_FIELD_SOURCE);
	const main = generateProgram(CLOSURE_CAPTURED_FIELD_SOURCE, ast);
	return [
		expectEqual(
			"a captured handle is not rejected as 'this'",
			countByCode(errors, THIS_NOT_SUPPORTED),
			0,
		),
		expectEqual(
			"only the read outside the narrowing mismatches",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen unwraps the narrowed captured field through self",
			main.includes("take(self->reading->value.value);"),
			true,
		),
		expectEqual(
			"codegen keeps the nullable captured field outside the narrowing",
			main.includes("take(self->reading->value);"),
			true,
		),
	];
};

const COPY_MEMBER_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	"        const copy = reading.value",
	"        take(copy)",
	"        const typed: f32 = reading.value",
	"        take(typed)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkCopyOfNarrowedMemberInfersType = () => {
	const { ast, errors } = analyze(COPY_MEMBER_SOURCE);
	const main = generateProgram(COPY_MEMBER_SOURCE, ast);
	return [
		expectEqual(
			"copying a narrowed member infers the non-null type",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen declares the copy with the inferred non-null type",
			main.includes("const f32 copy = reading->value.value;"),
			true,
		),
		expectEqual(
			"codegen unwraps the typed copy initializer",
			main.includes("const f32 typed = reading->value.value;"),
			true,
		),
	];
};

const COPY_UNNARROWED_MEMBER_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const use = (reading: Reading) => {",
	"    const copy = reading.value",
	"    take(copy)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkCopyOfNullableMemberStaysNullable = () => {
	const { ast, errors } = analyze(COPY_UNNARROWED_MEMBER_SOURCE);
	const main = generateProgram(COPY_UNNARROWED_MEMBER_SOURCE, ast);
	return [
		expectEqual(
			"copying a nullable member outside narrowing keeps the nullable type",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen declares the unnarrowed copy as nullable",
			main.includes("const nullable<f32> copy = reading->value;"),
			true,
		),
	];
};

const NULL_ON_LEFT_SOURCE = buildProgram([
	"    if (null != reading.value) {",
	"        take(reading.value)",
	"    }",
]);

const checkNullOnLeftNarrowsMember = () => {
	const { ast, errors } = analyze(NULL_ON_LEFT_SOURCE);
	const main = generateProgram(NULL_ON_LEFT_SOURCE, ast);
	return [
		expectEqual(
			"'null != obj.field' narrows the member",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the member for a left-hand null test",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

const METHOD_ARGUMENT_SOURCE = [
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
	"}",
	"main()",
].join("\n");

const checkNarrowedMemberMethodArgument = () => {
	const { ast, errors } = analyze(METHOD_ARGUMENT_SOURCE);
	const main = generateProgram(METHOD_ARGUMENT_SOURCE, ast);
	return [
		expectEqual(
			"a narrowed member is accepted by a method parameter",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the narrowed member passed to a method",
			main.includes("sink->put(reading->value.value);"),
			true,
		),
	];
};

const CONDITIONAL_ASSIGNMENT_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const use = (reading: Reading, flag: i16) => {",
	"    if (reading.value != null) {",
	"        flag ? (reading.value = null) : (reading.value = 2.0)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkConditionalAssignmentRendersTypedTarget = () => {
	const { ast, errors } = analyze(CONDITIONAL_ASSIGNMENT_SOURCE);
	const main = generateProgram(CONDITIONAL_ASSIGNMENT_SOURCE, ast);
	return [
		expectEqual(
			"an assignment used in a conditional expression produces no type errors",
			errors.filter((error) => {
				return error.code !== "error.unusedFunction";
			}).length,
			0,
		),
		expectEqual(
			"the conditional branch assigns the bare nullable member",
			main.includes("reading->value = nullable<f32>{ true, 0.0f }"),
			true,
		),
		expectEqual(
			"the conditional branch never assigns through the narrowed '.value'",
			main.includes("reading->value.value ="),
			false,
		),
	];
};

const NESTED_CALLBACK_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const eachReader = (callback: (reading: Reading) => i16): void => { return }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null) {",
	"        eachReader((reading: Reading): i16 => { reading.value = null; return 0 })",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkNestedCallbackKeepsMemberNarrowing = () => {
	const { ast, errors } = analyze(NESTED_CALLBACK_SOURCE);
	const main = generateProgram(NESTED_CALLBACK_SOURCE, ast);
	return [
		expectEqual(
			"a nested callback binding the root does not end the outer member narrowing",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen keeps unwrapping the member across a nested callback",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

const CALL_IN_TEST_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reset = (target: Reading): boolean => { target.value = null; return true }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null && reset(reading)) {",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkCallInTestInvalidatesIfNarrowing = () => {
	const { ast, errors } = analyze(CALL_IN_TEST_SOURCE);
	const main = generateProgram(CALL_IN_TEST_SOURCE, ast);
	return [
		expectEqual(
			"a mutating call after the null check in the test ends the if narrowing",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen stops unwrapping the member when the test may have reset it",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const CALL_IN_LOGICAL_TEST_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reset = (target: Reading): boolean => { target.value = null; return true }",
	"const use = (reading: Reading) => {",
	"    if (reading.value != null && reset(reading) && take(reading.value) == 0.0) {",
	"        take(0)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkCallInTestInvalidatesLogicalRegion = () => {
	const { ast } = analyze(CALL_IN_LOGICAL_TEST_SOURCE);
	const main = generateProgram(CALL_IN_LOGICAL_TEST_SOURCE, ast);
	return expectEqual(
		"a mutating call between '&&' operands is not narrowed over",
		main.includes("take(reading->value.value);"),
		false,
	);
};

const CALL_IN_WHILE_TEST_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reset = (target: Reading): boolean => { target.value = null; return true }",
	"const use = (reading: Reading) => {",
	"    while (reading.value != null && reset(reading)) {",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"}",
	"main()",
].join("\n");

const checkCallInTestInvalidatesWhileNarrowing = () => {
	const { ast, errors } = analyze(CALL_IN_WHILE_TEST_SOURCE);
	const main = generateProgram(CALL_IN_WHILE_TEST_SOURCE, ast);
	return [
		expectEqual(
			"a mutating call after the null check in a while test ends its narrowing",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen stops unwrapping the member inside the while body",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const ALIAS_STORE_DECLARATIONS = [
	"type Reading = { value: f32 | null }",
	"type Holder = { reader: Reading }",
	"const take = (value: f32): f32 => { return value }",
];

const checkAliasStoreInvalidates = (description, parameters, bodyLines) => {
	const source = buildUseProgram(
		ALIAS_STORE_DECLARATIONS,
		parameters,
		bodyLines,
	);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			`${description}: the store invalidates the narrowed member`,
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			`${description}: codegen stops unwrapping after the store`,
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const checkAssignmentAliasStore = () => {
	return checkAliasStoreInvalidates(
		"assigning the receiver into an existing alias",
		"reading: Reading, other: Reading",
		[
			"    let alias = other",
			"    if (reading.value != null) {",
			"        alias = reading",
			"        alias.value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkFieldAliasStore = () => {
	return checkAliasStoreInvalidates(
		"assigning the receiver into an object field",
		"reading: Reading, holder: Holder",
		[
			"    if (reading.value != null) {",
			"        holder.reader = reading",
			"        holder.reader.value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkIndexAliasStore = () => {
	return checkAliasStoreInvalidates(
		"assigning the receiver into an array element",
		"reading: Reading, readers: Reading[]",
		[
			"    if (reading.value != null) {",
			"        readers[0] = reading",
			"        readers[0].value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkPriorAliasPreventsNarrowing = () => {
	return checkAliasStoreInvalidates(
		"a live alias declared before the region",
		"reading: Reading",
		[
			"    const alias = reading",
			"    if (reading.value != null) {",
			"        alias.value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkNestedPriorAliasPreventsNarrowing = () => {
	return checkAliasStoreInvalidates(
		"a live alias declared in an outer block before the region",
		"reading: Reading",
		[
			"    if (true) {",
			"        const alias = reading",
			"        if (reading.value != null) {",
			"            alias.value = null",
			"            take(reading.value)",
			"        }",
			"    }",
		],
	);
};

const DEAD_ALIAS_SOURCE = buildUseProgram(
	[
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
	],
	"reading: Reading",
	[
		"    if (true) {",
		"        const alias = reading",
		"    }",
		"    if (reading.value != null) {",
		"        take(reading.value)",
		"    }",
	],
);

const checkAliasOutOfScopeDoesNotPreventNarrowing = () => {
	const { ast, errors } = analyze(DEAD_ALIAS_SOURCE);
	const main = generateProgram(DEAD_ALIAS_SOURCE, ast);
	return [
		expectEqual(
			"an alias whose scope closed before the region does not block it",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen still unwraps the member after a dead alias",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

// A shadowing binding only hides the receiver inside its own block; the outer
// narrowing must resume after that block closes.
const SHADOW_RESUME_SOURCE = buildUseProgram(
	[
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
	],
	"reading: Reading, other: Reading",
	[
		"    if (reading.value != null) {",
		"        if (true) {",
		"            const reading = other",
		"            take(reading.value)",
		"        }",
		"        take(reading.value)",
		"    }",
	],
);

const checkShadowingResumesAfterBlock = () => {
	const { ast, errors } = analyze(SHADOW_RESUME_SOURCE);
	const main = generateProgram(SHADOW_RESUME_SOURCE, ast);
	const unwrappedReads = main.match(/take\(reading->value\.value\);/g);
	return [
		expectEqual(
			"only the read inside the shadow block mismatches; the one after resumes",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen unwraps the member again after the shadow block closes",
			Number(unwrappedReads?.length ?? 0),
			1,
		),
	];
};

const COMPOUND_ASSIGNMENT_SOURCE = buildProgram([
	"    if (reading.value != null) {",
	"        reading.value += 1.0",
	"        take(reading.value)",
	"    }",
]);

const checkCompoundAssignmentReadsValueThenEndsNarrowing = () => {
	const { ast, errors } = analyze(COMPOUND_ASSIGNMENT_SOURCE);
	const main = generateProgram(COMPOUND_ASSIGNMENT_SOURCE, ast);
	return [
		expectEqual(
			"a compound assignment to the narrowed member ends the narrowing",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen reads the unwrapped value on the compound assignment",
			main.includes("reading->value.value += 1.0;"),
			true,
		),
		expectEqual(
			"codegen keeps the nullable member after the compound assignment",
			main.includes("take(reading->value);"),
			true,
		),
	];
};

const COMPOSITE_ALIAS_DECLARATIONS = [
	"type Reading = { value: f32 | null }",
	"type Holder = { reader: Reading }",
	"type ReaderList = { items: Reading[] }",
	"const take = (value: f32): f32 => { return value }",
	"const consume = (readers: Reading[]): void => { return }",
];

const checkCompositeAliasBlocks = (description, parameters, bodyLines) => {
	const source = buildUseProgram(
		COMPOSITE_ALIAS_DECLARATIONS,
		parameters,
		bodyLines,
	);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			`${description}: the composite alias blocks the narrowed member`,
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			`${description}: codegen never unwraps the aliased member`,
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const checkArrayLiteralAliasBeforeRegion = () => {
	return checkCompositeAliasBlocks(
		"an array literal copies the receiver before the region",
		"reading: Reading",
		[
			"    const readers = [reading]",
			"    if (reading.value != null) {",
			"        readers[0].value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkObjectLiteralAliasBeforeRegion = () => {
	return checkCompositeAliasBlocks(
		"an object literal stored into an outer handle copies the receiver before the region",
		"reading: Reading, holder: Holder",
		[
			"    holder = { reader: reading }",
			"    if (reading.value != null) {",
			"        holder.reader.value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkNestedCompositeAliasBeforeRegion = () => {
	return checkCompositeAliasBlocks(
		"a nested composite literal copies the receiver before the region",
		"reading: Reading",
		[
			"    const box = { items: [reading] }",
			"    if (reading.value != null) {",
			"        box.items[0].value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkCallArgumentCompositeAliasInsideRegion = () => {
	return checkCompositeAliasBlocks(
		"passing an array literal inside the region escapes the receiver",
		"reading: Reading",
		[
			"    if (reading.value != null) {",
			"        consume([reading])",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkAssignmentAliasOuterScopeBlocksIf = () => {
	return checkCompositeAliasBlocks(
		"assigning the receiver to an outer binding in a nested if keeps the alias live",
		"reading: Reading, other: Reading",
		[
			"    let alias = other",
			"    if (other.value != null) {",
			"        alias = reading",
			"    }",
			"    if (reading.value != null) {",
			"        alias.value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

const checkAssignmentAliasOuterScopeBlocksWhile = () => {
	return checkCompositeAliasBlocks(
		"assigning the receiver to an outer binding in a while keeps the alias live",
		"reading: Reading, other: Reading, count: i16",
		[
			"    let alias = other",
			"    let index = 0",
			"    while (index < count) {",
			"        alias = reading",
			"        index += 1",
			"    }",
			"    if (reading.value != null) {",
			"        alias.value = null",
			"        take(reading.value)",
			"    }",
		],
	);
};

// A call may store the receiver it receives: `identity(reading)` hands the
// shared handle to the callee, so the narrowing must end at the call. Arguments
// evaluated before the call keep their narrowing while the root is only read.
const CALL_ARGUMENT_SOURCE = buildUseProgram(
	[
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
		"const identity = (reader: Reading): Reading => { return reader }",
	],
	"reading: Reading",
	[
		"    if (reading.value != null) {",
		"        identity(reading)",
		"        take(reading.value)",
		"    }",
	],
);

const checkCallWithReceiverArgumentInvalidates = () => {
	const { ast, errors } = analyze(CALL_ARGUMENT_SOURCE);
	const main = generateProgram(CALL_ARGUMENT_SOURCE, ast);
	return [
		expectEqual(
			"passing the receiver to a call invalidates its narrowed member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen stops unwrapping after the receiver escapes through a call",
			main.includes("take(reading->value.value);"),
			false,
		),
		expectEqual(
			"codegen keeps the nullable member after the escaping call",
			main.includes("take(reading->value);"),
			true,
		),
	];
};

const CALL_ARGUMENT_ALIAS_SOURCE = buildUseProgram(
	[
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
		"const identity = (reader: Reading): Reading => { return reader }",
	],
	"reading: Reading",
	[
		"    const copy = identity(reading)",
		"    if (reading.value != null) {",
		"        copy.value = null",
		"        take(reading.value)",
		"    }",
	],
);

const checkCallResultAliasBeforeRegion = () => {
	const { ast, errors } = analyze(CALL_ARGUMENT_ALIAS_SOURCE);
	const main = generateProgram(CALL_ARGUMENT_ALIAS_SOURCE, ast);
	return [
		expectEqual(
			"a call that returns the receiver creates a live alias before the region",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen never unwraps the member after a call-created alias",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const CALL_ARGUMENT_LEAF_SOURCE = buildUseProgram(
	[
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
		"const formatReading = (value: f32): f32 => { return value }",
	],
	"reading: Reading",
	[
		"    if (reading.value != null) {",
		"        formatReading(reading.value)",
		"        take(reading.value)",
		"    }",
	],
);

const checkCallWithLeafArgumentKeepsNarrowing = () => {
	const { ast, errors } = analyze(CALL_ARGUMENT_LEAF_SOURCE);
	const main = generateProgram(CALL_ARGUMENT_LEAF_SOURCE, ast);
	return [
		expectEqual(
			"passing the narrowed leaf to a call keeps the narrowing",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the leaf argument and the later read",
			(main.match(/reading->value\.value/g) ?? []).length,
			2,
		),
	];
};

// A copy made at the top level is alive for every later region: module scope
// has no closing brace that could have dropped the alias.
const GLOBAL_ALIAS_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const globalAlias = reading",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        globalAlias.value = null",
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

const checkGlobalAliasBlocksNarrowing = () => {
	const { ast, errors } = analyze(GLOBAL_ALIAS_SOURCE);
	const main = generateProgram(GLOBAL_ALIAS_SOURCE, ast);
	return [
		expectEqual(
			"a module-level alias of the receiver blocks the narrowing",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen never unwraps a member that a global alias can mutate",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const GLOBAL_ALIAS_LATE_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        take(reading.value)",
	"    }",
	"}",
	"const globalAlias = reading",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    globalAlias.value = null",
	"    use()",
	"}",
	"main()",
].join("\n");

const checkGlobalAliasOrderDoesNotMatter = () => {
	const { ast, errors } = analyze(GLOBAL_ALIAS_LATE_SOURCE);
	const main = generateProgram(GLOBAL_ALIAS_LATE_SOURCE, ast);
	return [
		expectEqual(
			"a module-level alias declared after the function still blocks the narrowing",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen never unwraps a member that a later global alias can mutate",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

// A closure defined before the region captures the module receiver; calling it
// inside the region may write the narrowed member.
const CAPTURED_CLOSURE_CALLED_SOURCE = [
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

const checkCapturedClosureCallInvalidates = () => {
	const { ast, errors } = analyze(CAPTURED_CLOSURE_CALLED_SOURCE);
	const main = generateProgram(CAPTURED_CLOSURE_CALLED_SOURCE, ast);
	return [
		expectEqual(
			"calling a closure that captures the receiver invalidates its member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen stops unwrapping after the captured closure call",
			main.includes("take(reading->value.value);"),
			false,
		),
		expectEqual(
			"codegen keeps the nullable member after the captured closure call",
			main.includes("take(reading->value);"),
			true,
		),
	];
};

const CAPTURED_CLOSURE_UNCALLED_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const use = () => {",
	"    if (reading.value != null) {",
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

const checkCapturedClosureNotCalledKeepsNarrowing = () => {
	const { ast, errors } = analyze(CAPTURED_CLOSURE_UNCALLED_SOURCE);
	const main = generateProgram(CAPTURED_CLOSURE_UNCALLED_SOURCE, ast);
	return [
		expectEqual(
			"a capturing closure that is never called does not invalidate the member",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen keeps unwrapping when the capturing closure is not called",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

// A call that neither receives the receiver nor runs a capturing closure must
// not end the narrowing: the checker keeps the ergonomics of a plain log.
const UNRELATED_CALL_SOURCE = buildUseProgram(
	[
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
		"const log = (message: string): void => { return }",
	],
	"reading: Reading",
	[
		"    if (reading.value != null) {",
		'        log("ok")',
		"        take(reading.value)",
		"    }",
	],
);

const checkUnrelatedCallKeepsNarrowing = () => {
	const { ast, errors } = analyze(UNRELATED_CALL_SOURCE);
	const main = generateProgram(UNRELATED_CALL_SOURCE, ast);
	return [
		expectEqual(
			"an unrelated call preserves the narrowed member",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen still unwraps the member after an unrelated call",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

// A capturing closure that only reads the receiver is not a write: calling it
// keeps the narrowing, so the analysis does not reject safe reads.
const CAPTURED_READER_CALLED_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const peek = (): f32 | null => {",
	"    return reading.value",
	"}",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        peek()",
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

const checkCapturedReaderCallKeepsNarrowing = () => {
	const { ast, errors } = analyze(CAPTURED_READER_CALLED_SOURCE);
	const main = generateProgram(CAPTURED_READER_CALLED_SOURCE, ast);
	return [
		expectEqual(
			"calling a closure that only reads the receiver keeps the narrowing",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the member after a read-only captured closure call",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

// A callback parameter has a function type but no tracked target: invoking it
// inside the region may run a closure that writes the receiver, so the call is
// an escape.
const CALLBACK_PARAMETER_SOURCE = [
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
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    each(clear)",
	"}",
	"main()",
].join("\n");

const checkCallbackParameterInvalidatesMember = () => {
	const { ast, errors } = analyze(CALLBACK_PARAMETER_SOURCE);
	const main = generateProgram(CALLBACK_PARAMETER_SOURCE, ast);
	return [
		expectEqual(
			"invoking a function-typed parameter invalidates the captured member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after an indirect callback call",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

// A function-typed field resolves to the function stored in the literal:
// `holder.clear` is the tracked `clear` closure, so calling it invalidates.
const FUNCTION_FIELD_SOURCE = [
	"type Reading = { value: f32 | null }",
	"type Holder = { clear: () => void }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const holder: Holder = { clear: clear }",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        holder.clear()",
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

const checkFunctionFieldCallInvalidatesMember = () => {
	const { ast, errors } = analyze(FUNCTION_FIELD_SOURCE);
	const main = generateProgram(FUNCTION_FIELD_SOURCE, ast);
	return [
		expectEqual(
			"calling a function-typed field that stores a writer invalidates the member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after a function-field call",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

// Passing an alias of a tracked writer as a callback escapes the receiver even
// though the callee does not invoke it directly in its own body.
const FUNCTION_ALIAS_ARGUMENT_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const reset = clear",
	"const each = (callback: () => void): void => {",
	"    if (reading.value != null) {",
	"        callback()",
	"        take(reading.value)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    each(reset)",
	"}",
	"main()",
].join("\n");

const checkFunctionAliasArgumentInvalidatesMember = () => {
	const { ast, errors } = analyze(FUNCTION_ALIAS_ARGUMENT_SOURCE);
	const main = generateProgram(FUNCTION_ALIAS_ARGUMENT_SOURCE, ast);
	return [
		expectEqual(
			"an alias of a tracked writer passed as a callback invalidates the member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after an aliased callback escapes",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

// Handing the writer directly to a callback runner at the call site is the
// escape the closure analysis is expected to catch.
const CALLBACK_ARGUMENT_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const clear = () => {",
	"    reading.value = null",
	"}",
	"const each = (callback: () => void): void => { return }",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        each(clear)",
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

const checkCallbackArgumentInvalidatesMember = () => {
	const { ast, errors } = analyze(CALLBACK_ARGUMENT_SOURCE);
	const main = generateProgram(CALLBACK_ARGUMENT_SOURCE, ast);
	return [
		expectEqual(
			"passing a tracked writer as a callback argument invalidates the member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after the writer escapes as a callback",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const buildWrapperSource = (declarations, callName) => {
	return [
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
		"const reading: Reading = { value: null }",
		"const clear = () => {",
		"    reading.value = null",
		"}",
		...declarations,
		"const use = () => {",
		"    if (reading.value != null) {",
		`        ${callName}()`,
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
};

const WRAPPER_SIMPLE_SOURCE = buildWrapperSource(
	["const wrapper = () => {", "    clear()", "}"],
	"wrapper",
);

const WRAPPER_DOUBLE_SOURCE = buildWrapperSource(
	[
		"const step1 = () => {",
		"    clear()",
		"}",
		"const step2 = () => {",
		"    step1()",
		"}",
	],
	"step2",
);

const WRAPPER_NESTED_SOURCE = buildWrapperSource(
	[
		"const inner = () => {",
		"    clear()",
		"}",
		"const middle = () => {",
		"    inner()",
		"}",
		"const outer = () => {",
		"    middle()",
		"}",
	],
	"outer",
);

const checkWrapperFunctionWriteInvalidatesMember = () => {
	const { ast, errors } = analyze(WRAPPER_SIMPLE_SOURCE);
	const main = generateProgram(WRAPPER_SIMPLE_SOURCE, ast);
	return [
		expectEqual(
			"a wrapper that invokes a captured writer invalidates the member",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after a wrapper call",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const checkDoubleHopFunctionWriteInvalidatesMember = () => {
	const { ast, errors } = analyze(WRAPPER_DOUBLE_SOURCE);
	const main = generateProgram(WRAPPER_DOUBLE_SOURCE, ast);
	return [
		expectEqual(
			"a two-hop wrapper chain inherits the captured write",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after a two-hop wrapper call",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

const checkNestedWrapperFunctionWriteInvalidatesMember = () => {
	const { ast, errors } = analyze(WRAPPER_NESTED_SOURCE);
	const main = generateProgram(WRAPPER_NESTED_SOURCE, ast);
	return [
		expectEqual(
			"a nested wrapper chain inherits the captured write transitively",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after a nested wrapper call",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

// Returning the receiver from a helper hands out an alias: writing through it
// invalidates the narrowed member, just like `const alias = reading`.
const RETURNED_RECEIVER_SOURCE = [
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

const checkReturnedReceiverAliasInvalidatesMember = () => {
	const { ast, errors } = analyze(RETURNED_RECEIVER_SOURCE);
	const main = generateProgram(RETURNED_RECEIVER_SOURCE, ast);
	return [
		expectEqual(
			"a helper that returns the receiver creates a mutating alias",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after a returned-receiver alias",
			main.includes("take(reading->value.value);"),
			false,
		),
	];
};

// A helper that returns an unrelated value must not block the narrowing: this
// is the precision guard that keeps the return analysis from over-invalidating.
const RETURNED_NON_RECEIVER_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const getNumber = (): f32 => {",
	"    return 0",
	"}",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        const number = getNumber()",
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

const checkReturnedNonReceiverKeepsMemberNarrowing = () => {
	const { ast, errors } = analyze(RETURNED_NON_RECEIVER_SOURCE);
	const main = generateProgram(RETURNED_NON_RECEIVER_SOURCE, ast);
	return [
		expectEqual(
			"a helper that does not return the receiver preserves the member narrowing",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen still unwraps the member after an unrelated return value",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

// A function-typed field holding a pure inline closure is analyzed on the spot:
// it writes only its own parameter, so it does not escape the receiver.
const PURE_FUNCTION_FIELD_SOURCE = [
	"type Reading = { value: f32 | null }",
	"type Reset = { run: (value: u8) => u8 }",
	"const take = (value: f32): f32 => { return value }",
	"const reading: Reading = { value: null }",
	"const reset: Reset = {",
	"    run: (value: u8): u8 => {",
	"        return value",
	"    }",
	"}",
	"const use = () => {",
	"    if (reading.value != null) {",
	"        reset.run(0 as u8)",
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

const checkPureFunctionFieldKeepsMemberNarrowing = () => {
	const { ast, errors } = analyze(PURE_FUNCTION_FIELD_SOURCE);
	const main = generateProgram(PURE_FUNCTION_FIELD_SOURCE, ast);
	return [
		expectEqual(
			"a pure inline closure in a function field does not invalidate the member",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen still unwraps the member after a pure function-field call",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

// A narrowed member is a non-null value; a nullable parameter accepts it just
// like the identifier path, without reporting a mismatch against `f32 | null`.
const NULLABLE_PARAMETER_SOURCE = [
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

const checkNarrowedMemberIntoNullableParameter = () => {
	const { ast, errors } = analyze(NULLABLE_PARAMETER_SOURCE);
	const main = generateProgram(NULLABLE_PARAMETER_SOURCE, ast);
	return [
		expectEqual(
			"a narrowed member is accepted by a nullable parameter",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the narrowed member passed to a nullable parameter",
			main.includes("takeNullable(reading->value.value);"),
			true,
		),
	];
};

// B-1..B-6 convergence cases: a function field that may have been mutated, a
// container alias / nested literal, a writer that mutates through an internal
// alias, a shadowed binding, a helper that returns its parameter, and an object
// holding a writer passed to a call must all invalidate the narrowed member.
const buildEscapeProgram = (extraDeclarations, escapeLines) => {
	return [
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
		"const reading: Reading = { value: null }",
		...extraDeclarations,
		"const use = () => {",
		"    if (reading.value != null) {",
		...escapeLines,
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
};

// The same fixture without the escape lines narrows and unwraps the member.
// Asserting it in every escape case keeps the absence assertions sensitive: a
// broken narrowing pipeline would fail the control instead of passing silently.
const buildEscapeSource = (extraDeclarations, escapeLines) => {
	return {
		source: buildEscapeProgram(extraDeclarations, escapeLines),
		controlSource: buildEscapeProgram(extraDeclarations, []),
	};
};

// Same shape, but the narrowed function takes parameters so a receiver can be a
// parameter whose declared type (not its concrete value) declares the member.
const buildParameterEscapeProgram = (
	extraDeclarations,
	parameterList,
	escapeLines,
) => {
	return [
		"type Reading = { value: f32 | null }",
		"const take = (value: f32): f32 => { return value }",
		"const reading: Reading = { value: null }",
		...extraDeclarations,
		`const use = (${parameterList}) => {`,
		"    if (reading.value != null) {",
		...escapeLines,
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
};

const buildParameterEscapeSource = (
	extraDeclarations,
	parameterList,
	escapeLines,
) => {
	return {
		source: buildParameterEscapeProgram(
			extraDeclarations,
			parameterList,
			escapeLines,
		),
		controlSource: buildParameterEscapeProgram(
			extraDeclarations,
			parameterList,
			[],
		),
	};
};

const checkMemberEscape = (label, fixture) => {
	const { ast, errors } = analyze(fixture.source);
	const main = generateProgram(fixture.source, ast);
	const control = analyze(fixture.controlSource);
	const controlMain = generateProgram(fixture.controlSource, control.ast);
	return [
		expectEqual(
			`${label} invalidates the narrowed member`,
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			`${label} stops codegen from unwrapping the member`,
			main.includes("take(reading->value.value);"),
			false,
		),
		expectEqual(
			`${label} control fixture keeps the narrowed member`,
			countArgumentMismatches(control.errors),
			0,
		),
		expectEqual(
			`${label} control fixture unwraps the member`,
			controlMain.includes("take(reading->value.value);"),
			true,
		),
	];
};

const FIELD_MUTATED_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { run: quiet }",
	],
	["        holder.run = clear", "        holder.run()"],
);

const OBJECT_REASSIGNED_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"let holder: Holder = { run: quiet }",
	],
	["        holder = { run: clear }", "        holder.run()"],
);

const ALIAS_CONTAINER_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { run: clear }",
	],
	["        const h2 = holder", "        h2.run()"],
);

const NESTED_OBJECT_SOURCE = buildEscapeSource(
	[
		"type Inner = { run: () => void }",
		"type Holder = { nested: Inner }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { nested: { run: clear } }",
	],
	["        holder.nested.run()"],
);

const INTERNAL_ALIAS_WRITER_SOURCE = buildEscapeSource(
	[
		"const clear = () => {",
		"    const alias = reading",
		"    alias.value = null",
		"}",
	],
	["        clear()"],
);

const SHADOWED_BINDING_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { run: clear }",
		"const other = () => {",
		"    const holder: Holder = { run: quiet }",
		"    return holder",
		"}",
	],
	["        holder.run()"],
);

const CHAINED_RETURN_SOURCE = buildEscapeSource(
	[
		"const getReader = (): Reading => { return reading }",
		"const identity = (reader: Reading): Reading => { return reader }",
	],
	["        const b = identity(getReader())", "        b.value = null"],
);

// A helper that returns its own parameter forwards the alias of its argument:
// `kill(identity(getReader()))` hands `getReader()`'s root to `kill`, whose
// parameter writes the receiver, so the narrowed member must be invalidated.
const RETURNED_ALIAS_ARGUMENT_SOURCE = buildEscapeSource(
	[
		"const getReader = (): Reading => { return reading }",
		"const identity = (reader: Reading): Reading => { return reader }",
		"const kill = (target: Reading): void => { target.value = null }",
	],
	["        kill(identity(getReader()))"],
);

// A helper that returns an unrelated scalar does not forward the receiver: the
// argument to the outer call is a value copy, so the narrowing survives.
const UNRELATED_RETURN_ARGUMENT_SOURCE = buildEscapeSource(
	[
		"const getCount = (): f32 => { return 0 }",
		"const logCount = (value: f32): void => { return }",
	],
	["        logCount(getCount())"],
);

// A container alias whose function field is overwritten after a first call
// makes the stored value stale: `h2.run = clear` then `holder.run()` runs the
// writer even though the mutation was recorded on the alias spelling.
const ALIAS_FIELD_STORE_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { run: quiet }",
	],
	[
		"        const h2 = holder",
		"        h2.run = clear",
		"        holder.run()",
	],
);

// A function that writes a field of its parameter mutates the argument at the
// call site: `install(holder)` stores `clear` in `holder.run`, so the later
// `holder.run()` must not trust the value written before the call.
const INSTALLED_WRITER_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { run: quiet }",
		"const install = (target: Holder): void => { target.run = clear }",
	],
	["        install(holder)", "        holder.run()"],
);

const OBJECT_WITH_WRITER_ARGUMENT_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { run: clear }",
		"const invoke = (target: Holder): void => { target.run() }",
	],
	["        invoke(holder)"],
);

// B-8: an inline closure that returns a module receiver hands out an alias just
// like a named helper. Passing its result to a mutating call escapes the
// receiver, and storing it in a binding creates a live alias.
const INLINE_CLOSURE_RETURN_SOURCE = buildEscapeSource(
	[
		"type Getter = { read: () => Reading }",
		"const killer = (target: Reading): void => { target.value = null }",
		"const holder: Getter = { read: () => { return reading } }",
	],
	["        killer(holder.read())"],
);

const INLINE_CLOSURE_ALIAS_SOURCE = buildEscapeSource(
	[
		"type Getter = { read: () => Reading }",
		"const holder: Getter = { read: () => { return reading } }",
	],
	["        const alias = holder.read()", "        alias.value = null"],
);

// B-9: a receiver selected by a conditional/logical expression is still handed
// to the call, so both branches escape like a direct argument. The call variant
// covers a helper invoked inside a branch.
const CONDITIONAL_ARGUMENT_SOURCE = buildEscapeSource(
	[
		"const other: Reading = { value: null }",
		"const flag: boolean = true",
		"const kill = (target: Reading): void => { target.value = null }",
	],
	["        kill(flag ? reading : other)"],
);

const CONDITIONAL_CALL_ARGUMENT_SOURCE = buildEscapeSource(
	[
		"const other: Reading = { value: null }",
		"const flag: boolean = true",
		"const getReader = (): Reading => { return reading }",
		"const kill = (target: Reading): void => { target.value = null }",
	],
	["        kill(flag ? getReader() : other)"],
);

// B-10: a binding that aliases a nested container (`const inner = holder.nested`)
// shares the writer storage, so storing a writer through the alias makes the
// later `holder.nested.run()` run it.
const NESTED_CONTAINER_ALIAS_SOURCE = buildEscapeSource(
	[
		"type Inner = { run: () => void }",
		"type Holder = { nested: Inner }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { nested: { run: quiet } }",
	],
	[
		"        const inner = holder.nested",
		"        inner.run = clear",
		"        holder.nested.run()",
	],
);

// The alias relation is transitive: `a` aliases `holder.nested` and `b` aliases
// `a`, so storing a writer through `b` reaches the same storage as
// `holder.nested.run()`. Both spellings of the chain must invalidate.
const TRANSITIVE_CONTAINER_ALIAS_SOURCE = buildEscapeSource(
	[
		"type Inner = { run: () => void }",
		"type Holder = { nested: Inner }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { nested: { run: quiet } }",
	],
	[
		"        const a = holder.nested",
		"        const b = a",
		"        b.run = clear",
		"        holder.nested.run()",
	],
);

const TRANSITIVE_PREFIX_ALIAS_SOURCE = buildEscapeSource(
	[
		"type Inner = { run: () => void }",
		"type Holder = { nested: Inner }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { nested: { run: quiet } }",
	],
	[
		"        const a = holder",
		"        const b = a.nested",
		"        b.run = clear",
		"        holder.nested.run()",
	],
);

// `??` selects one of its operands like `&&`/`||`: whichever side runs is handed
// to the call, so the receiver escapes and the narrowed member must end.
const NULLISH_ARGUMENT_SOURCE = buildEscapeSource(
	[
		"const other: Reading = { value: null }",
		"const kill = (target: Reading): void => { target.value = null }",
	],
	["        kill(reading ?? other)"],
);

const NULLISH_ALIAS_SOURCE = buildEscapeSource(
	["const other: Reading = { value: null }"],
	["        const alias = reading ?? other", "        alias.value = null"],
);

// An `as` cast is the same handle as its operand: passing or storing the cast
// receiver aliases the original, so a write through it invalidates the member.
const CAST_ARGUMENT_SOURCE = buildEscapeSource(
	["const kill = (target: Reading): void => { target.value = null }"],
	["        kill(reading as Reading)"],
);

const CAST_ALIAS_SOURCE = buildEscapeSource(
	[],
	["        const alias = reading as Reading", "        alias.value = null"],
);

const checkFieldMutationInvalidatesMember = () => {
	return checkMemberEscape("mutating the function field", FIELD_MUTATED_SOURCE);
};

const checkObjectReassignmentInvalidatesMember = () => {
	return checkMemberEscape(
		"reassigning the container object",
		OBJECT_REASSIGNED_SOURCE,
	);
};

const checkContainerAliasInvalidatesMember = () => {
	return checkMemberEscape("a container alias", ALIAS_CONTAINER_SOURCE);
};

const checkNestedObjectFieldInvalidatesMember = () => {
	return checkMemberEscape("a nested object field", NESTED_OBJECT_SOURCE);
};

const checkInternalAliasWriterInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer that mutates through an internal alias",
		INTERNAL_ALIAS_WRITER_SOURCE,
	);
};

const checkShadowedBindingInvalidatesMember = () => {
	return checkMemberEscape(
		"a shadowed binding that does not hide the writer",
		SHADOWED_BINDING_SOURCE,
	);
};

const checkChainedReturnAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"a helper that returns its parameter",
		CHAINED_RETURN_SOURCE,
	);
};

const checkReturnedAliasArgumentInvalidatesMember = () => {
	return checkMemberEscape(
		"a returned alias passed as an argument",
		RETURNED_ALIAS_ARGUMENT_SOURCE,
	);
};

const checkUnrelatedReturnKeepsMemberNarrowing = () => {
	const { ast, errors } = analyze(UNRELATED_RETURN_ARGUMENT_SOURCE.source);
	const main = generateProgram(UNRELATED_RETURN_ARGUMENT_SOURCE.source, ast);
	return [
		expectEqual(
			"passing an unrelated returned scalar keeps the narrowed member",
			countArgumentMismatches(errors),
			0,
		),
		expectEqual(
			"codegen unwraps the member after an unrelated returned scalar",
			main.includes("take(reading->value.value);"),
			true,
		),
	];
};

const checkAliasFieldStoreInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer stored through a container alias",
		ALIAS_FIELD_STORE_SOURCE,
	);
};

const checkInstalledWriterInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer installed into a container field",
		INSTALLED_WRITER_SOURCE,
	);
};

const checkObjectWithWriterArgumentInvalidatesMember = () => {
	return checkMemberEscape(
		"an object carrying a writer passed to a call",
		OBJECT_WITH_WRITER_ARGUMENT_SOURCE,
	);
};

const checkInlineClosureReturnInvalidatesMember = () => {
	return checkMemberEscape(
		"an inline closure that returns the receiver",
		INLINE_CLOSURE_RETURN_SOURCE,
	);
};

const checkInlineClosureAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"an alias taken from an inline closure return",
		INLINE_CLOSURE_ALIAS_SOURCE,
	);
};

const checkConditionalArgumentInvalidatesMember = () => {
	return checkMemberEscape(
		"a receiver selected by a conditional expression",
		CONDITIONAL_ARGUMENT_SOURCE,
	);
};

const checkConditionalCallArgumentInvalidatesMember = () => {
	return checkMemberEscape(
		"a receiver returned by a call inside a conditional expression",
		CONDITIONAL_CALL_ARGUMENT_SOURCE,
	);
};

const checkNestedContainerAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer stored through an alias of a nested container",
		NESTED_CONTAINER_ALIAS_SOURCE,
	);
};

const checkTransitiveContainerAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer stored through a transitive alias of a nested container",
		TRANSITIVE_CONTAINER_ALIAS_SOURCE,
	);
};

const checkTransitivePrefixAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer stored through a transitive alias of a container prefix",
		TRANSITIVE_PREFIX_ALIAS_SOURCE,
	);
};

const checkNullishArgumentInvalidatesMember = () => {
	return checkMemberEscape(
		"a receiver selected by a nullish-coalescing expression",
		NULLISH_ARGUMENT_SOURCE,
	);
};

const checkNullishAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"an alias taken from a nullish-coalescing expression",
		NULLISH_ALIAS_SOURCE,
	);
};

const checkCastArgumentInvalidatesMember = () => {
	return checkMemberEscape(
		"a cast receiver passed to a mutating call",
		CAST_ARGUMENT_SOURCE,
	);
};

const checkCastAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"an alias taken from a cast receiver",
		CAST_ALIAS_SOURCE,
	);
};

// MT-26: a container with a function field passed to a call through `?:` or
// `??` is still handed to the callee, so the writer stored in either branch
// escapes. The callee is deliberately pure (`store` does nothing): the only way
// this fixture invalidates is the conditional argument being descended into and
// its container's capturing writer being resolved, which isolates the sensitivity
// of the `?:`/`??` collection from the callee's own wildcard writes.
const SELECTED_CONTAINER_DECLARATIONS = [
	"type Holder = { run: () => void }",
	"const quiet = () => { return }",
	"const clear = () => { reading.value = null }",
	"const holderA: Holder = { run: clear }",
	"const holderB: Holder = { run: quiet }",
	"const store = (target: Holder): void => { return }",
	"const flag: boolean = true",
];

const SELECTED_CONTAINER_ARGUMENT_SOURCE = buildEscapeSource(
	SELECTED_CONTAINER_DECLARATIONS,
	["        store(flag ? holderA : holderB)"],
);

const checkSelectedContainerArgumentInvalidatesMember = () => {
	return checkMemberEscape(
		"a container selected by a conditional argument",
		SELECTED_CONTAINER_ARGUMENT_SOURCE,
	);
};

const SELECTED_CONTAINER_NULLISH_SOURCE = buildEscapeSource(
	SELECTED_CONTAINER_DECLARATIONS,
	["        store(holderA ?? holderB)"],
);

const checkSelectedContainerNullishInvalidatesMember = () => {
	return checkMemberEscape(
		"a container selected by a nullish-coalescing argument",
		SELECTED_CONTAINER_NULLISH_SOURCE,
	);
};

// MT-26: the receiver of a method call can itself be selected by a conditional.
// Both branch literals are collected, so the writer stored in either branch is
// found and the call invalidates.
const SELECTED_CONTAINER_RECEIVER_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const clear = () => { reading.value = null }",
		"const holderA: Holder = { run: clear }",
		"const holderB: Holder = { run: clear }",
		"const flag: boolean = true",
	],
	["        (flag ? holderA : holderB).run()"],
);

const checkSelectedContainerReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on a conditionally selected container",
		SELECTED_CONTAINER_RECEIVER_SOURCE,
	);
};

// MT-27: an alias reassigned before the write holds the receiver even though its
// declaration initialized it with another binding. The write through the alias
// is a write of the receiver.
const REASSIGNED_ALIAS_DECLARATIONS = [
	"const fallback: Reading = { value: null }",
	"const clear = () => {",
	"    let alias = fallback",
	"    alias = reading",
	"    alias.value = null",
	"}",
];

const REASSIGNED_ALIAS_SOURCE = buildEscapeSource(
	REASSIGNED_ALIAS_DECLARATIONS,
	["        clear()"],
);

const checkReassignedAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer that reassigns its alias to the receiver",
		REASSIGNED_ALIAS_SOURCE,
	);
};

// MT-27: an alias chain longer than MAX_ALIAS_RESOLVE_DEPTH cannot be fully
// resolved, so it must widen to a wildcard and invalidate instead of being
// dropped as a local.
const DEEP_ALIAS_DECLARATIONS = [
	"const clear = () => {",
	"    const a1 = reading",
	...Array.from({ length: 19 }, (_, index) => {
		return `    const a${index + 2} = a${index + 1}`;
	}),
	"    a20.value = null",
	"}",
];

const DEEP_ALIAS_SOURCE = buildEscapeSource(DEEP_ALIAS_DECLARATIONS, [
	"        clear()",
]);

const checkDeepAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer whose alias chain exceeds the resolution depth",
		DEEP_ALIAS_SOURCE,
	);
};

// MT-29: a closure that captures the receiver and runs after the check through
// an unprovable function field. The concrete function stored in a parameter's
// field cannot be proven safe, so the call is a fail-closed escape even when the
// argument carries a pure closure.
const CAPTURED_CLOSURE_CONTAINER_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const quiet = () => { return }",
		"const holderA: Holder = { run: quiet }",
		"const invoke = (target: Holder): void => { target.run(); return }",
	],
	["        invoke(holderA)"],
);

const checkCapturedClosureContainerInvalidatesMember = () => {
	return checkMemberEscape(
		"a closure run through an unprovable container field",
		CAPTURED_CLOSURE_CONTAINER_SOURCE,
	);
};

// B1: an alias reassigned to a call after it already held a candidate must widen
// to a wildcard. The call may return the receiver, so a write through the alias
// reaches `reading.value` even though the earlier candidate pointed elsewhere.
const REASSIGNED_CALL_ALIAS_DECLARATIONS = [
	"const fallback: Reading = { value: null }",
	"const getReader = (): Reading => { return reading }",
	"const clear = () => {",
	"    let alias = fallback",
	"    alias = getReader()",
	"    alias.value = null",
	"}",
];

const REASSIGNED_CALL_ALIAS_SOURCE = buildEscapeSource(
	REASSIGNED_CALL_ALIAS_DECLARATIONS,
	["        clear()"],
);

// B1: same widening for a call made through a member (`box.reader()`).
const REASSIGNED_MEMBER_CALL_ALIAS_DECLARATIONS = [
	"type Box = { reader: () => Reading }",
	"const fallback: Reading = { value: null }",
	"const box: Box = { reader: () => { return reading } }",
	"const clear = () => {",
	"    let alias = fallback",
	"    alias = box.reader()",
	"    alias.value = null",
	"}",
];

const REASSIGNED_MEMBER_CALL_ALIAS_SOURCE = buildEscapeSource(
	REASSIGNED_MEMBER_CALL_ALIAS_DECLARATIONS,
	["        clear()"],
);

// B1: a conditional whose branch is a call is also untraceable, even with a
// traceable sibling branch and a prior candidate.
const REASSIGNED_CONDITIONAL_ALIAS_DECLARATIONS = [
	"const fallback: Reading = { value: null }",
	"const getReader = (): Reading => { return reading }",
	"const flag: boolean = true",
	"const clear = () => {",
	"    let alias = fallback",
	"    alias = flag ? getReader() : fallback",
	"    alias.value = null",
	"}",
];

const REASSIGNED_CONDITIONAL_ALIAS_SOURCE = buildEscapeSource(
	REASSIGNED_CONDITIONAL_ALIAS_DECLARATIONS,
	["        clear()"],
);

// B2: a conditional receiver whose branches are parameters typed `Holder`
// declares the function member `run`, but its concrete value is not tracked.
// It cannot be proven safe, so the call is a fail-closed escape.
const CONDITIONAL_PARAMETER_RECEIVER_DECLARATIONS = [
	"type Holder = { run: () => void }",
	"const clear = () => { reading.value = null }",
	"const flag: boolean = true",
];

const CONDITIONAL_PARAMETER_RECEIVER_SOURCE = buildParameterEscapeSource(
	CONDITIONAL_PARAMETER_RECEIVER_DECLARATIONS,
	"holderParamA: Holder, holderParamB: Holder",
	["        (flag ? holderParamA : holderParamB).run()"],
);

// B2: the same opaque receiver selected with `??`.
const NULLISH_PARAMETER_RECEIVER_SOURCE = buildParameterEscapeSource(
	CONDITIONAL_PARAMETER_RECEIVER_DECLARATIONS,
	"holderParamA: Holder, holderParamB: Holder",
	["        (holderParamA ?? holderParamB).run()"],
);

// B2: a traceable literal branch next to an opaque parameter branch must not
// make the call trust the literal's pure writer.
const MIXED_SELECTION_RECEIVER_DECLARATIONS = [
	"type Holder = { run: () => void }",
	"const quiet = () => { return }",
	"const holderQuiet: Holder = { run: quiet }",
	"const flag: boolean = true",
];

const MIXED_SELECTION_RECEIVER_SOURCE = buildParameterEscapeSource(
	MIXED_SELECTION_RECEIVER_DECLARATIONS,
	"holderParam: Holder",
	["        (flag ? holderQuiet : holderParam).run()"],
);

// B2: a branch that is a call whose declared return type has the function member.
const CALL_BRANCH_RECEIVER_DECLARATIONS = [
	"type Holder = { run: () => void }",
	"const clear = () => { reading.value = null }",
	"const holderB: Holder = { run: clear }",
	"const getHolder = (): Holder => { return holderB }",
	"const flag: boolean = true",
];

const CALL_BRANCH_RECEIVER_SOURCE = buildEscapeSource(
	CALL_BRANCH_RECEIVER_DECLARATIONS,
	["        (flag ? getHolder() : holderB).run()"],
);

// B3: the writer is installed through a local alias of the parameter, so the
// write target is `alias.run` while the mutation lands on `holder.run`.
const INSTALLED_ALIAS_WRITER_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const quiet = () => { return }",
		"const clear = () => { reading.value = null }",
		"const holder: Holder = { run: quiet }",
		"const install = (target: Holder): void => {",
		"    const alias = target",
		"    alias.run = clear",
		"}",
	],
	["        install(holder)", "        holder.run()"],
);

// B4: the receiver is stored in a member path inside the called function, so the
// alias target is `box.reader` (not an identifier) and the later write through
// that path reaches `reading.value`.
const MEMBER_TARGET_ALIAS_DECLARATIONS = [
	"type Box = { reader: Reading }",
	"const fallback: Reading = { value: null }",
	"const box: Box = { reader: fallback }",
	"const clear = () => {",
	"    box.reader = reading",
	"    box.reader.value = null",
	"}",
];

const MEMBER_TARGET_ALIAS_SOURCE = buildEscapeSource(
	MEMBER_TARGET_ALIAS_DECLARATIONS,
	["        clear()"],
);

// MT-29: a closure that genuinely captures the receiver and is carried in a
// container passed to a pure callee. The invalidation must come from resolving
// the captured writer, not from the callee's own wildcard.
const CAPTURED_CLOSURE_CONTAINER_CAPTURING_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const clear = () => { reading.value = null }",
		"const holderA: Holder = { run: clear }",
		"const store = (target: Holder): void => { return }",
	],
	["        store(holderA)"],
);

const checkReassignedCallAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"an alias reassigned to a call after a prior candidate",
		REASSIGNED_CALL_ALIAS_SOURCE,
	);
};

const checkReassignedMemberCallAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"an alias reassigned to a member call after a prior candidate",
		REASSIGNED_MEMBER_CALL_ALIAS_SOURCE,
	);
};

const checkReassignedConditionalAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"an alias reassigned to a conditional call after a prior candidate",
		REASSIGNED_CONDITIONAL_ALIAS_SOURCE,
	);
};

const checkConditionalParameterReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on a conditionally selected parameter receiver",
		CONDITIONAL_PARAMETER_RECEIVER_SOURCE,
	);
};

const checkNullishParameterReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on a nullish-selected parameter receiver",
		NULLISH_PARAMETER_RECEIVER_SOURCE,
	);
};

const checkMixedSelectionReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call mixing a literal and an opaque parameter receiver",
		MIXED_SELECTION_RECEIVER_SOURCE,
	);
};

const checkCallBranchReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call whose receiver branch is a typed call",
		CALL_BRANCH_RECEIVER_SOURCE,
	);
};

const checkInstalledAliasWriterInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer installed through a parameter alias",
		INSTALLED_ALIAS_WRITER_SOURCE,
	);
};

const checkMemberTargetAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"an alias whose target is a member path",
		MEMBER_TARGET_ALIAS_SOURCE,
	);
};

const checkCapturedClosureContainerCapturingInvalidatesMember = () => {
	return checkMemberEscape(
		"a capturing closure carried in a container passed to a pure callee",
		CAPTURED_CLOSURE_CONTAINER_CAPTURING_SOURCE,
	);
};

// MT-26: `as` leaves the underlying handle unchanged, so a cast receiver must
// resolve exactly like its operand, both as a branch of a selection and as a
// direct receiver. The declared type (`Holder`) still declares the function
// member, so the guard cuts even when the concrete value is not a literal.
const AS_RECEIVER_DECLARATIONS = [
	"type Holder = { run: () => void }",
	"const quiet = () => { return }",
	"const clear = () => { reading.value = null }",
	"const holderA: Holder = { run: clear }",
	"const holderB: Holder = { run: quiet }",
	"const getHolder = (): Holder => { return holderB }",
	"const flag: boolean = true",
];

const AS_SELECTED_RECEIVER_SOURCE = buildEscapeSource(
	AS_RECEIVER_DECLARATIONS,
	["        (flag ? (holderA as Holder) : (holderB as Holder)).run()"],
);

const AS_MIXED_RECEIVER_SOURCE = buildEscapeSource(AS_RECEIVER_DECLARATIONS, [
	"        (flag ? (holderA as Holder) : { run: quiet }).run()",
]);

const AS_DIRECT_RECEIVER_SOURCE = buildEscapeSource(AS_RECEIVER_DECLARATIONS, [
	"        (holderA as Holder).run()",
]);

const AS_CALL_RECEIVER_SOURCE = buildEscapeSource(AS_RECEIVER_DECLARATIONS, [
	"        (getHolder() as Holder).run()",
]);

const AS_NULLISH_RECEIVER_SOURCE = buildEscapeSource(AS_RECEIVER_DECLARATIONS, [
	"        ((holderA as Holder) ?? (holderB as Holder)).run()",
]);

const checkAsSelectedReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on cast branches of a conditional",
		AS_SELECTED_RECEIVER_SOURCE,
	);
};

const checkAsMixedReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on a cast branch and an inline literal",
		AS_MIXED_RECEIVER_SOURCE,
	);
};

const checkAsDirectReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on a cast receiver",
		AS_DIRECT_RECEIVER_SOURCE,
	);
};

const checkAsCallReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on a cast call receiver",
		AS_CALL_RECEIVER_SOURCE,
	);
};

const checkAsNullishReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on cast nullish branches",
		AS_NULLISH_RECEIVER_SOURCE,
	);
};

// MT-29: a wrapper that invokes an inline writer stored in a container field
// must inherit that inline closure's writes, so calling the wrapper inside the
// region invalidates the narrowed member exactly like a direct call.
const INLINE_WRITER_WRAPPER_SOURCE = buildEscapeSource(
	[
		"type Holder = { run: () => void }",
		"const holder: Holder = { run: () => { reading.value = null } }",
		"const step = () => { holder.run() }",
	],
	["        step()"],
);

const checkInlineWriterWrapperInvalidatesMember = () => {
	return checkMemberEscape(
		"a wrapper that invokes an inline writer field",
		INLINE_WRITER_WRAPPER_SOURCE,
	);
};

// MT-27 array variant: storing the receiver into an indexed lvalue aliases the
// receiver through the array root, so a later write through the element reaches
// the narrowed member.
const INDEX_TARGET_ALIAS_SOURCE = buildEscapeSource(
	[
		"const bag: Reading[] = []",
		"const clear = (items: Reading[]) => {",
		"    items[0] = reading",
		"    items[0].value = null",
		"}",
	],
	["        clear(bag)"],
);

const checkIndexTargetAliasInvalidatesMember = () => {
	return checkMemberEscape(
		"a writer that aliases the receiver through an indexed target",
		INDEX_TARGET_ALIAS_SOURCE,
	);
};

// A receiver of a nested member type (`transport.holder`, a `Holder` field of
// `Transport`) declares the function member, so a call through it is a
// fail-closed escape even when the concrete value is an opaque parameter.
const NESTED_MEMBER_RECEIVER_DECLARATIONS = [
	"type Holder = { run: () => void }",
	"type Transport = { holder: Holder }",
	"const quiet = () => { return }",
	"const clear = () => { reading.value = null }",
];

const NESTED_MEMBER_RECEIVER_SOURCE = buildParameterEscapeSource(
	NESTED_MEMBER_RECEIVER_DECLARATIONS,
	"transport: Transport",
	["        transport.holder.run()"],
);

const checkNestedMemberReceiverInvalidatesMember = () => {
	return checkMemberEscape(
		"a method call on a nested member-typed receiver",
		NESTED_MEMBER_RECEIVER_SOURCE,
	);
};

// A capturing writer run before a `break` inside an infinite loop still exits
// the loop: the break carries the captured write, so the member narrowing that
// starts after the `if`/`else` must end. The recursion from the loop body's
// block must forward the captured-write summary; dropping it kept the member
// narrowed and emitted `take(reading->value.value)`.
const buildCapturedBreakLoopSource = (loopLines) => {
	return [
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
		...loopLines,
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
};

const CAPTURED_BREAK_LOOP_SOURCE = buildCapturedBreakLoopSource([
	"            clear()",
]);
const CAPTURED_BREAK_LOOP_CONTROL_SOURCE = buildCapturedBreakLoopSource([
	"            take(0)",
]);

const checkCapturedWriteBeforeBreakEndsMemberNarrowing = () => {
	const { ast, errors } = analyze(CAPTURED_BREAK_LOOP_SOURCE);
	const main = generateProgram(CAPTURED_BREAK_LOOP_SOURCE, ast);
	const control = analyze(CAPTURED_BREAK_LOOP_CONTROL_SOURCE);
	const controlMain = generateProgram(
		CAPTURED_BREAK_LOOP_CONTROL_SOURCE,
		control.ast,
	);
	return [
		expectEqual(
			"a captured write before break ends the member narrowing after the loop",
			countArgumentMismatches(errors),
			1,
		),
		expectEqual(
			"codegen does not unwrap the member after a break-loop that writes",
			main.includes("take(reading->value.value);"),
			false,
		),
		expectEqual(
			"control: a break-loop that does not write keeps the member narrowing",
			countArgumentMismatches(control.errors),
			0,
		),
		expectEqual(
			"control: codegen unwraps the member after a non-writing break-loop",
			controlMain.includes("take(reading->value.value);"),
			true,
		),
	];
};

// A narrowed member read embedded in a composite RHS keeps its non-null type:
// `reading.value = reading.value + (1)` assigns `i16`, never `i16 | null`.
const MEMBER_ASSIGNMENT_DECLARATIONS = ["type Reading = { value: i16 | null }"];

const analyzeMemberAssignment = (declarations, parameters, bodyLines) => {
	const source = buildUseProgram(declarations, parameters, bodyLines);
	const { errors } = analyze(source);
	return {
		mismatches: countByCode(errors, ASSIGNMENT_TYPE_MISMATCH),
	};
};

const checkNarrowedMemberBinaryAssignmentAccepted = () => {
	const { mismatches } = analyzeMemberAssignment(
		MEMBER_ASSIGNMENT_DECLARATIONS,
		"reading: Reading",
		[
			"    if (reading.value != null) {",
			"        reading.value = reading.value + (1)",
			"    }",
		],
	);
	return expectEqual(
		"assigning a narrowed member expression to the member is accepted",
		mismatches,
		0,
	);
};

const checkNarrowedMemberCompoundAssignmentAccepted = () => {
	const source = buildUseProgram(
		MEMBER_ASSIGNMENT_DECLARATIONS,
		"reading: Reading",
		["    if (reading.value != null) {", "        reading.value += 1", "    }"],
	);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"a compound assignment to a narrowed member is accepted",
			countByCode(errors, ASSIGNMENT_TYPE_MISMATCH),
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

const checkNarrowedNestedMemberBinaryAssignmentAccepted = () => {
	const { mismatches } = analyzeMemberAssignment(
		["type Leaf = { b: i16 | null }", "type Middle = { a: Leaf }"],
		"obj: Middle",
		["    if (obj.a.b != null) {", "        obj.a.b = obj.a.b + 1", "    }"],
	);
	return expectEqual(
		"a narrowed nested member expression assigned to itself is accepted",
		mismatches,
		0,
	);
};

const checkNarrowedIndexedMemberBinaryAssignmentAccepted = () => {
	const { mismatches } = analyzeMemberAssignment(
		["type Buffer = { data: i16[] | null }"],
		"buffer: Buffer",
		[
			"    if (buffer.data != null) {",
			"        buffer.data[0] = buffer.data[0] + 1",
			"    }",
		],
	);
	return expectEqual(
		"a narrowed array member index assigned from itself is accepted",
		mismatches,
		0,
	);
};

const checkNonNullableParameterMemberAssignmentAccepted = () => {
	const { mismatches } = analyzeMemberAssignment(
		MEMBER_ASSIGNMENT_DECLARATIONS,
		"reading: Reading, value: i16",
		["    reading.value = value"],
	);
	return expectEqual(
		"a member assignment from a non-nullable parameter is accepted",
		mismatches,
		0,
	);
};

const checkUnnarrowedMemberBinaryAssignmentStillRejected = () => {
	const { mismatches } = analyzeMemberAssignment(
		MEMBER_ASSIGNMENT_DECLARATIONS,
		"reading: Reading",
		["    const total: i16 = reading.value + 1"],
	);
	const incompatible = analyzeMemberAssignment(
		MEMBER_ASSIGNMENT_DECLARATIONS,
		"reading: Reading",
		[
			"    if (reading.value != null) {",
			'        reading.value = "no"',
			"    }",
		],
	);
	return [
		expectEqual(
			"a nullable member expression outside narrowing still mismatches the target",
			mismatches,
			1,
		),
		expectEqual(
			"an incompatible value assigned to the narrowed member is still rejected",
			incompatible.mismatches,
			1,
		),
	];
};

export const runNarrowingMemberChecks = () => {
	return [
		checkNarrowedMemberBinaryAssignmentAccepted(),
		checkNarrowedMemberCompoundAssignmentAccepted(),
		checkNarrowedNestedMemberBinaryAssignmentAccepted(),
		checkNarrowedIndexedMemberBinaryAssignmentAccepted(),
		checkNonNullableParameterMemberAssignmentAccepted(),
		...checkUnnarrowedMemberBinaryAssignmentStillRejected(),
		...checkNarrowedConsequentAcceptsMember(),
		...checkNarrowedAlternateAcceptsMember(),
		checkNarrowingInvalidatedByReassignment(),
		...checkReassignedNarrowedMemberAssignsBare(),
		checkNarrowingUnderNegation(),
		checkUnnarrowedMemberStillRejected(),
		...checkNarrowedReturnTypeAcceptsMember(),
		checkUnnarrowedReturnTypeStillRejected(),
		...checkNarrowedMemberArithmetic(),
		checkUnnarrowedMemberArithmeticStillRejected(),
		...checkNarrowedArrayMemberArgument(),
		checkUnnarrowedArrayMemberArgumentStillRejected(),
		...checkReceptorAliasInvalidatesMember(),
		...checkCallMutationInvalidatesMember(),
		...checkShadowingStopsMemberNarrowing(),
		...checkNestedPathPrefixInvalidation(),
		...checkAliasCopyInvalidatesMember(),
		...checkNestedCallbackDoesNotInheritMemberNarrowing(),
		checkNestedPathReturnTypeRejected(),
		...checkNestedPathNarrowedReturn(),
		checkNestedPathArgumentRejected(),
		...checkNestedPathNarrowedArgument(),
		...checkClosureCapturedFieldNarrowing(),
		...checkCopyOfNarrowedMemberInfersType(),
		...checkCopyOfNullableMemberStaysNullable(),
		...checkNullOnLeftNarrowsMember(),
		...checkNarrowedMemberMethodArgument(),
		...checkConditionalAssignmentRendersTypedTarget(),
		...checkNestedCallbackKeepsMemberNarrowing(),
		...checkCallInTestInvalidatesIfNarrowing(),
		checkCallInTestInvalidatesLogicalRegion(),
		...checkCallInTestInvalidatesWhileNarrowing(),
		...checkAssignmentAliasStore(),
		...checkFieldAliasStore(),
		...checkIndexAliasStore(),
		...checkPriorAliasPreventsNarrowing(),
		...checkNestedPriorAliasPreventsNarrowing(),
		...checkAliasOutOfScopeDoesNotPreventNarrowing(),
		...checkShadowingResumesAfterBlock(),
		...checkCompoundAssignmentReadsValueThenEndsNarrowing(),
		...checkArrayLiteralAliasBeforeRegion(),
		...checkObjectLiteralAliasBeforeRegion(),
		...checkNestedCompositeAliasBeforeRegion(),
		...checkCallArgumentCompositeAliasInsideRegion(),
		...checkAssignmentAliasOuterScopeBlocksIf(),
		...checkAssignmentAliasOuterScopeBlocksWhile(),
		...checkCallWithReceiverArgumentInvalidates(),
		...checkCallResultAliasBeforeRegion(),
		...checkCallWithLeafArgumentKeepsNarrowing(),
		...checkGlobalAliasBlocksNarrowing(),
		...checkGlobalAliasOrderDoesNotMatter(),
		...checkCapturedClosureCallInvalidates(),
		...checkCapturedClosureNotCalledKeepsNarrowing(),
		...checkUnrelatedCallKeepsNarrowing(),
		...checkCapturedReaderCallKeepsNarrowing(),
		...checkCallbackParameterInvalidatesMember(),
		...checkFunctionFieldCallInvalidatesMember(),
		...checkFunctionAliasArgumentInvalidatesMember(),
		...checkCallbackArgumentInvalidatesMember(),
		...checkWrapperFunctionWriteInvalidatesMember(),
		...checkDoubleHopFunctionWriteInvalidatesMember(),
		...checkNestedWrapperFunctionWriteInvalidatesMember(),
		...checkReturnedReceiverAliasInvalidatesMember(),
		...checkReturnedNonReceiverKeepsMemberNarrowing(),
		...checkPureFunctionFieldKeepsMemberNarrowing(),
		...checkNarrowedMemberIntoNullableParameter(),
		...checkFieldMutationInvalidatesMember(),
		...checkObjectReassignmentInvalidatesMember(),
		...checkContainerAliasInvalidatesMember(),
		...checkNestedObjectFieldInvalidatesMember(),
		...checkInternalAliasWriterInvalidatesMember(),
		...checkShadowedBindingInvalidatesMember(),
		...checkChainedReturnAliasInvalidatesMember(),
		...checkReturnedAliasArgumentInvalidatesMember(),
		...checkUnrelatedReturnKeepsMemberNarrowing(),
		...checkAliasFieldStoreInvalidatesMember(),
		...checkInstalledWriterInvalidatesMember(),
		...checkObjectWithWriterArgumentInvalidatesMember(),
		...checkInlineClosureReturnInvalidatesMember(),
		...checkInlineClosureAliasInvalidatesMember(),
		...checkConditionalArgumentInvalidatesMember(),
		...checkConditionalCallArgumentInvalidatesMember(),
		...checkNestedContainerAliasInvalidatesMember(),
		...checkTransitiveContainerAliasInvalidatesMember(),
		...checkTransitivePrefixAliasInvalidatesMember(),
		...checkNullishArgumentInvalidatesMember(),
		...checkNullishAliasInvalidatesMember(),
		...checkCastArgumentInvalidatesMember(),
		...checkCastAliasInvalidatesMember(),
		...checkSelectedContainerArgumentInvalidatesMember(),
		...checkSelectedContainerNullishInvalidatesMember(),
		...checkSelectedContainerReceiverInvalidatesMember(),
		...checkReassignedAliasInvalidatesMember(),
		...checkDeepAliasInvalidatesMember(),
		...checkCapturedClosureContainerInvalidatesMember(),
		...checkCapturedClosureContainerCapturingInvalidatesMember(),
		...checkReassignedCallAliasInvalidatesMember(),
		...checkReassignedMemberCallAliasInvalidatesMember(),
		...checkReassignedConditionalAliasInvalidatesMember(),
		...checkConditionalParameterReceiverInvalidatesMember(),
		...checkNullishParameterReceiverInvalidatesMember(),
		...checkMixedSelectionReceiverInvalidatesMember(),
		...checkCallBranchReceiverInvalidatesMember(),
		...checkInstalledAliasWriterInvalidatesMember(),
		...checkMemberTargetAliasInvalidatesMember(),
		...checkAsSelectedReceiverInvalidatesMember(),
		...checkAsMixedReceiverInvalidatesMember(),
		...checkAsDirectReceiverInvalidatesMember(),
		...checkAsCallReceiverInvalidatesMember(),
		...checkAsNullishReceiverInvalidatesMember(),
		...checkInlineWriterWrapperInvalidatesMember(),
		...checkIndexTargetAliasInvalidatesMember(),
		...checkNestedMemberReceiverInvalidatesMember(),
		...checkCapturedWriteBeforeBreakEndsMemberNarrowing(),
	];
};
