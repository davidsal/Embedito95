// Go-to-definition checks for the LSP surface: locals, constants, parameters,
// imports, shadowing and anonymous shapes. Documents live beside the registry
// sources when the case needs library resolution; local symbol cases use a
// standalone URI.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { UTF8 } from "embedito95-core";
import { onDefinition } from "../lsp/src/server/definition/index.js";
import { expectEqual } from "./reporting.js";

const LOCAL_DOCUMENT_URI = "file:///tmp/embedito95-lsp-definition/main.e95";
const LIBRARY_DOCUMENT_URI = new URL(
	"../registry/src/core/math/main.e95",
	import.meta.url,
).href;
const EEPROM_LIBRARY_URI = new URL(
	"../registry/src/libraries/eeprom/main.e95",
	import.meta.url,
).href;
const GPIO_LIBRARY_URI = new URL(
	"../registry/src/core/gpio/main.e95",
	import.meta.url,
).href;
const SSD1306_LIBRARY_URI = new URL(
	"../registry/src/libraries/ssd1306/main.e95",
	import.meta.url,
).href;
const GPIO_LIBRARY_SOURCE = readFileSync(
	new URL("../registry/src/core/gpio/main.e95", import.meta.url),
	UTF8,
);
const SSD1306_LIBRARY_SOURCE = readFileSync(
	new URL("../registry/src/libraries/ssd1306/main.e95", import.meta.url),
	UTF8,
);

const resolveDefinitionAt = (documentUri, source, line, character) => {
	const documents = new Map([
		[documentUri, { uri: documentUri, getText: () => source }],
	]);
	return onDefinition(
		{
			textDocument: { uri: documentUri },
			position: { line, character },
		},
		documents,
	);
};

const describeLocation = (location) => {
	if (!location) {
		return "null";
	}
	const { uri, range } = location;
	return `${uri}@${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`;
};

const expectDocumentLocation = (
	label,
	location,
	documentUri,
	startLine,
	startCharacter,
	endLine,
	endCharacter,
) => {
	return expectEqual(
		label,
		describeLocation(location),
		`${documentUri}@${startLine}:${startCharacter}-${endLine}:${endCharacter}`,
	);
};

const VARIABLE_SOURCE = [
	"const moduleValue = 10",
	"const main = () => {",
	"    const counter = 0",
	"    const value = counter",
	"    return value + moduleValue",
	"}",
].join("\n");

const checkLocalVariableDefinitions = () => {
	const counterDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		VARIABLE_SOURCE,
		3,
		"    const value = counter".indexOf("counter") + 1,
	);
	const valueDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		VARIABLE_SOURCE,
		4,
		"    return value + moduleValue".indexOf("value") + 1,
	);
	const moduleValueDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		VARIABLE_SOURCE,
		4,
		"    return value + moduleValue".indexOf("moduleValue") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition of a local variable jumps to its declaration",
			counterDefinition,
			LOCAL_DOCUMENT_URI,
			2,
			10,
			2,
			17,
		),
		expectDocumentLocation(
			"LSP definition of a local const jumps to its declaration",
			valueDefinition,
			LOCAL_DOCUMENT_URI,
			3,
			10,
			3,
			15,
		),
		expectDocumentLocation(
			"LSP definition of a module const jumps to its declaration",
			moduleValueDefinition,
			LOCAL_DOCUMENT_URI,
			0,
			6,
			0,
			17,
		),
	];
};

const PARAMETER_SOURCE = [
	"const scale = (factor: i8) => {",
	"    return factor",
	"}",
].join("\n");

const checkParameterDefinition = () => {
	const definition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		PARAMETER_SOURCE,
		1,
		"    return factor".indexOf("factor") + 1,
	);
	return expectDocumentLocation(
		"LSP definition of a parameter jumps to the parameter declaration",
		definition,
		LOCAL_DOCUMENT_URI,
		0,
		15,
		0,
		21,
	);
};

const SHADOWING_SOURCE = [
	"const persona = 1",
	"const useOuter = () => {",
	"    return persona",
	"}",
	"const shadow = () => {",
	"    const persona = 2",
	"    return persona",
	"}",
	"const after = persona",
].join("\n");

