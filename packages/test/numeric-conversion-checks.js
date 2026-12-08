// Codegen/LSP/checker guards for the numeric conversion rule (T-042): overload
// resolution by parameter type, explicit argument casts, non-blocking narrowing
// warnings, and duplicate declarations by signature in core libraries.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	check,
	collectLibraryModuleInfo,
	collectObjectCastWarnings,
	ERROR_CODE,
	parse,
	resolveDefinitionReturnType,
	SEVERITY,
	shared,
	tokenize,
	UTF8,
} from "embedito95-core";
import { expandWidthFamilySignature } from "../core/src/checker/library-types.js";
import { resolveNumericLiteralRaw } from "../core/src/checker/numeric-conversions.js";
import { computeDiagnostics } from "../lsp/src/diagnostics.js";
import { REGISTRY_LIBRARIES_DIRECTORY } from "./constants.js";
import { expectEqual } from "./reporting.js";

const PACKAGE_NAME = "@test/numeric";
const NAMESPACE = "core_numeric";
const WORD_SIZE = 32;
const LSP_WARNING_SEVERITY = 2;

const FLOAT32_SIGNATURE = {
	params: [{ name: "value", type: "f32", defaultValue: null }],
	returnType: "f32",
};
const FLOAT64_SIGNATURE = {
	params: [{ name: "value", type: "f64", defaultValue: null }],
	returnType: "f64",
};
const INTEGER_SIGNATURE = {
	params: [{ name: "value", type: "i32", defaultValue: null }],
	returnType: "i32",
};
const INTEGER64_SIGNATURE = {
	params: [{ name: "value", type: "i64", defaultValue: null }],
	returnType: "i64",
};
const INTEGER_CLAMP_SIGNATURE = {
	params: [
		{ name: "value", type: "i32", defaultValue: null },
		{ name: "minimum", type: "i32", defaultValue: null },
		{ name: "maximum", type: "i32", defaultValue: null },
	],
	returnType: "i32",
};
const INTEGER64_CLAMP_SIGNATURE = {
	params: [
		{ name: "value", type: "i64", defaultValue: null },
		{ name: "minimum", type: "i64", defaultValue: null },
		{ name: "maximum", type: "i64", defaultValue: null },
	],
	returnType: "i64",
};

const FLOAT32_CLAMP_SIGNATURE = {
	params: [
		{ name: "value", type: "f32", defaultValue: null },
		{ name: "minimum", type: "f32", defaultValue: null },
		{ name: "maximum", type: "f32", defaultValue: null },
	],
	returnType: "f32",
};
const FLOAT64_CLAMP_SIGNATURE = {
	params: [
		{ name: "value", type: "f64", defaultValue: null },
		{ name: "minimum", type: "f64", defaultValue: null },
		{ name: "maximum", type: "f64", defaultValue: null },
	],
	returnType: "f64",
};

const LIBRARY_FUNCTIONS = {
	[PACKAGE_NAME]: {
		scale: {
			params: FLOAT32_SIGNATURE.params,
			returnType: FLOAT32_SIGNATURE.returnType,
			signatures: [FLOAT32_SIGNATURE, FLOAT64_SIGNATURE],
		},
		onlyFloat: {
			params: FLOAT32_SIGNATURE.params,
			returnType: FLOAT32_SIGNATURE.returnType,
			signatures: [FLOAT32_SIGNATURE],
		},
		narrow: {
			params: INTEGER_SIGNATURE.params,
			returnType: INTEGER_SIGNATURE.returnType,
			signatures: [INTEGER_SIGNATURE],
		},
		clampThree: {
			params: FLOAT32_CLAMP_SIGNATURE.params,
			returnType: FLOAT32_CLAMP_SIGNATURE.returnType,
			signatures: [FLOAT32_CLAMP_SIGNATURE, FLOAT64_CLAMP_SIGNATURE],
		},
		widen: {
			params: INTEGER64_SIGNATURE.params,
			returnType: INTEGER64_SIGNATURE.returnType,
			signatures: [INTEGER64_SIGNATURE],
		},
		wideClamp: {
			params: INTEGER_CLAMP_SIGNATURE.params,
			returnType: INTEGER_CLAMP_SIGNATURE.returnType,
			signatures: [INTEGER_CLAMP_SIGNATURE, INTEGER64_CLAMP_SIGNATURE],
		},
	},
};

const buildLibraries = (overrides = {}) => {
	return {
		knownLibraries: new Set([PACKAGE_NAME]),
		libraryExports: {
			[PACKAGE_NAME]: new Set([
				"scale",
				"onlyFloat",
				"narrow",
				"clampThree",
				"widen",
				"wideClamp",
			]),
		},
		libraryFunctions: LIBRARY_FUNCTIONS,
		libraryTypes: {},
		libraryEnumInfo: {},
		libraryObjectTypes: {},
		...overrides,
	};
};

const parseSource = (source) => {
	const { tokens } = tokenize(source);
	return parse(tokens, source);
};

const generateProgram = (source, float64 = "native") => {
	const { ast } = parseSource(source);
	const generated = shared.generateCode({
		ast,
		sourceLines: source.split("\n"),
		platform: { specs: { wordSize: WORD_SIZE }, float64 },
		libraryFunctions: LIBRARY_FUNCTIONS,
		libraryNamespaces: { [PACKAGE_NAME]: NAMESPACE },
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
	});
	return generated.main;
};

const PROGRAM_PREFIX = [
	`import { scale, onlyFloat, narrow } from '${PACKAGE_NAME}'`,
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
].join("\n");

const withProgram = (lines) => {
	return `${PROGRAM_PREFIX}\n${lines.join("\n")}\n}\n`;
};

const checkCodegen = () => {
	const floatProgram = generateProgram(
		withProgram([
			"    const x64: f64 = 1.5",
			"    const x32: f32 = 1.5",
			"    let preserved = scale(x64)",
			"    let narrowed = scale(x32)",
			"    let literal = scale(2)",
			"    let declared: f32 = scale(x64)",
		]),
	);
	const integerProgram = generateProgram(
		`import { narrow, onlyFloat, widen } from '${PACKAGE_NAME}'\n${[
			"const setup = () => {}",
			"const main = () => {",
			"    setup()",
			"    const wide: u64 = 5",
			"    const whole: i32 = 1",
			"    const wide64: i64 = 5",
			"    const unsigned: u32 = 5",
			"    const small: i8 = 1",
			"    const signed32: i32 = 5",
			"    const unsigned32: u32 = 5",
			"    let narrowed = narrow(wide)",
			"    let narrowed64 = narrow(wide64)",
			"    let narrowed32 = narrow(unsigned)",
			"    let floating = onlyFloat(whole)",
			"    let doubled: f64 = whole",
			"    let fits = onlyFloat(small)",
			"    let widenedSigned = widen(signed32)",
			"    let widenedUnsigned = widen(unsigned32)",
			"}",
		].join("\n")}\n`,
	);
	const tieProgram = generateProgram(
		`import { clampThree } from '${PACKAGE_NAME}'\n${[
			"const setup = () => {}",
			"const main = () => {",
			"    setup()",
			"    const x64: f64 = 1.5",
			"    let mixed = clampThree(x64, 1.5, 2.5)",
			"}",
		].join("\n")}\n`,
	);
	const integerWidthProgram = generateProgram(
		`import { wideClamp } from '${PACKAGE_NAME}'\n${[
			"const setup = () => {}",
			"const main = () => {",
			"    setup()",
			"    const big: u32 = 3000000000",
			"    const whole: i32 = 5",
			"    const tiny: u8 = 5",
			"    const wide64: u64 = 5",
			"    const low: i32 = -5",
			"    const high: i32 = 10",
			"    let fromUnsigned = wideClamp(big, 0, 10)",
			"    let fromSigned = wideClamp(whole, 0, 10)",
			"    let fromTiny = wideClamp(tiny, 0, 10)",
			"    let fromWide64 = wideClamp(wide64, 0, 10)",
			"    let fromMixed = wideClamp(big, low, high)",
			"}",
		].join("\n")}\n`,
	);
	const integerLiteralProgram = generateProgram(
		`import { clampThree } from '${PACKAGE_NAME}'\n${[
			"const setup = () => {}",
			"const main = () => {",
			"    setup()",
			"    const x64: f64 = 1.5",
			"    let mixed = clampThree(x64, 0, 3)",
			"    let fallback = clampThree(0, 0, 3)",
			"}",
		].join("\n")}\n`,
	);

	return [
		expectEqual(
			"f64 argument keeps the f64 overload and return type",
			floatProgram.includes("f64 preserved = core_numeric::scale(x64);"),
			true,
		),
		expectEqual(
			"f32 argument keeps the f32 overload",
			floatProgram.includes("f32 narrowed = core_numeric::scale(x32);"),
			true,
		),
		expectEqual(
			"integer literal is cast explicitly for the f32 overload",
			floatProgram.includes("f32 literal = core_numeric::scale((f32)(2.0f));"),
			true,
		),
		expectEqual(
			"f64 result narrowed into f32 gets an explicit cast",
			floatProgram.includes("f32 declared = (f32)(core_numeric::scale(x64));"),
			true,
		),
		expectEqual(
			"u64 into i32 emits an explicit cast",
			integerProgram.includes(
				"i32 narrowed = core_numeric::narrow((i32)(wide));",
			),
			true,
		),
		expectEqual(
			"i32 into f32 emits an explicit cast",
			integerProgram.includes(
				"f32 floating = core_numeric::onlyFloat((f32)(whole));",
			),
			true,
		),
		expectEqual(
			"i64 into i32 converts implicitly without an explicit cast",
			integerProgram.includes("i32 narrowed64 = core_numeric::narrow(wide64);"),
			true,
		),
		expectEqual(
			"u32 into i32 emits an explicit cast",
			integerProgram.includes(
				"i32 narrowed32 = core_numeric::narrow((i32)(unsigned));",
			),
			true,
		),
		expectEqual(
			"i32 into f64 emits an explicit cast",
			integerProgram.includes("f64 doubled = (f64)(whole);"),
			true,
		),
		expectEqual(
			"i8 into f32 converts explicitly",
			integerProgram.includes(
				"f32 fits = core_numeric::onlyFloat((f32)(small));",
			),
			true,
		),
		expectEqual(
			"an equal score prefers the overload without narrowing",
			tieProgram.includes("f64 mixed = core_numeric::clampThree(x64"),
			true,
		),
		expectEqual(
			"i32 into i64 widens without a cast",
			integerProgram.includes(
				"i64 widenedSigned = core_numeric::widen(signed32);",
			),
			true,
		),
		expectEqual(
			"u32 into i64 widens without a cast",
			integerProgram.includes(
				"i64 widenedUnsigned = core_numeric::widen(unsigned32);",
			),
			true,
		),
		expectEqual(
			"a u32 above the i32 range selects the i64 overload",
			integerWidthProgram.includes(
				"i64 fromUnsigned = core_numeric::wideClamp((i64)(big), (i64)(0), (i64)(10));",
			),
			true,
		),
		expectEqual(
			"a u32 with two i32 arguments still selects the i64 overload",
			integerWidthProgram.includes(
				"i64 fromMixed = core_numeric::wideClamp((i64)(big), (i64)(low), (i64)(high));",
			),
			true,
		),
		expectEqual(
			"an i32 argument keeps the i32 overload",
			integerWidthProgram.includes(
				"i32 fromSigned = core_numeric::wideClamp(whole, (i32)(0), (i32)(10));",
			),
			true,
		),
		expectEqual(
			"a u8 argument keeps the cheap i32 overload and spells out the width",
			integerWidthProgram.includes(
				"i32 fromTiny = core_numeric::wideClamp((i32)(tiny), (i32)(0), (i32)(10));",
			),
			true,
		),
		expectEqual(
			"a u64 argument falls back to the i64 overload with explicit casts",
			integerWidthProgram.includes(
				"i64 fromWide64 = core_numeric::wideClamp((i64)(wide64), (i64)(0), (i64)(10));",
			),
			true,
		),
		expectEqual(
			"f64 variable with integer literals keeps the f64 overload",
			integerLiteralProgram.includes(
				"f64 mixed = core_numeric::clampThree(x64, (f64)(0), (f64)(3));",
			),
			true,
		),
		expectEqual(
			"f64 variable with integer literals is never cast to f32",
			integerLiteralProgram.includes("(f32)(x64)"),
			false,
		),
		expectEqual(
			"integer literal arguments keep the f32 overload",
			integerLiteralProgram.includes(
				"f32 fallback = core_numeric::clampThree(",
			),
			true,
		),
	];
};

const checkLspWarnings = () => {
	const source = [
		`import { scale, onlyFloat, narrow } from '${PACKAGE_NAME}'`,
		"const x64: f64 = 1.5",
		"export const converted: f32 = scale(x64)",
		"const wide: u64 = 5",
		"export const narrowed: i32 = narrow(wide)",
		"const small: i8 = 1",
		"export const safe: f32 = onlyFloat(small)",
	].join("\n");
	const diagnostics = computeDiagnostics(
		source,
		null,
		buildLibraries(),
		true,
		false,
	);
	const warnings = diagnostics.filter((diagnostic) => {
		return diagnostic.severity === LSP_WARNING_SEVERITY;
	});
	const errors = diagnostics.filter((diagnostic) => {
		return (
			diagnostic.severity !== LSP_WARNING_SEVERITY && diagnostic.severity !== 4
		);
	});

	return [
		expectEqual(
			"LSP reports no diagnostic for implicit numeric conversions",
			diagnostics.length,
			0,
		),
		expectEqual(
			"LSP numeric conversions never become errors",
			errors.length,
			0,
		),
		expectEqual(
			"LSP no longer warns on f64 into an f32 context",
			warnings.some((diagnostic) => {
				return diagnostic.code === ERROR_CODE.assignmentTypeMismatch;
			}),
			false,
		),
		expectEqual(
			"LSP no longer warns on u64 into an i32 parameter",
			warnings.some((diagnostic) => {
				return diagnostic.code === ERROR_CODE.argumentTypeMismatch;
			}),
			false,
		),
		expectEqual(
			"LSP keeps the i32 into f32 conversion warning-free",
			computeDiagnostics(
				[
					`import { onlyFloat } from '${PACKAGE_NAME}'`,
					"const whole: i32 = 1",
					"export const converted: f32 = onlyFloat(whole)",
				].join("\n"),
				null,
				buildLibraries(),
				true,
				false,
			).filter((diagnostic) => {
				return diagnostic.severity === LSP_WARNING_SEVERITY;
			}).length,
			0,
		),
	];
};

const checkIntegerLiteralOverloadWarnings = () => {
	const { ast } = parseSource(
		`import { clampThree } from '${PACKAGE_NAME}'\n${[
			"const setup = () => {}",
			"const main = () => {",
			"    setup()",
			"    const x64: f64 = 1.5",
			"    const clamped = clampThree(x64, 0, 3)",
			"}",
		].join("\n")}\n`,
	);
	const warnings = check(ast, buildLibraries()).errors.filter((error) => {
		return error.code === ERROR_CODE.argumentTypeMismatch;
	});

	return [
		expectEqual(
			"f64 variable with integer literals produces no argument warning",
			warnings.length,
			0,
		),
	];
};

