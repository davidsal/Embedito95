// T-055: a local binding shadows an imported function of the same name in
// codegen too. The imported call keeps the library signature (so a supplied
// default argument is still appended); the shadowing local call keeps its own
// arity and must not inherit the library's default.
import { execFile } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	BUILD_DIRECTORY_NAME,
	CONFIG_FILE,
	ENTRY_OPTION,
	ERROR_CODE,
	JSON_INDENTATION,
	PROJECT_TYPE,
	parse,
	shared,
	tokenize,
	UTF8,
} from "embedito95-core";
import { BUILD_COMMAND, CLI_PATH, NODE_EXECUTABLE } from "./constants.js";
import { expectEqual } from "./reporting.js";
import {
	checkSource,
	createLibraries,
} from "./src/language/language-snapshot-harness.mjs";

const SHADOWING_TEMP_DIRECTORY_PREFIX = "embedito95-shadowing-";
const DUPLICATE_MESSAGE = "Cannot redeclare block-scoped variable";
const RECURSIVE_CLOSURE_CALL = "run(self, ((i32)(n) - (i32)(1)));";
const RECURSIVE_CLOSURE_BASE_RETURN = "return self->limit;";
const RECURSIVE_FUNCTION_DECLARATION = "i16 f(i16 x) {";
const RECURSIVE_FUNCTION_CALL = "return f(((i32)(x) - (i32)(1)));";
const RECURSIVE_FUNCTION_BASE_RETURN = "return x;";

const runProcess = promisify(execFile);

const LIBRARY_PACKAGE = "@embedito95/fake-timer";
const LIBRARY_NAMESPACE = "core_timer";
const WORD_SIZE = 32;
const DEFAULT_MILLISECONDS = { type: "Literal", value: 1000, raw: "1000" };

const LIBRARY_FUNCTIONS = {
	[LIBRARY_PACKAGE]: {
		wait: {
			params: [
				{ name: "value", type: "u32", defaultValue: null },
				{
					name: "milliseconds",
					type: "u32",
					defaultValue: DEFAULT_MILLISECONDS,
				},
			],
			returnType: "void",
		},
	},
};

const LIBRARIES = createLibraries({
	knownLibraries: new Set([LIBRARY_PACKAGE]),
	libraryExports: { [LIBRARY_PACKAGE]: new Set(["wait"]) },
	libraryFunctions: LIBRARY_FUNCTIONS,
});

const SOURCE = [
	`import { wait } from '${LIBRARY_PACKAGE}'`,
	"const handler = (value: u32) => {}",
	"const shadowed = (wait: (value: u32) => void) => {",
	"    wait(1)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    wait(1)",
	"    shadowed(handler)",
	"}",
	"main()",
].join("\n");

// Two local `value` declarations in the same block stay a duplicate: the scope
// relaxation only allows shadowing across nested blocks.
const DUPLICATE_LOCAL_SOURCE = [
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const value: i16 = 1",
	"    const value: i16 = 2",
	"}",
	"main()",
].join("\n");

// The same imported name is shadowed in two nested blocks. The innermost binding
// wins, and after both blocks the import is visible again.
const NESTED_SHADOWING_SOURCE = [
	`import { wait } from '${LIBRARY_PACKAGE}'`,
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    wait(1)",
	"    if (true) {",
	"        const wait: i16 = 1",
	"        wait(1)",
	"        if (true) {",
	"            const wait: i16 = 2",
	"            wait(1)",
	"        }",
	"        wait(1)",
	"    }",
	"    wait(1)",
	"}",
	"main()",
].join("\n");

// A function body shares the lexical scope with its parameters: a `const`/`let`
// in the body would emit a C++ redeclaration of the parameter.
const PARAMETER_CONST_DUPLICATE_SOURCE = [
	"const f = (x: i16) => {",
	"    const x = 1",
	"    return x",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    f(1)",
	"}",
	"main()",
].join("\n");

const PARAMETER_LET_DUPLICATE_SOURCE = [
	"const f = (x: i16) => {",
	"    let x = 1",
	"    return x",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    f(1)",
	"}",
	"main()",
].join("\n");

// A local declared in a nested block may still shadow a parameter; only the
// body block itself shares the parameter scope.
const PARAMETER_NESTED_BLOCK_SOURCE = [
	"const f = (x: i16) => {",
	"    if (true) {",
	"        const x = 1",
	"        x",
	"    }",
	"    return x",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    f(1)",
	"}",
	"main()",
].join("\n");

// Two declarations in the same inner block stay a duplicate; the parameter
// scope sharing must not relax the block-level rule.
const INNER_BLOCK_DUPLICATE_SOURCE = [
	"const f = () => {",
	"    if (true) {",
	"        const y = 1",
	"        const y = 2",
	"        y",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    f()",
	"}",
	"main()",
].join("\n");

