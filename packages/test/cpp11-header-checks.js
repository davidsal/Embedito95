// T-067: the emitted C++ must stay within the C++11 syntax floor. This check
// scans the strategy/library sources and the generated snapshot C++ for
// constructs that only exist in C++14/17. It never compiles anything.
//
// Rule that is easy to get wrong: `inline` is allowed on *functions* in C++11
// (`inline void f() {}`), including `inline constexpr` functions, but `inline`
// on *variables* is C++17. This check classifies each `inline` declaration by
// what follows the keyword: a parameter list that leads to a function body is a
// function, while `=`, a brace initializer or a `;` closes a variable.
//
// A second easy mistake is deducing `auto` return functions (C++14) with a naive
// substring search: `auto x = ...;` (C++11 deduced variable) and
// `for (const auto &item : items)` are valid. The detector only flags an `auto`
// that is followed by a function name and a parameter list, and generic lambdas
// (`[](auto x){...}`) are detected separately by their capture+parameter shape.
//
// The scan works on the whole stripped source (strings, line comments and block
// comments removed) so multi-line declarations are handled, and it keeps line
// numbers by preserving newlines while stripping.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { UTF8 } from "embedito95-core";
import { expectEqual } from "./reporting.js";

const PACKAGE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const CORE_STRATEGY_SHARED_DIRECTORY = join(
	PACKAGE_DIRECTORY,
	"../core/src/strategy-shared",
);
const REGISTRY_STRATEGIES_DIRECTORY = join(
	PACKAGE_DIRECTORY,
	"../registry/src/strategies",
);
const SNAPSHOT_DIRECTORIES = [
	join(PACKAGE_DIRECTORY, "src/arduino-nano/snapshots"),
	join(PACKAGE_DIRECTORY, "src/stm32-bluepill/snapshots"),
];
const SCANNED_EXTENSIONS = [".h", ".cpp", ".inc", ".ino"];
const INLINE_KEYWORD = "inline";
const INLINE_KEYWORD_PATTERN = /\binline\b/g;
const INLINE_NAMESPACE_PATTERN = /^\s*namespace\b/;
const IF_CONSTEXPR_PATTERN = /\bif\s+constexpr\b/g;
const STRUCTURED_BINDING_PATTERN = /\b(?:const\s+)?auto\s*(?:&&?|&)?\s*\[/g;
const GENERIC_LAMBDA_PATTERN = /\[[^\]]*\]\s*\([^)]*\bauto\b/g;
const AUTO_KEYWORD_PATTERN = /\bauto\b/g;
const AUTO_FUNCTION_NAME_PATTERN =
	/^\s*(?:(?:const|volatile)\s+)*(?:[&*]+\s*)*([A-Za-z_]\w*(?:::\w+)*)\s*\(/;
const FORBIDDEN_LIBRARY_TOKENS = [
	{ kind: "std::optional", pattern: /\bstd::optional\b/g },
	{ kind: "std::string_view", pattern: /\bstd::string_view\b/g },
	{ kind: "std::variant", pattern: /\bstd::variant\b/g },
	{ kind: "std::make_unique", pattern: /\bstd::make_unique\b/g },
];
const FORBIDDEN_ATTRIBUTE_PATTERN =
	/\[\[\s*(?:maybe_unused|nodiscard|fallthrough)\s*\]\]/g;
const FORBIDDEN_ATTRIBUTE_KIND = "C++17 attribute";
const INLINE_VARIABLE_KIND = "inline variable";
const IF_CONSTEXPR_KIND = "if constexpr";
const STRUCTURED_BINDING_KIND = "structured binding";
const AUTO_RETURN_KIND = "auto return type";
const GENERIC_LAMBDA_KIND = "generic lambda";
const VALUE_LITERAL_PATTERN = /^(?:[0-9"'{}]|-\d|true\b|false\b|nullptr\b)/;
const BLOCK_COMMENT_PATTERN = /\/\*[\s\S]*?\*\//g;
const LINE_COMMENT_PATTERN = /\/\/[^\n]*/g;
const DOUBLE_QUOTED_STRING_PATTERN = /"(?:\\.|[^"\\])*"/g;
const SINGLE_QUOTED_STRING_PATTERN = /'(?:\\.|[^'\\])*'/g;

const SENSITIVITY_FORBIDDEN_SAMPLES = [
	"inline constexpr u8 x = 1;",
	"inline int y = 0;",
	"inline int value(1);",
	"inline int value(\n\t1\n);",
	"if constexpr (true) {}",
	"auto [a, b] = pair;",
	"auto f() {}",
	"auto g() -> int { return 1; }",
	"[](auto x) { return x; }",
	"[&](auto&& x) { return x; }",
	"std::optional<int> value;",
	"std::make_unique<int>(1);",
	"void f() { [[nodiscard]] int g(); }",
];