const checkShadowedDefinitions = () => {
	const outerUse = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		SHADOWING_SOURCE,
		2,
		"    return persona".indexOf("persona") + 1,
	);
	const innerUse = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		SHADOWING_SOURCE,
		6,
		"    return persona".indexOf("persona") + 1,
	);
	const afterUse = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		SHADOWING_SOURCE,
		8,
		"const after = persona".indexOf("persona") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition resolves an outer shadowed name to the outer declaration",
			outerUse,
			LOCAL_DOCUMENT_URI,
			0,
			6,
			0,
			13,
		),
		expectDocumentLocation(
			"LSP definition resolves an inner shadowed name to its own declaration",
			innerUse,
			LOCAL_DOCUMENT_URI,
			5,
			10,
			5,
			17,
		),
		expectDocumentLocation(
			"LSP definition after a shadowing function resolves the outer declaration",
			afterUse,
			LOCAL_DOCUMENT_URI,
			0,
			6,
			0,
			13,
		),
	];
};

const ANONYMOUS_SHAPE_SOURCE = [
	'const getPersona = () => { return { name: "David", age: 31 } }',
	"const persona = getPersona()",
	"const value = persona",
].join("\n");

const checkAnonymousShapeDefinitions = () => {
	const personaDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		ANONYMOUS_SHAPE_SOURCE,
		2,
		"const value = persona".indexOf("persona") + 1,
	);
	const factoryDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		ANONYMOUS_SHAPE_SOURCE,
		1,
		"const persona = getPersona()".indexOf("getPersona") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition of an anonymous-shape variable jumps to its declaration",
			personaDefinition,
			LOCAL_DOCUMENT_URI,
			1,
			6,
			1,
			13,
		),
		expectDocumentLocation(
			"LSP definition of the anonymous factory jumps to its declaration",
			factoryDefinition,
			LOCAL_DOCUMENT_URI,
			0,
			6,
			0,
			16,
		),
	];
};

const IMPORT_SOURCE = [
	'import { getCapacity } from "@embedito95/eeprom"',
	"const value = getCapacity()",
].join("\n");

const checkImportDefinitions = () => {
	const usageDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		IMPORT_SOURCE,
		1,
		"const value = getCapacity()".indexOf("getCapacity") + 1,
	);
	const specifierDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		IMPORT_SOURCE,
		0,
		"import { getCapacity }".indexOf("getCapacity") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition of an imported name jumps to its library main.e95 declaration",
			usageDefinition,
			EEPROM_LIBRARY_URI,
			12,
			13,
			12,
			24,
		),
		expectDocumentLocation(
			"LSP definition on the import specifier jumps to the library declaration",
			specifierDefinition,
			EEPROM_LIBRARY_URI,
			12,
			13,
			12,
			24,
		),
	];
};

const FALLBACK_IMPORT_SOURCE = [
	'import { missingExport } from "@embedito95/missing"',
	"const value = missingExport()",
].join("\n");

const checkImportDefinitionFallback = () => {
	const definition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		FALLBACK_IMPORT_SOURCE,
		1,
		"const value = missingExport()".indexOf("missingExport") + 1,
	);
	return expectDocumentLocation(
		"LSP definition without a library source falls back to the import specifier",
		definition,
		LOCAL_DOCUMENT_URI,
		0,
		9,
		0,
		22,
	);
};

const PRIVATE_IMPORT_SOURCE = [
	'import { UNWRITTEN_CELL } from "@embedito95/eeprom"',
	"const value = UNWRITTEN_CELL",
].join("\n");

const checkPrivateImportDefinition = () => {
	const usageDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		PRIVATE_IMPORT_SOURCE,
		1,
		"const value = UNWRITTEN_CELL".indexOf("UNWRITTEN_CELL") + 1,
	);
	const specifierDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		PRIVATE_IMPORT_SOURCE,
		0,
		"import { UNWRITTEN_CELL }".indexOf("UNWRITTEN_CELL") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition of a non-exported library name falls back to the import specifier",
			usageDefinition,
			LIBRARY_DOCUMENT_URI,
			0,
			9,
			0,
			23,
		),
		expectDocumentLocation(
			"LSP definition on a non-exported import specifier stays on the specifier",
			specifierDefinition,
			LIBRARY_DOCUMENT_URI,
			0,
			9,
			0,
			23,
		),
	];
};

const findLocationInSource = (source, text, fromIndex = 0) => {
	const index = source.indexOf(text, fromIndex);
	const before = source.slice(0, index);
	const lines = before.split("\n");
	const line = lines.length - 1;
	const character = lines[lines.length - 1].length;
	return { line, character, endCharacter: character + text.length };
};

const TYPE_AND_ENUM_SOURCE = [
	"type Persona = { name: string }",
	"enum Mode {",
	"    OFF,",
	"    ON",
	"}",
	"const read = (persona: Persona, mode: Mode): Persona => {",
	"    return persona",
	"}",
	'const outer: Persona = { name: "x" }',
	"const mode: Mode = Mode.ON",
].join("\n");

