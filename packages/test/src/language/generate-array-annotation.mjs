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

const PORT_TYPE = [
	"type Port = {",
	"    sendLine: (data: string | char | u8 | i8 | u16 | i16 | u32 | i32 | u64 | i64 | f32 | f64) => void",
	"}",
].join("\n");

const BOX_TYPE = ["type Box = {", "    value: i16", "}"].join("\n");

const POINT_TYPE = ["type Point = {", "    x: u8", "    y: u8", "}"].join("\n");

const renderCase = ({ body, description }) => {
	const source = `${body.join("\n")}\n`;
	const { errors } = checkSource(source, LIBRARIES);
	// Every diagnostic is pinned, so a clean case asserts an empty diagnostic
	// list instead of silently filtering out unrelated codes.
	return [
		`// ${description}`,
		"diagnostics:",
		...(errors.length > 0
			? errors.map((error) => {
					return `- ${renderDiagnostic(error)}`;
				})
			: ["- none"]),
		"",
	].join("\n");
};

const buildReport = () => {
	const cases = [
		{
			description: "const u8 annotated with an array literal -> error",
			body: ["const a: u8 = []"],
		},
		{
			description: "let i8 annotated with a non-empty array literal -> error",
			body: ["let b: i8 = [1]"],
		},
		{
			description: "const string annotated with an array literal -> error",
			body: ["const c: string = []"],
		},
		{
			description: "nullable scalar annotation given an array literal -> error",
			body: ["const d: u8 | null = []"],
		},
		{
			description: "object field i16 given an array literal -> error",
			body: [BOX_TYPE, "const box: Box = { value: [] }"],
		},
		{
			description: "member assignment i16 given an array literal -> error",
			body: [
				BOX_TYPE,
				"const box: Box = { value: 0 }",
				"const assign = () => {",
				"    box.value = []",
				"}",
			],
		},
		{
			description: "return annotation u8 given an array literal -> error",
			body: [
				"const read = (): u8 => {",
				"    return [1]",
				"}",
			],
		},
		{
			description:
				"array argument to a scalar union method parameter -> error",
			body: [
				PORT_TYPE,
				"const send = (port: Port, columns: u8[]) => {",
				"    port.sendLine(columns)",
				"}",
			],
		},
		{
			description: "array argument to a plain scalar union parameter -> error",
			body: [
				"const take = (data: string | u8) => {}",
				"const send = (columns: u8[]) => {",
				"    take(columns)",
				"}",
			],
		},
		{
			description: "array literal argument to a scalar parameter -> error",
			body: [
				"const take = (data: u8) => {}",
				"const send = () => {",
				"    take([1, 2])",
				"}",
			],
		},
		{
			description: "empty array literal argument to a scalar union method -> error",
			body: [
				PORT_TYPE,
				"const send = (port: Port) => {",
				"    port.sendLine([])",
				"}",
			],
		},
		{
			description: "empty array return against a scalar annotation -> error",
			body: [
				"const read = (): u8 => {",
				"    return []",
				"}",
			],
		},
		{
			description: "empty array return against a struct annotation -> error",
			body: [
				POINT_TYPE,
				"const read = (): Point => {",
				"    return []",
				"}",
			],
		},
		{
			description: "invalid literal in a ternary array return -> error",
			body: [
				"const make = (cond: boolean): u8[] => {",
				'    return cond ? [1] : ["a"]',
				"}",
			],
		},
		{
			description: "object literal element in a u8[] -> error",
			body: ["const values: u8[] = [{ x: 1, y: 2 }]"],
		},
		{
			description: "nested array literal element in a u8[] return -> error",
			body: [
				"const make = (): u8[] => {",
				"    return [[1]]",
				"}",
			],
		},
		{
			description: "object literal element in a u8[] argument -> error",
			body: [
				"const takeArray = (data: u8[]) => {}",
				"const send = () => {",
				"    takeArray([{ x: 1, y: 2 }])",
				"}",
			],
		},
		{
			description: "parenthesized array literal in a scalar declaration -> error",
			body: ["const a: u8 = ([])"],
		},
		{
			description: "cast array literal in a scalar declaration -> error",
			body: ["const b: u8 = [] as u8"],
		},
		{
			description: "parenthesized non-empty array in a scalar declaration -> error",
			body: ["const c: u8 = ([1])"],
		},
		{
			description: "cast array literal argument to a scalar parameter -> error",
			body: [
				"const take = (value: u8) => {}",
				"const send = () => {",
				"    take([] as u8)",
				"}",
			],
		},
		{
			description: "parenthesized array literal argument to a scalar parameter -> error",
			body: [
				"const take = (value: u8) => {}",
				"const send = () => {",
				"    take(([]))",
				"}",
			],
		},
		{
			description:
				"parenthesized cast array literal argument to a scalar parameter -> error",
			body: [
				"const take = (value: u8) => {}",
				"const send = () => {",
				"    take(([] as u8))",
				"}",
			],
		},
		{
			description: "parenthesized array return against a scalar annotation -> error",
			body: [
				"const read = (): u8 => {",
				"    return ([])",
				"}",
			],
		},
		{
			description: "ternary array return against a scalar annotation -> error",
			body: [
				"const read = (flag: boolean): u8 => {",
				"    return flag ? [] : []",
				"}",
			],
		},
		{
			description: "cast array return against a scalar annotation -> error",
			body: [
				"const read = (): u8 => {",
				"    return [] as u8",
				"}",
			],
		},
		{
			description: "empty array annotated as u8[] -> ok",
			body: ["const ok: u8[] = []"],
		},
		{
			description: "empty array annotated as nullable u8[] -> ok",
			body: ["const maybe: u8[] | null = []"],
		},
		{
			description: "non-empty array annotated as u8[] -> ok",
			body: ["const ok2: u8[] = [1, 2]"],
		},
		{
			description: "for loop array declaration annotated as u8[] -> ok",
			body: [
				"const run = () => {",
				"    for (let index: u8 = 0; index < 3; index = index + 1) {",
				"        const step: u8[] = [index]",
				"    }",
				"}",
			],
		},
		{
			description: "array of structs annotated as Point[] -> ok",
			body: [POINT_TYPE, "const points: Point[] = [{ x: 1, y: 2 }]"],
		},
		{
			description: "nested array annotated as u8[][] -> ok",
			body: ["const grid: u8[][] = [[1, 2], [3]]"],
		},
		{
			description: "object literal for a scalar field stays accepted -> ok",
			body: [BOX_TYPE, "const box: Box = { value: 5 }"],
		},
		{
			description: "return literal annotated as u8[] -> ok",
			body: [
				"const make = (): u8[] => {",
				"    return [1, 2]",
				"}",
			],
		},
		{
			description: "return literal annotated as i16[] -> ok",
			body: [
				"const make = (): i16[] => {",
				"    return [1]",
				"}",
			],
		},
		{
			description: "return literal annotated as f64[] -> ok",
			body: [
				"const make = (): f64[] => {",
				"    return [1.5]",
				"}",
			],
		},
		{
			description: "return struct literal annotated as Point[] -> ok",
			body: [
				POINT_TYPE,
				"const make = (): Point[] => {",
				"    return [{ x: 1, y: 2 }]",
				"}",
			],
		},
		{
			description: "return string literal annotated as string[] -> ok",
			body: [
				"const make = (): string[] => {",
				'    return ["a"]',
				"}",
			],
		},
		{
			description: "empty array return annotated as u8[] -> ok",
			body: [
				"const make = (): u8[] => {",
				"    return []",
				"}",
			],
		},
		{
			description: "ternary array return annotated as u8[] -> ok",
			body: [
				"const make = (cond: boolean): u8[] => {",
				"    return cond ? [1] : [2]",
				"}",
			],
		},
		{
			description: "parenthesized array return annotated as u8[] -> ok",
			body: [
				"const make = (): u8[] => {",
				"    return ([1, 2])",
				"}",
			],
		},
		{
			description: "multi-branch array returns annotated as u8[] -> ok",
			body: [
				"const make = (cond: boolean): u8[] => {",
				"    if (cond) {",
				"        return [1]",
				"    }",
				"    return [200]",
				"}",
			],
		},
		{
			description: "variable and literal array returns annotated as u8[] -> ok",
			body: [
				"const first: u8[] = [1]",
				"const make = (cond: boolean): u8[] => {",
				"    if (cond) {",
				"        return first",
				"    }",
				"    return [2]",
				"}",
			],
		},
		{
			description: "for header array declaration annotated as u8[] -> ok",
			body: [
				"const run = () => {",
				"    for (let row: u8[] = []; false; ) {",
				"        row.push(1)",
				"    }",
				"}",
			],
		},
	];

	const header = [
		"// An array literal only fits an array annotation. When the destination is",
		"// not an array (scalar, union, object field, member, argument or return) the",
		"// checker reports error.arrayLiteralRequiresArrayType /",
		"// error.argumentTypeMismatch instead of silently ignoring the annotation.",
		"",
	];

	return buildSnapshotReport(header, cases, renderCase);
};

export const listArrayAnnotationSnapshots = () => {
	return listSnapshots("array-annotation.txt", buildReport());
};

export const writeArrayAnnotationSnapshots = () => {
	writeSnapshots(listArrayAnnotationSnapshots());
};

if (isMainModule(import.meta.url)) {
	writeArrayAnnotationSnapshots();
	console.log("Generated array-annotation.txt");
}
