import {
	collectImportAliases,
	collectImportOrigins,
	collectNullNarrowing,
	parse,
	tokenize,
} from "embedito95-core";
import { loadProjectLibraryExports } from "../shared/libraries.js";
import { buildProjectTypeInference } from "../shared/type-inference.js";
import { resolveDefaultCompletions } from "./default-completions.js";
import { KEYWORD_COMPLETIONS } from "./keyword-completions.js";
import {
	isUnresolvedDotContext,
	NOT_HANDLED,
	resolveCallArgumentCompletions,
	resolveDotMemberCompletions,
	resolveDotPartialCompletions,
	resolveImportExportsCompletions,
	resolveLibraryNameCompletions,
	resolveObjectLiteralMemberCompletions,
	resolveTypeCompletions,
} from "./steps.js";

// While the user is still typing inside `${...}`, the lexer cannot close the
// template and drops the whole token, so the partial member access never
// reaches the AST. Closing the interpolation and the template at the cursor
// yields the same nodes the completed source would produce, and lets the
// existing receiver/completion steps work unchanged.
const TEMPLATE_INTERPOLATION_TAIL_PATTERN = /\$\{[^}]*$/s;
const TEMPLATE_INTERPOLATION_CLOSERS = "}`";
const LINE_BREAK = "\n";

const isCursorCovered = (tokens, position) => {
	const eof = tokens[tokens.length - 1];

	if (eof.line !== position.line + 1) {
		return eof.line > position.line + 1;
	}

	return eof.column >= position.character + 1;
};

const getCursorOffset = (source, position) => {
	const lines = source.split(LINE_BREAK);
	let offset = 0;
	for (let index = 0; index < position.line; index++) {
		offset += (lines[index]?.length ?? 0) + LINE_BREAK.length;
	}
	return offset + position.character;
};

const closeTemplateInterpolationAtCursor = (source, position) => {
	const offset = getCursorOffset(source, position);
	const beforeCursor = source.slice(0, offset);

	if (!TEMPLATE_INTERPOLATION_TAIL_PATTERN.test(beforeCursor)) {
		return source;
	}

	return (
		source.slice(0, offset) +
		TEMPLATE_INTERPOLATION_CLOSERS +
		source.slice(offset)
	);
};

const parseSyntaxTree = (source) => {
	const { tokens } = tokenize(source);
	return { tokens, syntaxTree: parse(tokens).ast };
};

const parseCompletionSource = (source, position) => {
	const { tokens, syntaxTree } = parseSyntaxTree(source);

	if (isCursorCovered(tokens, position)) {
		return syntaxTree;
	}

	const repairedSource = closeTemplateInterpolationAtCursor(source, position);

	if (repairedSource === source) {
		return syntaxTree;
	}

	return parseSyntaxTree(repairedSource).syntaxTree;
};

const buildCompletionContext = (requestParameters, document, platform) => {
	const source = document.getText();
	const currentLineText =
		source.split("\n")[requestParameters.position.line] ?? "";
	const allExports = loadProjectLibraryExports(document.uri);

	return {
		source,
		currentLineText,
		allExports,
		platform,
		position: requestParameters.position,
	};
};

const parseCompletionSyntax = (context) => {
	const syntaxTree = parseCompletionSource(context.source, context.position);
	const narrowingRegions = collectNullNarrowing(syntaxTree);
	const inference = buildProjectTypeInference({
		syntaxTree,
		allExports: context.allExports,
		importAliases: collectImportAliases(syntaxTree),
		importOrigins: collectImportOrigins(syntaxTree),
		platform: context.platform,
		narrowingRegions,
	});

	return {
		syntaxTree,
		narrowingRegions,
		beforeCursor: context.currentLineText.slice(0, context.position.character),
		wordSize: inference.wordSize,
		wordType: inference.wordType,
		resolveNameType: inference.resolveNameType,
		resolveCallType: inference.resolveCallType,
		objectTypes: inference.objectTypes,
	};
};

export const onCompletion = (requestParameters, documents, platform) => {
	const document = documents.get(requestParameters.textDocument.uri);

	if (!document) {
		return KEYWORD_COMPLETIONS;
	}

	const context = buildCompletionContext(requestParameters, document, platform);

	for (const step of [
		resolveImportExportsCompletions,
		resolveLibraryNameCompletions,
	]) {
		const completions = step(context);

		if (completions !== NOT_HANDLED) {
			return completions;
		}
	}

	Object.assign(context, parseCompletionSyntax(context));

	for (const step of [
		resolveObjectLiteralMemberCompletions,
		resolveTypeCompletions,
		resolveCallArgumentCompletions,
		resolveDotMemberCompletions,
		resolveDotPartialCompletions,
	]) {
		const completions = step(context);

		if (completions !== NOT_HANDLED) {
			return completions;
		}
	}

	if (isUnresolvedDotContext(context)) {
		return [];
	}

	return resolveDefaultCompletions(context);
};