// Two parameters with the same name collide; the check stays inside one
// function.
const DUPLICATE_PARAMETER_SOURCE = [
	"const f = (x: i16, x: i16) => {",
	"    return x",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    f(1, 2)",
	"}",
	"main()",
].join("\n");

// A function's own name joins its parameter scope: a parameter that repeats it
// would emit invalid C++ (`i16 f(i16 f)`).
const FUNCTION_NAME_PARAMETER_SOURCE = [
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

// Recursion stays legal: the function name is only rejected as a declaration,
// not as a reference, so a function may call itself.
const LEGITIMATE_RECURSION_SOURCE = [
	"const recurse = (n: i16) => {",
	"    if (n > 0) {",
	"        recurse(n - 1)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    recurse(3)",
	"}",
	"main()",
].join("\n");

// A captured closure that calls itself lowers to a shared `Object<T>` handle:
// the recursive call threads the handle as the implicit `self` argument.
const RECURSIVE_CLOSURE_SOURCE = [
	"type Counter = {",
	"    run: (n: i16) => i16",
	"}",
	"const make = (limit: i16): Counter => {",
	"    const run = (n: i16) => {",
	"        if (n > 0) {",
	"            return run(n - 1)",
	"        }",
	"        return limit",
	"    }",
	"    return { run: run }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const counter = make(5)",
	"    counter.run(3)",
	"}",
	"main()",
].join("\n");

// A plain recursive function keeps its own name: the recursive call is a direct
// call, not a closure handle.
const RECURSIVE_FUNCTION_SOURCE = [
	"const f = (x: i16) => {",
	"    if (x > 0) {",
	"        return f(x - 1)",
	"    }",
	"    return x",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    f(3)",
	"}",
	"main()",
].join("\n");

// Sibling closures reuse the same parameter and local names. Each closure has
// its own scope, so none of them is a duplicate of another and the fixture must
// produce no diagnostic at all.
const SIBLING_CLOSURES_SOURCE = [
	"type Pair = {",
	"    first: (value: i16) => i16",
	"    second: (value: i16) => i16",
	"}",
	"const make = (offset: i16): Pair => {",
	"    const first = (value: i16) => {",
	"        const local = value",
	"        return local",
	"    }",
	"    const second = (value: i16) => {",
	"        const local = value",
	"        return local + offset",
	"    }",
	"    return { first: first, second: second }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const pair = make(1)",
	"    pair.first(1)",
	"    pair.second(2)",
	"}",
	"main()",
].join("\n");

const BUILD_DUPLICATE_SOURCE = PARAMETER_CONST_DUPLICATE_SOURCE;
const BUILD_FUNCTION_NAME_PARAMETER_SOURCE = FUNCTION_NAME_PARAMETER_SOURCE;

const generateProgram = (source = SOURCE) => {
	const { tokens } = tokenize(source);
	const { ast } = parse(tokens, source);
	return shared.generateCode({
		ast,
		sourceLines: source.split("\n"),
		platform: { specs: { wordSize: WORD_SIZE }, float64: "native" },
		libraryFunctions: LIBRARY_FUNCTIONS,
		libraryNamespaces: { [LIBRARY_PACKAGE]: LIBRARY_NAMESPACE },
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
	}).main;
};

const checkImportedCallKeepsDefault = () => {
	const program = generateProgram();
	return expectEqual(
		"an imported call keeps the library default argument",
		program.includes(`${LIBRARY_NAMESPACE}::wait(1, 1000);`),
		true,
	);
};

const checkShadowedCallDropsDefault = () => {
	const program = generateProgram();
	const shadowedBodyStart = program.indexOf("void shadowed(");
	const shadowedBodyEnd = program.indexOf("}", shadowedBodyStart);
	const shadowedBody = program.slice(shadowedBodyStart, shadowedBodyEnd);
	return expectEqual(
		"a call through the shadowing parameter keeps its own arity",
		shadowedBody.includes("\twait(1);"),
		true,
	);
};

const checkShadowedCallIsNotNamespaced = () => {
	const program = generateProgram();
	const shadowedBodyStart = program.indexOf("void shadowed(");
	const shadowedBodyEnd = program.indexOf("}", shadowedBodyStart);
	const shadowedBody = program.slice(shadowedBodyStart, shadowedBodyEnd);
	return expectEqual(
		"a shadowed call is not rewritten to the library namespace",
		shadowedBody.includes(`${LIBRARY_NAMESPACE}::`),
		false,
	);
};

const checkDuplicateLocalStillReportsDuplicate = () => {
	const { errors } = checkSource(DUPLICATE_LOCAL_SOURCE, LIBRARIES);
	return expectEqual(
		"a duplicate local in the same block still reports duplicateDeclaration",
		errors.some((error) => {
			return error.code === ERROR_CODE.duplicateDeclaration;
		}),
		true,
	);
};

const checkNestedShadowingChecker = () => {
	const { errors } = checkSource(NESTED_SHADOWING_SOURCE, LIBRARIES);
	const duplicateCount = errors.filter((error) => {
		return error.code === ERROR_CODE.duplicateDeclaration;
	}).length;
	const notCallableCount = errors.filter((error) => {
		return error.code === ERROR_CODE.callTargetNotCallable;
	}).length;
	return [
		expectEqual(
			"shadowing the same import in nested blocks does not report duplicateDeclaration",
			duplicateCount,
			0,
		),
		expectEqual(
			"the shadowing locals are not callable inside the nested blocks",
			notCallableCount,
			3,
		),
	];
};

const checkNestedShadowingCodegen = () => {
	const program = generateProgram(NESTED_SHADOWING_SOURCE);
	const namespacedCount = (
		program.match(
			new RegExp(`${LIBRARY_NAMESPACE}::wait\\(1, 1000\\);`, "g"),
		) ?? []
	).length;
	const plainCount = (program.match(/(^|\s)wait\(1\);/g) ?? []).length;
	return [
		expectEqual(
			"the import is namespaced before entering and after leaving both blocks",
			namespacedCount,
			2,
		),
		expectEqual(
			"the shadowing calls inside the nested blocks keep the local name",
			plainCount,
			3,
		),
	];
};

const countDuplicateDeclarations = (source) => {
	const { errors } = checkSource(source, LIBRARIES);
	return errors.filter((error) => {
		return error.code === ERROR_CODE.duplicateDeclaration;
	}).length;
};

const checkParameterBodyConstDuplicate = () => {
	return expectEqual(
		"a body const sharing a parameter name reports duplicateDeclaration",
		countDuplicateDeclarations(PARAMETER_CONST_DUPLICATE_SOURCE),
		1,
	);
};

const checkParameterBodyLetDuplicate = () => {
	return expectEqual(
		"a body let sharing a parameter name reports duplicateDeclaration",
		countDuplicateDeclarations(PARAMETER_LET_DUPLICATE_SOURCE),
		1,
	);
};

const checkParameterNestedBlockShadowing = () => {
	return expectEqual(
		"a nested block may shadow a parameter without duplicateDeclaration",
		countDuplicateDeclarations(PARAMETER_NESTED_BLOCK_SOURCE),
		0,
	);
};

const checkInnerBlockDuplicateStillReports = () => {
	return expectEqual(
		"a duplicate in the same inner block still reports duplicateDeclaration",
		countDuplicateDeclarations(INNER_BLOCK_DUPLICATE_SOURCE),
		1,
	);
};

const checkDuplicateParameters = () => {
	return expectEqual(
		"two parameters with the same name report duplicateDeclaration",
		countDuplicateDeclarations(DUPLICATE_PARAMETER_SOURCE),
		1,
	);
};

const checkFunctionNameParameterDuplicate = () => {
	return expectEqual(
		"a parameter sharing the function name reports duplicateDeclaration",
		countDuplicateDeclarations(FUNCTION_NAME_PARAMETER_SOURCE),
		1,
	);
};

const checkLegitimateRecursion = () => {
	const { errors } = checkSource(LEGITIMATE_RECURSION_SOURCE, LIBRARIES);
	return [
		expectEqual(
			"a recursive function without a homonym does not report duplicateDeclaration",
			errors.filter((error) => {
				return error.code === ERROR_CODE.duplicateDeclaration;
			}).length,
			0,
		),
		expectEqual(
			"recursion is not reported as an undefined reference",
			errors.filter((error) => {
				return error.code === ERROR_CODE.undefinedReference;
			}).length,
			0,
		),
	];
};

const checkRecursiveClosureThreadsSelf = () => {
	const program = generateProgram(RECURSIVE_CLOSURE_SOURCE);
	return [
		expectEqual(
			"a recursive captured closure passes itself as the self argument",
			program.includes(RECURSIVE_CLOSURE_CALL),
			true,
		),
		expectEqual(
			"a recursive captured closure keeps its base-case return",
			program.includes(RECURSIVE_CLOSURE_BASE_RETURN),
			true,
		),
	];
};

const checkRecursiveFunctionCodegen = () => {
	const { errors } = checkSource(RECURSIVE_FUNCTION_SOURCE, LIBRARIES);
	const program = generateProgram(RECURSIVE_FUNCTION_SOURCE);
	return [
		expectEqual(
			"a recursive function reports no diagnostics",
			errors.length,
			0,
		),
		expectEqual(
			"a recursive function keeps its own declaration",
			program.includes(RECURSIVE_FUNCTION_DECLARATION),
			true,
		),
		expectEqual(
			"a recursive function calls the same function by name",
			program.includes(RECURSIVE_FUNCTION_CALL),
			true,
		),
		expectEqual(
			"a recursive function keeps its base-case return",
			program.includes(RECURSIVE_FUNCTION_BASE_RETURN),
			true,
		),
	];
};

const checkSiblingClosuresAreIndependent = () => {
	const { errors } = checkSource(SIBLING_CLOSURES_SOURCE, LIBRARIES);
	const duplicateCount = errors.filter((error) => {
		return error.code === ERROR_CODE.duplicateDeclaration;
	}).length;
	return [
		expectEqual(
			"sibling closures reusing parameter and local names report no diagnostics",
			errors.length,
			0,
		),
		expectEqual(
			"sibling closures reusing parameter and local names report no duplicates",
			duplicateCount,
			0,
		),
	];
};

const writeProjectConfiguration = (projectDirectory) => {
	const configuration = {
		name: "arduino-nano",
		type: PROJECT_TYPE,
		platform: "arduino-nano",
		core: [],
		libraries: [],
	};
	mkdirSync(projectDirectory, { recursive: true });
	writeFileSync(
		join(projectDirectory, CONFIG_FILE),
		`${JSON.stringify(configuration, null, JSON_INDENTATION)}\n`,
		UTF8,
	);
};

const runBuild = async (projectDirectory) => {
	try {
		await runProcess(
			NODE_EXECUTABLE,
			[CLI_PATH, BUILD_COMMAND, ENTRY_OPTION, "main.e95"],
			{
				cwd: projectDirectory,
				env: { ...process.env, INIT_CWD: projectDirectory },
				encoding: UTF8,
			},
		);
		return null;
	} catch (error) {
		return error;
	}
};

// The checker must reject the duplicate before codegen so the CLI never emits
// C++ that redeclares a name in the same scope (a parameter or the function).
const checkBuildRejectsDuplicate = async (source, labels) => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), SHADOWING_TEMP_DIRECTORY_PREFIX),
	);
	const projectDirectory = join(temporaryDirectory, "arduino-nano");
	try {
		writeProjectConfiguration(projectDirectory);
		writeFileSync(join(projectDirectory, "main.e95"), source, UTF8);
		const buildError = await runBuild(projectDirectory);
		const output = `${buildError?.stdout ?? ""}${buildError?.stderr ?? ""}`;
		return [
			expectEqual(labels.fails, buildError !== null, true),
			expectEqual(labels.reports, output.includes(DUPLICATE_MESSAGE), true),
			expectEqual(
				labels.writes,
				existsSync(join(projectDirectory, BUILD_DIRECTORY_NAME)),
				false,
			),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};

const checkBuildRejectsParameterDuplicate = async () => {
	return checkBuildRejectsDuplicate(BUILD_DUPLICATE_SOURCE, {
		fails: "the parameter/body duplicate fails the build",
		reports: "the build reports the redeclaration instead of emitting C++",
		writes: "the rejected build writes no artifact",
	});
};

const checkBuildRejectsFunctionNameParameter = async () => {
	return checkBuildRejectsDuplicate(BUILD_FUNCTION_NAME_PARAMETER_SOURCE, {
		fails: "a parameter sharing the function name fails the build",
		reports: "the build reports the function-name redeclaration",
		writes: "the rejected build writes no artifact for the function name",
	});
};

export const runShadowingCodegenChecks = async () => {
	return [
		checkImportedCallKeepsDefault(),
		checkShadowedCallDropsDefault(),
		checkShadowedCallIsNotNamespaced(),
		checkDuplicateLocalStillReportsDuplicate(),
		...checkNestedShadowingChecker(),
		...checkNestedShadowingCodegen(),
		checkParameterBodyConstDuplicate(),
		checkParameterBodyLetDuplicate(),
		checkParameterNestedBlockShadowing(),
		checkInnerBlockDuplicateStillReports(),
		checkDuplicateParameters(),
		checkFunctionNameParameterDuplicate(),
		...checkLegitimateRecursion(),
		...checkRecursiveClosureThreadsSelf(),
		...checkRecursiveFunctionCodegen(),
		...checkSiblingClosuresAreIndependent(),
		...(await checkBuildRejectsParameterDuplicate()),
		...(await checkBuildRejectsFunctionNameParameter()),
	];
};