const TYPE_AND_ENUM_SHADOW_SOURCE = [
	"type Persona = { age: i8 }",
	"const read = (): Persona => {",
	"    type Persona = { name: string }",
	'    const inner: Persona = { name: "x" }',
	"    return inner",
	"}",
	"const outer: Persona = { age: 1 }",
].join("\n");

const checkTypeAndEnumDefinitions = () => {
	const personaDeclaration = findLocationInSource(
		TYPE_AND_ENUM_SOURCE,
		"Persona",
	);
	const modeDeclaration = findLocationInSource(TYPE_AND_ENUM_SOURCE, "Mode");
	const parameterTypeDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_AND_ENUM_SOURCE,
		5,
		"const read = (persona: Persona".indexOf("Persona") + 1,
	);
	const returnTypeDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_AND_ENUM_SOURCE,
		5,
		"const read = (persona: Persona, mode: Mode): Persona".lastIndexOf(
			"Persona",
		) + 1,
	);
	const enumAnnotationDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_AND_ENUM_SOURCE,
		5,
		"const read = (persona: Persona, mode: Mode)".indexOf("Mode") + 1,
	);
	const enumUsageDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_AND_ENUM_SOURCE,
		9,
		"const mode: Mode = Mode.ON".lastIndexOf("Mode") + 1,
	);
	const outerAnnotationDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_AND_ENUM_SOURCE,
		8,
		'const outer: Persona = { name: "x" }'.indexOf("Persona") + 1,
	);
	const innerShadowDeclaration = findLocationInSource(
		TYPE_AND_ENUM_SHADOW_SOURCE,
		"Persona",
		TYPE_AND_ENUM_SHADOW_SOURCE.indexOf("    type Persona") +
			"    type ".length,
	);
	const outerShadowDeclaration = findLocationInSource(
		TYPE_AND_ENUM_SHADOW_SOURCE,
		"Persona",
	);
	const innerTypeDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_AND_ENUM_SHADOW_SOURCE,
		3,
		"    const inner: Persona".indexOf("Persona") + 1,
	);
	const outerTypeDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_AND_ENUM_SHADOW_SOURCE,
		6,
		"const outer: Persona".indexOf("Persona") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition of a type used in a parameter annotation jumps to the type declaration",
			parameterTypeDefinition,
			LOCAL_DOCUMENT_URI,
			personaDeclaration.line,
			personaDeclaration.character,
			personaDeclaration.line,
			personaDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of a type used in a return annotation jumps to the type declaration",
			returnTypeDefinition,
			LOCAL_DOCUMENT_URI,
			personaDeclaration.line,
			personaDeclaration.character,
			personaDeclaration.line,
			personaDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of an enum used in an annotation jumps to the enum declaration",
			enumAnnotationDefinition,
			LOCAL_DOCUMENT_URI,
			modeDeclaration.line,
			modeDeclaration.character,
			modeDeclaration.line,
			modeDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of an enum member owner jumps to the enum declaration",
			enumUsageDefinition,
			LOCAL_DOCUMENT_URI,
			modeDeclaration.line,
			modeDeclaration.character,
			modeDeclaration.line,
			modeDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of a module type annotation jumps to the module type declaration",
			outerAnnotationDefinition,
			LOCAL_DOCUMENT_URI,
			personaDeclaration.line,
			personaDeclaration.character,
			personaDeclaration.line,
			personaDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition resolves a locally shadowed type declaration",
			innerTypeDefinition,
			LOCAL_DOCUMENT_URI,
			innerShadowDeclaration.line,
			innerShadowDeclaration.character,
			innerShadowDeclaration.line,
			innerShadowDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition after a locally shadowed type resolves the module declaration",
			outerTypeDefinition,
			LOCAL_DOCUMENT_URI,
			outerShadowDeclaration.line,
			outerShadowDeclaration.character,
			outerShadowDeclaration.line,
			outerShadowDeclaration.endCharacter,
		),
	];
};

const IMPORTED_TYPE_ENUM_SOURCE = [
	'import { Pin, PinMode } from "@embedito95/gpio"',
	"const pin: Pin = Pin.LED_BUILTIN",
	"const mode: PinMode = PinMode.OUTPUT",
].join("\n");

const IMPORTED_TYPE_ENUM_TARGET_SOURCE = [
	'import { Ssd1306Display } from "@embedito95/ssd1306"',
	"const display: Ssd1306Display | null = null",
].join("\n");

