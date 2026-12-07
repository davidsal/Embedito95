import { AST_NODE } from "../constants.js";
import {
	aliasKeyEscapesPath,
	collectCompositeNarrowingKeys,
	getNarrowingKey,
	getPathRoot,
	isPathPrefix,
	LOCATION_PROPERTY,
} from "./narrowing.js";
import { callMutatesPath, collectCallReturnKeys } from "./narrowing-escape.js";
import { collectBoundNames } from "./references-checks.js";

const declarationAliasesPath = (node, name, analysis) => {
	if (node?.type !== AST_NODE.variableDeclaration) {
		return false;
	}
	return (node.declarations ?? []).some((declaration) => {
		const initializerKeys = [
			...collectCompositeNarrowingKeys(declaration?.init, []),
			...collectCallReturnKeys(declaration?.init, analysis),
		];
		return initializerKeys.some((key) => {
			return aliasKeyEscapesPath(key, name);
		});
	});
};

// Storing the receiver (or an ancestor path) into any target creates an alias
// over the same shared handle: `alias = reading`, `obj.field = reading` and
// `arr[i] = reading` all let later writes through the target mutate the
// narrowed storage, so the narrowing must end at the store.
const assignmentAliasesPath = (node, name, analysis) => {
	if (node?.type !== AST_NODE.assignmentExpression) {
		return false;
	}
	const valueKeys = [
		...collectCompositeNarrowingKeys(node.right, []),
		...collectCallReturnKeys(node.right, analysis),
	];
	return valueKeys.some((key) => {
		return aliasKeyEscapesPath(key, name);
	});
};

export const isAssignmentToName = (node, name, analysis) => {
	if (node?.type === AST_NODE.assignmentExpression) {
		return (
			isPathPrefix(getNarrowingKey(node.left), name) ||
			assignmentAliasesPath(node, name, analysis)
		);
	}
	if (node?.type === AST_NODE.updateExpression) {
		return isPathPrefix(getNarrowingKey(node.argument), name);
	}
	return (
		declarationAliasesPath(node, name, analysis) ||
		callMutatesPath(node, name, analysis)
	);
};

export const findFirstAssignmentLocation = (node, name, analysis) => {
	if (!node || typeof node !== "object") {
		return null;
	}
	const rootName = getPathRoot(name);
	if (
		node.type === AST_NODE.functionExpression &&
		rootName &&
		collectBoundNames(node).has(rootName)
	) {
		return null;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			const location = findFirstAssignmentLocation(item, name, analysis);
			if (location) {
				return location;
			}
		}
		return null;
	}
	if (isAssignmentToName(node, name, analysis)) {
		return node.loc ?? null;
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		const location = findFirstAssignmentLocation(value, name, analysis);
		if (location) {
			return location;
		}
	}
	return null;
};

const isPositionAfter = (position, boundary) => {
	if (!position || !boundary) {
		return false;
	}
	if (position.line !== boundary.line) {
		return position.line > boundary.line;
	}
	return position.column > boundary.column;
};

// A narrowing is derived from a check inside the test. When the rest of the
// test (after that check) can write the path again, the checked value is not
// trustworthy anymore: `a.x != null && reset(a)` may have nulled `a.x` before
// the branch body runs, so the branch must not be narrowed.
export const findFirstInvalidationAfter = (node, name, boundary, analysis) => {
	if (!node || typeof node !== "object") {
		return null;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			const location = findFirstInvalidationAfter(
				item,
				name,
				boundary,
				analysis,
			);
			if (location) {
				return location;
			}
		}
		return null;
	}
	const rootName = getPathRoot(name);
	if (
		node.type === AST_NODE.functionExpression &&
		rootName &&
		collectBoundNames(node).has(rootName)
	) {
		return null;
	}
	if (
		isAssignmentToName(node, name, analysis) &&
		isPositionAfter(node.loc?.start, boundary)
	) {
		return node.loc ?? null;
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		const location = findFirstInvalidationAfter(
			value,
			name,
			boundary,
			analysis,
		);
		if (location) {
			return location;
		}
	}
	return null;
};

export const narrowingSurvivesTest = (narrowing, testNode, analysis) => {
	const boundary = narrowing.loc?.end ?? narrowing.loc?.start;
	if (!boundary) {
		return true;
	}
	return !findFirstInvalidationAfter(
		testNode,
		narrowing.name,
		boundary,
		analysis,
	);
};

export const truncateRegionAtFirstAssignment = (loc, node, name, analysis) => {
	const invalidationLocation = findFirstAssignmentLocation(
		node,
		name,
		analysis,
	);
	if (!invalidationLocation?.start || !loc?.start) {
		return loc;
	}
	return {
		start: loc.start,
		end: invalidationLocation.end ?? invalidationLocation.start,
	};
};
