// Shared corpus and capture logic for the numeric no-regression baseline
// (MT39). It is dependency-free so the same code can be run against the
// current workspace core and against a read-only `git archive` of the base
// commit (`d7972f8`). The emitted snapshot lives in
// `packages/test/fixtures/numeric-baseline.json` and must NOT be regenerated
// without human approval.

export const NUMERIC_TYPE_LATTICE = [
	"u8",
	"u16",
	"u32",
	"u64",
	"u128",
	"i8",
	"i16",
	"i32",
	"i64",
	"i128",
	"f32",
	"f64",
];

export const NUMERIC_LITERALS = [
	"0",
	"1",
	"1.5",
	"16777217",
	"9007199254740993",
	"9007199254740993.0",
	"2.5e38",
	"4294967296",
];

const INTEGER_TYPE_SET = new Set([
	"u8",
	"u16",
	"u32",
	"u64",
	"u128",
	"i8",
	"i16",
	"i32",
	"i64",
	"i128",
]);

const ARITHMETIC_OPERATORS = ["+", "-", "*", "/"];
const COMPARISON_OPERATORS = ["==", "!=", "<", "<=", ">", ">="];
const MODULO_OPERATOR = "%";

const AVR_PLATFORM = { specs: { wordSize: 16 }, float64: "software" };
const NATIVE_PLATFORM = { specs: { wordSize: 64 }, float64: "native" };
const AVR_WORD_SIZE = 16;
const NATIVE_WORD_SIZE = 64;

const wrapProgram = (preludeLines, bodyLines) => {
	return [
		...preludeLines,
		"const setup = () => {}",
		"const main = () => {",
		"    setup()",
		...bodyLines,
		"}",
		"main()",
	].join("\n");
};

// `let` keeps the operands out of constant folding so the pair exercises the
// operator's real type rule (a `const` literal would fold to its own type).
const buildOperandPrelude = (leftType, rightType) => {
	return [`let left: ${leftType} = 1`, `let right: ${rightType} = 1`];
};

const buildOperatorCases = () => {
	const cases = [];
	for (const operator of ARITHMETIC_OPERATORS) {
		for (const leftType of NUMERIC_TYPE_LATTICE) {
			for (const rightType of NUMERIC_TYPE_LATTICE) {
				cases.push({
					id: `operator:${operator}:${leftType}:${rightType}`,
					source: wrapProgram(buildOperandPrelude(leftType, rightType), [
						`    const result = left ${operator} right`,
					]),
					anchor: "result",
				});
			}
		}
	}
	for (const leftType of NUMERIC_TYPE_LATTICE) {
		for (const rightType of NUMERIC_TYPE_LATTICE) {
			if (!INTEGER_TYPE_SET.has(leftType) || !INTEGER_TYPE_SET.has(rightType)) {
				continue;
			}
			cases.push({
				id: `operator:${MODULO_OPERATOR}:${leftType}:${rightType}`,
				source: wrapProgram(buildOperandPrelude(leftType, rightType), [
					`    const result = left ${MODULO_OPERATOR} right`,
				]),
				anchor: "result",
			});
		}
	}
	for (const operator of COMPARISON_OPERATORS) {
		for (const leftType of NUMERIC_TYPE_LATTICE) {
			for (const rightType of NUMERIC_TYPE_LATTICE) {
				cases.push({
					id: `operator:${operator}:${leftType}:${rightType}`,
					source: wrapProgram(buildOperandPrelude(leftType, rightType), [
						`    const result = left ${operator} right`,
					]),
					anchor: "result",
				});
			}
		}
	}
	return cases;
};

const buildAssignmentCases = () => {
	const cases = [];
	for (const targetType of NUMERIC_TYPE_LATTICE) {
		for (const sourceType of NUMERIC_TYPE_LATTICE) {
			cases.push({
				id: `assignment:${targetType}<-${sourceType}`,
				source: wrapProgram(
					[`let target: ${targetType} = 0`, `let source: ${sourceType} = 1`],
					["    target = source"],
				),
				anchor: "target =",
				anchorMode: "lineStart",
			});
		}
	}
	return cases;
};

const buildCastCases = () => {
	const cases = [];
	for (const sourceType of NUMERIC_TYPE_LATTICE) {
		for (const targetType of NUMERIC_TYPE_LATTICE) {
			cases.push({
				id: `cast:${sourceType}->${targetType}`,
				source: wrapProgram(
					[`let source: ${sourceType} = 1`],
					[`    const result = source as ${targetType}`],
				),
				anchor: "result",
			});
		}
	}
	return cases;
};

