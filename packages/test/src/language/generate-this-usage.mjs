import {
	buildSnapshotReport,
	checkSource,
	createLibraries,
	isMainModule,
	listSnapshots,
	renderDiagnostic,
	writeSnapshots,
} from "./language-snapshot-harness.mjs";

const LIBRARIES = createLibraries({ isLibrary: true });

const COUNTER_READ = [
	"type Counter = {",
	"    count: i16",
	"    read: () => i16",
	"}",
	"const makeCounter = (): Counter => {",
	"    return {",
	"        count: 1,",
	"        read: () => { return this.count }",
	"    }",
	"}",
	"export const counter = makeCounter()",
];

const COUNTER_BARE = [
	"type Counter = {",
	"    count: i16",
	"    read: () => Counter",
	"}",
	"const makeCounter = (): Counter => {",
	"    return {",
	"        count: 0,",
	"        read: () => { return this }",
	"    }",
	"}",
	"export const counter = makeCounter()",
];

const COUNTER_WRITE = [
	"type Counter = {",
	"    count: i16",
	"    bump: () => void",
	"}",
	"const makeCounter = (): Counter => {",
	"    return {",
	"        count: 0,",
	"        bump: () => { this.count = 1 }",
	"    }",
	"}",
	"export const counter = makeCounter()",
];

const OUTER_NESTED = [
	"type Inner = {",
	"    value: i16",
	"}",
	"type Outer = {",
	"    inner: Inner",
	"    read: () => i16",
	"}",
	"const makeOuter = (): Outer => {",
	"    return {",
	"        inner: { value: 7 },",
	"        read: () => { return this.inner.value }",
	"    }",
	"}",
	"export const outer = makeOuter()",
];

const CALL_MEMBER = [
	"type Counter = {",
	"    count: i16",
	"    reset: () => void",
	"    run: () => void",
	"}",
	"const makeCounter = (): Counter => {",
	"    return {",
	"        count: 0,",
	"        reset: () => {},",
	"        run: () => { this.reset() }",
	"    }",
	"}",
	"export const counter = makeCounter()",
];

const NESTED_CLOSURE = [
	"const apply = (fn: () => i16): i16 => { return fn() }",
	"type Counter = {",
	"    count: i16",
	"    read: () => i16",
	"}",
	"const makeCounter = (): Counter => {",
	"    return {",
	"        count: 1,",
	"        read: () => { return apply((): i16 => { return this.count }) }",
	"    }",
	"}",
	"export const counter = makeCounter()",
];

const TWO_THIS_NODES = [
	"type Adder = {",
	"    left: i16",
	"    right: i16",
	"    sum: () => i16",
	"}",
	"const makeAdder = (): Adder => {",
	"    return {",
	"        left: 1,",
	"        right: 2,",
	"        sum: () => { return this.left + this.right }",
	"    }",
	"}",
	"export const adder = makeAdder()",
];

const renderCase = ({ body, description }) => {
	const diagnostics = checkSource(`${body.join("\n")}\n`, LIBRARIES).errors;
	return [
		`// ${description}`,
		"diagnostics:",
		...(diagnostics.length > 0
			? diagnostics.map((diagnostic) => {
					return `- ${renderDiagnostic(diagnostic)}`;
				})
			: ["- none"]),
		"",
	].join("\n");
};

const buildReport = () => {
	const cases = [
		{
			description: "bare this expression -> thisNotSupported",
			body: COUNTER_BARE,
		},
		{
			description: "this field read -> thisNotSupported",
			body: COUNTER_READ,
		},
		{
			description: "this field write -> thisNotSupported",
			body: COUNTER_WRITE,
		},
		{
			description: "nested this.inner.field chain -> thisNotSupported",
			body: OUTER_NESTED,
		},
		{
			description: "this method call -> thisNotSupported",
			body: CALL_MEMBER,
		},
		{
			description: "this inside a nested closure -> thisNotSupported",
			body: NESTED_CLOSURE,
		},
		{
			description: "two this nodes in one expression -> one diagnostic each",
			body: TWO_THIS_NODES,
		},
	];

	const header = [
		"// e95 has no implicit receiver: any `this` is a single dedicated error.",
		"// The diagnostic is emitted once per `this` node at its real location;",
		"// `this.<member>`, `this.method()` and nested `this` chains must not cascade",
		"// into undefinedReference or member/argument diagnostics.",
		"",
	];

	return buildSnapshotReport(header, cases, renderCase);
};

export const listThisUsageSnapshots = () => {
	return listSnapshots("this-usage.txt", buildReport());
};

export const writeThisUsageSnapshots = () => {
	writeSnapshots(listThisUsageSnapshots());
};

if (isMainModule(import.meta.url)) {
	writeThisUsageSnapshots();
	console.log("Generated this-usage.txt");
}