const PRIVATE_TYPE_IMPORT_SOURCE = [
	'import { Type } from "@embedito95/dht22"',
	"const value: Type = 1",
].join("\n");

const checkImportedTypeAndEnumDefinitions = () => {
	const pinDeclaration = findLocationInSource(
		GPIO_LIBRARY_SOURCE,
		"Pin",
		GPIO_LIBRARY_SOURCE.indexOf("export enum Pin ") + "export enum ".length,
	);
	const pinModeDeclaration = findLocationInSource(
		GPIO_LIBRARY_SOURCE,
		"PinMode",
	);
	const ssd1306Declaration = findLocationInSource(
		SSD1306_LIBRARY_SOURCE,
		"Ssd1306Display",
	);
	const pinAnnotationDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		IMPORTED_TYPE_ENUM_SOURCE,
		1,
		"const pin: Pin = Pin.LED_BUILTIN".indexOf("Pin") + 1,
	);
	const pinUsageDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		IMPORTED_TYPE_ENUM_SOURCE,
		1,
		"const pin: Pin = Pin.LED_BUILTIN".lastIndexOf("Pin") + 1,
	);
	const pinModeDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		IMPORTED_TYPE_ENUM_SOURCE,
		2,
		"const mode: PinMode".indexOf("PinMode") + 1,
	);
	const ssd1306Definition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		IMPORTED_TYPE_ENUM_TARGET_SOURCE,
		1,
		"const display: Ssd1306Display".indexOf("Ssd1306Display") + 1,
	);
	const privateTypeUsageDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		PRIVATE_TYPE_IMPORT_SOURCE,
		1,
		"const value: Type = 1".indexOf("Type") + 1,
	);
	const privateTypeSpecifierDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		PRIVATE_TYPE_IMPORT_SOURCE,
		0,
		"import { Type }".indexOf("Type") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition of an imported enum used in an annotation jumps to the library enum",
			pinAnnotationDefinition,
			GPIO_LIBRARY_URI,
			pinDeclaration.line,
			pinDeclaration.character,
			pinDeclaration.line,
			pinDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of an imported enum member owner jumps to the library enum",
			pinUsageDefinition,
			GPIO_LIBRARY_URI,
			pinDeclaration.line,
			pinDeclaration.character,
			pinDeclaration.line,
			pinDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of an imported PinMode jumps to the library enum",
			pinModeDefinition,
			GPIO_LIBRARY_URI,
			pinModeDeclaration.line,
			pinModeDeclaration.character,
			pinModeDeclaration.line,
			pinModeDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of an imported type in a nullable annotation jumps to the library type",
			ssd1306Definition,
			SSD1306_LIBRARY_URI,
			ssd1306Declaration.line,
			ssd1306Declaration.character,
			ssd1306Declaration.line,
			ssd1306Declaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of a non-exported imported type falls back to the import specifier",
			privateTypeUsageDefinition,
			LIBRARY_DOCUMENT_URI,
			0,
			9,
			0,
			13,
		),
		expectDocumentLocation(
			"LSP definition on a non-exported type import specifier stays on the specifier",
			privateTypeSpecifierDefinition,
			LIBRARY_DOCUMENT_URI,
			0,
			9,
			0,
			13,
		),
	];
};

const LOCAL_TYPE_ENUM_MODULE_SOURCE = [
	"export type Widget = { value: u8 }",
	"export enum LocalMode {",
	"    OFF,",
	"    ON",
	"}",
	"type HiddenWidget = { value: u8 }",
].join("\n");
const LOCAL_TYPE_ENUM_ENTRY_SOURCE = [
	'import { Widget, LocalMode, HiddenWidget } from "./mod"',
	"const widget: Widget = { value: 1 }",
	"const mode: LocalMode = LocalMode.ON",
	"const hidden: HiddenWidget = { value: 1 }",
].join("\n");