const buildLiteralCases = () => {
	const cases = [];
	for (const literal of NUMERIC_LITERALS) {
		cases.push({
			id: `literal:infer:${literal}`,
			source: wrapProgram([], [`    const result = ${literal}`]),
			anchor: "result",
		});
		for (const targetType of NUMERIC_TYPE_LATTICE) {
			cases.push({
				id: `literal:variable:${targetType}:${literal}`,
				source: wrapProgram(
					[],
					[`    const result: ${targetType} = ${literal}`],
				),
				anchor: "result",
			});
			cases.push({
				id: `literal:parameter:${targetType}:${literal}`,
				source: wrapProgram(
					[`const take = (value: ${targetType}) => { }`],
					[`    take(${literal})`],
				),
				anchor: "take(",
				anchorMode: "lastContains",
			});
			cases.push({
				id: `literal:return:${targetType}:${literal}`,
				source: wrapProgram(
					[`const make = (): ${targetType} => { return ${literal} }`],
					["    const result = make()"],
				),
				anchor: "return ",
			});
			cases.push({
				id: `literal:field:${targetType}:${literal}`,
				source: wrapProgram(
					[`type Box = { value: ${targetType} }`],
					[`    const box: Box = { value: ${literal} }`],
				),
				anchor: "Box{",
			});
		}
	}
	return cases;
};

export const buildNumericCorpus = () => {
	return [
		...buildOperatorCases(),
		...buildAssignmentCases(),
		...buildCastCases(),
		...buildLiteralCases(),
	];
};

const matchesAnchor = (line, anchor, anchorMode) => {
	const trimmed = line.trim();
	if (anchorMode === "lineStart") {
		return trimmed.startsWith(anchor);
	}
	return line.includes(anchor);
};

const extractAnchoredLine = (generatedText, testCase) => {
	const { anchor, anchorMode = "contains" } = testCase;
	const lines = generatedText.split("\n");
	if (anchorMode === "lastContains") {
		const line = lines.reverse().find((candidate) => {
			return matchesAnchor(candidate, anchor, anchorMode);
		});
		return line ? line.trim() : null;
	}
	const line = lines.find((candidate) => {
		return matchesAnchor(candidate, anchor, anchorMode);
	});
	return line ? line.trim() : null;
};

const captureCase = (coreApi, testCase, wordSize, platform) => {
	const { tokens } = coreApi.tokenize(testCase.source);
	const { ast } = coreApi.parse(tokens, testCase.source);
	const { errors, variableTypes } = coreApi.check(ast, { wordSize });
	const generated = coreApi.generateCode({
		ast,
		sourceLines: testCase.source.split("\n"),
		platform,
		libraryFunctions: {},
		libraryNamespaces: {},
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
	});
	const probeName = testCase.anchor === "result" ? "result" : null;
	return {
		type: probeName ? (variableTypes.get(probeName) ?? null) : null,
		errors: errors
			.map((error) => {
				return error.code;
			})
			.sort(),
		cpp: extractAnchoredLine(generated.main, testCase),
	};
};

// Captures `{ type, errors, cpp }` per case and platform. `coreApi` must expose
// `tokenize`, `parse`, `check` and `generateCode` from the core under test.
export const captureNumericBaseline = (coreApi) => {
	const cases = {};
	for (const testCase of buildNumericCorpus()) {
		cases[testCase.id] = {
			avr: captureCase(coreApi, testCase, AVR_WORD_SIZE, AVR_PLATFORM),
			native: captureCase(coreApi, testCase, NATIVE_WORD_SIZE, NATIVE_PLATFORM),
		};
	}
	return {
		sourceCommit: "d7972f8",
		note: "Numeric type/emission baseline captured from d7972f8 with a read-only `git archive`. Do not regenerate without human approval.",
		cases,
	};
};

// Compares the current capture against the committed fixture. `allowed` is the
// explicit list of intentional differences: `{ [caseId]: { [platform]:
// { type?, errors?, cpp? } } }`. Any difference not listed fails.
export const compareNumericBaseline = (fixture, current, allowed = {}) => {
	const differences = [];
	const allowedCases = allowed ?? {};
	const fixtureIds = Object.keys(fixture.cases ?? {});
	for (const testCase of buildNumericCorpus()) {
		const expectedCase = fixture.cases[testCase.id];
		const actualCase = current.cases[testCase.id];
		if (!expectedCase || !actualCase) {
			differences.push({
				id: testCase.id,
				platform: "case",
				field: "presence",
			});
			continue;
		}
		for (const platform of ["avr", "native"]) {
			for (const field of ["type", "errors", "cpp"]) {
				const expectedValue = JSON.stringify(expectedCase[platform][field]);
				const actualValue = JSON.stringify(actualCase[platform][field]);
				if (expectedValue === actualValue) {
					continue;
				}
				const allowedValue = allowedCases[testCase.id]?.[platform]?.[field];
				if (
					allowedValue !== undefined &&
					JSON.stringify(allowedValue) === actualValue
				) {
					continue;
				}
				differences.push({
					id: testCase.id,
					platform,
					field,
					expected: expectedValue,
					actual: actualValue,
				});
			}
		}
	}
	// A case present in the fixture but absent from the current capture is a
	// regression too: deleting a case from the corpus must not pass silently just
	// because the remaining cases still match. Compare the fixture-driven ids as
	// well as the corpus-driven ones so the check is symmetric.
	const currentIds = new Set(Object.keys(current.cases ?? {}));
	for (const id of fixtureIds) {
		if (!currentIds.has(id)) {
			differences.push({
				id,
				platform: "case",
				field: "presence",
			});
		}
	}
	return differences;
};
