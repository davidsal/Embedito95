import { AST_NODE } from "../constants.js";
import {
	aliasKeyEscapesPath,
	collectCompositeNarrowingKeys,
	getPathRoot,
	LOCATION_PROPERTY,
} from "./narrowing.js";
import { collectCallReturnKeys } from "./narrowing-escape.js";
import { truncateRegionAtFirstAssignment } from "./narrowing-invalidation.js";
import { locWithin } from "./narrowing-regions.js";

const declarationShadowsRoot = (node, rootName) => {
	if (node?.type !== AST_NODE.variableDeclaration) {
		return false;
	}
	return (node.declarations ?? []).some((declaration) => {
		return declaration?.id?.name === rootName;
	});
};

// The ranges where a shadowing binding is in scope. Unlike an assignment, a
// shadow only hides the receiver inside its block; the outer narrowing resumes
// once the block closes. Each range starts at the declaration and ends at the
// close of its enclosing block. A nested function is skipped: its parameters
// and locals are a separate scope.
const collectShadowRanges = (node, rootName, blockEnd, ranges) => {
	if (!node || typeof node !== "object") {
		return ranges;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectShadowRanges(item, rootName, blockEnd, ranges);
		}
		return ranges;
	}
	if (node.type === AST_NODE.functionExpression) {
		return ranges;
	}
	const currentEnd =
		node.type === AST_NODE.blockStatement
			? (node.loc?.end ?? blockEnd)
			: blockEnd;
	if (declarationShadowsRoot(node, rootName) && node.loc?.start && currentEnd) {
		ranges.push({ start: node.loc.start, end: currentEnd });
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectShadowRanges(value, rootName, currentEnd, ranges);
	}
	return ranges;
};

const collectRegionShadowRanges = (node, name) => {
	const rootName = getPathRoot(name);
	if (!rootName) {
		return [];
	}
	return collectShadowRanges(node, rootName, null, []);
};

// A narrowing region now carries its shadow ranges instead of ending at the
// shadow: a nested binding only hides the receiver inside its block, so the
// narrowing resumes after that block closes.
export const createNarrowingRegion = (name, loc, node, analysis) => {
	const region = {
		name,
		loc: truncateRegionAtFirstAssignment(loc, node, name, analysis),
	};
	const shadows = collectRegionShadowRanges(node, name);
	if (shadows.length > 0) {
		region.shadows = shadows;
	}
	return region;
};

// An alias copy of the receiver that is already in scope when a region starts
// makes the narrowing unsafe for the whole region: writes through that alias
// mutate the same storage at any point. The copy's block must still contain the
// region start, so a binding local to a nested block or nested function that
// already closed does not affect the region. A copy made at module scope is
// always live: module initialization finishes before `main` runs, so the copy
// blocks every later region even when the function is written before it.
export const collectAliasCopyScopes = (
	node,
	blockEnd,
	scopeEnd,
	copies,
	moduleScope,
	analysis,
) => {
	if (!node || typeof node !== "object") {
		return copies;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectAliasCopyScopes(
				item,
				blockEnd,
				scopeEnd,
				copies,
				moduleScope,
				analysis,
			);
		}
		return copies;
	}
	const currentScopeEnd =
		node.type === AST_NODE.functionExpression
			? (node.body?.loc?.end ?? node.loc?.end ?? scopeEnd)
			: scopeEnd;
	const currentEnd =
		node.type === AST_NODE.blockStatement
			? (node.loc?.end ?? blockEnd)
			: blockEnd;
	if (node.loc?.start && currentEnd) {
		collectNodeAliasCopy(
			node,
			currentEnd,
			currentScopeEnd,
			copies,
			moduleScope,
			analysis,
		);
	}
	const childrenAreModuleScope =
		moduleScope &&
		node.type !== AST_NODE.blockStatement &&
		node.type !== AST_NODE.functionExpression;
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectAliasCopyScopes(
			value,
			currentEnd,
			currentScopeEnd,
			copies,
			childrenAreModuleScope,
			analysis,
		);
	}
	return copies;
};

// A declaration binding lives only until the end of its block, but an
// assignment stores into a binding that may be declared in an outer block:
// `alias = reading` inside a nested `if` keeps the alias alive in the rest of
// the function (or `while`). A copy made by assignment therefore stays live
// until the enclosing function body closes, so the later narrowing region inside
// that function is blocked.
const collectNodeAliasCopy = (
	node,
	currentEnd,
	scopeEnd,
	copies,
	moduleScope,
	analysis,
) => {
	if (node.type === AST_NODE.variableDeclaration) {
		for (const declaration of node.declarations ?? []) {
			const keys = [
				...collectCompositeNarrowingKeys(declaration?.init, []),
				...collectCallReturnKeys(declaration?.init, analysis),
			];
			for (const key of keys) {
				copies.push({
					key,
					loc: { start: node.loc.start, end: currentEnd },
					moduleLevel: moduleScope === true,
				});
			}
		}
	}
	if (node.type === AST_NODE.assignmentExpression) {
		const keys = [
			...collectCompositeNarrowingKeys(node.right, []),
			...collectCallReturnKeys(node.right, analysis),
		];
		for (const key of keys) {
			copies.push({
				key,
				loc: { start: node.loc.start, end: scopeEnd ?? currentEnd },
				moduleLevel: moduleScope === true,
			});
		}
	}
};

const startComesBefore = (left, right) => {
	if (left.line !== right.line) {
		return left.line < right.line;
	}
	return left.column < right.column;
};

export const hasLiveAliasCopyBefore = (copies, name, regionLoc) => {
	if (!regionLoc?.start) {
		return false;
	}
	const point = { start: regionLoc.start, end: regionLoc.start };
	return copies.some((copy) => {
		if (!aliasKeyEscapesPath(copy.key, name)) {
			return false;
		}
		// A module-scope copy is live for every region in the module; a
		// function-local copy only from its declaration point while its block
		// still contains the region.
		if (copy.moduleLevel) {
			return true;
		}
		return (
			startComesBefore(copy.loc.start, regionLoc.start) &&
			locWithin(point, copy.loc)
		);
	});
};
