import { AST_NODE } from "../constants.js";
import { unwrapParentheses } from "./types.js";

export const NARROWING_PATH_SEPARATOR = ".";
export const LOCATION_PROPERTY = "loc";
// Binary operators that select one of their operands at runtime. A receiver on
// either side can be the value handed to a call or stored in an alias, so both
// sides escape like a direct argument. `??` behaves like the logical operators
// once the nullish check resolves it.
export const SELECTION_OPERATORS = new Set(["&&", "||", "??"]);
// A captured write with unknown target: the callee may mutate any path, so the
// narrowing has to be dropped. Fail-closed: only emitted when the analysis
// cannot prove which storage a call reaches.
export const WILDCARD_WRITE_KEY = "*";
// `this` is the stable receiver key the (unsupported) method syntax would use;
// the checker rejects `this`, but the lowering still keys this path.
const THIS_RECEIVER_KEY = "this";

export const getPathRoot = (name) => {
	if (!name) {
		return null;
	}
	const separatorIndex = name.indexOf(NARROWING_PATH_SEPARATOR);
	return separatorIndex === -1 ? name : name.slice(0, separatorIndex);
};

// `prefix` is a path prefix of `path` when it is the whole path or an ancestor
// joined by the separator: `reading` is a prefix of `reading.value`, but
// `read` is not. Reassigning a prefix invalidates every narrowed path below it.
export const isPathPrefix = (prefix, path) => {
	return (
		path === prefix || path.startsWith(`${prefix}${NARROWING_PATH_SEPARATOR}`)
	);
};

export const isProperPathPrefix = (prefix, path) => {
	return path !== prefix && isPathPrefix(prefix, path);
};

// A wildcard write reaches every path: the caller could not prove which storage
// a call mutates, so it invalidates any narrowed receiver (fail-closed).
export const writeKeyEscapesPath = (writeKey, path) => {
	return writeKey === WILDCARD_WRITE_KEY || isPathPrefix(writeKey, path);
};

export const aliasKeyEscapesPath = (aliasKey, path) => {
	return aliasKey === WILDCARD_WRITE_KEY || isProperPathPrefix(aliasKey, path);
};

// Unwraps syntax that leaves the underlying value unchanged: parentheses and
// `as` casts (`reading as Reading` is the same handle as `reading`). Every
// narrowing-key collector uses it so a cast spelling resolves like its operand.
export const unwrapNarrowingSyntax = (node) => {
	let current = unwrapParentheses(node);
	while (current?.type === AST_NODE.asExpression) {
		current = unwrapParentheses(current.expression);
	}
	return current;
};

// A narrowing key identifies the location a narrowing applies to: a plain
// identifier (`celsius`) or a non-computed member path (`task.celsius`). The
// same key is produced for the null test and for every use, so a member field
// narrowed by `== null`/`!= null` resolves exactly like a local.
export const getNarrowingKey = (node) => {
	const unwrapped = unwrapNarrowingSyntax(node);
	if (!unwrapped) {
		return null;
	}
	if (unwrapped.type === AST_NODE.identifier) {
		return unwrapped.name ?? null;
	}
	// `this` is rejected by the checker and never written by user code; the
	// key only keeps a lowered `this`-rooted path stable if one reaches here.
	if (unwrapped.type === AST_NODE.thisExpression) {
		return THIS_RECEIVER_KEY;
	}
	if (unwrapped.type !== AST_NODE.memberExpression || unwrapped.computed) {
		return null;
	}
	const objectKey = getNarrowingKey(unwrapped.object);
	const propertyName =
		unwrapped.property?.type === AST_NODE.identifier
			? unwrapped.property.name
			: null;
	if (!objectKey || !propertyName) {
		return null;
	}
	return `${objectKey}${NARROWING_PATH_SEPARATOR}${propertyName}`;
};

// Collects the narrowing keys of every value embedded in a composite literal
// (array or object, arbitrarily nested). Copying an array/object literal into a
// binding or passing it to a call stores its inner values, so a receiver that
// appears anywhere inside the composite is an alias over the same shared handle
// and must be treated like a direct copy. A call argument is the same escape:
// `identity(reading)` hands the receiver to the callee, which may store it, so
// the argument's keys are collected too. A bare leaf (`reading.value`) yields
// its own key and is filtered out downstream by the proper-prefix test, so a
// value copy of the narrowed leaf itself stays safe.
export const collectCompositeNarrowingKeys = (node, keys) => {
	const unwrapped = unwrapNarrowingSyntax(node);
	if (!unwrapped) {
		return keys;
	}
	if (unwrapped.type === AST_NODE.arrayLiteral) {
		for (const element of unwrapped.elements ?? []) {
			collectCompositeNarrowingKeys(element, keys);
		}
		return keys;
	}
	if (unwrapped.type === AST_NODE.objectLiteral) {
		for (const property of unwrapped.properties ?? []) {
			collectCompositeNarrowingKeys(property?.value, keys);
		}
		return keys;
	}
	if (unwrapped.type === AST_NODE.callExpression) {
		for (const argument of unwrapped.arguments ?? []) {
			collectCompositeNarrowingKeys(argument, keys);
		}
		return keys;
	}
	// A receiver selected by a conditional or logical expression is still
	// handed to the call (or stored): `kill(flag ? reading : other)` copies
	// whichever branch runs, so both branches escape like a direct argument.
	if (unwrapped.type === AST_NODE.conditionalExpression) {
		collectCompositeNarrowingKeys(unwrapped.consequent, keys);
		collectCompositeNarrowingKeys(unwrapped.alternate, keys);
		return keys;
	}
	if (
		unwrapped.type === AST_NODE.binaryExpression &&
		SELECTION_OPERATORS.has(unwrapped.operator)
	) {
		collectCompositeNarrowingKeys(unwrapped.left, keys);
		collectCompositeNarrowingKeys(unwrapped.right, keys);
		return keys;
	}
	const key = getNarrowingKey(unwrapped);
	if (key) {
		keys.push(key);
	}
	return keys;
};

// The path a write targets, descending through index access so `reading[0]`
// and `buffer.data[i]` still connect to the receiver they mutate.
export const getWriteTargetKey = (node) => {
	const unwrapped = unwrapNarrowingSyntax(node);
	if (!unwrapped) {
		return null;
	}
	if (unwrapped.type === AST_NODE.indexExpression) {
		return getWriteTargetKey(unwrapped.object);
	}
	const key = getNarrowingKey(unwrapped);
	if (key) {
		return key;
	}
	// A member chain rooted at an index (`bag[0].value`, `arr[i].field`) has no
	// single narrowing key, so it connects to the storage of its root: the
	// target key is the base lvalue that the index descends from.
	if (unwrapped.type === AST_NODE.memberExpression) {
		return getWriteTargetKey(unwrapped.object);
	}
	return null;
};
