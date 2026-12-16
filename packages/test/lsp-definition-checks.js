// Go-to-definition checks for the LSP surface: locals, constants, parameters,
// imports, shadowing and anonymous shapes. Documents live beside the registry
// sources when the case needs library resolution; local symbol cases use a
// standalone URI.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

export const runLspDefinitionChecks = () => {
	return [
		...checkLocalVariableDefinitions(),
		checkParameterDefinition(),
		...checkShadowedDefinitions(),
		...checkAnonymousShapeDefinitions(),
		...checkImportDefinitions(),
		...checkAliasedImportDefinitions(),
		...checkLocalModuleDefinitions(),
		...checkPrivateImportDefinition(),
		checkImportDefinitionFallback(),
		checkUnresolvableDefinition(),
	];
};