const checkDuplicateDeclarations = () => {
	const distinctSignatures = [
		"export const pick = (value: f32): f32 => {",
		"    return value",
		"}",
		"export const pick = (value: f64): f64 => {",
		"    return value",
		"}",
	].join("\n");
	const identicalSignatures = [
		"export const pick = (value: f32): f32 => {",
		"    return value",
		"}",
		"export const pick = (value: f32): f32 => {",
		"    return value",
		"}",
	].join("\n");
	const coreLibraries = buildLibraries({
		isLibrary: true,
		libraryPackage: PACKAGE_NAME,
		coreLibraryPackages: new Set([PACKAGE_NAME]),
	});
	const userLibraries = buildLibraries({ isLibrary: true });

	const countDuplicates = (source, libraries) => {
		const { ast } = parseSource(source);
		return check(ast, libraries).errors.filter((error) => {
			return error.code === ERROR_CODE.duplicateDeclaration;
		}).length;
	};

	return [
		expectEqual(
			"core library accepts duplicate names with distinct signatures",
			countDuplicates(distinctSignatures, coreLibraries),
			0,
		),
		expectEqual(
			"core library rejects duplicate names with identical signatures",
			countDuplicates(identicalSignatures, coreLibraries),
			1,
		),
		expectEqual(
			"user libraries still reject duplicate declarations",
			countDuplicates(distinctSignatures, userLibraries),
			1,
		),
	];
};

const countWarningsFor = (lines) => {
	const body = lines.map((line) => {
		return `    ${line}`;
	});
	const { ast } = parseSource(
		`import { narrow, wideClamp, widen } from '${PACKAGE_NAME}'\n${[
			"const setup = () => {}",
			"const main = () => {",
			"    setup()",
			...body,
			"}",
			"main()",
		].join("\n")}\n`,
	);
	const errors = check(ast, buildLibraries()).errors;
	const warnings = errors.filter((error) => {
		return error.code === ERROR_CODE.argumentTypeMismatch;
	});
	return {
		errors: errors.filter((error) => {
			return (error.severity ?? SEVERITY.error) === SEVERITY.error;
		}),
		warnings,
	};
};

const checkConversionWarnings = () => {
	const narrowToI32 = countWarningsFor([
		"const wide: u64 = 5",
		"export const narrowed: i32 = narrow(wide)",
	]);
	const narrowToI64 = countWarningsFor([
		"const wide: u64 = 5",
		"export const widened: i64 = widen(wide)",
	]);
	const wideUnsigned = countWarningsFor([
		"const big: u32 = 3000000000",
		"const low: i32 = -5",
		"const high: i32 = 10",
		"export const clamped = wideClamp(big, 0, 10)",
		"export const mixed = wideClamp(big, low, high)",
	]);
	return [
		expectEqual(
			"u64 into i32 conversion no longer emits an argument warning",
			narrowToI32.warnings.length,
			0,
		),
		expectEqual(
			"u64 into i32 conversion never produces an error",
			narrowToI32.errors.length,
			0,
		),
		expectEqual(
			"u64 into i64 conversion no longer emits an argument warning",
			narrowToI64.warnings.length,
			0,
		),
		expectEqual(
			"u64 into i64 conversion never produces an error",
			narrowToI64.errors.length,
			0,
		),
		expectEqual(
			"a u32 above the i32 range widens into i64 without a warning",
			wideUnsigned.warnings.length,
			0,
		),
	];
};

// Every implicit numeric conversion the checker used to report through
// `argumentTypeMismatch`/`assignmentTypeMismatch` is now silent at the checker
// level: identifier arguments (integer and float), member arguments (integer
// and float), literals, resolved method arguments, declarations, assignments
// and ternary branches. Only the hover explains the potential loss.
const IMPLICIT_CONVERSION_ROUTES_SOURCE = [
	"const takeU8 = (value: u8) => { }",
	"const takeF32 = (value: f32) => { }",
	"type Wide = { value: i32, ratio: f64 }",
	"type Store = { put: (value: u8) => void, forward: (value: f64) => void }",
	"type Narrow = { level: u8 }",
	"type Counter = { count: u8, bump: (value: i16) => void }",
	"const run = () => {",
	"    const whole: i32 = 1",
	"    const float: f64 = 1.5",
	"    const wide: Wide = { value: 300, ratio: 1.5 }",
	"    takeU8(whole)",
	"    takeF32(float)",
	"    takeU8(wide.value)",
	"    takeF32(wide.ratio)",
	"    takeU8(1.5)",
	"    takeU8(1000)",
	"    const store: Store = { put: (value: u8) => { }, forward: (value: f64) => { this.put(value) } }",
	"    store.put(whole)",
	"    const declared: u8 = whole",
	"    let assigned: u8 = 0",
	"    assigned = float",
	"    takeU8(whole > 0 ? whole : 0)",
	"    const wideValue: i16 = 200",
	"    const narrowed: Narrow = { level: wideValue }",
	"    let counter: Counter = { count: 0, bump: (value: i16) => { this.count = value } }",
	"    counter.bump(wideValue)",
	"}",
].join("\n");

const checkImplicitConversionRoutesHaveNoDiagnostics = () => {
	const { ast } = parseSource(IMPLICIT_CONVERSION_ROUTES_SOURCE);
	const numericErrors = check(ast, buildLibraries()).errors.filter((error) => {
		return (
			error.code === ERROR_CODE.argumentTypeMismatch ||
			error.code === ERROR_CODE.assignmentTypeMismatch
		);
	});
	return [
		expectEqual(
			"implicit numeric conversions on every checker route report no diagnostic",
			numericErrors.length,
			0,
		),
	];
};

// The removal of the implicit numeric diagnostics must not swallow real type
// errors on the same routes.
const REAL_TYPE_ERRORS_SOURCE = [
	"const takeU8 = (value: u8) => { }",
	"type Store = { put: (value: u8) => void }",
	"const run = () => {",
	'    takeU8("hello")',
	"    takeU8('a')",
	"    const maybe: u8 | null = null",
	"    takeU8(maybe)",
	'    const declared: u8 = "hello"',
	"    const store: Store = { put: (value: u8) => { } }",
	"    store.put(true)",
	"}",
].join("\n");

const checkRealTypeErrorsRemain = () => {
	const { ast } = parseSource(REAL_TYPE_ERRORS_SOURCE);
	const errors = check(ast, buildLibraries()).errors.filter((error) => {
		return (
			error.code === ERROR_CODE.argumentTypeMismatch ||
			error.code === ERROR_CODE.assignmentTypeMismatch
		);
	});
	return [
		expectEqual(
			"non-numeric, char and nullable values still report their type error",
			errors.length,
			5,
		),
	];
};

// Object-literal fields follow the same rule as declarations and assignments:
// a numeric conversion is silent, but a non-numeric field value keeps its
// `objectFieldTypeMismatch`.
const OBJECT_FIELD_CONVERSION_SOURCE = [
	"type Level = { level: u8 }",
	"let wideValue: i16 = 200",
	"const numericField: Level = { level: wideValue }",
].join("\n");

const OBJECT_FIELD_STRING_SOURCE = [
	"type Level = { level: u8 }",
	'const stringField: Level = { level: "high" }',
].join("\n");

const checkObjectFieldConversions = () => {
	const numeric = check(parseSource(OBJECT_FIELD_CONVERSION_SOURCE).ast, {
		...buildLibraries(),
		wordSize: WORD_SIZE,
	});
	const stringCase = check(parseSource(OBJECT_FIELD_STRING_SOURCE).ast, {
		...buildLibraries(),
		wordSize: WORD_SIZE,
	});
	const numericMismatches = numeric.errors.filter((error) => {
		return error.code === ERROR_CODE.objectFieldTypeMismatch;
	});
	const stringMismatches = stringCase.errors.filter((error) => {
		return error.code === ERROR_CODE.objectFieldTypeMismatch;
	});

	return [
		expectEqual(
			"an i16 field value stored in u8 produces no objectFieldTypeMismatch",
			numericMismatches.length,
			0,
		),
		expectEqual(
			"a string field value stored in u8 still produces objectFieldTypeMismatch",
			stringMismatches.length,
			1,
		),
	];
};

// A nullable object field must accept a value assignable to its non-nullable
// part (`T` is assignable to `T | null`), just like a declaration or an
// assignment. `null` keeps being accepted, and non-assignable values (string,
// wider numeric conversions) still report `objectFieldTypeMismatch`.
const NULLABLE_FIELD_POSITIVE_SOURCE = [
	"type Reading = { value: i16 | null }",
	"const reading: Reading = { value: 5 as i16 }",
].join("\n");

const NULLABLE_FIELD_NULL_SOURCE = [
	"type Reading = { value: i16 | null }",
	"const reading: Reading = { value: null }",
].join("\n");

const NULLABLE_FIELD_INFERRED_SOURCE = [
	"const reading = { value: 5 as i16 }",
].join("\n");

const NULLABLE_FIELD_STRING_SOURCE = [
	"type Reading = { value: i16 | null }",
	'const reading: Reading = { value: "high" }',
].join("\n");

const NULLABLE_FIELD_WIDER_SOURCE = [
	"type Reading = { value: i16 | null }",
	"let wideValue: i32 = 100000",
	"const reading: Reading = { value: wideValue }",
].join("\n");

// A nullable source of a different numeric type must not be narrowed into the
// field's nullable storage. Otherwise codegen would emit `nullable<i16>` from a
// `nullable<u8>`/`nullable<i8>`, which does not compile on AVR. Both the target
// and the source are nullable, so this must still report `objectFieldTypeMismatch`.
const NULLABLE_FIELD_CROSS_NULLABLE_SOURCE = [
	"type Reading = { value: i16 | null }",
	"const small: u8 | null = 5 as u8",
	"const tiny: i8 | null = 5 as i8",
	"const fromUnsigned: Reading = { value: small }",
	"const fromSigned: Reading = { value: tiny }",
].join("\n");

// An integer literal without a cast is inferred as a narrow type (e.g. `i8`),
// so it must be validated by value against the field's non-nullable part: `5`
// fits in `u8`/`u16`/`u32`, while `300` does not fit in `u8` and must stay an
// error even though it would fit in a wider unsigned field.
const NULLABLE_UNSIGNED_FIELD_LITERAL_SOURCE = [
	"type U8Box = { value: u8 | null }",
	"type U16Box = { value: u16 | null }",
	"type U32Box = { value: u32 | null }",
	"const u8Box: U8Box = { value: 5 }",
	"const u16Box: U16Box = { value: 5 }",
	"const u32Box: U32Box = { value: 5 }",
].join("\n");

const NULLABLE_UNSIGNED_FIELD_OVERFLOW_SOURCE = [
	"type U8Box = { value: u8 | null }",
	"const u8Box: U8Box = { value: 300 }",
].join("\n");

// A variable already typed `i16 | null` stored in an `i16 | null` field must be
// accepted without re-wrapping it: the value already has the nullable storage.
const NULLABLE_SAME_TYPE_SOURCE = [
	"type Reading = { value: i16 | null }",
	"const source: i16 | null = 5 as i16",
	"const reading: Reading = { value: source }",
].join("\n");

// A nullable field of an array type accepts an array literal/array value and
// must store it inside the single `nullable<Array<E>>` wrapper, never as a bare
// `{ … }` initializer that would not compile against `nullable<Array<E>>`.
const NULLABLE_ARRAY_FIELD_LITERAL_SOURCE = [
	"type Buffer = { data: u8[] | null }",
	"const buffer: Buffer = { data: [1, 2, 3] }",
].join("\n");

const NULLABLE_ARRAY_FIELD_VARIABLE_SOURCE = [
	"type Buffer = { data: u8[] | null }",
	"const source: u8[] = [1, 2]",
	"const buffer: Buffer = { data: source }",
].join("\n");

// A scalar of a different numeric type is accepted only when it is assignable
// to the payload (`i16 -> f32` widens), and codegen must cast it so C++11 list
// initialization accepts it: `nullable<f32>{ false, (f32)(source) }`.
const NULLABLE_FLOAT_FROM_INTEGER_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const source: i16 = 5",
	"const reading: Reading = { value: source }",
].join("\n");

// A non-array value cannot fill a nullable array field.
const NULLABLE_ARRAY_FIELD_SCALAR_SOURCE = [
	"type Buffer = { data: u8[] | null }",
	"const buffer: Buffer = { data: 5 }",
].join("\n");

// An optional field that is also nullable (`value?: T | null`) collapses to a
// single `nullable<T>` slot: the two markers mean the same "absent or null"
// state, so neither the struct nor the initializer may nest `nullable<nullable<T>>`.
const OPTIONAL_NULLABLE_FIELD_SOURCE = [
	"type Box = { value?: i16 | null }",
	"const withValue: Box = { value: 5 }",
	"const empty: Box = {}",
	"const asNull: Box = { value: null }",
].join("\n");

const OPTIONAL_NULLABLE_FIELD_VARIABLE_SOURCE = [
	"type Box = { value?: i16 | null }",
	"const source: i16 | null = 5 as i16",
	"const box: Box = { value: source }",
].join("\n");

// Nested object literals inside nullable object fields are validated against the
// field payload (`Inner`), not the raw `Inner | null` type, mirroring the
// codegen that already boxes `nullable<Object<Inner>>`. A nested depth of two
// and a nullable variable source must stay accepted.
const NESTED_NULLABLE_OBJECT_LITERAL_SOURCE = [
	"type Inner = { value: i16 | null }",
	"type Deep = { inner: Inner | null }",
	"type Outer = { deep: Deep | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const throughVariable: Deep = { inner: { value: 5 as i16 } }",
	"    const outer: Outer = { deep: { inner: { value: 5 as i16 } } }",
	"}",
	"main()",
].join("\n");

const NESTED_NULLABLE_OBJECT_VARIABLE_SOURCE = [
	"type Inner = { value: i16 | null }",
	"type Outer = { inner: Inner | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const inner: Inner | null = null",
	"    const outer: Outer = { inner: inner }",
	"}",
	"main()",
].join("\n");

// An invalid nested field must still fail: stripping `| null` only resolves the
// object type, it does not skip validation of the payload's own fields.
const NESTED_NULLABLE_OBJECT_INVALID_SOURCE = [
	"type Inner = { value: i16 }",
	"type Outer = { inner: Inner | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	'    const outer: Outer = { inner: { value: "bad" } }',
	"}",
	"main()",
].join("\n");

// A large integer literal stored in an `f32` payload needs an explicit `(f32)`
// cast: C++11 list initialization rejects the implicit narrowing when the value
// cannot be represented exactly. `16777216` (2^24) and `5` stay cast-free.
const LARGE_FLOAT_LITERAL_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const unrepresentable: Reading = { value: 16777217 }",
	"    const boundary: Reading = { value: 16777216 }",
	"    const small: Reading = { value: 5 }",
	"}",
	"main()",
].join("\n");

// A decimal literal that `f32` cannot hold exactly is also a narrowing
// conversion in C++11 list initialization, so it needs `(f32)`. Exact decimals
// (`1.5`) stay cast-free.
const NON_EXACT_FLOAT_LITERAL_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const unrepresentable: Reading = { value: 1.123456789012345 }",
	"    const exact: Reading = { value: 1.5 }",
	"    const boundary: Reading = { value: 16777216 }",
	"    const small: Reading = { value: 5 }",
	"}",
	"main()",
].join("\n");

// An integer past 2^53 collapses in the JS `number`, so exactness must come from
// the raw lexeme: `9007199254740993` needs `(f64)`, `9007199254740992` does not.
const LARGE_F64_LITERAL_SOURCE = [
	"type Reading = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const unrepresentable: Reading = { value: 9007199254740993 }",
	"    const boundary: Reading = { value: 9007199254740992 }",
	"    const small: Reading = { value: 5 }",
	"}",
	"main()",
].join("\n");

