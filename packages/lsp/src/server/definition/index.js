import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	AST_NODE,
	BINDING_NAMESPACE,
	loadLocalModules,
	parse,
	resolveVisibleBinding,
	tokenize,
	UTF8,
} from "embedito95-core";
import { findIdentifierAt } from "../hover/ast-finders.js";
import {
	findProjectRoot,
	loadLibrariesFromContext,
	withLocalModules,
} from "../shared/libraries.js";
import { isInLocation } from "../shared/location.js";
import { findTypeReferenceAt } from "../shared/type-references.js";

const getDocumentPath = (document) => {
	try {
		return fileURLToPath(document.uri);
	} catch {
		return null;
	}
};

const toLspRange = (location) => {
	return {
		start: {
			line: location.start.line - 1,
			character: location.start.column - 1,
		},
		end: {
			line: location.end.line - 1,
			character: location.end.column - 1,
		},
	};
};

const buildDocumentLocation = (document, location) => {
	return {
		uri: document.uri,
		range: toLspRange(location),
	};
};

const findSpecifierContaining = (syntaxTree, line, column) => {
	for (const statement of syntaxTree.body) {
		if (statement.type !== AST_NODE.importDeclaration) {
			continue;
		}
		for (const specifier of statement.specifiers ?? []) {
			if (isInLocation(line, column, specifier.loc)) {
				return { statement, specifier };
			}
		}
	}
	return null;
};

const matchesExportedDeclaration = (statement, exportName) => {
	if (!statement.export) {
		return false;
	}
	if (statement.type === AST_NODE.variableDeclaration) {
		return statement.declarations?.[0]?.id?.name === exportName;
	}
	if (
		statement.type === AST_NODE.typeDeclaration ||
		statement.type === AST_NODE.enumDeclaration
	) {
		return statement.name === exportName;
	}
	return false;
};

const getDeclarationLocation = (statement) => {
	if (statement.type === AST_NODE.variableDeclaration) {
		return statement.declarations?.[0]?.id?.loc ?? statement.loc;
	}
	return statement.nameIdent?.loc ?? statement.loc;
};

const findLibraryDeclarationLocation = (sourcePath, exportName) => {
	if (!existsSync(sourcePath)) {
		return null;
	}
	try {
		const source = readFileSync(sourcePath, UTF8);
		const { tokens } = tokenize(source);
		const { ast: syntaxTree } = parse(tokens);
		for (const statement of syntaxTree.body) {
			if (matchesExportedDeclaration(statement, exportName)) {
				return getDeclarationLocation(statement);
			}
		}
		return null;
	} catch {
		return null;
	}
};

const loadDocumentLibraries = (documentPath) => {
	if (!documentPath) {
		return null;
	}
	try {
		const baseLibraries = loadLibrariesFromContext(dirname(documentPath));
		return withLocalModules(baseLibraries, documentPath);
	} catch {
		return null;
	}
};

const findLocalModuleSourcePath = (documentPath, libraries, source) => {
	if (!documentPath) {
		return null;
	}
	try {
		const projectRoot = findProjectRoot(dirname(documentPath));
		const extraDirectories = projectRoot ? [projectRoot] : [];
		const localModules = loadLocalModules(documentPath, {
			extraDirectories,
			libraries,
		});
		const imported = (localModules.entryImports ?? []).find((entry) => {
			return entry.source === source;
		});
		return imported?.path ?? null;
	} catch {
		return null;
	}
};

// Imports resolve to the exported declaration in the target source: the library
// `main.e95` the LSP already loads, or the local module file for relative/`@`
// imports. When the target source path is unavailable (a missing module or a
// partially configured project), the import specifier in the current document
// is the fallback declaration target.
const resolveImportLocation = (context, statement, specifier) => {
	const libraries = loadDocumentLibraries(context.documentPath);
	const sourcePath =
		libraries?.librarySources?.[statement.source] ??
		findLocalModuleSourcePath(
			context.documentPath,
			libraries,
			statement.source,
		);
	if (sourcePath) {
		const declarationLocation = findLibraryDeclarationLocation(
			sourcePath,
			specifier.name,
		);
		if (declarationLocation) {
			return {
				uri: pathToFileURL(sourcePath).href,
				range: toLspRange(declarationLocation),
			};
		}
	}
	return buildDocumentLocation(
		context.document,
		specifier.loc ?? statement.loc,
	);
};

const isTypeBinding = (binding) => {
	return (
		binding.kind === "type" ||
		binding.kind === "enum" ||
		binding.kind === "import"
	);
};

const resolveBindingLocation = (context, binding) => {
	if (binding.kind === "import") {
		return resolveImportLocation(context, binding.statement, binding.specifier);
	}
	return buildDocumentLocation(context.document, binding.location);
};

const resolveTypeReferenceDefinition = (context) => {
	const typeReference = findTypeReferenceAt(
		context.syntaxTree,
		context.line,
		context.column,
	);
	if (!typeReference) {
		return null;
	}
	const binding = resolveVisibleBinding(
		context.syntaxTree,
		typeReference.name,
		typeReference.loc,
		BINDING_NAMESPACE.type,
	);
	if (!binding || !isTypeBinding(binding)) {
		return null;
	}
	return resolveBindingLocation(context, binding);
};

const isTypeReferenceAtCursor = (context) => {
	return Boolean(
		findTypeReferenceAt(context.syntaxTree, context.line, context.column),
	);
};

const resolveIdentifierDefinition = (context, identifier) => {
	if (!identifier || identifier.memberExpression) {
		return null;
	}
	const valueBinding = resolveVisibleBinding(
		context.syntaxTree,
		identifier.name,
		identifier.loc,
		BINDING_NAMESPACE.value,
	);
	if (valueBinding) {
		return resolveBindingLocation(context, valueBinding);
	}
	const typeBinding = resolveVisibleBinding(
		context.syntaxTree,
		identifier.name,
		identifier.loc,
		BINDING_NAMESPACE.type,
	);
	if (!typeBinding || !isTypeBinding(typeBinding)) {
		return null;
	}
	return resolveBindingLocation(context, typeBinding);
};

const resolveIdentifierImport = (context) => {
	const specifierMatch = findSpecifierContaining(
		context.syntaxTree,
		context.line,
		context.column,
	);
	if (!specifierMatch) {
		return null;
	}
	return resolveImportLocation(
		context,
		specifierMatch.statement,
		specifierMatch.specifier,
	);
};

export const onDefinition = (requestParameters, documents) => {
	const document = documents.get(requestParameters.textDocument.uri);
	if (!document) {
		return null;
	}
	const source = document.getText();
	const { tokens } = tokenize(source);
	const { ast: syntaxTree } = parse(tokens);
	const context = {
		document,
		documentPath: getDocumentPath(document),
		syntaxTree,
		line: requestParameters.position.line + 1,
		column: requestParameters.position.character + 1,
	};
	const importLocation = resolveIdentifierImport(context);
	if (importLocation) {
		return importLocation;
	}
	if (isTypeReferenceAtCursor(context)) {
		return resolveTypeReferenceDefinition(context);
	}
	const identifier = findIdentifierAt(syntaxTree, context.line, context.column);
	return resolveIdentifierDefinition(context, identifier);
};