const checkLocalModuleTypeAndEnumDefinitions = () => {
	const projectDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_DIRECTORY_PREFIX),
	);
	try {
		const modulePath = join(projectDirectory, "mod.e95");
		const entryPath = join(projectDirectory, "main.e95");
		writeFileSync(modulePath, LOCAL_TYPE_ENUM_MODULE_SOURCE, UTF8);
		writeFileSync(entryPath, LOCAL_TYPE_ENUM_ENTRY_SOURCE, UTF8);
		const entryUri = pathToFileURL(entryPath).href;
		const moduleUri = pathToFileURL(modulePath).href;
		const widgetDeclaration = findLocationInSource(
			LOCAL_TYPE_ENUM_MODULE_SOURCE,
			"Widget",
		);
		const modeDeclaration = findLocationInSource(
			LOCAL_TYPE_ENUM_MODULE_SOURCE,
			"LocalMode",
		);
		const widgetDefinition = resolveDefinitionAt(
			entryUri,
			LOCAL_TYPE_ENUM_ENTRY_SOURCE,
			1,
			"const widget: Widget".indexOf("Widget") + 1,
		);
		const modeDefinition = resolveDefinitionAt(
			entryUri,
			LOCAL_TYPE_ENUM_ENTRY_SOURCE,
			2,
			"const mode: LocalMode".indexOf("LocalMode") + 1,
		);
		const hiddenDefinition = resolveDefinitionAt(
			entryUri,
			LOCAL_TYPE_ENUM_ENTRY_SOURCE,
			3,
			"const hidden: HiddenWidget".indexOf("HiddenWidget") + 1,
		);
		return [
			expectDocumentLocation(
				"LSP definition of a local-module exported type jumps to the module declaration",
				widgetDefinition,
				moduleUri,
				widgetDeclaration.line,
				widgetDeclaration.character,
				widgetDeclaration.line,
				widgetDeclaration.endCharacter,
			),
			expectDocumentLocation(
				"LSP definition of a local-module exported enum jumps to the module declaration",
				modeDefinition,
				moduleUri,
				modeDeclaration.line,
				modeDeclaration.character,
				modeDeclaration.line,
				modeDeclaration.endCharacter,
			),
			expectDocumentLocation(
				"LSP definition of a non-exported local-module type falls back to the import specifier",
				hiddenDefinition,
				entryUri,
				0,
				"import { Widget, LocalMode, ".length,
				0,
				"import { Widget, LocalMode, ".length + "HiddenWidget".length,
			),
		];
	} finally {
		rmSync(projectDirectory, { recursive: true, force: true });
	}
};

const OWN_TYPE_REFERENCES_SOURCE = [
	"type Persona = { name: string }",
	"type Wrapper = { owner?: Persona, tags: Persona[] }",
	"type Box<T = null> = { value: T }",
	"const list: Persona[] = []",
	"const task: AsyncTask<Persona> = null",
	"const nested: AsyncTask<Persona[]> = null",
	"const maybe: Persona | null = null",
	"const read = (p: Persona): Persona[] => { return [] }",
	"const callback: (item: Persona) => Persona = null",
].join("\n");

const checkOwnTypeReferenceDefinitions = () => {
	const personaDeclaration = findLocationInSource(
		OWN_TYPE_REFERENCES_SOURCE,
		"Persona",
	);
	const lines = OWN_TYPE_REFERENCES_SOURCE.split("\n");
	const cases = [
		{
			label: "LSP definition of an own type in an optional object field",
			line: 1,
			text: "owner?: Persona",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in an array object field",
			line: 1,
			text: "tags: Persona[]",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in an array annotation",
			line: 3,
			text: "const list: Persona[]",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in a generic argument",
			line: 4,
			text: "const task: AsyncTask<Persona>",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in a nested generic array",
			line: 5,
			text: "const nested: AsyncTask<Persona[]>",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in a nullable union",
			line: 6,
			text: "const maybe: Persona | null",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in a function parameter",
			line: 7,
			text: "const read = (p: Persona)",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in a function return array",
			line: 7,
			text: "): Persona[] =>",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in a function type parameter",
			line: 8,
			text: "callback: (item: Persona)",
			cursorText: "Persona",
		},
		{
			label: "LSP definition of an own type in a function type return",
			line: 8,
			text: ") => Persona = null",
			cursorText: "Persona",
		},
	];
	return cases.map((testCase) => {
		const sourceLine = lines[testCase.line];
		const segmentStart = sourceLine.indexOf(testCase.text);
		const character =
			segmentStart + testCase.text.indexOf(testCase.cursorText) + 1;
		const definition = resolveDefinitionAt(
			LOCAL_DOCUMENT_URI,
			OWN_TYPE_REFERENCES_SOURCE,
			testCase.line,
			character,
		);
		return expectDocumentLocation(
			testCase.label,
			definition,
			LOCAL_DOCUMENT_URI,
			personaDeclaration.line,
			personaDeclaration.character,
			personaDeclaration.line,
			personaDeclaration.endCharacter,
		);
	});
};

const TYPE_VALUE_NAMESPACE_SOURCE = [
	"type Persona = { name: string }",
	"enum Mode {",
	"    OFF,",
	"    ON",
	"}",
	"const main = () => {",
	"    const Persona = 1",
	"    const Mode = 2",
	'    const item: Persona = { name: "a" }',
	"    const mode: Mode = Mode.ON",
	"    return Persona + Mode",
	"}",
].join("\n");