const SENSITIVITY_ALLOWED_SAMPLES = [
	"inline constexpr u8 f() { return 1; }",
	"inline void f() {}",
	"inline int f();",
	"inline bool operator==(const T &other) const { return true; }",
	"inline namespace core {}",
	"static const u8 SHIFT = 8;",
	"static constexpr u8 z = 1;",
	"constexpr u8 k = 1;",
	"for (const auto &item : items) {}",
	"auto x = compute();",
	"const auto data = port.read();",
];

const stripSource = (source) => {
	return source
		.replace(BLOCK_COMMENT_PATTERN, (comment) => {
			return comment.replace(/[^\n]/g, " ");
		})
		.replace(DOUBLE_QUOTED_STRING_PATTERN, '""')
		.replace(SINGLE_QUOTED_STRING_PATTERN, "''")
		.replace(LINE_COMMENT_PATTERN, "");
};

const isAssignmentOperator = (text, index) => {
	const previous = text[index - 1];
	const next = text[index + 1];
	const operatorPrefixes = "=!<>+-*/%&|^";
	return (
		operatorPrefixes.includes(previous ?? "") ||
		operatorPrefixes.includes(next ?? "")
	);
};

const isOperatorName = (text, index) => {
	let cursor = index - 1;
	while (cursor >= 0 && /\s/.test(text[cursor])) {
		cursor--;
	}
	const end = cursor + 1;
	let begin = cursor;
	while (begin >= 0 && /[A-Za-z_]/.test(text[begin])) {
		begin--;
	}
	return text.slice(begin + 1, end) === "operator";
};

const findInlineDeclaration = (text, start) => {
	let parenDepth = 0;
	let braceDepth = 0;
	for (let index = start; index < text.length; index++) {
		const character = text[index];
		const atTopLevel = parenDepth === 0 && braceDepth === 0;
		if (character === "(") {
			if (atTopLevel) {
				return { type: "parameters", index };
			}
			parenDepth++;
			continue;
		}
		if (character === ")") {
			parenDepth = Math.max(0, parenDepth - 1);
			continue;
		}
		if (character === "{") {
			if (atTopLevel) {
				return { type: "brace", index };
			}
			braceDepth++;
			continue;
		}
		if (character === "}") {
			braceDepth = Math.max(0, braceDepth - 1);
			continue;
		}
		if (character === ";" && atTopLevel) {
			return { type: "semicolon", index };
		}
		if (
			character === "=" &&
			atTopLevel &&
			!isAssignmentOperator(text, index) &&
			!isOperatorName(text, index)
		) {
			return { type: "assignment", index };
		}
	}
	return { type: "end", index: -1 };
};

const findMatchingParen = (text, openIndex) => {
	let depth = 0;
	for (let index = openIndex; index < text.length; index++) {
		if (text[index] === "(") {
			depth++;
			continue;
		}
		if (text[index] === ")") {
			depth--;
			if (depth === 0) {
				return index;
			}
		}
	}
	return -1;
};

const hasFunctionBodyAfter = (text, start) => {
	let parenDepth = 0;
	for (let index = start; index < text.length; index++) {
		const character = text[index];
		if (character === "(") {
			parenDepth++;
			continue;
		}
		if (character === ")") {
			parenDepth = Math.max(0, parenDepth - 1);
			continue;
		}
		if (parenDepth > 0) {
			continue;
		}
		if (character === "{") {
			return true;
		}
		if (character === ";") {
			return false;
		}
	}
	return false;
};

const isInlineVariableDeclaration = (text, start) => {
	const declaration = findInlineDeclaration(text, start);
	if (declaration.type === "assignment") {
		return true;
	}
	if (declaration.type === "brace") {
		return true;
	}
	if (declaration.type === "semicolon") {
		return true;
	}
	if (declaration.type !== "parameters") {
		return false;
	}
	const close = findMatchingParen(text, declaration.index);
	if (close === -1) {
		return false;
	}
	if (hasFunctionBodyAfter(text, close + 1)) {
		return false;
	}
	const content = text.slice(declaration.index + 1, close).trim();
	if (content === "") {
		return false;
	}
	return VALUE_LITERAL_PATTERN.test(content);
};

const findInlineVariableIndices = (text) => {
	const indices = [];
	for (const match of text.matchAll(INLINE_KEYWORD_PATTERN)) {
		const start = match.index + INLINE_KEYWORD.length;
		if (INLINE_NAMESPACE_PATTERN.test(text.slice(start, start + 20))) {
			continue;
		}
		if (isInlineVariableDeclaration(text, start)) {
			indices.push(match.index);
		}
	}
	return indices;
};

