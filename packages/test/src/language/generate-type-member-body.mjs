import { AST_NODE, ERROR_CODE } from "embedito95-core";
import {
	checkSourceWithParserErrors,
	createLibraries,
	isMainModule,
	listSnapshots,
	renderDiagnostic,
	writeSnapshots,
} from "./language-snapshot-harness.mjs";

const LIBRARIES = createLibraries();

const collectTypeMemberNames = (ast, typeName) => {
	const declaration = ast.body.find((node) => {
		return node.type === AST_NODE.typeDeclaration && node.name === typeName;
	});
	if (!declaration) {
		return [];
	}
	return declaration.members.map((member) => {
		return member.name;
	});
};

const describeTopLevelNode = (node) => {
	if (node.type === AST_NODE.variableDeclaration) {
		const names = node.declarations
			.map((declaration) => {
				return declaration.id?.name;
			})
			.filter(Boolean);
		return `${node.type}(${names.join(",")})`;
	}
	if (node.name) {
		return `${node.type}(${node.name})`;
	}
	return node.type;
};

// A case whose source is intentionally malformed beyond the `type` (e.g. a
// stray `)` after the module) asserts only the recovery diagnostics: the single
// type-member body error and the absence of an unexpected EOF. Unrelated
// downstream syntax errors are outside the scope of this snapshot.
const filterDiagnosticsByCode = (errors, diagnosticCodes) => {
	if (!diagnosticCodes) {
		return errors;
	}
	const allowedCodes = new Set(diagnosticCodes);
	return errors.filter((error) => {
		return allowedCodes.has(error.code);
	});
};

const renderCase = ({
	description,
	body,
	typeName,
	includeBody,
	diagnosticCodes,
}) => {
	const { ast, errors } = checkSourceWithParserErrors(
		`${body.join("\n")}\n`,
		LIBRARIES,
	);
	const diagnostics = filterDiagnosticsByCode(errors, diagnosticCodes);
	const diagnosticLines =
		diagnostics.length > 0
			? diagnostics.map((error) => {
					return `- ${renderDiagnostic(error)}`;
				})
			: ["- none"];
	const memberLines = typeName
		? [`members: ${collectTypeMemberNames(ast, typeName).join(",")}`]
		: [];
	const bodyLines = includeBody
		? [`body: ${ast.body.map(describeTopLevelNode).join(" -> ")}`]
		: [];
	return [
		`// ${description}`,
		`diagnostics (${diagnostics.length}):`,
		...diagnosticLines,
		...memberLines,
		...bodyLines,
		"",
	].join("\n");
};