const checkTypeAndValueNamespaceDefinitions = () => {
	const lines = TYPE_VALUE_NAMESPACE_SOURCE.split("\n");
	const personaDeclaration = findLocationInSource(
		TYPE_VALUE_NAMESPACE_SOURCE,
		"Persona",
	);
	const modeDeclaration = findLocationInSource(
		TYPE_VALUE_NAMESPACE_SOURCE,
		"Mode",
	);
	const typeAnnotationLine = lines[8];
	const typeAnnotationDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_VALUE_NAMESPACE_SOURCE,
		8,
		typeAnnotationLine.indexOf("Persona") + 1,
	);
	const enumAnnotationLine = lines[9];
	const enumAnnotationDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_VALUE_NAMESPACE_SOURCE,
		9,
		enumAnnotationLine.indexOf("Mode") + 1,
	);
	const enumValueDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_VALUE_NAMESPACE_SOURCE,
		9,
		enumAnnotationLine.lastIndexOf("Mode") + 1,
	);
	const valueUseLine = lines[10];
	const valueUseDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_VALUE_NAMESPACE_SOURCE,
		10,
		valueUseLine.indexOf("Persona") + 1,
	);
	const modeValueUseDefinition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		TYPE_VALUE_NAMESPACE_SOURCE,
		10,
		valueUseLine.indexOf("Mode") + 1,
	);
	const localPersonaLine = lines[6];
	const localPersonaStart = localPersonaLine.indexOf("Persona");
	const localModeLine = lines[7];
	const localModeStart = localModeLine.indexOf("Mode");
	return [
		expectDocumentLocation(
			"LSP definition of a type annotation resolves the type despite a same-name local value",
			typeAnnotationDefinition,
			LOCAL_DOCUMENT_URI,
			personaDeclaration.line,
			personaDeclaration.character,
			personaDeclaration.line,
			personaDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of an enum annotation resolves the enum despite a same-name local value",
			enumAnnotationDefinition,
			LOCAL_DOCUMENT_URI,
			modeDeclaration.line,
			modeDeclaration.character,
			modeDeclaration.line,
			modeDeclaration.endCharacter,
		),
		expectDocumentLocation(
			"LSP definition of a shadowed enum member owner resolves the local value",
			enumValueDefinition,
			LOCAL_DOCUMENT_URI,
			7,
			localModeStart,
			7,
			localModeStart + "Mode".length,
		),
		expectDocumentLocation(
			"LSP definition of a value use resolves the local value instead of the module type",
			valueUseDefinition,
			LOCAL_DOCUMENT_URI,
			6,
			localPersonaStart,
			6,
			localPersonaStart + "Persona".length,
		),
		expectDocumentLocation(
			"LSP definition of a value use resolves the local enum-shadowing value",
			modeValueUseDefinition,
			LOCAL_DOCUMENT_URI,
			7,
			localModeStart,
			7,
			localModeStart + "Mode".length,
		),
	];
};

const UNRESOLVABLE_SOURCE = "const value = unknownSymbol";

const checkUnresolvableDefinition = () => {
	const definition = resolveDefinitionAt(
		LOCAL_DOCUMENT_URI,
		UNRESOLVABLE_SOURCE,
		0,
		"const value = unknownSymbol".indexOf("unknownSymbol") + 1,
	);
	return expectEqual(
		"LSP definition of an unresolvable symbol returns no location",
		describeLocation(definition),
		"null",
	);
};

const ALIAS_IMPORT_SOURCE = [
	'import { getCapacity as capacityOf } from "@embedito95/eeprom"',
	"const value = capacityOf()",
].join("\n");

const checkAliasedImportDefinitions = () => {
	const usageDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		ALIAS_IMPORT_SOURCE,
		1,
		"const value = capacityOf()".indexOf("capacityOf") + 1,
	);
	const aliasSpecifierDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		ALIAS_IMPORT_SOURCE,
		0,
		"import { getCapacity as capacityOf }".indexOf("capacityOf") + 1,
	);
	const originalSpecifierDefinition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		ALIAS_IMPORT_SOURCE,
		0,
		"import { getCapacity ".indexOf("getCapacity") + 1,
	);
	return [
		expectDocumentLocation(
			"LSP definition of an aliased imported name jumps to the original library export",
			usageDefinition,
			EEPROM_LIBRARY_URI,
			12,
			13,
			12,
			24,
		),
		expectDocumentLocation(
			"LSP definition on the import alias specifier jumps to the original library export",
			aliasSpecifierDefinition,
			EEPROM_LIBRARY_URI,
			12,
			13,
			12,
			24,
		),
		expectDocumentLocation(
			"LSP definition on the original import specifier name jumps to the original library export",
			originalSpecifierDefinition,
			EEPROM_LIBRARY_URI,
			12,
			13,
			12,
			24,
		),
	];
};

