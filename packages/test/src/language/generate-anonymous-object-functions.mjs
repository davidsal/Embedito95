import {
	checkSourceWithParserErrors,
	createLibraries,
	isMainModule,
	listSnapshots,
	renderDiagnostic,
	writeSnapshots,
} from "./language-snapshot-harness.mjs";

const LIBRARIES = createLibraries();

// A stub library lets the generator exercise an imported function reference
// without pulling in a real package. `getMillis` returns `u32`, so its function
// pointer must carry that signature instead of the word type.
const STUB_PACKAGE = "@embedito95/stub";

const IMPORT_LIBRARIES = createLibraries({
	knownLibraries: new Set([STUB_PACKAGE]),
	libraryExports: {
		[STUB_PACKAGE]: new Set(["getMillis"]),
	},
	libraryFunctions: {
		[STUB_PACKAGE]: {
			getMillis: { params: [], returnType: "u32" },
		},
	},
});

const renderCase = ({ description, body, libraries = LIBRARIES }) => {
	const { errors } = checkSourceWithParserErrors(
		`${body.join("\n")}\n`,
		libraries,
	);
	const diagnosticLines =
		errors.length > 0
			? errors.map((error) => {
					return `- ${renderDiagnostic(error)}`;
				})
			: ["- none"];
	return [`// ${description}`, "diagnostics:", ...diagnosticLines, ""].join(
		"\n",
	);
};

const buildReport = () => {
	const cases = [
		{
			description:
				"inline function in an anonymous literal is accepted and callable",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const adder = { apply: (value: i16): i16 => { return value + 1 } }",
				"    adder.apply(3)",
				"}",
				"main()",
			],
		},
		{
			description:
				"function reference in an anonymous literal is accepted and infers its signature",
			body: [
				"const addOne = (value: i16): i16 => { return value + 1 }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const adder = { apply: addOne }",
				"    adder.apply(4)",
				"}",
				"main()",
			],
		},
		{
			description:
				"inline and referenced functions keep their mixed signatures",
			body: [
				"const describe = (name: string, active: boolean): string => {",
				"    if (active) { return name }",
				"    return name",
				"}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const inlineDescriber = {",
				"        describe: (name: string, active: boolean): string => {",
				"            if (active) { return name }",
				"            return name",
				"        }",
				"    }",
				"    const referencedDescriber = { describe: describe }",
				'    inlineDescriber.describe("inline", true)',
				'    referencedDescriber.describe("reference", false)',
				"}",
				"main()",
			],
		},
		{
			description:
				"an inline function without a return annotation infers its return type",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const adder = { apply: (value: i16) => { return value + 1 } }",
				"    adder.apply(5)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a function reference without a return annotation infers its return type",
			body: [
				"const addOne = (value: i16) => { return value + 1 }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const adder = { apply: addOne }",
				"    adder.apply(6)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an imported function reference keeps the library signature",
			body: [
				`import { getMillis } from "${STUB_PACKAGE}"`,
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const reader = { read: getMillis }",
				"    reader.read()",
				"}",
				"main()",
			],
			libraries: IMPORT_LIBRARIES,
		},
		{
			description:
				"an import alias used as a function reference keeps the library signature",
			body: [
				`import { getMillis as millis } from "${STUB_PACKAGE}"`,
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const reader = { read: millis }",
				"    reader.read()",
				"}",
				"main()",
			],
			libraries: IMPORT_LIBRARIES,
		},
		{
			description:
				"a chain of const aliases resolves to the imported function",
			body: [
				`import { getMillis as millis } from "${STUB_PACKAGE}"`,
				"const alias = millis",
				"const further = alias",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const reader = { read: further }",
				"    reader.read()",
				"}",
				"main()",
			],
			libraries: IMPORT_LIBRARIES,
		},
		{
			description:
				"an inline function with no valued return is void, not uninferable",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const logger = {",
				"        apply: (value: i16) => {",
				"            if (value > 0) {",
				"                setup()",
				"            }",
				"        }",
				"    }",
				"    logger.apply(8)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an uninferable inline return type reports anonymousObjectFunctionReturnTypeRequired",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const adder = {",
				"        apply: (value: i16) => {",
				"            const local: i16 = value",
				"            return local",
				"        }",
				"    }",
				"    adder.apply(7)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an unresolved function reference still reports an error instead of emitting C++",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const adder = { apply: missingFunction }",
				"    adder.apply(5)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an inline function that captures a local reports anonymousObjectFunctionCapture",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const offset: i16 = 3",
				"    const adder = {",
				"        apply: (value: i16): i16 => { return value + offset }",
				"    }",
				"    adder.apply(5)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an inline function that references its own object reports anonymousObjectFunctionSelfReference",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const holder = {",
				"        value: 3,",
				"        read: (): i16 => { return holder.value }",
				"    }",
				"    holder.read()",
				"}",
				"main()",
			],
		},
		{
			description:
				"a shorthand property in a typed closure factory reports one actionable diagnostic",
			body: [
				"type Screen = { paint: () => void }",
				"const getScreen = (): Screen => {",
				"    const paint = () => {}",
				"    return { paint }",
				"}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const screen = getScreen()",
				"    screen.paint()",
				"}",
				"main()",
			],
		},
		{
			description:
				"a shorthand property in a function argument reports one actionable diagnostic",
			body: [
				"type Screen = { paint: () => void }",
				"const paint = () => {}",
				"const render = (screen: Screen) => { screen.paint() }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    render({ paint })",
				"}",
				"main()",
			],
		},
		{
			description:
				"a shorthand property in a nested object reports one actionable diagnostic",
			body: [
				"const paint = () => {}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const outer = { inner: { paint } }",
				"    outer.inner.paint()",
				"}",
				"main()",
			],
		},
	];

	const header = [
		"// Anonymous object literals may hold functions: an inline body or a",
		"// reference to a named function. The checker accepts both and infers the",
		"// referenced function's signature, so the codegen can emit a real function",
		"// pointer. An unresolved reference keeps reporting undefinedReference",
		"// instead of reaching the codegen.",
		"",
	];

	return `${header.join("\n")}${cases.map(renderCase).join("\n")}`;
};

export const listAnonymousObjectFunctionSnapshots = () => {
	return listSnapshots("anonymous-object-functions.txt", buildReport());
};

export const writeAnonymousObjectFunctionSnapshots = () => {
	writeSnapshots(listAnonymousObjectFunctionSnapshots());
};

if (isMainModule(import.meta.url)) {
	writeAnonymousObjectFunctionSnapshots();
	console.log("Generated anonymous-object-functions.txt");
}
