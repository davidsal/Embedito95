// T-055: a lambda returning a non-trivial type inside an aggregate ICEs avr-gcc
// 7.3 (`-flto -Os`). Inline functions of ANONYMOUS object literals must lower to
// named file-scope functions whose pointer is stored in the aggregate, on every
// path: module constant, local declaration and `return { ... }`. This check is
// deliberately structural: the old code emitted `{ [](...) -> ...` inside the
// aggregate, so the absence of that pattern plus a matching named function is
// what tells the fixed codegen apart.
import { parse, shared, tokenize } from "embedito95-core";
import { expectEqual } from "./reporting.js";

const WORD_SIZE = 16;
const NATIVE_FLOAT64 = "native";
const HOISTED_DEFINITION_LINE_PATTERN =
	/^.*\b_e95AnonymousFunction\d+\([^)]*\) \{/gm;

const SOURCE = [
	"const setup = () => {}",
	"const moduleInline = {",
	"    apply: (value: i16): i16 => {",
	"        return value + 1",
	"    }",
	"}",
	"const buildInline = () => {",
	"    return {",
	"        apply: (value: i16): i16 => {",
	"            return value * 2",
	"        }",
	"    }",
	"}",
	"const main = () => {",
	"    setup()",
	"    const localInline = {",
	"        apply: (value: i16): i16 => {",
	"            return value * 3",
	"        }",
	"    }",
	"    localInline.apply(1)",
	"}",
	"main()",
].join("\n");

// A user symbol that already uses a generated-looking name: the hoister must
// skip it instead of emitting a second, conflicting definition.
const COLLISION_SOURCE = [
	"const _e95AnonymousFunction1 = (value: i16): i16 => {",
	"    return value + 1",
	"}",
	"const setup = () => {}",
	"const holder = {",
	"    apply: (value: i16): i16 => {",
	"        return value * 2",
	"    }",
	"}",
	"const main = () => {",
	"    setup()",
	"    holder.apply(1)",
	"}",
	"main()",
].join("\n");

const SPLIT_SOURCE = [
	"const setup = () => {}",
	"const moduleInline = {",
	"    apply: (value: i16): i16 => {",
	"        return value + 1",
	"    }",
	"}",
	"const main = () => {",
	"    setup()",
	"    moduleInline.apply(1)",
	"}",
	"main()",
].join("\n");

// Inline functions whose return types are not word-typed must still hoist: a
// float and a named object type stored in an anonymous aggregate.
const RETURN_SOURCE = [
	"type Point = {",
	"    x: i16",
	"    y: i16",
	"}",
	"const setup = () => {}",
	"const moduleValues = {",
	"    compute: (value: f64): f64 => {",
	"        return value * 2.0",
	"    },",
	"    build: (value: i16): Point => {",
	"        return { x: value, y: value }",
	"    }",
	"}",
	"const main = () => {",
	"    setup()",
	"    moduleValues.compute(1.0)",
	"    moduleValues.build(1)",
	"}",
	"main()",
].join("\n");

const generateProgram = (source, options = {}) => {
	const { tokens } = tokenize(source);
	const { ast } = parse(tokens, source);
	return shared.generateCode({
		ast,
		sourceLines: source.split("\n"),
		platform: {
			specs: { wordSize: WORD_SIZE },
			float64: NATIVE_FLOAT64,
		},
		libraryFunctions: {},
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
		...options,
	});
};

const collectHoistedNames = (program) => {
	const definitionPattern = /i16 (_e95AnonymousFunction\d+)\(i16 value\) \{/g;
	const names = [];
	for (const match of program.matchAll(definitionPattern)) {
		names.push(match[1]);
	}
	return names;
};

const collectHoistedDefinitionLines = (program) => {
	return program.match(HOISTED_DEFINITION_LINE_PATTERN) ?? [];
};

const checkNoLambdaInAggregate = (program) => {
	return expectEqual(
		"an anonymous literal no longer stores a lambda in the aggregate",
		program.includes("[]("),
		false,
	);
};

const checkNamedFunctionPerLiteral = (program) => {
	const names = collectHoistedNames(program);
	return expectEqual(
		"each inline literal function is hoisted to a named function",
		names.length,
		3,
	);
};

const checkAggregateStoresFunctionPointer = (program) => {
	const aggregatePattern = /\{ (_e95AnonymousFunction\d+) \}/g;
	const names = [];
	for (const match of program.matchAll(aggregatePattern)) {
		names.push(match[1]);
	}
	return expectEqual(
		"module, local and returned literals store a named function pointer",
		names.length >= 3,
		true,
	);
};

const checkPrototypesPrecedeConstants = (program) => {
	const firstPrototype = program.indexOf("_e95AnonymousFunction");
	const moduleConstant = program.indexOf("moduleInline =");
	return expectEqual(
		"hoisted prototypes are emitted before the module constants",
		firstPrototype !== -1 && firstPrototype < moduleConstant,
		true,
	);
};

const checkHoistedFunctionsAreStatic = (program) => {
	const definitionLines = collectHoistedDefinitionLines(program);
	const allStatic =
		definitionLines.length > 0 &&
		definitionLines.every((line) => line.trimStart().startsWith("static "));
	return expectEqual(
		"hoisted inline functions of the main build have static linkage",
		allStatic,
		true,
	);
};

const checkHoistedNamesAvoidUserSymbols = (program) => {
	const userDefinitionCount = program.match(
		/_e95AnonymousFunction1\(i16 value\) \{/g,
	)?.length;
	const holderMatch = /holder = \{ (_e95AnonymousFunction\d+) \}/.exec(program);
	const hoistedName = holderMatch?.[1] ?? null;
	return [
		expectEqual(
			"a user symbol sharing the generated prefix is declared only once",
			userDefinitionCount,
			1,
		),
		expectEqual(
			"the hoisted function skips the colliding user symbol",
			hoistedName,
			"_e95AnonymousFunction2",
		),
	];
};

const checkSplitLibraryHoistsToHeaderAndSource = (generated) => {
	const header = generated.libraryHeaderNamespace ?? "";
	const source = generated.librarySource ?? "";
	const prototypeMatch =
		/(static )?i16 (_e95AnonymousFunction\d+)\(i16 value\);/;
	const definitionMatch =
		/(static )?i16 (_e95AnonymousFunction\d+)\(i16 value\) \{/;
	const prototype = prototypeMatch.exec(header);
	const definition = definitionMatch.exec(source);
	const hoistedName = definition?.[2] ?? prototype?.[2] ?? null;
	return [
		expectEqual(
			"the split library header declares the hoisted prototype",
			prototype !== null,
			true,
		),
		expectEqual(
			"the split library header declares the mutable constant extern",
			header.includes("extern _AnonymousObject moduleInline;"),
			true,
		),
		expectEqual(
			"the split library source defines the constant with the hoisted function",
			hoistedName !== null &&
				source.includes(`moduleInline = { ${hoistedName} }`),
			true,
		),
		expectEqual(
			"the split library source holds the single definition",
			hoistedName !== null && source.includes(`${hoistedName}(i16 value) {`),
			true,
		),
		expectEqual(
			"the split library keeps external linkage inside the namespace",
			prototype?.[1] === undefined && definition?.[1] === undefined,
			true,
		),
		expectEqual(
			"the split library aggregate does not store a lambda",
			header.includes("[]("),
			false,
		),
	];
};

const checkNonWordReturnTypesHoist = (program) => {
	const definitionLines = collectHoistedDefinitionLines(program);
	const hoistedFloat = definitionLines.some((line) => {
		return /^static f64 _e95AnonymousFunction\d+\(f64 value\) \{/.test(
			line.trim(),
		);
	});
	const hoistedStruct = definitionLines.some((line) => {
		return /^static core_object::Object<Point> _e95AnonymousFunction\d+\(i16 value\) \{/.test(
			line.trim(),
		);
	});
	return [
		expectEqual(
			"an inline function returning f64 is hoisted with that return type",
			hoistedFloat,
			true,
		),
		expectEqual(
			"an inline function returning a named struct is hoisted",
			hoistedStruct,
			true,
		),
		expectEqual(
			"neither float nor struct inline function stores a lambda",
			program.includes("[]("),
			false,
		),
	];
};

export const runAnonymousFunctionHoistChecks = () => {
	const program = generateProgram(SOURCE).main;
	const collisionProgram = generateProgram(COLLISION_SOURCE).main;
	const splitLibrary = generateProgram(SPLIT_SOURCE, {
		splitLibrary: true,
		namespace: "demo",
	});
	const returnProgram = generateProgram(RETURN_SOURCE).main;
	return [
		checkNoLambdaInAggregate(program),
		checkNamedFunctionPerLiteral(program),
		checkAggregateStoresFunctionPointer(program),
		checkPrototypesPrecedeConstants(program),
		checkHoistedFunctionsAreStatic(program),
		...checkHoistedNamesAvoidUserSymbols(collisionProgram),
		...checkSplitLibraryHoistsToHeaderAndSource(splitLibrary),
		...checkNonWordReturnTypesHoist(returnProgram),
	];
};
