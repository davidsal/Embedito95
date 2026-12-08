// MT39 — handwritten language invariants (INV-1…INV-7) and the numeric
// no-regression gate against `main` (`d7972f8`).
//
// The invariant values below are written by hand on purpose: they are the
// contract this ticket must not change. If a future change needs to edit one
// of them, that is a LANGUAGE CHANGE and needs human approval; do not silently
// update the expectations.
//
// NOTE (language discrepancy, needs human decision): the invariant list given
// for MT39 says `1.5 + 2` is `f32`. In the current language the *contextual*
// `int <op> f32` table (`cast-context-checks.js`) keeps a float result only in
// a float context; a bare `const result = 1.5 + 2` is an integer context and
// yields `i32`. MT38/MT39 do not change that table, so INV-2 asserts the float
// context (`f32` destination) and INV-2b documents the bare integer result.
// Making a bare `1.5 + 2` `f32` would be a language change and is left to the
// human.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	check,
	ERROR_CODE,
	inferLiteralType,
	isAssignableTo,
	parse,
	resolveFloatType,
	shared,
	tokenize,
} from "embedito95-core";
import {
	captureNumericBaseline,
	compareNumericBaseline,
} from "./numeric-baseline-corpus.js";
import { expectEqual } from "./reporting.js";

const FIXTURE_PATH = join(
	dirname(fileURLToPath(import.meta.url)),
	"fixtures",
	"numeric-baseline.json",
);

const AVR_PLATFORM = { specs: { wordSize: 16 }, float64: "software" };
const NATIVE_PLATFORM = { specs: { wordSize: 64 }, float64: "native" };
const EXPECTED_NUMERIC_BASELINE_CASE_COUNT = 2220;

// The only allowed departures from `d7972f8`. Every entry is an object-literal
// `f32`/`f64` field emission intentionally changed by T-065: the checker now
// casts non-exact f32 literals and the software `f64` strategy wraps literals
// with `f64::fromBits`. Nothing outside these ids may differ.
const ALLOWED_DIFFERENCES = {
	"literal:field:f64:0": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ f64::fromBits(0x00000000u, 0x00000000u) });",
		},
	},
	"literal:field:f64:1": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ f64::fromBits(0x3ff00000u, 0x00000000u) });",
		},
	},
	"literal:field:f64:1.5": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ f64::fromBits(0x3ff80000u, 0x00000000u) });",
		},
	},
	"literal:field:f64:16777217": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ f64::fromBits(0x41700000u, 0x10000000u) });",
		},
	},
	"literal:field:f64:4294967296": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ f64::fromBits(0x41f00000u, 0x00000000u) });",
		},
	},
	"literal:field:f64:9007199254740993": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f64)(9007199254740993) });",
		},
		native: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f64)(9007199254740993) });",
		},
	},
	"literal:field:f64:9007199254740993.0": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ f64::fromBits(0x43400000u, 0x00000000u) });",
		},
	},
	"literal:field:f64:2.5e38": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ f64::fromBits(0x47e78287u, 0xf49c4a1du) });",
		},
	},
	"literal:field:f32:16777217": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f32)(16777217) });",
		},
		native: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f32)(16777217) });",
		},
	},
	"literal:field:f32:9007199254740993": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f32)(9007199254740993) });",
		},
		native: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f32)(9007199254740993) });",
		},
	},
	"literal:field:f32:2.5e38": {
		avr: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f32)(2.5e38) });",
		},
		native: {
			cpp: "core_object::Object<Box> box = core_object::Object<Box>(Box{ (f32)(2.5e38) });",
		},
	},
};

const INVARIANT_SOURCE = [
	"type Wide = { value: f64 }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    let half: f32 = 1.5",
	"    let two: i32 = 2",
	"    let otherHalf: f32 = 2.5",
	"    let wide: f64 = 1.5",
	"    const integerSum = 1 + 2",
	"    const floatSum: f32 = 1.5 + 2",
	"    const floatPair: f32 = 1.5 + 2.5",
	"    const mixed = half + wide",
	"    const explicit = 1.5 as f64",
	"    const bareMixed = half + two",
	"    const literalBareSum = 1.5 + 2",
	"    const literalContextSum: f32 = 1.5 + 2",
	"    const box: Wide = { value: half + two }",
	"    const fromLiteral = 1.5",
	"}",
	"main()",
].join("\n");