const LOCAL_MODULE_SOURCE = "export const helper = (): i8 => { return 1 }";
const LOCAL_MODULE_ENTRY_SOURCE = [
	'import { helper as localHelper } from "./mod"',
	"const value = localHelper()",
].join("\n");
const LOCAL_MODULE_HELPER_START = LOCAL_MODULE_SOURCE.indexOf("helper");
const LOCAL_MODULE_HELPER_END = LOCAL_MODULE_HELPER_START + "helper".length;
const LOCAL_MODULE_DIRECTORY_PREFIX = "embedito95-lsp-definition-module-";

const checkLocalModuleDefinitions = () => {
	const projectDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_DIRECTORY_PREFIX),
	);
	try {
		const modulePath = join(projectDirectory, "mod.e95");
		const entryPath = join(projectDirectory, "main.e95");
		writeFileSync(modulePath, LOCAL_MODULE_SOURCE, UTF8);
		writeFileSync(entryPath, LOCAL_MODULE_ENTRY_SOURCE, UTF8);
		const entryUri = pathToFileURL(entryPath).href;
		const moduleUri = pathToFileURL(modulePath).href;
		const usageDefinition = resolveDefinitionAt(
			entryUri,
			LOCAL_MODULE_ENTRY_SOURCE,
			1,
			"const value = localHelper()".indexOf("localHelper") + 1,
		);
		const aliasSpecifierDefinition = resolveDefinitionAt(
			entryUri,
			LOCAL_MODULE_ENTRY_SOURCE,
			0,
			"import { helper as localHelper }".indexOf("localHelper") + 1,
		);
		return [
			expectDocumentLocation(
				"LSP definition of a local-module alias jumps to the module implementation export",
				usageDefinition,
				moduleUri,
				0,
				LOCAL_MODULE_HELPER_START,
				0,
				LOCAL_MODULE_HELPER_END,
			),
			expectDocumentLocation(
				"LSP definition on a local-module alias specifier jumps to the module implementation export",
				aliasSpecifierDefinition,
				moduleUri,
				0,
				LOCAL_MODULE_HELPER_START,
				0,
				LOCAL_MODULE_HELPER_END,
			),
		];
	} finally {
		rmSync(projectDirectory, { recursive: true, force: true });
	}
};

const RECOMMENDATION_LIBRARY_PARAMETER_SHADOW_SOURCE = [
	'import { getCapacity } from "@embedito95/eeprom"',
	"const read = (getCapacity: string): string => {",
	"    return getCapacity",
	"}",
].join("\n");

const checkLibraryFunctionShadowedByParameterDefinition = () => {
	const definition = resolveDefinitionAt(
		LIBRARY_DOCUMENT_URI,
		RECOMMENDATION_LIBRARY_PARAMETER_SHADOW_SOURCE,
		2,
		"    return getCapacity".indexOf("getCapacity") + 1,
	);
	const parameterLine =
		RECOMMENDATION_LIBRARY_PARAMETER_SHADOW_SOURCE.split("\n")[1];
	const start = parameterLine.indexOf("getCapacity");
	return expectDocumentLocation(
		"LSP definition of a parameter shadowing a library function jumps to the parameter",
		definition,
		LIBRARY_DOCUMENT_URI,
		1,
		start,
		1,
		start + "getCapacity".length,
	);
};

const RECOMMENDATION_MODULE_SOURCE = [
	"export const helper = (value: i8): i8 => {",
	"    return value",
	"}",
	"export const bitMask = (value: string): string => {",
	"    return value",
	"}",
].join("\n");
const RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE = [
	'import { helper } from "./mod"',
	"const read = (helper: string): string => {",
	"    return helper",
	"}",
].join("\n");
const RECOMMENDATION_ENTRY_SHADOW_IMPORT_SOURCE = [
	'import { bitMask } from "./mod"',
	'const result = bitMask("x")',
].join("\n");
const RECOMMENDATION_REEXPORT_SOURCE = [
	'import { helper } from "./mod"',
	"export const alias = helper",
].join("\n");
const RECOMMENDATION_ENTRY_REEXPORT_SOURCE = [
	'import { alias } from "./reexport"',
	"const value = alias(1)",
].join("\n");