// Integer lexemes past `LLONG_MAX` (2^64, 2^100, ...) are representable in the
// destination float but cannot be written as C++11 integer literals: they must
// be emitted as floating literals (and the software `f64` strategy through
// `fromBits`, since AVR's `double` is 32 bits).
const TWO_POWER_100_TEXT = (2n ** 100n).toString();
const TWO_POWER_1024_TEXT = (2n ** 1024n).toString();

const TOKEN_OVERFLOW_FLOAT_LITERAL_SOURCE = [
	"type F32Box = { value: f32 | null }",
	"type F64Box = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const f32box: F32Box = { value: 18446744073709551616 }",
	`    const f32power: F32Box = { value: ${TWO_POWER_100_TEXT} }`,
	"    const f64box: F64Box = { value: 18446744073709551616 }",
	`    const f64power: F64Box = { value: ${TWO_POWER_100_TEXT} }`,
	"}",
	"main()",
].join("\n");

// A literal beyond the C++ floating-literal range is invalid, not a precision
// loss: `1e400` and 2^1024 overflow `double`, and 2^1024 also overflows `f32`.
const OUT_OF_CPP_RANGE_FLOAT_LITERAL_SOURCE = [
	"type F32Box = { value: f32 | null }",
	"type F64Box = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const f32Exponent: F32Box = { value: 1e400 }",
	"    const f64Exponent: F64Box = { value: 1e400 }",
	`    const f32Power: F32Box = { value: ${TWO_POWER_1024_TEXT} }`,
	"}",
	"main()",
].join("\n");

// `-5`/`-16777216` parse as a unary expression around a literal, not as a
// literal, so they must still be decided from the signed raw lexeme: exact
// negatives stay cast-free and non-exact ones get the minimal cast.
const NEGATIVE_FLOAT_LITERAL_SOURCE = [
	"type F32Box = { value: f32 | null }",
	"type F64Box = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const negativeSmall: F32Box = { value: -5 }",
	"    const negativeBoundary: F32Box = { value: -16777216 }",
	"    const negativeInexact: F32Box = { value: -16777217 }",
	"    const negativeDecimal: F32Box = { value: -1.5 }",
	"    const negativeDecimalInexact: F32Box = { value: -1.123456789012345 }",
	"    const negativeF64Boundary: F64Box = { value: -9007199254740992 }",
	"    const negativeF64Inexact: F64Box = { value: -9007199254740993 }",
	"}",
	"main()",
].join("\n");

// A literal wrapped in parentheses and/or an `as` cast must be validated and
// emitted exactly like the bare lexeme: the range error and the codegen choice
// must look through the wrapper instead of falling back to the generic cast.
const WRAPPED_OUT_OF_RANGE_FLOAT_LITERAL_SOURCE = [
	"type F32Box = { value: f32 | null }",
	"type F64Box = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const parenExponent: F32Box = { value: (1e400) }",
	"    const castExponent: F32Box = { value: 1e400 as f32 }",
	"    const nestedExponent: F32Box = { value: ((1e400)) }",
	"    const doubleNegative: F32Box = { value: -(-1e400) }",
	"    const negativeNested: F32Box = { value: -((1e400)) }",
	`    const parenPower: F32Box = { value: ((${TWO_POWER_1024_TEXT})) }`,
	"    const castUnary: F32Box = { value: (-1e400) as f32 }",
	"}",
	"main()",
].join("\n");

// Positive wrapped literals: parentheses around an exact/inexact literal keep
// the same minimal cast the bare lexeme gets, without duplicating the cast.
const WRAPPED_POSITIVE_FLOAT_LITERAL_SOURCE = [
	"type F32Box = { value: f32 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const parenDecimal: F32Box = { value: (1.5) }",
	"    const parenInteger: F32Box = { value: (16777217) }",
	"    const parenExact: F32Box = { value: ((16777216)) }",
	"}",
	"main()",
].join("\n");

// An `f32[]` field element is contextually typed by the element type and built
// element-wise, so an out-of-range float literal must be rejected on the element
// itself instead of reaching codegen. (See the sibling fixtures below for `f64[]`,
// deeper nesting, expression elements and the `f32`/`f64` range threshold.)
const FLOAT_ARRAY_OUT_OF_RANGE_SOURCE = [
	"type FloatList = { value: f32[] | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const list: FloatList = { value: [1e400] }",
	"}",
	"main()",
].join("\n");

const NESTED_FLOAT_ARRAY_OUT_OF_RANGE_SOURCE = [
	"type FloatGrid = { value: f32[][] | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const grid: FloatGrid = { value: [[1e400]] }",
	"}",
	"main()",
].join("\n");

// The same element-wise rule applies to `f64[]` fields: `1e400` overflows `f64`
// too, so it must be rejected on the element instead of reaching codegen.
const F64_ARRAY_OUT_OF_RANGE_SOURCE = [
	"type FloatList = { value: f64[] | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const list: FloatList = { value: [1e400] }",
	"}",
	"main()",
].join("\n");

// The element rule holds at any array depth: an out-of-range literal in a
// three-level `f32[][][]` grid is rejected on the innermost element.
const THREE_LEVEL_FLOAT_ARRAY_OUT_OF_RANGE_SOURCE = [
	"type FloatCube = { value: f32[][][] | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const cube: FloatCube = { value: [[[1e400]]] }",
	"}",
	"main()",
].join("\n");

// An array element can itself be a compound expression: `1e400 + 0` must be
// validated over the inner literal, not the array or the enclosing expression.
const FLOAT_ARRAY_EXPRESSION_OUT_OF_RANGE_SOURCE = [
	"type FloatList = { value: f32[] | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const list: FloatList = { value: [1e400 + 0] }",
	"}",
	"main()",
].join("\n");

// The `f32`/`f64` range boundary is per element type: `1e39` overflows `f32`
// (rejected) but is a valid `f64` literal (accepted), so the same lexeme cannot
// be range-checked globally.
const FLOAT_RANGE_THRESHOLD_SOURCE = [
	"type F32List = { value: f32[] | null }",
	"type F64List = { value: f64[] | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const overflow: F32List = { value: [1e39] }",
	"    const fits: F64List = { value: [1e39] }",
	"}",
	"main()",
].join("\n");

// A float field can be initialized by a compound expression. An unrepresentable
// literal anywhere in that expression (`+`, parentheses, unary sign, `as` cast)
// is still invalid C++ and must be reported over the literal itself.
const buildFloatExpressionSource = (expression) => {
	return [
		"type FloatBox = { value: f32 | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		`    const sum: FloatBox = { value: ${expression} }`,
		"}",
		"main()",
	].join("\n");
};

const FLOAT_EXPRESSION_VARIANTS = [
	"1e400 + 0",
	"(1e400) + 0",
	"-1e400 + 0",
	"1e400 as f32 + 0",
];

const FLOAT_EXPRESSION_OUT_OF_RANGE_SOURCE = [
	"type FloatBox = { value: f32 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const sum: FloatBox = { value: 1e400 + 0 }",
	"    const parenSum: FloatBox = { value: (1e400) + 0 }",
	"    const negativeSum: FloatBox = { value: -1e400 + 0 }",
	"    const castSum: FloatBox = { value: 1e400 as f32 + 0 }",
	"}",
	"main()",
].join("\n");

// Positive destination cases: every literal is a valid C++ floating-point value
// for `f32`, so they must pass and keep their emission cast-free (or with the
// single cast the conversion needs), never duplicating the cast.
const FLOAT_DESTINATION_POSITIVE_SOURCE = [
	"type FloatList = { value: f32[] | null }",
	"type FloatBox = { value: f32 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const pair: FloatList = { value: [1.5, 2.5] }",
	"    const sum: FloatBox = { value: 1.5 + 2 }",
	"    const edges: FloatList = { value: [1e23, 3.4e38] }",
	"}",
	"main()",
].join("\n");

const F64_BOUNDARY_FLOAT_LITERAL_SOURCE = [
	"type F64Box = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const below: F64Box = { value: 9007199254740991 }",
	"    const exact: F64Box = { value: 9007199254740992 }",
	"    const above: F64Box = { value: 9007199254740993 }",
	"}",
	"main()",
].join("\n");

// A decimal/exponent lexeme is a C++ `double` literal even when its inferred
// type is `f32` (`3.4e38`, `1e23` infer as `f32`, yet neither is exactly an
// `f32`). The destination `f32` needs an explicit cast and the precision
// warning must follow the lexeme's value, not its inferred type.
const INEXACT_F32_DECIMAL_LITERAL_SOURCE = [
	"type Reading = { value: f32 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const edge: Reading = { value: 3.4e38 }",
	"    const exponent: Reading = { value: 1e23 }",
	"    const exact: Reading = { value: 1.5 }",
	"    const boundary: Reading = { value: 16777216 }",
	"    const small: Reading = { value: 5 }",
	"}",
	"main()",
].join("\n");

// On the software `f64` strategy every finite lexeme (decimal and exponent
// included) is stored through `f64::fromBits`; native doubles keep the text.
const SOFTWARE_F64_DECIMAL_LITERAL_SOURCE = [
	"type F64Box = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const decimal: F64Box = { value: 1.5 }",
	"    const exponent: F64Box = { value: 2.5e38 }",
	"    const negative: F64Box = { value: -1.5 }",
	"}",
	"main()",
].join("\n");

// `9007199254740993.0` writes an integer past 2^53 as a decimal lexeme: native
// `f64` keeps the text (no cast needed) but must warn about the lost precision;
// software `f64` emits the rounded double through `fromBits`.
const DECIMAL_INTEGER_F64_PRECISION_SOURCE = [
	"type F64Box = { value: f64 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const inexact: F64Box = { value: 9007199254740993.0 }",
	"    const exact: F64Box = { value: 9007199254740992.0 }",
	"}",
	"main()",
].join("\n");

const countObjectFieldMismatches = (source) => {
	const { ast } = parseSource(source);
	const errors = check(ast, {
		...buildLibraries(),
		wordSize: WORD_SIZE,
	}).errors;
	return errors.filter((error) => {
		return error.code === ERROR_CODE.objectFieldTypeMismatch;
	}).length;
};

const countLspObjectFieldMismatches = (source) => {
	return computeDiagnostics(source, null, {}, true, false).filter(
		(diagnostic) => {
			return diagnostic.code === ERROR_CODE.objectFieldTypeMismatch;
		},
	).length;
};

// The codegen must never accept one of these shapes and then emit C++ that does
// not compile: an unwrapped array into `nullable<Array<E>>`, a narrowing scalar
// without a cast, or a doubly-wrapped `nullable<nullable<T>>` for an optional
// nullable field.
const checkNullableContainerAndConversionSoundness = () => {
	const arrayLiteralSource = [
		"type Buffer = { data: u8[] | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const buffer: Buffer = { data: [1, 2, 3] }",
		"}",
		"main()",
	].join("\n");
	const arrayLiteralMain = generateProgram(arrayLiteralSource);
	const arrayVariableSource = [
		"type Buffer = { data: u8[] | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const source: u8[] = [1, 2]",
		"    const buffer: Buffer = { data: source }",
		"}",
		"main()",
	].join("\n");
	const arrayVariableMain = generateProgram(arrayVariableSource);
	const floatSource = [
		"type Reading = { value: f32 | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const source: i16 = 5",
		"    const reading: Reading = { value: source }",
		"}",
		"main()",
	].join("\n");
	const floatMain = generateProgram(floatSource);
	const optionalNullableSource = [
		"type Box = { value?: i16 | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const withValue: Box = { value: 5 }",
		"    const empty: Box = {}",
		"    const asNull: Box = { value: null }",
		"}",
		"main()",
	].join("\n");
	const optionalNullableMain = generateProgram(optionalNullableSource);
	const optionalNullableVariableSource = [
		"type Box = { value?: i16 | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const source: i16 | null = 5 as i16",
		"    const box: Box = { value: source }",
		"}",
		"main()",
	].join("\n");
	const optionalNullableVariableMain = generateProgram(
		optionalNullableVariableSource,
	);
	return [
		expectEqual(
			"a nullable array field accepts an array literal",
			countObjectFieldMismatches(NULLABLE_ARRAY_FIELD_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"a nullable array field accepts an array value",
			countObjectFieldMismatches(NULLABLE_ARRAY_FIELD_VARIABLE_SOURCE),
			0,
		),
		expectEqual(
			"a nullable array field rejects a scalar value",
			countObjectFieldMismatches(NULLABLE_ARRAY_FIELD_SCALAR_SOURCE),
			1,
		),
		expectEqual(
			"a nullable f32 field accepts an assignable i16 value",
			countObjectFieldMismatches(NULLABLE_FLOAT_FROM_INTEGER_SOURCE),
			0,
		),
		expectEqual(
			"an optional nullable field accepts a value, an empty literal and null",
			countObjectFieldMismatches(OPTIONAL_NULLABLE_FIELD_SOURCE),
			0,
		),
		expectEqual(
			"an optional nullable field accepts a nullable value",
			countObjectFieldMismatches(OPTIONAL_NULLABLE_FIELD_VARIABLE_SOURCE),
			0,
		),
		expectEqual(
			"codegen wraps an array literal into `nullable<Array<u8>>`",
			arrayLiteralMain.includes(
				"nullable<core_array::Array<u8>>{ false, core_array::Array<u8>(1, 2, 3) }",
			) && !arrayLiteralMain.includes("Buffer{ core_array"),
			true,
		),
		expectEqual(
			"codegen wraps an array value into `nullable<Array<u8>>`",
			arrayVariableMain.includes(
				"nullable<core_array::Array<u8>>{ false, source }",
			),
			true,
		),
		expectEqual(
			"codegen casts an i16 payload for an `f32 | null` field",
			floatMain.includes("nullable<f32>{ false, (f32)(source) }"),
			true,
		),
		expectEqual(
			"codegen stores an optional nullable field as a single `nullable<i16>`",
			optionalNullableMain.includes("nullable<i16> value;") &&
				!optionalNullableMain.includes("nullable<nullable<"),
			true,
		),
		expectEqual(
			"codegen initializes an optional nullable field with a single wrapper",
			optionalNullableMain.includes("Box{ nullable<i16>{ false, 5 } }"),
			true,
		),
		expectEqual(
			"codegen uses a nullable value as-is for an optional nullable field",
			optionalNullableVariableMain.includes("Box{ source }"),
			true,
		),
		expectEqual(
			"LSP reports no mismatch for an array literal in a nullable array field",
			countLspObjectFieldMismatches(NULLABLE_ARRAY_FIELD_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"LSP reports no mismatch for an i16 value in an `f32 | null` field",
			countLspObjectFieldMismatches(NULLABLE_FLOAT_FROM_INTEGER_SOURCE),
			0,
		),
		expectEqual(
			"LSP reports no mismatch for an optional nullable field",
			countLspObjectFieldMismatches(OPTIONAL_NULLABLE_FIELD_SOURCE),
			0,
		),
	];
};

const checkNullableObjectFieldAssignment = () => {
	const positiveSource = [
		"type Reading = { value: i16 | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const reading: Reading = { value: 5 as i16 }",
		"}",
		"main()",
	].join("\n");
	const main = generateProgram(positiveSource);
	const lspMismatches = computeDiagnostics(
		positiveSource,
		null,
		{},
		true,
		false,
	).filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.objectFieldTypeMismatch;
	});
	const unsignedPositiveSource = [
		"type U8Box = { value: u8 | null }",
		"type U16Box = { value: u16 | null }",
		"type U32Box = { value: u32 | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const u8Box: U8Box = { value: 5 }",
		"    const u16Box: U16Box = { value: 5 }",
		"    const u32Box: U32Box = { value: 5 }",
		"}",
		"main()",
	].join("\n");
	const unsignedMain = generateProgram(unsignedPositiveSource);
	const unsignedLspMismatches = computeDiagnostics(
		unsignedPositiveSource,
		null,
		{},
		true,
		false,
	).filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.objectFieldTypeMismatch;
	});
	const sameTypeSource = [
		"type Reading = { value: i16 | null }",
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const source: i16 | null = 5 as i16",
		"    const reading: Reading = { value: source }",
		"    const empty: Reading = { value: null }",
		"}",
		"main()",
	].join("\n");
	const sameTypeMain = generateProgram(sameTypeSource);
	return [
		expectEqual(
			"an i16 value is assignable to an `i16 | null` object field",
			countObjectFieldMismatches(NULLABLE_FIELD_POSITIVE_SOURCE),
			0,
		),
		expectEqual(
			"null is still accepted by an `i16 | null` object field",
			countObjectFieldMismatches(NULLABLE_FIELD_NULL_SOURCE),
			0,
		),
		expectEqual(
			"an inferred object literal keeps the i16 value assignable",
			countObjectFieldMismatches(NULLABLE_FIELD_INFERRED_SOURCE),
			0,
		),
		expectEqual(
			"a string value is still rejected by an `i16 | null` object field",
			countObjectFieldMismatches(NULLABLE_FIELD_STRING_SOURCE),
			1,
		),
		expectEqual(
			"a wider i32 value is still rejected by an `i16 | null` object field",
			countObjectFieldMismatches(NULLABLE_FIELD_WIDER_SOURCE),
			1,
		),
		expectEqual(
			"a cross-nullable u8/i8 value is rejected by an `i16 | null` object field",
			countObjectFieldMismatches(NULLABLE_FIELD_CROSS_NULLABLE_SOURCE),
			2,
		),
		expectEqual(
			"an uncast integer literal is assignable to `u8 | null`, `u16 | null` and `u32 | null` fields",
			countObjectFieldMismatches(NULLABLE_UNSIGNED_FIELD_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"an out-of-range integer literal is still rejected by a `u8 | null` field",
			countObjectFieldMismatches(NULLABLE_UNSIGNED_FIELD_OVERFLOW_SOURCE),
			1,
		),
		expectEqual(
			"an `i16 | null` value is assignable to an `i16 | null` field without mismatch",
			countObjectFieldMismatches(NULLABLE_SAME_TYPE_SOURCE),
			0,
		),
		expectEqual(
			"codegen wraps the field value in the nullable storage",
			main.includes("nullable<i16>{ false, (i16)(5) }"),
			true,
		),
		expectEqual(
			"codegen wraps an uncast u8 literal as `nullable<u8>{ false, 5 }`",
			unsignedMain.includes("nullable<u8>{ false, 5 }"),
			true,
		),
		expectEqual(
			"codegen wraps an uncast u16 literal as `nullable<u16>{ false, 5 }`",
			unsignedMain.includes("nullable<u16>{ false, 5 }"),
			true,
		),
		expectEqual(
			"codegen wraps an uncast u32 literal as `nullable<u32>{ false, 5 }`",
			unsignedMain.includes("nullable<u32>{ false, 5 }"),
			true,
		),
		expectEqual(
			"codegen keeps a same-type nullable value without a double wrap",
			sameTypeMain.includes("Reading{ source }") &&
				!sameTypeMain.includes("nullable<i16>{ false, source"),
			true,
		),
		expectEqual(
			"codegen emits the typed null value for `{ value: null }`",
			sameTypeMain.includes("nullable<i16>{ true, 0 }"),
			true,
		),
		expectEqual(
			"LSP reports no objectFieldTypeMismatch for an i16 value in an `i16 | null` field",
			lspMismatches.length,
			0,
		),
		expectEqual(
			"LSP reports no objectFieldTypeMismatch for an uncast literal in a `u8 | null` field",
			unsignedLspMismatches.length,
			0,
		),
	];
};