const findAutoReturnIndices = (text) => {
	const indices = [];
	for (const match of text.matchAll(AUTO_KEYWORD_PATTERN)) {
		const start = match.index + "auto".length;
		const nameMatch = AUTO_FUNCTION_NAME_PATTERN.exec(text.slice(start));
		if (nameMatch === null) {
			continue;
		}
		const openIndex = start + nameMatch[0].length - 1;
		const close = findMatchingParen(text, openIndex);
		if (close === -1) {
			continue;
		}
		const content = text.slice(openIndex + 1, close).trim();
		if (VALUE_LITERAL_PATTERN.test(content)) {
			continue;
		}
		indices.push(match.index);
	}
	return indices;
};

const findPatternIndices = (text, pattern) => {
	return Array.from(text.matchAll(pattern), (match) => {
		return match.index;
	});
};

const lineNumberAt = (text, index) => {
	return text.slice(0, index).split("\n").length;
};

const findForbiddenConstructs = (source) => {
	const text = stripSource(source);
	const constructs = [];
	const addMatches = (kind, pattern) => {
		for (const index of findPatternIndices(text, pattern)) {
			constructs.push({ index, kind });
		}
	};
	addMatches(IF_CONSTEXPR_KIND, IF_CONSTEXPR_PATTERN);
	addMatches(STRUCTURED_BINDING_KIND, STRUCTURED_BINDING_PATTERN);
	addMatches(GENERIC_LAMBDA_KIND, GENERIC_LAMBDA_PATTERN);
	addMatches(FORBIDDEN_ATTRIBUTE_KIND, FORBIDDEN_ATTRIBUTE_PATTERN);
	for (const token of FORBIDDEN_LIBRARY_TOKENS) {
		addMatches(token.kind, token.pattern);
	}
	for (const index of findInlineVariableIndices(text)) {
		constructs.push({ index, kind: INLINE_VARIABLE_KIND });
	}
	for (const index of findAutoReturnIndices(text)) {
		constructs.push({ index, kind: AUTO_RETURN_KIND });
	}
	return constructs
		.map((construct) => {
			return {
				lineNumber: lineNumberAt(text, construct.index),
				kind: construct.kind,
			};
		})
		.sort((left, right) => {
			return left.lineNumber - right.lineNumber;
		});
};

const hasScannedExtension = (fileName) => {
	return SCANNED_EXTENSIONS.some((extension) => {
		return fileName.endsWith(extension);
	});
};

const listSourceFiles = (directory) => {
	const files = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const entryPath = join(directory, entry.name);
		if (entry.isDirectory()) {
			files.push(...listSourceFiles(entryPath));
			continue;
		}
		if (hasScannedExtension(entry.name)) {
			files.push(entryPath);
		}
	}
	return files;
};

const collectScannedDirectories = () => {
	return [
		REGISTRY_STRATEGIES_DIRECTORY,
		CORE_STRATEGY_SHARED_DIRECTORY,
		...SNAPSHOT_DIRECTORIES,
	];
};

const collectViolations = () => {
	const violations = [];
	let scannedFileCount = 0;
	for (const directory of collectScannedDirectories()) {
		for (const filePath of listSourceFiles(directory)) {
			scannedFileCount++;
			const source = readFileSync(filePath, UTF8);
			for (const construct of findForbiddenConstructs(source)) {
				violations.push({
					location: `${relative(PACKAGE_DIRECTORY, filePath)}:${construct.lineNumber}`,
					kind: construct.kind,
				});
			}
		}
	}
	return { scannedFileCount, violations };
};

const checkNoForbiddenConstructs = () => {
	const { scannedFileCount, violations } = collectViolations();
	const report = violations
		.map((violation) => {
			return `${violation.location}: ${violation.kind}`;
		})
		.join("\n");
	return [
		expectEqual(
			`strategy sources and generated snapshots stay within C++11 (${scannedFileCount} files scanned)`,
			report,
			"",
		),
	];
};

const checkDetectorSensitivity = () => {
	const detected = SENSITIVITY_FORBIDDEN_SAMPLES.map((sample) => {
		return findForbiddenConstructs(sample).length;
	});
	const undetected = SENSITIVITY_ALLOWED_SAMPLES.map((sample) => {
		return findForbiddenConstructs(sample).length;
	});
	return [
		expectEqual(
			"the detector flags every C++14/17 sample",
			detected.every((count) => {
				return count > 0;
			}),
			true,
		),
		expectEqual(
			"the detector leaves valid C++11 constructs alone",
			undetected.every((count) => {
				return count === 0;
			}),
			true,
		),
	];
};

export const runCpp11HeaderChecks = () => {
	return [...checkNoForbiddenConstructs(), ...checkDetectorSensitivity()];
};
