import { AST_NODE, collectVisibleBindings } from "embedito95-core";
import { formatFunctionSignature } from "../shared/formatting.js";
import { getTrailingIdentifier } from "../shared/patterns.js";
import { buildAutoImportEdits } from "./auto-import.js";
import { KEYWORD_COMPLETIONS } from "./keyword-completions.js";

const FUNCTION_COMPLETION_KIND = 3;
const VARIABLE_COMPLETION_KIND = 6;
const PARAMETER_DETAIL = "parameter";
const FUNCTION_DETAIL = "function";
const DEFAULT_VARIABLE_DETAIL = "const";

const getCursorLocation = (position) => {
	const point = {
		line: position.line + 1,
		column: position.character + 1,
	};
	return { start: point, end: point };
};

const formatLibraryCompletionDetail = (exportItem) => {
	if (exportItem.kind === "function") {
		return formatFunctionSignature(exportItem.params, exportItem.returnType);
	}

	return exportItem.type ?? "unknown";
};

const buildUserDeclarationItem = (binding) => {
	if (binding.kind === "parameter") {
		return {
			label: binding.name,
			kind: VARIABLE_COMPLETION_KIND,
			detail: PARAMETER_DETAIL,
		};
	}
	if (binding.declaration?.init?.type === AST_NODE.functionExpression) {
		return {
			label: binding.name,
			kind: FUNCTION_COMPLETION_KIND,
			detail: FUNCTION_DETAIL,
		};
	}
	return {
		label: binding.name,
		kind: VARIABLE_COMPLETION_KIND,
		detail: binding.statement.kind ?? DEFAULT_VARIABLE_DETAIL,
	};
};

const collectUserDeclarations = (context) => {
	const location = getCursorLocation(context.position);
	return collectVisibleBindings(context.syntaxTree, location)
		.filter((binding) => {
			return (
				binding.kind !== "import" &&
				binding.kind !== "type" &&
				binding.kind !== "enum"
			);
		})
		.map(buildUserDeclarationItem);
};

const buildLibraryCompletionItems = (allExports, prefix, source) => {
	const normalizedPrefix = prefix.toLowerCase();

	return allExports
		.filter((exportItem) => {
			return exportItem.name.toLowerCase().startsWith(normalizedPrefix);
		})
		.map((exportItem) => {
			return {
				label: exportItem.name,
				kind: exportItem.kind === "function" ? 3 : 21,
				detail: `${exportItem.library} - ${formatLibraryCompletionDetail(exportItem)}`,
				insertText: exportItem.name,
				additionalTextEdits: buildAutoImportEdits(
					source,
					exportItem.library,
					exportItem.name,
				),
			};
		});
};

export const resolveDefaultCompletions = (context) => {
	const { beforeCursor, allExports, source } = context;
	const prefix = getTrailingIdentifier(beforeCursor);
	const libraryItems = prefix
		? buildLibraryCompletionItems(allExports, prefix, source)
		: [];

	return [
		...collectUserDeclarations(context),
		...KEYWORD_COMPLETIONS,
		...libraryItems,
	];
};