const buildProgram = (source) => {
	const { tokens } = tokenize(source);
	const { ast } = parse(tokens, source);
	return { ast, tokens };
};

const generateFor = (ast, source, platform) => {
	return shared.generateCode({
		ast,
		sourceLines: source.split("\n"),
		platform,
		libraryFunctions: {},
		libraryNamespaces: {},
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
	}).main;
};

const findLine = (text, anchor) => {
	const line = text.split("\n").find((candidate) => {
		return candidate.includes(anchor);
	});
	return line ? line.trim() : null;
};

const runInvariantProgram = () => {
	const { ast } = buildProgram(INVARIANT_SOURCE);
	const { variableTypes } = check(ast, { wordSize: 16 });
	const cppAvr = generateFor(ast, INVARIANT_SOURCE, AVR_PLATFORM);
	const cppNative = generateFor(ast, INVARIANT_SOURCE, NATIVE_PLATFORM);
	return { variableTypes, cppAvr, cppNative };
};

const checkIntegerFirstInvariants = () => {
	const { variableTypes, cppAvr } = runInvariantProgram();
	const integerSumLine = findLine(cppAvr, "integerSum");
	const floatSumLine = findLine(cppAvr, "floatSum");
	const floatPairLine = findLine(cppAvr, "floatPair");
	const mixedLine = findLine(cppAvr, "const f64 mixed");
	return [
		expectEqual(
			"INV-1: an all-integer sum stays integer",
			integerSumLine?.includes("const i8 integerSum = 3;") &&
				!integerSumLine?.includes(".0"),
			true,
		),
		expectEqual(
			"INV-2: `1.5 + 2` stays `f32` in a float context",
			floatSumLine?.includes("const f32 floatSum = 3.5f;") &&
				variableTypes.get("floatSum") !== "f64",
			true,
		),
		expectEqual(
			"INV-2b: a variable-based `half + two` keeps the existing int-first result (`i32`)",
			variableTypes.get("bareMixed") === "i32" &&
				findLine(cppAvr, "bareMixed") ===
					"const i32 bareMixed = (i32)(half) + two;",
			true,
		),
		expectEqual(
			"INV-2b: a bare literal `1.5 + 2` keeps the existing int-first result (`i32`)",
			variableTypes.get("literalBareSum") === "i32" &&
				findLine(cppAvr, "literalBareSum") === "const i32 literalBareSum = 3;",
			true,
		),
		expectEqual(
			"INV-2b: the same literal `1.5 + 2` in an `f32` destination is `f32`",
			variableTypes.get("literalContextSum") === "f32" &&
				findLine(cppAvr, "literalContextSum") ===
					"const f32 literalContextSum = 3.5f;",
			true,
		),
		expectEqual(
			"INV-3: `1.5 + 2.5` is `f32`, not `f64`",
			floatPairLine?.includes("const f32 floatPair = 4.0f;") &&
				variableTypes.get("floatPair") === "f32",
			true,
		),
		expectEqual(
			"INV-4: a float literal plus an `f64` operand is `f64`",
			variableTypes.get("mixed") === "f64" &&
				mixedLine === "const f64 mixed = (f64)(half) + wide;",
			true,
		),
		expectEqual(
			"INV-5: `as f64` is explicitly `f64`",
			variableTypes.get("explicit") === "f64" &&
				findLine(cppAvr, "explicit")?.startsWith("const f64 explicit = "),
			true,
		),
	];
};

const checkFieldDoesNotReclassifyExpression = () => {
	const { variableTypes, cppAvr } = runInvariantProgram();
	const boxLine = findLine(cppAvr, "Wide{");
	return [
		expectEqual(
			"INV-6: an object field type does not change the expression type",
			variableTypes.get("bareMixed") === "i32",
			true,
		),
		expectEqual(
			"INV-6: the field only widens/boxes at emission",
			boxLine ===
				"core_object::Object<Wide> box = core_object::Object<Wide>(Wide{ (f64)(((i32)(half) + two)) });",
			true,
		),
	];
};

