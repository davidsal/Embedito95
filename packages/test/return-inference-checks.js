// Return-type inference for arrows without an explicit annotation: `??`,
// conditional expressions and member reads must resolve the real merged type
// (i16/f32/f64) instead of falling back to `void`, and the merged type must
// widen literals to the wider branch (i8 + i16 -> i16) without narrowing.
import { check, parse, shared, tokenize } from "embedito95-core";
import { expectEqual } from "./reporting.js";

const WORD_SIZE = 16;
const INCOMPATIBLE_RETURN_TYPES = "error.incompatibleReturnTypes";

const DECLARATIONS = [
	"type Reading = { value: i16 | null }",
	"type Sample = { celsius: f32 | null, wide: f64 | null }",
];

const parseSource = (source) => {
	const { tokens } = tokenize(source);
	return parse(tokens, source);
};

const buildProgram = (bodyLines) => {
	return [
		...DECLARATIONS,
		...bodyLines,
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

const countIncompatibleReturns = (errors) => {
	return errors.filter((error) => {
		return error.code === INCOMPATIBLE_RETURN_TYPES;
	}).length;
};

const checkNullishMemberReturn = () => {
	const source = buildProgram([
		"const fallbackValue = (reading: Reading) => {",
		"    return reading.value ?? -1",
		"}",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"`??` over a nullable member merges the non-null member with the fallback",
			main.includes("i16 fallbackValue("),
			true,
		),
		expectEqual(
			"`??` over a nullable member never emits a void return type",
			main.includes("void fallbackValue("),
			false,
		),
		expectEqual(
			"`??` over a nullable member has no incompatible return types",
			countIncompatibleReturns(errors),
			0,
		),
		expectEqual(
			"`??` over a nullable member does not narrow the return to i8",
			main.includes("i8 fallbackValue("),
			false,
		),
	];
};

const checkConditionalWidensLiteral = () => {
	const source = buildProgram([
		"const describe = (reading: Reading) => {",
		"    if (reading.value == null) {",
		"        return -1",
		"    }",
		"    return reading.value + 10",
		"}",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"a literal i8 return widens to i16 when merged with the i16 branch",
			main.includes("i16 describe("),
			true,
		),
		expectEqual(
			"the widened return keeps the literal at its original width",
			main.includes("return -1;"),
			true,
		),
		expectEqual(
			"branch widening does not expose an incompatible return type",
			countIncompatibleReturns(errors),
			0,
		),
		expectEqual(
			"the widened union never collapses to the i8 branch",
			main.includes("i8 describe("),
			false,
		),
	];
};

const checkConditionalExpressionWidens = () => {
	const source = buildProgram([
		"const pick = (a: i16) => {",
		"    return a > 0 ? -1 : a",
		"}",
		"const pickFloat = (a: f32) => {",
		"    return a > 0.0 ? 0.0 : a",
		"}",
		"const pickWide = (a: f64) => {",
		"    return a > 0.0 ? 0.0 : a",
		"}",
	]);
	const { ast } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"a ternary merging i8 and i16 returns i16",
			main.includes("i16 pick("),
			true,
		),
		expectEqual(
			"a ternary merging f32 literals returns f32",
			main.includes("f32 pickFloat("),
			true,
		),
		expectEqual(
			"a ternary merging f32 into f64 returns f64",
			main.includes("f64 pickWide("),
			true,
		),
	];
};

const checkMemberFloatReturn = () => {
	const source = buildProgram([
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
	]);
	const { ast } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"a narrowed f32 member read returns f32",
			main.includes("f32 celsiusValue("),
			true,
		),
		expectEqual(
			"a narrowed f64 member read returns f64",
			main.includes("f64 wideValue("),
			true,
		),
		expectEqual(
			"member reads never fall back to a void return type",
			main.includes("void celsiusValue(") || main.includes("void wideValue("),
			false,
		),
	];
};

const checkNullableMemberWithoutNarrowingStaysNullable = () => {
	const source = buildProgram([
		"const celsiusValue = (sample: Sample) => {",
		"    return sample.celsius",
		"}",
	]);
	const { ast, errors } = analyze(source);
	const main = generateProgram(source, ast);
	return [
		expectEqual(
			"an unnarrowed nullable member read still resolves its real inner type",
			main.includes("nullable<f32> celsiusValue("),
			true,
		),
		expectEqual(
			"an unnarrowed nullable member read is not rejected as void",
			countIncompatibleReturns(errors),
			0,
		),
	];
};

export const runReturnInferenceChecks = () => {
	return [
		...checkNullishMemberReturn(),
		...checkConditionalWidensLiteral(),
		...checkConditionalExpressionWidens(),
		...checkMemberFloatReturn(),
		...checkNullableMemberWithoutNarrowingStaysNullable(),
	];
};