const checkRecommendationDefinitionRegressions = () => {
	const projectDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_DIRECTORY_PREFIX),
	);
	try {
		const modulePath = join(projectDirectory, "mod.e95");
		const shadowParameterPath = join(projectDirectory, "shadow_param.e95");
		const shadowImportPath = join(projectDirectory, "shadow_import.e95");
		const reexportPath = join(projectDirectory, "reexport.e95");
		const reexportEntryPath = join(projectDirectory, "reexport_main.e95");
		writeFileSync(modulePath, RECOMMENDATION_MODULE_SOURCE, UTF8);
		writeFileSync(
			shadowParameterPath,
			RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE,
			UTF8,
		);
		writeFileSync(
			shadowImportPath,
			RECOMMENDATION_ENTRY_SHADOW_IMPORT_SOURCE,
			UTF8,
		);
		writeFileSync(reexportPath, RECOMMENDATION_REEXPORT_SOURCE, UTF8);
		writeFileSync(
			reexportEntryPath,
			RECOMMENDATION_ENTRY_REEXPORT_SOURCE,
			UTF8,
		);
		const shadowParameterUri = pathToFileURL(shadowParameterPath).href;
		const shadowImportUri = pathToFileURL(shadowImportPath).href;
		const reexportUri = pathToFileURL(reexportPath).href;
		const reexportEntryUri = pathToFileURL(reexportEntryPath).href;
		const moduleUri = pathToFileURL(modulePath).href;
		const parameterLine =
			RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE.split("\n")[1];
		const parameterStart = parameterLine.indexOf("helper");
		const bitMaskDeclaration = findLocationInSource(
			RECOMMENDATION_MODULE_SOURCE,
			"bitMask",
		);
		const aliasDeclaration = findLocationInSource(
			RECOMMENDATION_REEXPORT_SOURCE,
			"alias",
		);
		const shadowParameterDefinition = resolveDefinitionAt(
			shadowParameterUri,
			RECOMMENDATION_ENTRY_SHADOW_PARAMETER_SOURCE,
			2,
			"    return helper".indexOf("helper") + 1,
		);
		const shadowImportDefinition = resolveDefinitionAt(
			shadowImportUri,
			RECOMMENDATION_ENTRY_SHADOW_IMPORT_SOURCE,
			1,
			'const result = bitMask("x")'.indexOf("bitMask") + 1,
		);
		const reexportDefinition = resolveDefinitionAt(
			reexportEntryUri,
			RECOMMENDATION_ENTRY_REEXPORT_SOURCE,
			1,
			"const value = alias(1)".indexOf("alias") + 1,
		);
		return [
			expectDocumentLocation(
				"LSP definition of a parameter shadowing a local module function jumps to the parameter",
				shadowParameterDefinition,
				shadowParameterUri,
				1,
				parameterStart,
				1,
				parameterStart + "helper".length,
			),
			expectDocumentLocation(
				"LSP definition of a local-module import shadowing a library function jumps to the module export",
				shadowImportDefinition,
				moduleUri,
				bitMaskDeclaration.line,
				bitMaskDeclaration.character,
				bitMaskDeclaration.line,
				bitMaskDeclaration.endCharacter,
			),
			expectDocumentLocation(
				"LSP definition of a local re-export jumps to the re-export declaration",
				reexportDefinition,
				reexportUri,
				aliasDeclaration.line,
				aliasDeclaration.character,
				aliasDeclaration.line,
				aliasDeclaration.endCharacter,
			),
		];
	} finally {
		rmSync(projectDirectory, { recursive: true, force: true });
	}
};

export const runLspDefinitionChecks = () => {
	return [
		...checkLocalVariableDefinitions(),
		checkParameterDefinition(),
		...checkShadowedDefinitions(),
		...checkAnonymousShapeDefinitions(),
		...checkImportDefinitions(),
		...checkAliasedImportDefinitions(),
		...checkLocalModuleDefinitions(),
		...checkTypeAndEnumDefinitions(),
		...checkImportedTypeAndEnumDefinitions(),
		...checkLocalModuleTypeAndEnumDefinitions(),
		...checkOwnTypeReferenceDefinitions(),
		...checkTypeAndValueNamespaceDefinitions(),
		checkLibraryFunctionShadowedByParameterDefinition(),
		...checkRecommendationDefinitionRegressions(),
		...checkPrivateImportDefinition(),
		checkImportDefinitionFallback(),
		checkUnresolvableDefinition(),
	];
};
