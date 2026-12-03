import {
	checkSource,
	createLibraries,
	isMainModule,
	listSnapshots,
	renderDiagnostic,
	writeSnapshots,
} from "./language-snapshot-harness.mjs";

const LIBRARIES = createLibraries();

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
	const { errors } = checkSource(`${body.join("\n")}\n`, libraries);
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
				"an anonymous function field accepts a matching function reference",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handlers = { onEvent: first }",
				"    handlers.onEvent = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"a local callback-record method accepts a matching function reference",
			body: [
				"type Handler = { onEvent: (value: i16) => i16 }",
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handler: Handler = { onEvent: first }",
				"    handler.onEvent = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"an anonymous function field rejects a different return type",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handlers = { onEvent: (value: i16): i16 => { return value } }",
				"    handlers.onEvent = (value: i16) => {}",
				"}",
				"main()",
			],
		},
		{
			description:
				"a local callback-record method rejects a different return type",
			body: [
				"type Handler = { onEvent: (value: i16) => i16 }",
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: i16) => {}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handler: Handler = { onEvent: first }",
				"    handler.onEvent = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"an anonymous function field rejects a different parameter count",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const second = (): i16 => { return 0 }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handlers = { onEvent: first }",
				"    handlers.onEvent = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"a local callback-record method rejects a different parameter count",
			body: [
				"type Handler = { onEvent: (value: i16) => void }",
				"const first = (value: i16) => {}",
				"const second = () => {}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handler: Handler = { onEvent: first }",
				"    handler.onEvent = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"an anonymous function field rejects a different parameter type",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: u8): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handlers = { onEvent: first }",
				"    handlers.onEvent = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"a local callback-record method rejects a different parameter type",
			body: [
				"type Handler = { onEvent: (value: i16) => void }",
				"const first = (value: i16) => {}",
				"const second = (value: u8) => {}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handler: Handler = { onEvent: first }",
				"    handler.onEvent = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"a local alias with the same signature is accepted",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const alias = first",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handlers = { onEvent: first }",
				"    handlers.onEvent = alias",
				"}",
				"main()",
			],
		},
		{
			description:
				"a local alias with a different return type is rejected",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: i16) => {}",
				"const alias = second",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handlers = { onEvent: first }",
				"    handlers.onEvent = alias",
				"}",
				"main()",
			],
		},
		{
			description:
				"an imported alias with the same signature is accepted",
			body: [
				`import { getMillis as millis } from "${STUB_PACKAGE}"`,
				"const alias = millis",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const reader = { read: millis }",
				"    reader.read = alias",
				"}",
				"main()",
			],
			libraries: IMPORT_LIBRARIES,
		},
		{
			description:
				"a non-function value assigned to a function field is reported clearly",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const handlers = { onEvent: first }",
				"    handlers.onEvent = 1",
				"}",
				"main()",
			],
		},
		{
			description:
				"a nested anonymous function field accepts a matching function reference",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const nested = { inner: { fun: first } }",
				"    nested.inner.fun = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"a nested anonymous function field rejects a different signature",
			body: [
				"const first = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const nested = { inner: { fun: first } }",
				"    nested.inner.fun = (): i16 => { return 0 }",
				"}",
				"main()",
			],
		},
		{
			description:
				"a function field copied from another object with the same signature is accepted",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const first = { callback: (value: i16): i16 => { return value } }",
				"    const second = { callback: (value: i16): i16 => { return value } }",
				"    first.callback = second.callback",
				"}",
				"main()",
			],
		},
		{
			description:
				"a function field copied from another object with a different signature is rejected",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const first = { callback: (value: i16): i16 => { return value } }",
				"    const second = { callback: (): i16 => { return 0 } }",
				"    first.callback = second.callback",
				"}",
				"main()",
			],
		},
		{
			description:
				"a parenthesized function field copied from another object with the same signature is accepted",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const first = { callback: (value: i16): i16 => { return value } }",
				"    const second = { callback: (value: i16): i16 => { return value } }",
				"    first.callback = (second.callback)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a parenthesized function field copied from another object with a different signature is rejected",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const first = { callback: (value: i16): i16 => { return value } }",
				"    const second = { callback: (): i16 => { return 0 } }",
				"    first.callback = (second.callback)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a parenthesized undefined identifier only reports the undefined reference",
			body: [
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const first = { callback: (value: i16): i16 => { return value } }",
				"    first.callback = (missing)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an imported alias with a different signature is rejected",
			body: [
				`import { getMillis as millis } from "${STUB_PACKAGE}"`,
				"const alias = millis",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const reader = { read: (value: i16): i16 => { return value } }",
				"    reader.read = alias",
				"}",
				"main()",
			],
			libraries: IMPORT_LIBRARIES,
		},
		{
			description:
				"a named type with fields accepts a matching function reference",
			body: [
				"type Accumulator = {",
				"    total: i16",
				"    add: (value: i16) => i16",
				"}",
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const accumulator: Accumulator = { total: 0, add: first }",
				"    accumulator.add = second",
				"}",
				"main()",
			],
		},
		{
			description:
				"a named type with fields rejects a different function signature",
			body: [
				"type Accumulator = {",
				"    total: i16",
				"    add: (value: i16) => i16",
				"}",
				"const first = (value: i16): i16 => { return value }",
				"const second = (value: u8): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const accumulator: Accumulator = { total: 0, add: first }",
				"    accumulator.add = second",
				"}",
				"main()",
			],
		},
	];

	const header = [
		"// A function field of an anonymous shape, a local callback record, or a named",
		"// type with data fields is a C function pointer, so reassigning it must match",
		"// the expected signature exactly: parameter count, parameter types and return",
		"// type (void included). Library methods still report methodAssignment and are",
		"// not validated as writable slots.",
		"",
	];

	return `${header.join("\n")}${cases.map(renderCase).join("\n")}`;
};

export const listFunctionFieldAssignmentSnapshots = () => {
	return listSnapshots("function-field-assignment.txt", buildReport());
};

export const writeFunctionFieldAssignmentSnapshots = () => {
	writeSnapshots(listFunctionFieldAssignmentSnapshots());
};

if (isMainModule(import.meta.url)) {
	writeFunctionFieldAssignmentSnapshots();
	console.log("Generated function-field-assignment.txt");
}