// `return { … }` and `target = { … }` use the SAME field rules as a declaration:
// the object literal is rendered against the declared object type, so nullable
// and array fields are wrapped and optional+nullable fields collapse instead of
// emitting invalid C++ (`Buffer{ { 1, 2, 3 } }`) or a silent null (`Box{ 7 }`).
const nullableReturnBufferLiteralSource = [
	"type Buffer = { data: u8[] | null }",
	"const make = (): Buffer => { return { data: [1, 2, 3] } }",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const nullableReturnBufferVariableSource = [
	"type Buffer = { data: u8[] | null }",
	"const origin: u8[] = [1, 2]",
	"const make = (): Buffer => { return { data: origin } }",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const nullableReturnFloatSource = [
	"type Reading = { value: f32 | null }",
	"const input: i16 = 5",
	"const make = (): Reading => { return { value: input } }",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const nullableReturnOptionalValueSource = [
	"type Box = { value?: i16 | null }",
	"const make = (): Box => { return { value: 7 } }",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const nullableReturnOptionalNullSource = [
	"type Box = { value?: i16 | null }",
	"const make = (): Box => { return { value: null } }",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const nullableReturnStringMismatchSource = [
	"type Reading = { value: i16 | null }",
	'const make = (): Reading => { return { value: "high" } }',
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const nullableReturnOverflowSource = [
	"type U8Box = { value: u8 | null }",
	"const make = (): U8Box => { return { value: 300 } }",
	"const setup = () => {}",
	"const main = () => { setup() }",
	"main()",
].join("\n");

const nullableAssignmentSource = [
	"type Reading = { value: i16 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    let reading: Reading = { value: null }",
	"    reading = { value: 5 as i16 }",
	"}",
	"main()",
].join("\n");

const nullableAssignmentBufferSource = [
	"type Buffer = { data: u8[] | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    let buffer: Buffer = { data: null }",
	"    buffer = { data: [1, 2, 3] }",
	"}",
	"main()",
].join("\n");

const nullableAssignmentFloatSource = [
	"type Reading = { value: f32 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    let reading: Reading = { value: null }",
	"    const input: i16 = 5",
	"    reading = { value: input }",
	"}",
	"main()",
].join("\n");

const nullableAssignmentOptionalSource = [
	"type Box = { value?: i16 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    let box: Box = {}",
	"    box = { value: 7 }",
	"    box = { value: null }",
	"}",
	"main()",
].join("\n");

const nullableAssignmentUnsignedSource = [
	"type U8Box = { value: u8 | null }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    let box: U8Box = { value: null }",
	"    box = { value: 5 }",
	"}",
	"main()",
].join("\n");

const nullableArgumentSource = [
	"type Reading = { value: i16 | null }",
	"const take = (r: Reading): i16 => { return r.value ?? 0 }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    take({ value: 5 })",
	"}",
	"main()",
].join("\n");

const nullableArgumentBufferSource = [
	"type Buffer = { data: u8[] | null }",
	"const sum = (b: Buffer): u16 => { return 0 as u16 }",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    sum({ data: [1, 2, 3] })",
	"}",
	"main()",
].join("\n");

const countLspMismatches = (source) => {
	return computeDiagnostics(source, null, {}, true, false).filter(
		(diagnostic) => {
			return diagnostic.code === ERROR_CODE.objectFieldTypeMismatch;
		},
	).length;
};

const countFloatFieldPrecisionWarnings = (source, objectTypes) => {
	const { ast } = parseSource(source);
	return collectObjectCastWarnings(ast, {
		variableTypes: { resolve: () => null },
		objectTypes,
		wordSize: WORD_SIZE,
	}).filter((warning) => {
		return warning.reason === "precision";
	}).length;
};

const checkNestedNullableObjectLiteral = () => {
	const nestedMain = generateProgram(NESTED_NULLABLE_OBJECT_LITERAL_SOURCE);
	const variableMain = generateProgram(NESTED_NULLABLE_OBJECT_VARIABLE_SOURCE);
	const nestedLspMismatches = countLspObjectFieldMismatches(
		NESTED_NULLABLE_OBJECT_LITERAL_SOURCE,
	);
	const nestedErrors = computeDiagnostics(
		NESTED_NULLABLE_OBJECT_LITERAL_SOURCE,
		null,
		{},
		true,
		false,
	).filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.objectFieldTypeMismatch;
	});
	const invalidDiagnostics = computeDiagnostics(
		NESTED_NULLABLE_OBJECT_INVALID_SOURCE,
		null,
		{},
		true,
		false,
	).filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.objectFieldTypeMismatch;
	});
	return [
		expectEqual(
			"a nested object literal in a nullable object field is accepted",
			countObjectFieldMismatches(NESTED_NULLABLE_OBJECT_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"a nullable object variable fills a nullable object field",
			countObjectFieldMismatches(NESTED_NULLABLE_OBJECT_VARIABLE_SOURCE),
			0,
		),
		expectEqual(
			"an invalid nested object field is still rejected",
			countObjectFieldMismatches(NESTED_NULLABLE_OBJECT_INVALID_SOURCE),
			1,
		),
		expectEqual(
			"codegen boxes a nested literal inside `nullable<Object<Inner>>`",
			nestedMain.includes(
				"Outer{ nullable<core_object::Object<Deep>>{ false, core_object::Object<Deep>(Deep{ nullable<core_object::Object<Inner>>{ false, core_object::Object<Inner>(Inner{ nullable<i16>{ false, (i16)(5) } }) } }) } }",
			),
			true,
		),
		expectEqual(
			"codegen keeps a nullable object variable as the field value",
			variableMain.includes("Outer{ inner }"),
			true,
		),
		expectEqual(
			"LSP reports no mismatch for a nested literal in a nullable object field",
			nestedLspMismatches,
			0,
		),
		expectEqual(
			"LSP reports no objectFieldTypeMismatch diagnostic for the nested literal",
			nestedErrors.length,
			0,
		),
		expectEqual(
			"LSP reports the nested invalid field with code and location",
			[
				invalidDiagnostics.length,
				invalidDiagnostics[0]?.code,
				String((invalidDiagnostics[0]?.range?.start?.line ?? -1) + 1),
				String((invalidDiagnostics[0]?.range?.start?.character ?? -1) + 1),
				String((invalidDiagnostics[0]?.range?.end?.character ?? -1) + 1),
			].join("|"),
			`1|${ERROR_CODE.objectFieldTypeMismatch}|6|37|51`,
		),
	];
};

const checkLargeFloatLiteralCast = () => {
	const main = generateProgram(LARGE_FLOAT_LITERAL_SOURCE);
	const precisionWarnings = countFloatFieldPrecisionWarnings(
		LARGE_FLOAT_LITERAL_SOURCE,
		{ Reading: { fields: { value: { type: "f32 | null" } } } },
	);
	const nonExactMain = generateProgram(NON_EXACT_FLOAT_LITERAL_SOURCE);
	const nonExactPrecisionWarnings = countFloatFieldPrecisionWarnings(
		NON_EXACT_FLOAT_LITERAL_SOURCE,
		{ Reading: { fields: { value: { type: "f32 | null" } } } },
	);
	const largeF64Main = generateProgram(LARGE_F64_LITERAL_SOURCE);
	const largeF64SoftwareMain = generateProgram(
		LARGE_F64_LITERAL_SOURCE,
		"software",
	);
	const largeF64PrecisionWarnings = countFloatFieldPrecisionWarnings(
		LARGE_F64_LITERAL_SOURCE,
		{ Reading: { fields: { value: { type: "f64 | null" } } } },
	);
	return [
		expectEqual(
			"a large integer literal in an `f32 | null` field is still accepted",
			countObjectFieldMismatches(LARGE_FLOAT_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"codegen casts an unrepresentable integer literal to `f32`",
			main.includes("nullable<f32>{ false, (f32)(16777217) }"),
			true,
		),
		expectEqual(
			"codegen does not duplicate the literal cast",
			main.includes("(f32)((f32)(16777217))"),
			false,
		),
		expectEqual(
			"codegen leaves exactly representable literals cast-free",
			main.includes("nullable<f32>{ false, 16777216 }") &&
				main.includes("nullable<f32>{ false, 5 }"),
			true,
		),
		expectEqual(
			"the checker warns about the integer-to-float precision loss",
			precisionWarnings,
			1,
		),
		expectEqual(
			"a non-exact decimal literal in an `f32 | null` field is accepted",
			countObjectFieldMismatches(NON_EXACT_FLOAT_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"codegen casts a non-exact decimal literal to `f32`",
			nonExactMain.includes("nullable<f32>{ false, (f32)(1.123456789012345) }"),
			true,
		),
		expectEqual(
			"codegen leaves exact `f32` decimals and integers cast-free",
			nonExactMain.includes("nullable<f32>{ false, 1.5f }") &&
				nonExactMain.includes("nullable<f32>{ false, 16777216 }") &&
				nonExactMain.includes("nullable<f32>{ false, 5 }"),
			true,
		),
		expectEqual(
			"the checker warns about the non-exact `f32` decimal precision loss",
			nonExactPrecisionWarnings,
			1,
		),
		expectEqual(
			"a large integer literal in an `f64 | null` field is accepted",
			countObjectFieldMismatches(LARGE_F64_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"codegen casts a non-exact f64 integer from its raw lexeme",
			largeF64Main.includes("nullable<f64>{ false, (f64)(9007199254740993) }"),
			true,
		),
		expectEqual(
			"codegen leaves an exactly representable f64 integer cast-free",
			largeF64Main.includes("nullable<f64>{ false, 9007199254740992 }") &&
				largeF64Main.includes("nullable<f64>{ false, 5 }"),
			true,
		),
		expectEqual(
			"the checker warns about the non-exact f64 integer precision loss",
			largeF64PrecisionWarnings,
			1,
		),
		expectEqual(
			"software f64 renders an exact integer through `fromBits`, cast-free",
			largeF64SoftwareMain.includes("f64::fromBits(") &&
				!largeF64SoftwareMain.includes("(f64)(f64::fromBits("),
			true,
		),
		expectEqual(
			"software f64 still casts a non-exact integer",
			largeF64SoftwareMain.includes(
				"nullable<f64>{ false, (f64)(9007199254740993) }",
			),
			true,
		),
	];
};

// e95 is int-first: a bare float literal only becomes `f64` through an
// explicit `as f64`, a binary operand/result that is already `f64`, or a
// declared `f64` destination. MT38 only changes the emission of already-`f64`
// object fields, so these inferred types must stay as they were.
const INTEGER_FIRST_FLOAT_TYPING_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const integerSum = 1 + 2",
	"    const floatSum: f32 = 1.5 + 2",
	"    const floatPair: f32 = 1.5 + 2.5",
	"    const wide: f64 = 1.5",
	"    const mixed = 1.5 + wide",
	"    const explicit = 1.5 as f64",
	"}",
	"main()",
].join("\n");

// Decimal/exponent lexemes must resolve to a valid `_e95_f64` on the software
// `f64` strategy (a class, so a bare `1.5f`/`2.5e38` does not convert), keep a
// minimal explicit cast on `f32` destinations, and warn from the lexeme's exact
// value (so an `f64` decimal past 2^53 is reported too).
const checkFloatLiteralRepresentation = () => {
	const inexactF32Main = generateProgram(INEXACT_F32_DECIMAL_LITERAL_SOURCE);
	const inexactF32PrecisionWarnings = countFloatFieldPrecisionWarnings(
		INEXACT_F32_DECIMAL_LITERAL_SOURCE,
		{ Reading: { fields: { value: { type: "f32 | null" } } } },
	);
	const softwareMain = generateProgram(
		SOFTWARE_F64_DECIMAL_LITERAL_SOURCE,
		"software",
	);
	const nativeMain = generateProgram(SOFTWARE_F64_DECIMAL_LITERAL_SOURCE);
	const decimalIntegerMain = generateProgram(
		DECIMAL_INTEGER_F64_PRECISION_SOURCE,
	);
	const decimalIntegerSoftwareMain = generateProgram(
		DECIMAL_INTEGER_F64_PRECISION_SOURCE,
		"software",
	);
	const decimalIntegerPrecisionWarnings = countFloatFieldPrecisionWarnings(
		DECIMAL_INTEGER_F64_PRECISION_SOURCE,
		{ F64Box: { fields: { value: { type: "f64 | null" } } } },
	);
	return [
		expectEqual(
			"an inexact decimal in an `f32 | null` field is still accepted",
			countObjectFieldMismatches(INEXACT_F32_DECIMAL_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"codegen casts inexact `f32` decimals from their lexeme",
			inexactF32Main.includes("nullable<f32>{ false, (f32)(3.4e38) }") &&
				inexactF32Main.includes("nullable<f32>{ false, (f32)(1e23) }"),
			true,
		),
		expectEqual(
			"codegen leaves exact `f32` decimals and integers cast-free",
			inexactF32Main.includes("nullable<f32>{ false, 1.5f }") &&
				inexactF32Main.includes("nullable<f32>{ false, 16777216 }") &&
				inexactF32Main.includes("nullable<f32>{ false, 5 }"),
			true,
		),
		expectEqual(
			"codegen does not duplicate the `f32` decimal cast",
			inexactF32Main.includes("(f32)((f32)"),
			false,
		),
		expectEqual(
			"the checker warns about both inexact `f32` decimals",
			inexactF32PrecisionWarnings,
			2,
		),
		expectEqual(
			"software f64 renders `1.5` through `fromBits`, not a float literal",
			softwareMain.includes(
				"nullable<f64>{ false, f64::fromBits(0x3ff80000u, 0x00000000u) }",
			) && !softwareMain.includes("1.5f"),
			true,
		),
		expectEqual(
			"software f64 renders `2.5e38` through `fromBits`",
			softwareMain.includes(
				"nullable<f64>{ false, f64::fromBits(0x47e78287u, 0xf49c4a1du) }",
			) && !softwareMain.includes("2.5e38"),
			true,
		),
		expectEqual(
			"software f64 renders the negative decimal through `fromBits`",
			softwareMain.includes(
				"nullable<f64>{ false, f64::fromBits(0xbff80000u, 0x00000000u) }",
			) && !softwareMain.includes("-1.5f"),
			true,
		),
		expectEqual(
			"native f64 keeps the plain decimal/exponent lexemes",
			nativeMain.includes("nullable<f64>{ false, 1.5f }") &&
				nativeMain.includes("nullable<f64>{ false, 2.5e38 }") &&
				nativeMain.includes("nullable<f64>{ false, -1.5f }"),
			true,
		),
		expectEqual(
			"native f64 keeps a decimal integer lexeme without a cast",
			decimalIntegerMain.includes(
				"nullable<f64>{ false, 9007199254740993.0 }",
			) &&
				decimalIntegerMain.includes(
					"nullable<f64>{ false, 9007199254740992.0 }",
				) &&
				!decimalIntegerMain.includes("(f64)(9007199254740993.0)"),
			true,
		),
		expectEqual(
			"the checker warns about the inexact `f64` decimal integer",
			decimalIntegerPrecisionWarnings,
			1,
		),
		expectEqual(
			"software f64 renders the decimal integer lexeme through `fromBits`",
			decimalIntegerSoftwareMain.includes(
				"nullable<f64>{ false, f64::fromBits(0x43400000u, 0x00000000u) }",
			) && !decimalIntegerSoftwareMain.includes("9007199254740993.0"),
			true,
		),
	];
};

const checkIntegerFirstFloatTyping = () => {
	const main = generateProgram(INTEGER_FIRST_FLOAT_TYPING_SOURCE);
	return [
		expectEqual(
			"an all-integer sum stays an integer with no float cast",
			main.includes("const i8 integerSum = 3;") &&
				!main.includes("integerSum = 3.0"),
			true,
		),
		expectEqual(
			"an `f32` target keeps a mixed literal sum in `f32`",
			main.includes("const f32 floatSum = 3.5f;"),
			true,
		),
		expectEqual(
			"two float literals mix as `f32`, not `f64`",
			main.includes("const f32 floatPair = 4.0f;"),
			true,
		),
		expectEqual(
			"a bare `1.5` in a declared `f64` destination widens only there",
			main.includes("const f64 wide = 1.5;"),
			true,
		),
		expectEqual(
			"an `f64` operand promotes the operation to `f64`",
			main.includes("const f64 mixed = (f64)(1.5) + wide;"),
			true,
		),
		expectEqual(
			"`as f64` stays an explicit `f64`",
			main.includes("const f64 explicit = 1.5;"),
			true,
		),
	];
};

const countNumericLiteralRangeErrors = (source) => {
	const { ast } = parseSource(source);
	return check(ast, {
		...buildLibraries(),
		wordSize: WORD_SIZE,
	}).errors.filter((error) => {
		return error.code === ERROR_CODE.numericLiteralOutOfRange;
	});
};

const collectNumericLiteralRangeDiagnostics = (source) => {
	return computeDiagnostics(source, null, {}, true, false).filter(
		(diagnostic) => {
			return diagnostic.code === ERROR_CODE.numericLiteralOutOfRange;
		},
	);
};

const formatNumericErrorLocation = (error) => {
	if (!error) {
		return "missing";
	}
	return `${error.location.start.line}|${error.location.start.column}-${error.location.end.column}`;
};

const formatNumericDiagnosticRange = (diagnostic) => {
	if (!diagnostic) {
		return "missing";
	}
	return [
		diagnostic.code,
		diagnostic.severity,
		diagnostic.range.start.line,
		diagnostic.range.start.character,
		diagnostic.range.end.character,
	].join("|");
};

// Minimal synthetic AST nodes for lexeme-traversal unit checks. `+` has no
// parser support (it is not in `UNARY_OPERATORS`), so its traversal is asserted
// at the helper level rather than through source text.
const makeLiteralTestNode = (raw) => {
	return { type: "Literal", value: Number(raw), raw };
};

const makeUnaryTestNode = (operator, argument) => {
	return { type: "UnaryExpression", operator, argument };
};

const makeParenthesizedTestNode = (expression) => {
	return { type: "ParenthesizedExpression", expression };
};

const makeCastTestNode = (expression, targetName) => {
	return {
		type: "AsExpression",
		expression,
		targetType: { name: targetName },
	};
};

const checkNumericLiteralRangeLimits = () => {
	const tokenOverflowMain = generateProgram(
		TOKEN_OVERFLOW_FLOAT_LITERAL_SOURCE,
	);
	const tokenOverflowSoftwareMain = generateProgram(
		TOKEN_OVERFLOW_FLOAT_LITERAL_SOURCE,
		"software",
	);
	const outOfRangeErrors = countNumericLiteralRangeErrors(
		OUT_OF_CPP_RANGE_FLOAT_LITERAL_SOURCE,
	);
	const outOfRangeFirst = outOfRangeErrors[0];
	const negativeMain = generateProgram(NEGATIVE_FLOAT_LITERAL_SOURCE);
	const negativeSoftwareMain = generateProgram(
		NEGATIVE_FLOAT_LITERAL_SOURCE,
		"software",
	);
	const negativePrecisionWarnings = countFloatFieldPrecisionWarnings(
		NEGATIVE_FLOAT_LITERAL_SOURCE,
		{
			F32Box: { fields: { value: { type: "f32 | null" } } },
			F64Box: { fields: { value: { type: "f64 | null" } } },
		},
	);
	const boundaryMain = generateProgram(F64_BOUNDARY_FLOAT_LITERAL_SOURCE);
	const wrappedErrors = countNumericLiteralRangeErrors(
		WRAPPED_OUT_OF_RANGE_FLOAT_LITERAL_SOURCE,
	);
	const wrappedPositiveMain = generateProgram(
		WRAPPED_POSITIVE_FLOAT_LITERAL_SOURCE,
	);
	const wrappedTokenMain = generateProgram(
		[
			"type F32Box = { value: f32 | null }",
			"const setup = () => {}",
			"const main = () => {",
			"    setup()",
			"    const wrappedPower: F32Box = { value: (18446744073709551616) }",
			"}",
			"main()",
		].join("\n"),
	);
	const wrappedLspDiagnostics = computeDiagnostics(
		WRAPPED_OUT_OF_RANGE_FLOAT_LITERAL_SOURCE,
		null,
		{},
		true,
		false,
	).filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.numericLiteralOutOfRange;
	});
	const wrappedLines = WRAPPED_OUT_OF_RANGE_FLOAT_LITERAL_SOURCE.split("\n");
	const wrappedLiteralPositions = [
		[6, "1e400"],
		[7, "1e400"],
		[8, "1e400"],
		[9, "1e400"],
		[10, "1e400"],
		[11, TWO_POWER_1024_TEXT],
		[12, "1e400"],
	].map(([lineNumber, token]) => {
		return { lineNumber, column: wrappedLines[lineNumber - 1].indexOf(token) };
	});
	const wrappedExpectedLocations = wrappedLiteralPositions.map((position) => {
		return `${position.lineNumber}|${position.column + 1}`;
	});
	const wrappedExpectedLspLocations = wrappedLiteralPositions.map(
		(position) => {
			return `${position.lineNumber - 1}|${position.column}`;
		},
	);
	return [
		expectEqual(
			"an integer token past 2^64 in an `f32 | null` field is accepted",
			countObjectFieldMismatches(TOKEN_OVERFLOW_FLOAT_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"codegen emits 2^64 as a valid C++ floating literal cast to f32",
			tokenOverflowMain.includes(
				"nullable<f32>{ false, (f32)(18446744073709551616.0) }",
			),
			true,
		),
		expectEqual(
			"codegen emits a larger power as a valid C++ floating literal cast to f32",
			tokenOverflowMain.includes(
				`nullable<f32>{ false, (f32)(${TWO_POWER_100_TEXT}.0) }`,
			),
			true,
		),
		expectEqual(
			"codegen emits 2^64 as a valid C++ floating literal cast to f64",
			tokenOverflowMain.includes(
				"nullable<f64>{ false, (f64)(18446744073709551616.0) }",
			),
			true,
		),
		expectEqual(
			"codegen never leaves an oversized integer token in a float field",
			tokenOverflowMain.includes(
				"nullable<f32>{ false, 18446744073709551616 }",
			) ||
				tokenOverflowMain.includes(
					"nullable<f64>{ false, 18446744073709551616 }",
				),
			false,
		),
		expectEqual(
			"codegen does not duplicate the floating-literal cast",
			tokenOverflowMain.includes("(f32)((f32)"),
			false,
		),
		expectEqual(
			"software f64 renders 2^64 through `fromBits`, not an oversized token",
			tokenOverflowSoftwareMain.includes("f64::fromBits(") &&
				!tokenOverflowSoftwareMain.includes(
					"nullable<f64>{ false, 18446744073709551616 }",
				),
			true,
		),
		expectEqual(
			"software f64 keeps the f32 floating literal for an `f32 | null` field",
			tokenOverflowSoftwareMain.includes(
				"nullable<f32>{ false, (f32)(18446744073709551616.0) }",
			),
			true,
		),
		expectEqual(
			"a literal beyond the C++ floating range is an error with its code",
			outOfRangeErrors.length,
			3,
		),
		expectEqual(
			"the out-of-range literal reports code, type and location",
			outOfRangeFirst
				? [
						outOfRangeFirst.code,
						outOfRangeFirst.params.type,
						outOfRangeFirst.params.value,
						outOfRangeFirst.location.start.line,
						outOfRangeFirst.location.start.column,
						outOfRangeFirst.location.end.column,
					].join("|")
				: "missing",
			`${ERROR_CODE.numericLiteralOutOfRange}|f32|1e400|6|42|47`,
		),
		expectEqual(
			"LSP reports the out-of-range literal with code and location",
			computeDiagnostics(
				OUT_OF_CPP_RANGE_FLOAT_LITERAL_SOURCE,
				null,
				{},
				true,
				false,
			)
				.filter((diagnostic) => {
					return diagnostic.code === ERROR_CODE.numericLiteralOutOfRange;
				})
				.map((diagnostic) => {
					return [
						diagnostic.code,
						diagnostic.range.start.line,
						diagnostic.range.start.character,
						diagnostic.range.end.character,
					].join("|");
				})
				.join(","),
			`${ERROR_CODE.numericLiteralOutOfRange}|5|41|46`,
		),
		expectEqual(
			"negative exact `f32` literals stay cast-free",
			negativeMain.includes("nullable<f32>{ false, -5 }") &&
				negativeMain.includes("nullable<f32>{ false, -16777216 }") &&
				negativeMain.includes("nullable<f32>{ false, -1.5f }") &&
				!negativeMain.includes("(f32)(-5)") &&
				!negativeMain.includes("(f32)(-16777216)"),
			true,
		),
		expectEqual(
			"negative non-exact `f32` literals get the minimal cast",
			negativeMain.includes("nullable<f32>{ false, (f32)(-16777217) }") &&
				negativeMain.includes(
					"nullable<f32>{ false, (f32)(-1.123456789012345) }",
				),
			true,
		),
		expectEqual(
			"negative `f64` exact literals stay cast-free and inexact ones cast",
			negativeMain.includes("nullable<f64>{ false, -9007199254740992 }") &&
				negativeMain.includes(
					"nullable<f64>{ false, (f64)(-9007199254740993) }",
				),
			true,
		),
		expectEqual(
			"negative literals still report the three precision losses",
			negativePrecisionWarnings,
			3,
		),
		expectEqual(
			"software f64 renders a negative exact integer through `fromBits`",
			negativeSoftwareMain.includes("f64::fromBits(") &&
				!negativeSoftwareMain.includes("(f64)(-9007199254740992)"),
			true,
		),
		expectEqual(
			"integers just below/at/above 2^53 keep the minimal cast",
			boundaryMain.includes("nullable<f64>{ false, 9007199254740991 }") &&
				boundaryMain.includes("nullable<f64>{ false, 9007199254740992 }") &&
				boundaryMain.includes(
					"nullable<f64>{ false, (f64)(9007199254740993) }",
				),
			true,
		),
		expectEqual(
			"wrapped out-of-range literals (parens, casts, signs) report the range error",
			wrappedErrors.length,
			7,
		),
		expectEqual(
			"wrapped out-of-range literals report over the literal, not the wrapper",
			wrappedErrors
				.map((error) => {
					return `${error.location.start.line}|${error.location.start.column}`;
				})
				.join(","),
			wrappedExpectedLocations.join(","),
		),
		expectEqual(
			"LSP reports the first wrapped out-of-range literal over the literal",
			wrappedLspDiagnostics
				.map((diagnostic) => {
					return [
						diagnostic.code,
						diagnostic.range.start.line,
						diagnostic.range.start.character,
					].join("|");
				})
				.join(","),
			`${ERROR_CODE.numericLiteralOutOfRange}|${wrappedExpectedLspLocations[0]}`,
		),
		expectEqual(
			"LSP reports an out-of-range literal inside an `as` cast over the literal",
			computeDiagnostics(
				[
					"type F32Box = { value: f32 | null }",
					"const setup = () => {}",
					"const main = () => {",
					"    setup()",
					"    const castExponent: F32Box = { value: 1e400 as f32 }",
					"}",
					"main()",
				].join("\n"),
				null,
				{},
				true,
				false,
			)
				.filter((diagnostic) => {
					return diagnostic.code === ERROR_CODE.numericLiteralOutOfRange;
				})
				.map((diagnostic) => {
					return [
						diagnostic.range.start.line,
						diagnostic.range.start.character,
					].join("|");
				})
				.join(","),
			"4|42",
		),
		expectEqual(
			"a wrapped integer past `LLONG_MAX` emits a valid C++ floating literal (no wrapper fallback)",
			wrappedTokenMain.includes(
				"nullable<f32>{ false, (f32)(18446744073709551616.0) }",
			),
			true,
		),
		expectEqual(
			"a parenthesized inexact integer keeps exactly one `f32` cast",
			wrappedPositiveMain.includes(
				"nullable<f32>{ false, (f32)((16777217)) }",
			) && !wrappedPositiveMain.includes("(f32)((f32)"),
			true,
		),
		expectEqual(
			"a parenthesized exact decimal lands in `f32` without a cast",
			wrappedPositiveMain.includes("nullable<f32>{ false, (1.5f) }") &&
				!wrappedPositiveMain.includes("(f32)((1.5)"),
			true,
		),
		expectEqual(
			"the lexeme traversal looks through unary `+`, double negation, casts and parens",
			[
				resolveNumericLiteralRaw(
					makeUnaryTestNode("+", makeLiteralTestNode("1e400")),
				),
				resolveNumericLiteralRaw(
					makeUnaryTestNode(
						"-",
						makeUnaryTestNode("-", makeLiteralTestNode("1e400")),
					),
				),
				resolveNumericLiteralRaw(
					makeCastTestNode(
						makeUnaryTestNode(
							"-",
							makeParenthesizedTestNode(makeLiteralTestNode("1e400")),
						),
						"f32",
					),
				),
				resolveNumericLiteralRaw(
					makeParenthesizedTestNode(
						makeCastTestNode(
							makeParenthesizedTestNode(
								makeLiteralTestNode("18446744073709551616"),
							),
							"f64",
						),
					),
				),
			].join(","),
			"1e400,1e400,-1e400,18446744073709551616",
		),
	];
};

// Float destination range limits for array elements and compound expressions
// (MT41). Every offending literal is reported over itself so the build fails at
// the literal and never reaches codegen with an invalid `Array<f32>(1e400)`.
const checkFloatDestinationRangeLimits = () => {
	const arrayErrors = countNumericLiteralRangeErrors(
		FLOAT_ARRAY_OUT_OF_RANGE_SOURCE,
	);
	const nestedErrors = countNumericLiteralRangeErrors(
		NESTED_FLOAT_ARRAY_OUT_OF_RANGE_SOURCE,
	);
	const expressionErrors = countNumericLiteralRangeErrors(
		FLOAT_EXPRESSION_OUT_OF_RANGE_SOURCE,
	);
	const expressionLines = FLOAT_EXPRESSION_OUT_OF_RANGE_SOURCE.split("\n");
	const expressionLiteralColumns = [5, 6, 7, 8].map((lineNumber) => {
		return `${lineNumber}|${expressionLines[lineNumber - 1].indexOf("1e400") + 1}`;
	});
	const positiveRangeErrors = countNumericLiteralRangeErrors(
		FLOAT_DESTINATION_POSITIVE_SOURCE,
	);
	const positiveMain = generateProgram(FLOAT_DESTINATION_POSITIVE_SOURCE);
	const arrayLspDiagnostics = computeDiagnostics(
		FLOAT_ARRAY_OUT_OF_RANGE_SOURCE,
		null,
		{},
		true,
		false,
	).filter((diagnostic) => {
		return diagnostic.code === ERROR_CODE.numericLiteralOutOfRange;
	});
	const expressionLspFingerprints = FLOAT_EXPRESSION_VARIANTS.map(
		(expression) => {
			const source = buildFloatExpressionSource(expression);
			const diagnostic = computeDiagnostics(source, null, {}, true, false).find(
				(candidate) => {
					return candidate.code === ERROR_CODE.numericLiteralOutOfRange;
				},
			);
			if (!diagnostic) {
				return "missing";
			}
			return [
				diagnostic.range.start.line,
				diagnostic.range.start.character,
				diagnostic.range.end.character,
			].join("|");
		},
	);
	const expressionExpectedLspFingerprints = FLOAT_EXPRESSION_VARIANTS.map(
		(expression) => {
			const sourceLine = buildFloatExpressionSource(expression).split("\n")[4];
			const start = sourceLine.indexOf("1e400");
			return `4|${start}|${start + 5}`;
		},
	);
	const arrayLine = FLOAT_ARRAY_OUT_OF_RANGE_SOURCE.split("\n")[4];
	const f64ArrayLine = F64_ARRAY_OUT_OF_RANGE_SOURCE.split("\n")[4];
	const threeLevelLine =
		THREE_LEVEL_FLOAT_ARRAY_OUT_OF_RANGE_SOURCE.split("\n")[4];
	const arrayExpressionLine =
		FLOAT_ARRAY_EXPRESSION_OUT_OF_RANGE_SOURCE.split("\n")[4];
	const thresholdLine = FLOAT_RANGE_THRESHOLD_SOURCE.split("\n")[5];
	const f64ArrayErrors = countNumericLiteralRangeErrors(
		F64_ARRAY_OUT_OF_RANGE_SOURCE,
	);
	const threeLevelErrors = countNumericLiteralRangeErrors(
		THREE_LEVEL_FLOAT_ARRAY_OUT_OF_RANGE_SOURCE,
	);
	const arrayExpressionErrors = countNumericLiteralRangeErrors(
		FLOAT_ARRAY_EXPRESSION_OUT_OF_RANGE_SOURCE,
	);
	const thresholdErrors = countNumericLiteralRangeErrors(
		FLOAT_RANGE_THRESHOLD_SOURCE,
	);
	const f64ArrayLsp = collectNumericLiteralRangeDiagnostics(
		F64_ARRAY_OUT_OF_RANGE_SOURCE,
	);
	const threeLevelLsp = collectNumericLiteralRangeDiagnostics(
		THREE_LEVEL_FLOAT_ARRAY_OUT_OF_RANGE_SOURCE,
	);
	const arrayExpressionLsp = collectNumericLiteralRangeDiagnostics(
		FLOAT_ARRAY_EXPRESSION_OUT_OF_RANGE_SOURCE,
	);
	const thresholdLsp = collectNumericLiteralRangeDiagnostics(
		FLOAT_RANGE_THRESHOLD_SOURCE,
	);
	return [
		expectEqual(
			"an out-of-range literal in an `f32[]` field element reports its code",
			arrayErrors.length === 1 &&
				arrayErrors[0].code === ERROR_CODE.numericLiteralOutOfRange &&
				arrayErrors[0].params.type === "f32",
			true,
		),
		expectEqual(
			"the `f32[]` element error anchors on the literal, not the array",
			arrayErrors[0]
				? `${arrayErrors[0].location.start.line}|${arrayErrors[0].location.start.column}-${arrayErrors[0].location.end.column}`
				: "missing",
			`5|${arrayLine.indexOf("1e400") + 1}-${arrayLine.indexOf("1e400") + 6}`,
		),
		expectEqual(
			"an out-of-range literal in a nested `f32[][]` element is rejected",
			nestedErrors.length === 1 &&
				nestedErrors[0].code === ERROR_CODE.numericLiteralOutOfRange,
			true,
		),
		expectEqual(
			"every out-of-range literal inside an `f32 | null` expression is rejected",
			expressionErrors.length,
			4,
		),
		expectEqual(
			"compound-expression errors anchor on the inner literal",
			expressionErrors
				.map((error) => {
					return `${error.location.start.line}|${error.location.start.column}`;
				})
				.join(","),
			expressionLiteralColumns.join(","),
		),
		expectEqual(
			"LSP reports the `f32[]` element literal with an error diagnostic",
			arrayLspDiagnostics
				.map((diagnostic) => {
					return [
						diagnostic.code,
						diagnostic.severity,
						diagnostic.range.start.line,
						diagnostic.range.start.character,
						diagnostic.range.end.character,
					].join("|");
				})
				.join(","),
			`${ERROR_CODE.numericLiteralOutOfRange}|1|4|${arrayLine.indexOf("1e400")}|${arrayLine.indexOf("1e400") + 5}`,
		),
		expectEqual(
			"LSP reports each compound-expression literal over itself",
			expressionLspFingerprints.join(","),
			expressionExpectedLspFingerprints.join(","),
		),
		expectEqual(
			"in-range float literals in arrays and expressions raise no range error",
			positiveRangeErrors.length,
			0,
		),
		expectEqual(
			"an `f32[]` array of in-range literals stays cast-free",
			positiveMain.includes("core_array::Array<f32>(1.5f, 2.5f)") &&
				positiveMain.includes("core_array::Array<f32>(1e23, 3.4e38)"),
			true,
		),
		expectEqual(
			"a valid `f32` expression keeps exactly one cast and no duplicate",
			positiveMain.includes("(f32)(") && !positiveMain.includes("(f32)((f32)"),
			true,
		),
		expectEqual(
			"an out-of-range literal in an `f64[]` field element reports its code",
			f64ArrayErrors.length === 1 &&
				f64ArrayErrors[0].code === ERROR_CODE.numericLiteralOutOfRange &&
				f64ArrayErrors[0].params.type === "f64",
			true,
		),
		expectEqual(
			"the `f64[]` element error anchors on the literal, not the array",
			formatNumericErrorLocation(f64ArrayErrors[0]),
			`5|${f64ArrayLine.indexOf("1e400") + 1}-${f64ArrayLine.indexOf("1e400") + 6}`,
		),
		expectEqual(
			"an out-of-range literal in a three-level `f32[][][]` element is rejected",
			threeLevelErrors.length === 1 &&
				threeLevelErrors[0].code === ERROR_CODE.numericLiteralOutOfRange,
			true,
		),
		expectEqual(
			"the three-level `f32[][][]` error anchors on the innermost literal",
			formatNumericErrorLocation(threeLevelErrors[0]),
			`5|${threeLevelLine.indexOf("1e400") + 1}-${threeLevelLine.indexOf("1e400") + 6}`,
		),
		expectEqual(
			"an out-of-range literal in an array expression element is rejected",
			arrayExpressionErrors.length === 1 &&
				arrayExpressionErrors[0].code === ERROR_CODE.numericLiteralOutOfRange,
			true,
		),
		expectEqual(
			"the array-expression error anchors on the inner literal, not the array",
			formatNumericErrorLocation(arrayExpressionErrors[0]),
			`5|${arrayExpressionLine.indexOf("1e400") + 1}-${arrayExpressionLine.indexOf("1e400") + 6}`,
		),
		expectEqual(
			"`1e39` overflows `f32` but is a valid `f64` element",
			thresholdErrors.length === 1 &&
				thresholdErrors[0].code === ERROR_CODE.numericLiteralOutOfRange &&
				thresholdErrors[0].params.type === "f32",
			true,
		),
		expectEqual(
			"the `f32` threshold error anchors on the `1e39` literal",
			formatNumericErrorLocation(thresholdErrors[0]),
			`6|${thresholdLine.indexOf("1e39") + 1}-${thresholdLine.indexOf("1e39") + 5}`,
		),
		expectEqual(
			"LSP reports the `f64[]` element literal over itself",
			formatNumericDiagnosticRange(f64ArrayLsp[0]),
			`${ERROR_CODE.numericLiteralOutOfRange}|1|4|${f64ArrayLine.indexOf("1e400")}|${f64ArrayLine.indexOf("1e400") + 5}`,
		),
		expectEqual(
			"LSP reports the three-level `f32[][][]` literal over itself",
			formatNumericDiagnosticRange(threeLevelLsp[0]),
			`${ERROR_CODE.numericLiteralOutOfRange}|1|4|${threeLevelLine.indexOf("1e400")}|${threeLevelLine.indexOf("1e400") + 5}`,
		),
		expectEqual(
			"LSP reports the array-expression literal over itself",
			formatNumericDiagnosticRange(arrayExpressionLsp[0]),
			`${ERROR_CODE.numericLiteralOutOfRange}|1|4|${arrayExpressionLine.indexOf("1e400")}|${arrayExpressionLine.indexOf("1e400") + 5}`,
		),
		expectEqual(
			"LSP reports only the `f32` `1e39` element, not the valid `f64` one",
			thresholdLsp.map(formatNumericDiagnosticRange).join(","),
			`${ERROR_CODE.numericLiteralOutOfRange}|1|5|${thresholdLine.indexOf("1e39")}|${thresholdLine.indexOf("1e39") + 4}`,
		),
	];
};

// The `return`/assignment paths must accept exactly the same object literals a
// declaration does and must emit the same typed C++ wrapping.
const checkNullableObjectReturnAndAssignment = () => {
	const returnBufferLiteralMain = generateProgram(
		nullableReturnBufferLiteralSource,
	);
	const returnBufferVariableMain = generateProgram(
		nullableReturnBufferVariableSource,
	);
	const returnFloatMain = generateProgram(nullableReturnFloatSource);
	const returnOptionalValueMain = generateProgram(
		nullableReturnOptionalValueSource,
	);
	const returnOptionalNullMain = generateProgram(
		nullableReturnOptionalNullSource,
	);
	const assignmentMain = generateProgram(nullableAssignmentSource);
	const assignmentBufferMain = generateProgram(nullableAssignmentBufferSource);
	const assignmentFloatMain = generateProgram(nullableAssignmentFloatSource);
	const assignmentOptionalMain = generateProgram(
		nullableAssignmentOptionalSource,
	);
	const assignmentUnsignedMain = generateProgram(
		nullableAssignmentUnsignedSource,
	);
	const argumentMain = generateProgram(nullableArgumentSource);
	const argumentBufferMain = generateProgram(nullableArgumentBufferSource);
	return [
		expectEqual(
			"a returned array literal is accepted for a `u8[] | null` field",
			countObjectFieldMismatches(nullableReturnBufferLiteralSource),
			0,
		),
		expectEqual(
			"a returned array value is accepted for a `u8[] | null` field",
			countObjectFieldMismatches(nullableReturnBufferVariableSource),
			0,
		),
		expectEqual(
			"a returned i16 is accepted for an `f32 | null` field",
			countObjectFieldMismatches(nullableReturnFloatSource),
			0,
		),
		expectEqual(
			"a returned value/null is accepted by an optional nullable field",
			countObjectFieldMismatches(nullableReturnOptionalValueSource),
			0,
		),
		expectEqual(
			"a returned null is accepted by an optional nullable field",
			countObjectFieldMismatches(nullableReturnOptionalNullSource),
			0,
		),
		expectEqual(
			"a string return value is still rejected by an `i16 | null` field",
			countObjectFieldMismatches(nullableReturnStringMismatchSource),
			1,
		),
		expectEqual(
			"an out-of-range return literal is still rejected by a `u8 | null` field",
			countObjectFieldMismatches(nullableReturnOverflowSource),
			1,
		),
		expectEqual(
			"an object literal assignment is accepted for an `i16 | null` field",
			countObjectFieldMismatches(nullableAssignmentSource),
			0,
		),
		expectEqual(
			"an object literal assignment is accepted for a `u8[] | null` field",
			countObjectFieldMismatches(nullableAssignmentBufferSource),
			0,
		),
		expectEqual(
			"an object literal assignment is accepted for an `f32 | null` field",
			countObjectFieldMismatches(nullableAssignmentFloatSource),
			0,
		),
		expectEqual(
			"an object literal assignment is accepted by an optional nullable field",
			countObjectFieldMismatches(nullableAssignmentOptionalSource),
			0,
		),
		expectEqual(
			"codegen wraps a returned array literal into `nullable<Array<u8>>`",
			returnBufferLiteralMain.includes(
				"Buffer{ nullable<core_array::Array<u8>>{ false, core_array::Array<u8>(1, 2, 3) } }",
			),
			true,
		),
		expectEqual(
			"codegen wraps a returned array value into `nullable<Array<u8>>`",
			returnBufferVariableMain.includes(
				"Buffer{ nullable<core_array::Array<u8>>{ false, origin } }",
			),
			true,
		),
		expectEqual(
			"codegen casts a returned i16 payload for an `f32 | null` field",
			returnFloatMain.includes(
				"Reading{ nullable<f32>{ false, (f32)(input) } }",
			),
			true,
		),
		expectEqual(
			"codegen wraps a returned optional nullable value once",
			returnOptionalValueMain.includes("Box{ nullable<i16>{ false, 7 } }") &&
				!returnOptionalValueMain.includes("nullable<nullable<"),
			true,
		),
		expectEqual(
			"codegen emits a typed null for a returned optional nullable null",
			returnOptionalNullMain.includes("Box{ nullable<i16>{ true, 0 } }"),
			true,
		),
		expectEqual(
			"codegen wraps an assigned nullable field value",
			assignmentMain.includes("Reading{ nullable<i16>{ false, (i16)(5) } }"),
			true,
		),
		expectEqual(
			"codegen wraps an assigned array literal into `nullable<Array<u8>>`",
			assignmentBufferMain.includes(
				"Buffer{ nullable<core_array::Array<u8>>{ false, core_array::Array<u8>(1, 2, 3) } }",
			),
			true,
		),
		expectEqual(
			"codegen casts an assigned i16 payload for an `f32 | null` field",
			assignmentFloatMain.includes(
				"Reading{ nullable<f32>{ false, (f32)(input) } }",
			),
			true,
		),
		expectEqual(
			"codegen wraps an assigned optional nullable value once then null",
			assignmentOptionalMain.includes("Box{ nullable<i16>{ false, 7 } }") &&
				assignmentOptionalMain.includes("Box{ nullable<i16>{ true, 0 } }"),
			true,
		),
		expectEqual(
			"codegen wraps an assigned uncast u8 literal",
			assignmentUnsignedMain.includes("U8Box{ nullable<u8>{ false, 5 } }"),
			true,
		),
		expectEqual(
			"an object literal argument is accepted for an `i16 | null` field",
			countObjectFieldMismatches(nullableArgumentSource),
			0,
		),
		expectEqual(
			"an object literal argument is accepted for a `u8[] | null` field",
			countObjectFieldMismatches(nullableArgumentBufferSource),
			0,
		),
		expectEqual(
			"codegen wraps an object literal argument field value",
			argumentMain.includes("Reading{ nullable<i16>{ false, 5 } }"),
			true,
		),
		expectEqual(
			"codegen wraps an object literal argument array literal",
			argumentBufferMain.includes(
				"Buffer{ nullable<core_array::Array<u8>>{ false, core_array::Array<u8>(1, 2, 3) } }",
			),
			true,
		),
		expectEqual(
			"LSP reports no mismatch for a returned array literal",
			countLspMismatches(nullableReturnBufferLiteralSource),
			0,
		),
		expectEqual(
			"LSP reports no mismatch for a returned i16 into `f32 | null`",
			countLspMismatches(nullableReturnFloatSource),
			0,
		),
		expectEqual(
			"LSP reports no mismatch for an optional nullable return",
			countLspMismatches(nullableReturnOptionalValueSource),
			0,
		),
		expectEqual(
			"LSP reports no mismatch for an object literal assignment",
			countLspMismatches(nullableAssignmentSource),
			0,
		),
	];
};

// A nullable object HANDLE (`Reading | null`) must box an object literal through
// the typed renderer in every position: declaration, assignment, argument and
// return. Emitting `nullable<Object<Reading>>(null{ … })` or a bare `{ … }`
// does not compile, so all four must produce the engaged handle value
// `nullable<Object<Reading>>{ false, Object<Reading>(Reading{ … }) }`.
const NULLABLE_HANDLE_LITERAL_SOURCE = [
	"type Reading = { value: i16 }",
	"const take = (r: Reading | null): boolean => {",
	"    return r != null",
	"}",
	"const make = (): Reading | null => {",
	"    return { value: 5 }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const declared: Reading | null = { value: 5 }",
	"    let assigned: Reading | null = null",
	"    assigned = { value: 5 }",
	"    take({ value: 5 })",
	"}",
	"main()",
].join("\n");

// The same handle wrapping must hold when the literal itself has a nullable
// field (`{ value: null }`), which lowers to `Reading{ nullable<i16>{ true, 0 } }`.
const NULLABLE_HANDLE_NULL_FIELD_SOURCE = [
	"type Reading = { value: i16 | null }",
	"const take = (r: Reading | null): boolean => {",
	"    return r != null",
	"}",
	"const make = (): Reading | null => {",
	"    return { value: null }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const declared: Reading | null = { value: null }",
	"    let assigned: Reading | null = null",
	"    assigned = { value: null }",
	"    take({ value: null })",
	"}",
	"main()",
].join("\n");

// A non-nullable handle keeps the direct `Object<Reading>(Reading{ … })` form
// without a nullable wrapper, so the fix does not regress the plain case.
const NON_NULLABLE_HANDLE_LITERAL_SOURCE = [
	"type Reading = { value: i16 }",
	"const take = (r: Reading): boolean => {",
	"    return true",
	"}",
	"const make = (): Reading => {",
	"    return { value: 5 }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const declared: Reading = { value: 5 }",
	"    take({ value: 5 })",
	"}",
	"main()",
].join("\n");

// A nullable handle assigned/passed from an existing nullable variable already
// carries the `nullable<Object<T>>` storage, so it must not be boxed or wrapped
// again.
const NULLABLE_HANDLE_VARIABLE_SOURCE = [
	"type Reading = { value: i16 }",
	"const take = (r: Reading | null): boolean => {",
	"    return r != null",
	"}",
	"const make = (): Reading | null => {",
	"    return { value: 5 }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const existing: Reading | null = make()",
	"    let assigned: Reading | null = null",
	"    assigned = existing",
	"    take(existing)",
	"}",
	"main()",
].join("\n");

const countOccurrences = (text, fragment) => {
	return text.split(fragment).length - 1;
};

const checkNullableHandleLiteral = () => {
	const handleValue =
		"nullable<core_object::Object<Reading>>{ false, core_object::Object<Reading>(Reading{ 5 }) }";
	const nullFieldHandleValue =
		"nullable<core_object::Object<Reading>>{ false, core_object::Object<Reading>(Reading{ nullable<i16>{ true, 0 } }) }";
	const nullableHandleMain = generateProgram(NULLABLE_HANDLE_LITERAL_SOURCE);
	const nullFieldMain = generateProgram(NULLABLE_HANDLE_NULL_FIELD_SOURCE);
	const plainHandleMain = generateProgram(NON_NULLABLE_HANDLE_LITERAL_SOURCE);
	const variableMain = generateProgram(NULLABLE_HANDLE_VARIABLE_SOURCE);
	return [
		expectEqual(
			"codegen boxes a nullable handle object literal in all four positions",
			countOccurrences(nullableHandleMain, handleValue),
			4,
		),
		expectEqual(
			"codegen never constructs nullable handle literals with a null storage type",
			nullableHandleMain.includes("(null{"),
			false,
		),
		expectEqual(
			"codegen wraps a nullable handle literal with a nullable field",
			countOccurrences(nullFieldMain, nullFieldHandleValue),
			4,
		),
		expectEqual(
			"codegen keeps a non-nullable handle literal direct",
			countOccurrences(
				plainHandleMain,
				"core_object::Object<Reading>(Reading{ 5 })",
			),
			3,
		),
		expectEqual(
			"codegen adds no nullable wrapper to a non-nullable handle literal",
			plainHandleMain.includes("nullable<core_object::Object<Reading>>"),
			false,
		),
		expectEqual(
			"codegen reuses an existing nullable handle variable without re-wrapping",
			variableMain.includes("assigned = existing;") &&
				variableMain.includes("take(existing);"),
			true,
		),
		expectEqual(
			"checker accepts a nullable handle object literal in all four positions",
			countObjectFieldMismatches(NULLABLE_HANDLE_LITERAL_SOURCE),
			0,
		),
		expectEqual(
			"LSP reports no mismatch for nullable handle object literals",
			countLspMismatches(NULLABLE_HANDLE_LITERAL_SOURCE),
			0,
		),
	];
};

const CAST_DIAGNOSTIC_SOURCE = [
	"type Counter = { count: u8, bump: (value: i16) => void }",
	"type Level = { level: u8 }",
	"const takeU8 = (value: u8) => { }",
	"const run = () => {",
	"    let wideValue: i16 = 200",
	"    let counter: Counter = { count: 0, bump: (value: i16) => { this.count = value } }",
	"    const narrowed: Level = { level: wideValue }",
	"    takeU8(1000)",
	"    counter.bump(wideValue)",
	"}",
].join("\n");

const checkCastRoutesHaveNoLspDiagnostics = () => {
	const diagnostics = computeDiagnostics(
		CAST_DIAGNOSTIC_SOURCE,
		null,
		{},
		true,
		false,
	).filter((diagnostic) => {
		return (
			diagnostic.code === ERROR_CODE.argumentTypeMismatch ||
			diagnostic.code === ERROR_CODE.assignmentTypeMismatch ||
			diagnostic.code === ERROR_CODE.objectFieldTypeMismatch
		);
	});
	return [
		expectEqual(
			"LSP reports no numeric conversion diagnostic for literals, object fields or `this.field` assignments",
			diagnostics.length,
			0,
		),
	];
};

const MATH_LIBRARY_SOURCE_PATH = join(
	REGISTRY_LIBRARIES_DIRECTORY,
	"math",
	"main.e95",
);

// Canonical shape of the core `math` surface after the width families are
// desugared: every function is listed once with the concrete signatures the
// checker and codegen must see.
const CANONICAL_MATH_SIGNATURES = {
	absolute: "(i32)->i32 (i64)->i64 (u32)->u32",
	absoluteFloat: "(f32)->f32 (f64)->f64",
	arcCosine: "(f32)->f32 (f64)->f64",
	arcSine: "(f32)->f32 (f64)->f64",
	arcTangent: "(f32)->f32 (f64)->f64",
	arcTangent2: "(f32,f32)->f32 (f64,f64)->f64",
	bitMask: "(u8)->u32",
	clamp: "(i32,i32,i32)->i32 (i64,i64,i64)->i64 (u32,u32,u32)->u32",
	clampFloat: "(f32,f32,f32)->f32 (f64,f64,f64)->f64",
	clearBitValue: "(u32,u8)->u32",
	cosine: "(f32)->f32 (f64)->f64",
	exponential: "(f32)->f32 (f64)->f64",
	highByteValue: "(u32)->u8",
	interpolateRange:
		"(i32,i32,i32,i32,i32)->i32 (i64,i64,i64,i64,i64)->i64 (u32,u32,u32,u32,u32)->u32",
	interpolateRangeFloat:
		"(f32,f32,f32,f32,f32)->f32 (f64,f64,f64,f64,f64)->f64",
	logarithm10: "(f32)->f32 (f64)->f64",
	lowByteValue: "(u32)->u8",
	maximum: "(i32,i32)->i32 (i64,i64)->i64 (u32,u32)->u32",
	maximumFloat: "(f32,f32)->f32 (f64,f64)->f64",
	minimum: "(i32,i32)->i32 (i64,i64)->i64 (u32,u32)->u32",
	minimumFloat: "(f32,f32)->f32 (f64,f64)->f64",
	naturalLog: "(f32)->f32 (f64)->f64",
	power: "(f32,f32)->f32 (f64,f64)->f64",
	randomInteger: "(i32,i32)->i32",
	readBitValue: "(u32,u8)->boolean",
	remainderFloat: "(f32,f32)->f32 (f64,f64)->f64",
	roundDown: "(f32)->f32 (f64)->f64",
	roundNearest: "(f32)->f32 (f64)->f64",
	roundUp: "(f32)->f32 (f64)->f64",
	seedRandom: "(u32)->void",
	setBitValue: "(u32,u8)->u32",
	sine: "(f32)->f32 (f64)->f64",
	square: "(f32)->f32 (f64)->f64",
	squareRoot: "(f32)->f32 (f64)->f64",
	tangent: "(f32)->f32 (f64)->f64",
	toDegrees: "(f32)->f32 (f64)->f64",
	toRadians: "(f32)->f32 (f64)->f64",
	truncate: "(f32)->f32 (f64)->f64",
	writeBitValue: "(u32,u8,boolean)->u32",
};

const readMathLibraryInfo = () => {
	const source = readFileSync(MATH_LIBRARY_SOURCE_PATH, UTF8);
	return collectLibraryModuleInfo(source, "@embedito95/math");
};

const MATH_PACKAGE_NAME = "@embedito95/math";

const buildMathLibraries = () => {
	const moduleInfo = readMathLibraryInfo();
	const libraryFunctions = { [MATH_PACKAGE_NAME]: moduleInfo.functions };
	return {
		isLibrary: true,
		knownLibraries: new Set([MATH_PACKAGE_NAME]),
		libraryExports: { [MATH_PACKAGE_NAME]: moduleInfo.exports },
		libraryFunctions,
		libraryTypes: { [MATH_PACKAGE_NAME]: moduleInfo.types },
		libraryEnumInfo: {},
		libraryObjectTypes: { [MATH_PACKAGE_NAME]: moduleInfo.objectTypes },
	};
};

const generateMathProgram = (source) => {
	const moduleInfo = readMathLibraryInfo();
	const { ast } = parseSource(source);
	const generated = shared.generateCode({
		ast,
		sourceLines: source.split("\n"),
		platform: { specs: { wordSize: WORD_SIZE }, float64: "native" },
		libraryFunctions: { [MATH_PACKAGE_NAME]: moduleInfo.functions },
		libraryNamespaces: { [MATH_PACKAGE_NAME]: "core_math" },
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
	});
	return generated.main;
};

const countArgumentTypeWarnings = (source, libraries) => {
	const { ast } = parseSource(source);
	return check(ast, libraries).errors.filter((error) => {
		return error.code === ERROR_CODE.argumentTypeMismatch;
	}).length;
};

// The reported regression: a single `f64` argument must select the `f64`
// overload even when the remaining arguments are cheap `f32` literals. It
// never narrows the `f64` down to `f32` by accumulating conversions.
const checkFloatNarrowingWarnings = () => {
	const x64First = [
		`import { interpolateRangeFloat } from '${MATH_PACKAGE_NAME}'`,
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const x64: f64 = 0.5",
		"    const remapped = interpolateRangeFloat(x64, 0.0, 1.0, 0.0, 100.0)",
		"}",
	].join("\n");
	const x64Last = [
		`import { interpolateRangeFloat } from '${MATH_PACKAGE_NAME}'`,
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const x64: f64 = 0.5",
		"    const remapped = interpolateRangeFloat(0.0, 0.0, 1.0, 0.0, x64)",
		"}",
	].join("\n");
	const declaredF32 = [
		`import { interpolateRangeFloat } from '${MATH_PACKAGE_NAME}'`,
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const x64: f64 = 0.5",
		"    const remapped: f32 = interpolateRangeFloat(x64, 0.0, 1.0, 0.0, 100.0)",
		"}",
	].join("\n");
	const generated = generateMathProgram(x64First);
	const libraryInfo = readMathLibraryInfo();
	const returnTypes = [
		resolveDefinitionReturnType(
			libraryInfo.functions.interpolateRangeFloat,
			["f64", "f32", "f32", "f32", "f32"],
			WORD_SIZE,
		),
		resolveDefinitionReturnType(
			libraryInfo.functions.interpolateRangeFloat,
			["f32", "f32", "f32", "f32", "f64"],
			WORD_SIZE,
		),
	];
	const mathLibraries = buildMathLibraries();
	const declaredWarnings = check(
		parseSource(declaredF32).ast,
		mathLibraries,
	).errors.filter((error) => {
		return error.code === ERROR_CODE.assignmentTypeMismatch;
	});

	return [
		expectEqual(
			"an f64 argument selects the f64 interpolateRangeFloat overload",
			returnTypes[0],
			"f64",
		),
		expectEqual(
			"the symmetric call selects the f64 overload too",
			returnTypes[1],
			"f64",
		),
		expectEqual(
			"an f64 argument with f32 literals produces no argument warning",
			countArgumentTypeWarnings(x64First, mathLibraries),
			0,
		),
		expectEqual(
			"the symmetric call produces no argument warning",
			countArgumentTypeWarnings(x64Last, mathLibraries),
			0,
		),
		expectEqual(
			"an f64 argument keeps an f64 return type in generated C++",
			generated.includes("f64 remapped = core_math::interpolateRangeFloat("),
			true,
		),
		expectEqual(
			"the f64 argument is never narrowed in generated C++",
			generated.includes("(f32)(x64)"),
			false,
		),
		expectEqual(
			"a declared f32 destination no longer warns on the f64 result",
			declaredWarnings.length,
			0,
		),
	];
};

const describeSignatures = (definition) => {
	return definition.signatures
		.map((signature) => {
			const params = signature.params
				.map((param) => {
					return param.type;
				})
				.join(",");
			return `(${params})->${signature.returnType}`;
		})
		.join(" ");
};

const checkWidthFamilyDesugaring = () => {
	const libraryInfo = readMathLibraryInfo();
	const actual = Object.fromEntries(
		Object.keys(CANONICAL_MATH_SIGNATURES).map((name) => {
			return [name, describeSignatures(libraryInfo.functions[name])];
		}),
	);
	const unionSignature = {
		params: [{ name: "value", type: "i32 | i64 | u32", defaultValue: null }],
		returnType: "i32 | i64 | u32",
	};
	const expanded = expandWidthFamilySignature(unionSignature);
	const userUnionSource = [
		"const pick = (value: f32 | f64): f32 | f64 => {",
		"    return value",
		"}",
	].join("\n");
	const { ast: userUnionAst } = parseSource(userUnionSource);
	const userUnionErrors = check(userUnionAst, {}).errors.filter((error) => {
		return error.code === ERROR_CODE.arbitraryUnion;
	});
	const separatedFamily = expandWidthFamilySignature({
		params: [
			{ name: "value", type: "f32 | f64", defaultValue: null },
			{ name: "scale", type: "i32 | i64 | u32", defaultValue: null },
		],
		returnType: "f32 | f64",
	});

	return [
		expectEqual(
			"the math width families desugar to the canonical signature list",
			JSON.stringify(actual),
			JSON.stringify(CANONICAL_MATH_SIGNATURES),
		),
		expectEqual(
			"an integer width family expands to one signature per width",
			expanded
				.map((signature) => {
					return signature.params[0].type;
				})
				.join("|"),
			"i32|i64|u32",
		),
		expectEqual(
			"a width family substitutes the same width in params and return",
			expanded
				.map((signature) => {
					return signature.returnType;
				})
				.join("|"),
			"i32|i64|u32",
		),
		expectEqual(
			"a signature mixing two width families is not expanded",
			separatedFamily.length,
			1,
		),
		expectEqual(
			"a width family in user code is still an error",
			userUnionErrors.length > 0,
			true,
		),
	];
};

const INTEGER_SELECTION_CASES = [
	{
		functionName: "clamp",
		args: ["u8", "i8", "i8"],
		expected: ["i32", "i32", "i64"],
	},
	{
		functionName: "clamp",
		args: ["u16", "i16", "i16"],
		expected: ["i32", "i32", "i64"],
	},
	{
		functionName: "clamp",
		args: ["u32", "i32", "i32"],
		expected: ["i64", "i64", "i64"],
	},
	{
		functionName: "clamp",
		args: ["u32", "u32", "u32"],
		expected: ["u32", "u32", "i64"],
	},
	{
		functionName: "clamp",
		args: ["u8", "u32", "u32"],
		expected: ["u32", "u32", "i64"],
	},
	{
		functionName: "clamp",
		args: ["u32", "u8", "u8"],
		expected: ["u32", "u32", "i64"],
	},
	{
		functionName: "clamp",
		args: ["u16", "u32", "u32"],
		expected: ["u32", "u32", "i64"],
	},
	{
		functionName: "clamp",
		args: ["i32", "i32", "i32"],
		expected: ["i32", "i32", "i64"],
	},
	{
		functionName: "clamp",
		args: ["u64", "i8", "i8"],
		expected: ["i64", "i64", "i64"],
	},
	{
		functionName: "interpolateRange",
		args: ["u32", "i32", "i32", "i32", "i32"],
		expected: ["i64", "i64", "i64"],
	},
	{ functionName: "absolute", args: ["u8"], expected: ["i32", "i32", "i64"] },
	{ functionName: "absolute", args: ["u32"], expected: ["u32", "u32", "i64"] },
	{
		functionName: "minimum",
		args: ["u16", "i16"],
		expected: ["i32", "i32", "i64"],
	},
	{
		functionName: "minimum",
		args: ["u8", "u32"],
		expected: ["u32", "u32", "i64"],
	},
];

const INTEGER_SYMMETRY_GROUPS = [
	{
		functionName: "clamp",
		permutations: [
			["u8", "u32", "u32"],
			["u32", "u8", "u8"],
		],
	},
	{
		functionName: "minimum",
		permutations: [
			["u8", "u32"],
			["u32", "u8"],
		],
	},
];

// The float family shares one width per call, so these cases exercise the same
// rule as integers: the widest signature that accepts every argument without
// losing range. A lone `f64` selects `f64`; an integer argument uses the width
// that holds its whole range exactly (`resolveFloatTypeForIntegerType`), so a
// `u16`/`i16` fits `f32` while an `i32`/`u32`/`i64` needs `f64` (a signed 32-bit
// range already exceeds the 2^24 exact integers of `f32`).
const FLOAT_SELECTION_CASES = [
	{
		functionName: "interpolateRangeFloat",
		args: ["f32", "f32", "f32", "f32", "f32"],
		expected: ["f32", "f32", "f32"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["f64", "f32", "f32", "f32", "f32"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["f32", "f32", "f32", "f32", "f64"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["i16", "f32", "f32", "f32", "f32"],
		expected: ["f32", "f32", "f32"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["u16", "f32", "f32", "f32", "f32"],
		expected: ["f32", "f32", "f32"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["i32", "f32", "f32", "f32", "f32"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["u32", "f32", "f32", "f32", "f32"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["i64", "f32", "f32", "f32", "f32"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["f64", "i32", "i32", "i32", "i32"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["i32", "i32", "i32", "i32", "i32"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "interpolateRangeFloat",
		args: ["i16", "i16", "i16", "i16", "i16"],
		expected: ["f32", "f32", "f32"],
	},
	{
		functionName: "power",
		args: ["f32", "f64"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "arcTangent2",
		args: ["u32", "f32"],
		expected: ["f64", "f64", "f64"],
	},
	{
		functionName: "minimumFloat",
		args: ["i16", "f32"],
		expected: ["f32", "f32", "f32"],
	},
];

const FLOAT_SYMMETRY_GROUPS = [
	{
		functionName: "interpolateRangeFloat",
		permutations: [
			["f64", "f32", "f32", "f32", "f32"],
			["f32", "f32", "f32", "f32", "f64"],
		],
	},
	{
		functionName: "interpolateRangeFloat",
		permutations: [
			["u32", "f32", "i16", "i16", "i16"],
			["i16", "i16", "i16", "f32", "u32"],
		],
	},
	{
		functionName: "power",
		permutations: [
			["f64", "f32"],
			["f32", "f64"],
		],
	},
];

const WORD_SIZES = [16, 32, 64];

const checkIntegerPromotionSelectionMatrix = () => {
	const libraryInfo = readMathLibraryInfo();
	const failures = [];
	for (const testCase of INTEGER_SELECTION_CASES) {
		const actual = WORD_SIZES.map((wordSize) => {
			return resolveDefinitionReturnType(
				libraryInfo.functions[testCase.functionName],
				testCase.args,
				wordSize,
			);
		});
		const label = `integer promotion follows binary operators: ${testCase.functionName}(${testCase.args.join(", ")})`;
		if (actual.join("|") !== testCase.expected.join("|")) {
			failures.push({ label, actual, expected: testCase.expected });
		}
	}
	return [
		expectEqual(
			"integer promotion follows binary operators at 16-bit words",
			failures.filter((failure) => {
				return failure.actual[0] !== failure.expected[0];
			}).length,
			0,
		),
		expectEqual(
			"integer promotion follows binary operators at 32-bit words",
			failures.filter((failure) => {
				return failure.actual[1] !== failure.expected[1];
			}).length,
			0,
		),
		expectEqual(
			"integer promotion follows binary operators at 64-bit words",
			failures.filter((failure) => {
				return failure.actual[2] !== failure.expected[2];
			}).length,
			0,
		),
		...failures.map((failure) => {
			return expectEqual(
				failure.label,
				failure.actual.join("|"),
				failure.expected.join("|"),
			);
		}),
		...WORD_SIZES.map((wordSize) => {
			const asymmetric = INTEGER_SYMMETRY_GROUPS.filter((group) => {
				const resolved = group.permutations.map((args) => {
					return resolveDefinitionReturnType(
						libraryInfo.functions[group.functionName],
						args,
						wordSize,
					);
				});
				return new Set(resolved).size !== 1;
			});
			return expectEqual(
				`integer promotion is argument-order independent at ${wordSize}-bit words`,
				asymmetric.length,
				0,
			);
		}),
	];
};

// Adjudication for integer arguments in float parameters: the width comes from
// the whole range of the argument's type (`i32`/`i64`/`u32`/`u64` -> `f64`,
// `i8`/`i16`/`u8`/`u16` -> `f32`). A bare literal does not pay because the
// checker assigns it the minimum type (`5` -> `i8`), so it stays on the cheap
// `f32` path.
const checkIntegerToFloatSelection = () => {
	const source = [
		`import { clampFloat, interpolateRangeFloat } from '${MATH_PACKAGE_NAME}'`,
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		"    const whole: i32 = 5",
		"    const wideClamp: f64 = clampFloat(whole, 0.0, 1.0)",
		"    const wideRemapped: f64 = interpolateRangeFloat(whole, 0.0, 1.0, 0.0, 100.0)",
		"    const literalClamp: f32 = clampFloat(5, 0.0, 1.0)",
		"}",
	].join("\n");
	const generated = generateMathProgram(source);
	const libraryInfo = readMathLibraryInfo();
	const wideReturnType = resolveDefinitionReturnType(
		libraryInfo.functions.clampFloat,
		["i32", "f32", "f32"],
		WORD_SIZE,
	);
	const literalReturnType = resolveDefinitionReturnType(
		libraryInfo.functions.clampFloat,
		["i8", "f32", "f32"],
		WORD_SIZE,
	);

	return [
		expectEqual(
			"integer variables widen to f64 in float parameters, literals stay f32",
			[
				wideReturnType,
				literalReturnType,
				generated.includes(
					"f64 wideClamp = core_math::clampFloat((f64)(whole)",
				),
				generated.includes("f32 literalClamp = core_math::clampFloat("),
			].join("|"),
			"f64|f32|true|true",
		),
		expectEqual(
			"an i32 variable selects the f64 interpolateRangeFloat overload",
			[
				resolveDefinitionReturnType(
					libraryInfo.functions.interpolateRangeFloat,
					["i32", "f32", "f32", "f32", "f32"],
					WORD_SIZE,
				),
				generated.includes(
					"f64 wideRemapped = core_math::interpolateRangeFloat",
				),
			].join("|"),
			"f64|true",
		),
		expectEqual(
			"a bare integer literal keeps the f32 clampFloat overload",
			generated.includes(
				"f32 literalClamp = core_math::clampFloat((f32)(5.0f)",
			),
			true,
		),
	];
};

const checkFloatPromotionSelectionMatrix = () => {
	const libraryInfo = readMathLibraryInfo();
	const failures = [];
	for (const testCase of FLOAT_SELECTION_CASES) {
		const actual = WORD_SIZES.map((wordSize) => {
			return resolveDefinitionReturnType(
				libraryInfo.functions[testCase.functionName],
				testCase.args,
				wordSize,
			);
		});
		const label = `float promotion keeps the widest lossless width: ${testCase.functionName}(${testCase.args.join(", ")})`;
		if (actual.join("|") !== testCase.expected.join("|")) {
			failures.push({ label, actual, expected: testCase.expected });
		}
	}
	return [
		expectEqual(
			"float promotion keeps the widest lossless width at 16-bit words",
			failures.filter((failure) => {
				return failure.actual[0] !== failure.expected[0];
			}).length,
			0,
		),
		expectEqual(
			"float promotion keeps the widest lossless width at 32-bit words",
			failures.filter((failure) => {
				return failure.actual[1] !== failure.expected[1];
			}).length,
			0,
		),
		expectEqual(
			"float promotion keeps the widest lossless width at 64-bit words",
			failures.filter((failure) => {
				return failure.actual[2] !== failure.expected[2];
			}).length,
			0,
		),
		...failures.map((failure) => {
			return expectEqual(
				failure.label,
				failure.actual.join("|"),
				failure.expected.join("|"),
			);
		}),
		...WORD_SIZES.map((wordSize) => {
			const asymmetric = FLOAT_SYMMETRY_GROUPS.filter((group) => {
				const resolved = group.permutations.map((args) => {
					return resolveDefinitionReturnType(
						libraryInfo.functions[group.functionName],
						args,
						wordSize,
					);
				});
				return new Set(resolved).size !== 1;
			});
			return expectEqual(
				`float promotion is argument-order independent at ${wordSize}-bit words`,
				asymmetric.length,
				0,
			);
		}),
	];
};

export const runNumericConversionChecks = async () => {
	return [
		...checkCodegen(),
		...checkLspWarnings(),
		...checkIntegerLiteralOverloadWarnings(),
		...checkDuplicateDeclarations(),
		...checkConversionWarnings(),
		...checkImplicitConversionRoutesHaveNoDiagnostics(),
		...checkRealTypeErrorsRemain(),
		...checkObjectFieldConversions(),
		...checkNullableObjectFieldAssignment(),
		...checkNestedNullableObjectLiteral(),
		...checkLargeFloatLiteralCast(),
		...checkIntegerFirstFloatTyping(),
		...checkFloatLiteralRepresentation(),
		...checkNumericLiteralRangeLimits(),
		...checkFloatDestinationRangeLimits(),
		...checkNullableObjectReturnAndAssignment(),
		...checkNullableHandleLiteral(),
		...checkNullableContainerAndConversionSoundness(),
		...checkCastRoutesHaveNoLspDiagnostics(),
		...checkWidthFamilyDesugaring(),
		...checkIntegerPromotionSelectionMatrix(),
		...checkFloatPromotionSelectionMatrix(),
		...checkFloatNarrowingWarnings(),
		...checkIntegerToFloatSelection(),
	];
};
