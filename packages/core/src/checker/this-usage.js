import { AST_NODE, ERROR_CODE } from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { walk } from "./walk.js";

const CHAIN_NODE_TYPES = new Set([
	AST_NODE.memberExpression,
	AST_NODE.callExpression,
	AST_NODE.indexExpression,
	AST_NODE.asExpression,
	AST_NODE.parenthesizedExpression,
]);

// A node belongs to a `this` chain when its receiver (object, callee or inner
// expression) ultimately is a `thisExpression`: `this`, `this.x`,
// `this.x.y()`, `(this.x as T).y`, etc.
const isThisRooted = (node) => {
	if (!node || typeof node !== "object") {
		return false;
	}
	if (node.type === AST_NODE.thisExpression) {
		return true;
	}
	if (!CHAIN_NODE_TYPES.has(node.type)) {
		return false;
	}
	return (
		isThisRooted(node.object) ||
		isThisRooted(node.callee) ||
		isThisRooted(node.expression)
	);
};

const collectThisRootedRanges = (ast) => {
	const ranges = [];
	walk(ast, {
		enter: (node) => {
			if (node.loc && isThisRooted(node)) {
				ranges.push(node.loc);
			}
		},
	});
	return ranges;
};

const locationStartsInside = (location, range) => {
	if (!location?.start || !range?.start) {
		return false;
	}
	const startLine = location.start.line;
	const startColumn = location.start.column;
	const rangeEnd = range.end ?? range.start;
	if (startLine < range.start.line || startLine > rangeEnd.line) {
		return false;
	}
	if (startLine === range.start.line && startColumn < range.start.column) {
		return false;
	}
	if (startLine === rangeEnd.line && startColumn > rangeEnd.column) {
		return false;
	}
	return true;
};

// e95 has no implicit receiver: every `this` is rejected on its own, with the
// migration path in the message. The lowering that turned `this.x` into a
// free-function receiver still exists, but the checker no longer accepts it.
export const checkThisUsage = (state) => {
	walk(state.ast, {
		enter: (node) => {
			if (node.type !== AST_NODE.thisExpression) {
				return;
			}
			state.errors.push(
				makeDiagnostic({
					code: ERROR_CODE.thisNotSupported,
					location: node.loc,
				}),
			);
		},
	});
	state.thisRootedRanges = collectThisRootedRanges(state.ast);
};

// A `this` chain has already been rejected as a whole, so any other diagnostic
// anchored inside it (unknown method, wrong argument count, ...) would only be
// a confusing cascade. Keep the dedicated diagnostic and drop the rest.
export const dropThisCascadeDiagnostics = (errors, ranges) => {
	if (!ranges || ranges.length === 0) {
		return errors;
	}
	return errors.filter((diagnostic) => {
		if (diagnostic.code === ERROR_CODE.thisNotSupported) {
			return true;
		}
		return !ranges.some((range) => {
			return locationStartsInside(diagnostic.location, range);
		});
	});
};