const checkAssignabilityDoesNotPromote = () => {
	const { variableTypes, cppAvr } = runInvariantProgram();
	return [
		expectEqual(
			"INV-7: a float literal infers as `f32`, never `f64`",
			inferLiteralType(1.5) === "f32" &&
				resolveFloatType(1.5) === "f32" &&
				variableTypes.get("fromLiteral") === "f32",
			true,
		),
		expectEqual(
			"INV-7: a bare `1.5` emits as `f32`",
			findLine(cppAvr, "fromLiteral") === "const f32 fromLiteral = 1.5f;",
			true,
		),
		expectEqual(
			"INV-7: `f32` is assignable to a declared `f64` destination (widening only there)",
			isAssignableTo("f64", "f32"),
			true,
		),
		expectEqual(
			"INV-7: `f32` is not assignable to an integer without explicit handling",
			isAssignableTo("i32", "f32"),
			false,
		),
	];
};

// INV-8…INV-11 pin the natural-inference routes added by T-066. They use the
// same invariant contract: a regression that widens everything to `f64`, that
// narrows a merged return to `i8`/`void`, or that accepts a bare `null`
// initializer must make them fail.
const RETURN_INFERENCE_INVARIANT_SOURCE = [
	"type Reading = { value: i16 | null }",
	"type Sample = { celsius: f32 | null, wide: f64 | null }",
	"type FloatBox = { ratio: f32 }",
	"type WideBox = { ratio: f64 }",
	"const nullish = (reading: Reading) => {",
	"    const merged = reading.value ?? -1",
	"    return merged",
	"}",
	"const widen = (a: i16) => {",
	"    return a > 0 ? -1 : a",
	"}",
	"const celsius = (sample: Sample) => {",
	"    if (sample.celsius == null) {",
	"        return 0.0",
	"    }",
	"    return sample.celsius",
	"}",
	"const wide = (sample: Sample) => {",
	"    if (sample.wide == null) {",
	"        return 0.0",
	"    }",
	"    return sample.wide",
	"}",
	"const scaleFloat = (box: FloatBox) => {",
	"    const floatResult: f32 = box.ratio + 1.0",
	"    return floatResult",
	"}",
	"const scaleWide = (box: WideBox) => {",
	"    const wideResult: f64 = box.ratio + 1.0",
	"    return wideResult",
	"}",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

// INV-11 pins the B+ natural-inference contract from T-066: a literal annotated
// directly at its declaration (or field/argument) is emitted as the target
// struct with lossless numeric widening and NO handle rebuild, while the same
// shape without an annotation is rejected with `objectLiteralRequiresAnnotation`
// instead of being converted structurally. This replaces the old INV-11, which
// asserted the structural `Object<T>` rebuild that B+ removed; the invariant's
// intent (no lossy narrowing, no extra heap) is preserved by the annotated
// form.
const STRUCTURAL_INVARIANT_SOURCE = [
	"type Wide = { value: i16 }",
	"type Reading = { value: i16 | null, label: string }",
	"type Packet = { sample: Reading }",
	"const buildWide = () => {",
	"    const wide: Wide = { value: 5 }",
	"    return wide",
	"}",
	"const buildPacket = () => {",
	'    const reading: Reading = { value: 5, label: "ok" }',
	"    const packet: Packet = { sample: reading }",
	"    return packet",
	"}",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const STRUCTURAL_REJECTED_SOURCE = [
	"type Reading = { value: i16 | null, label: string }",
	"type Packet = { sample: Reading }",
	"const buildPacket = () => {",
	'    const reading = { value: 5, label: "ok" }',
	"    const packet: Packet = { sample: reading }",
	"    return packet",
	"}",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const NULL_INITIALIZER_INVALID_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    let missing = null",
	"    setup()",
	"}",
	"main()",
].join("\n");

const NULL_INITIALIZER_VALID_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    let count: i16 | null = null",
	"    const bytes: u8[] | null = null",
	"    setup()",
	"}",
	"main()",
].join("\n");

const analyzeProgram = (source, platform) => {
	const { ast } = buildProgram(source);
	const { errors, variableTypes } = check(ast, { wordSize: 16 });
	const cpp = generateFor(ast, source, platform);
	return { errors, variableTypes, cpp };
};

const countErrorCode = (errors, code) => {
	return errors.filter((error) => {
		return error.code === code;
	}).length;
};

const countOccurrences = (text, needle) => {
	return text.split(needle).length - 1;
};

const checkReturnInferenceInvariants = () => {
	const avr = analyzeProgram(RETURN_INFERENCE_INVARIANT_SOURCE, AVR_PLATFORM);
	const native = analyzeProgram(
		RETURN_INFERENCE_INVARIANT_SOURCE,
		NATIVE_PLATFORM,
	);
	return [
		expectEqual(
			"INV-8: a `??` over a nullable i16 member returns i16, never void/i8/f64",
			avr.variableTypes.get("merged") === "i16" &&
				avr.cpp.includes("i16 nullish(") &&
				!avr.cpp.includes("void nullish(") &&
				!avr.cpp.includes("i8 nullish(") &&
				!avr.cpp.includes("f64 nullish("),
			true,
		),
		expectEqual(
			"INV-8: a union of i8 and i16 return branches stays i16 without narrowing",
			avr.cpp.includes("i16 widen(") &&
				!avr.cpp.includes("i8 widen(") &&
				countErrorCode(avr.errors, ERROR_CODE.incompatibleReturnTypes) === 0,
			true,
		),
		expectEqual(
			"INV-8: a narrowed f32 member returns f32, never f64 or void",
			avr.cpp.includes("f32 celsius(") &&
				!avr.cpp.includes("f64 celsius(") &&
				!avr.cpp.includes("void celsius("),
			true,
		),
		expectEqual(
			"INV-8: a narrowed f64 member returns f64 on AVR and native",
			avr.cpp.includes("f64 wide(") && native.cpp.includes("f64 wide("),
			true,
		),
	];
};

const checkMemberFloatContextInvariant = () => {
	const avr = analyzeProgram(RETURN_INFERENCE_INVARIANT_SOURCE, AVR_PLATFORM);
	const floatLine = findLine(avr.cpp, "floatResult");
	const wideLine = findLine(avr.cpp, "wideResult");
	return [
		expectEqual(
			"INV-9: an f32 member operand in an f32 context stays f32, never f64",
			avr.variableTypes.get("floatResult") === "f32" &&
				floatLine !== null &&
				floatLine.includes("f32") &&
				!floatLine.includes("f64"),
			true,
		),
		expectEqual(
			"INV-9: an f64 member operand keeps f64",
			avr.variableTypes.get("wideResult") === "f64" &&
				wideLine !== null &&
				wideLine.includes("f64"),
			true,
		),
	];
};

const checkNullInitializerInvariant = () => {
	const invalid = analyzeProgram(NULL_INITIALIZER_INVALID_SOURCE, AVR_PLATFORM);
	const valid = analyzeProgram(NULL_INITIALIZER_VALID_SOURCE, AVR_PLATFORM);
	return [
		expectEqual(
			"INV-10: a bare `let x = null` requires an explicit annotation",
			countErrorCode(invalid.errors, ERROR_CODE.nullInitializerTypeAnnotation),
			1,
		),
		expectEqual(
			"INV-10: an annotated nullable declaration accepts `null`",
			countErrorCode(valid.errors, ERROR_CODE.nullInitializerTypeAnnotation),
			0,
		),
	];
};

const checkStructuralLiteralInvariant = () => {
	const avr = analyzeProgram(STRUCTURAL_INVARIANT_SOURCE, AVR_PLATFORM);
	const rejected = analyzeProgram(STRUCTURAL_REJECTED_SOURCE, AVR_PLATFORM);
	return [
		expectEqual(
			"INV-11: an object literal annotated at its declaration is accepted",
			countErrorCode(avr.errors, ERROR_CODE.objectLiteralRequiresAnnotation),
			0,
		),
		expectEqual(
			"INV-11: the annotated literal emits the target struct with lossless widening",
			avr.cpp.includes("Reading{ nullable<i16>{ false, 5 }") &&
				!avr.cpp.includes("nullable<i8>"),
			true,
		),
		expectEqual(
			"INV-11: the annotated literal does not rebuild the handle or allocate",
			!avr.cpp.includes("Ref::emplace") && !avr.cpp.includes("malloc"),
			true,
		),
		expectEqual(
			"INV-11: each annotated declaration constructs its handle exactly once",
			countOccurrences(avr.cpp, "core_object::Object<Wide>(") === 1 &&
				countOccurrences(avr.cpp, "core_object::Object<Reading>(") === 1 &&
				countOccurrences(avr.cpp, "core_object::Object<Packet>(") === 1,
			true,
		),
		expectEqual(
			"INV-11: a widened object field keeps the declared i16 storage in C++",
			avr.cpp.includes("struct Wide {") && avr.cpp.includes("i16 value;"),
			true,
		),
		expectEqual(
			"INV-11: an unannotated shape assigned to a nominal type is rejected",
			countErrorCode(
				rejected.errors,
				ERROR_CODE.objectLiteralRequiresAnnotation,
			),
			1,
		),
	];
};

const readFixture = () => {
	return JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
};

const runNumericBaselineGate = () => {
	const fixture = readFixture();
	const current = captureNumericBaseline({
		tokenize,
		parse,
		check,
		generateCode: shared.generateCode,
	});
	const differences = compareNumericBaseline(
		fixture,
		current,
		ALLOWED_DIFFERENCES,
	);
	const caseCount = Object.keys(current.cases).length;
	const currentIds = Object.keys(current.cases).sort();
	const fixtureIds = Object.keys(fixture.cases).sort();
	const removedCaseId = fixtureIds[0];
	const currentWithoutOneCase = {
		...current,
		cases: { ...current.cases },
	};
	delete currentWithoutOneCase.cases[removedCaseId];
	const sensitivityDifferences = compareNumericBaseline(
		fixture,
		currentWithoutOneCase,
		ALLOWED_DIFFERENCES,
	);
	return [
		expectEqual(
			"the baseline fixture is pinned to the expected commit",
			fixture.sourceCommit,
			"d7972f8",
		),
		expectEqual(
			"the baseline fixture keeps its do-not-regenerate note",
			fixture.note.includes("Do not regenerate without human approval."),
			true,
		),
		expectEqual(
			"the numeric corpus keeps the exact expected case count",
			caseCount,
			EXPECTED_NUMERIC_BASELINE_CASE_COUNT,
		),
		expectEqual(
			"the numeric corpus keeps the exact expected case ids",
			JSON.stringify(currentIds),
			JSON.stringify(fixtureIds),
		),
		expectEqual(
			"the baseline comparator detects a removed case (sensitivity)",
			sensitivityDifferences.some((difference) => {
				return (
					difference.id === removedCaseId && difference.field === "presence"
				);
			}),
			true,
		),
		expectEqual(
			"no numeric type/emission regression outside the allowed differences",
			differences.length,
			0,
		),
		expectEqual(
			"the allowed differences stay limited to object-literal field emission",
			Object.keys(ALLOWED_DIFFERENCES).every((id) => {
				return id.startsWith("literal:field:");
			}),
			true,
		),
	];
};

export const runNumericInvariantChecks = async () => {
	return [
		...checkIntegerFirstInvariants(),
		...checkFieldDoesNotReclassifyExpression(),
		...checkAssignabilityDoesNotPromote(),
		...checkReturnInferenceInvariants(),
		...checkMemberFloatContextInvariant(),
		...checkNullInitializerInvariant(),
		...checkStructuralLiteralInvariant(),
		...runNumericBaselineGate(),
	];
};