const buildReport = () => {
	const cases = [
		{
			description:
				"a function body without a return type reports ONE actionable diagnostic",
			body: [
				"type Adder = {",
				"    add: (value: i16) => {",
				"        return value + 1",
				"    }",
				"}",
				"const addOne = (value: i16): i16 => { return value + 1 }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const adder: Adder = { add: addOne }",
				"    adder.add(1)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a function body after a return type reports ONE diagnostic and recovers",
			body: [
				"type Mixer = {",
				"    value: i16",
				"    compute: (value: i16) => i16 {",
				"        return value + 1",
				"    }",
				"    other: i16",
				"}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const mixer: Mixer = { value: 1, other: 2, compute: (value: i16): i16 => { return value } }",
				"    mixer.compute(1)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an expression after a field signature reports ONE diagnostic",
			body: [
				"type Box = {",
				"    value: i16 1",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const box: Box = { value: 1 }",
				"    consume(box.value)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an expression before a following member keeps that member and reports ONE diagnostic",
			typeName: "Pair",
			body: [
				"type Pair = {",
				"    value: i16 1",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const pair: Pair = { value: 1, next: 2 }",
				"    consume(pair.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a multi-line parenthesized expression keeps the following member and statement with ONE diagnostic",
			typeName: "Bad",
			body: [
				"type Bad = {",
				"    value: i16 (left +",
				"        right)",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an expression followed by a comma keeps both members and reports ONE diagnostic",
			typeName: "Pair",
			body: [
				"type Pair = {",
				"    value: i16 (left + right),",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const pair: Pair = { value: 1, next: 2 }",
				"    consume(pair.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an expression without a separator swallows the next member on the same line and reports ONE diagnostic",
			typeName: "Pair",
			body: [
				"type Pair = {",
				"    value: i16 (left + right) next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const pair: Pair = { value: 1 }",
				"    consume(pair.value)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an unclosed '(' before the type's closing brace keeps the next member and the rest of the module with ONE diagnostic",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 (left + 1",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an extra ')' after a field expression reports ONE diagnostic without a cascade",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 1)",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an unclosed '[' before the type's closing brace keeps the next member and the rest of the module with ONE diagnostic",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 1 [left + 1",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"nested delimiters '([{}])' are skipped as one expression with ONE diagnostic",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 ([{}])",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a nested '{' inside an open '(' leaves the type's structural '}' and keeps the following statement with ONE diagnostic",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 (left + { nested: 1}",
				"const after = 1",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1 }",
				"    consume(bad.value)",
				"    consume(after)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a mismatched '(]' keeps the next member and the following statement with ONE diagnostic",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 (left + 1]",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a mismatched '[)' keeps the next member and the following statement with ONE diagnostic",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 1 [left + 1)",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
		{
			description:
				"a later orphan ')' does not make the lookahead swallow the structural '}' (ONE diagnostic, module kept)",
			typeName: "Bad",
			includeBody: true,
			diagnosticCodes: [
				ERROR_CODE.typeMemberBodyNotSupported,
				ERROR_CODE.unexpectedEof,
			],
			body: [
				"type Bad = {",
				"    value: i16 (left + { nested: 1",
				"}",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"}",
				"main())",
			],
		},
		{
			description:
				"a later 'const value = 1)' orphan does not make the lookahead swallow the structural '}' (ONE diagnostic, module kept)",
			typeName: "Bad",
			includeBody: true,
			diagnosticCodes: [
				ERROR_CODE.typeMemberBodyNotSupported,
				ERROR_CODE.unexpectedEof,
			],
			body: [
				"type Bad = {",
				"    value: i16 (left + { nested: 1",
				"}",
				"const value = 1)",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    consume(value)",
				"}",
				"main()",
			],
		},
		{
			description:
				"an identifier starting the next line ('main()') ends the lookahead instead of swallowing the structural '}' (ONE diagnostic, no unexpectedEof, Type and main() kept)",
			typeName: "Bad",
			includeBody: true,
			diagnosticCodes: [
				ERROR_CODE.typeMemberBodyNotSupported,
				ERROR_CODE.unexpectedEof,
			],
			body: [
				"type Bad = {",
				"    value: i16 (left + { nested: 1",
				"}",
				"main())",
			],
		},
		{
			description:
				"a trailing lambda with an inner 'return' does not cut the lookahead (ONE diagnostic, next member kept)",
			typeName: "Bad",
			includeBody: true,
			body: [
				"type Bad = {",
				"    value: i16 (left + { a: 1 } + f((x) => { return x }))",
				"    next: i16",
				"}",
				"const consume = (value: i16): i16 => { return value }",
				"const setup = () => {}",
				"const main = () => {",
				"    setup()",
				"    const bad: Bad = { value: 1, next: 2 }",
				"    consume(bad.next)",
				"}",
				"main()",
			],
		},
	];

	const header = [
		"// A `type` only declares fields and function signatures; it never carries",
		"// bodies or logic. A body after a field/function signature is reported once",
		"// as error.typeMemberBodyNotSupported and recovered (no unexpected-token",
		"// cascade), so the rest of the declaration can still be checked.",
		"",
	];

	return `${header.join("\n")}${cases.map(renderCase).join("\n")}`;
};

export const listTypeMemberBodySnapshots = () => {
	return listSnapshots("type-member-body.txt", buildReport());
};

export const writeTypeMemberBodySnapshots = () => {
	writeSnapshots(listTypeMemberBodySnapshots());
};

if (isMainModule(import.meta.url)) {
	writeTypeMemberBodySnapshots();
	console.log("Generated type-member-body.txt");
}
