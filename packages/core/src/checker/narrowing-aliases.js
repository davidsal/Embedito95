import { AST_NODE, DATA_TYPES } from "../constants.js";
import {
	collectCompositeNarrowingKeys,
	getNarrowingKey,
	getPathRoot,
	isPathPrefix,
	isProperPathPrefix,
	NARROWING_PATH_SEPARATOR,
	SELECTION_OPERATORS,
	unwrapNarrowingSyntax,
	WILDCARD_WRITE_KEY,
} from "./narrowing.js";
import { NULL_TYPE } from "./types.js";

// Upper bound on the alias-chain rewrites when resolving a captured path: a
// cyclic alias (`a = b; b = a`) would otherwise loop forever.
const MAX_ALIAS_RESOLVE_DEPTH = 16;

// A binding whose initializer is another binding aliases the same shared handle:
// `const h2 = holder` means `h2.run` and `holder.run` mutate the same field.
// Walk the initializer chain to decide whether `name` ultimately aliases
// `target`, so a mutation recorded on one spelling also invalidates the other.
const bindingAliasesName = (name, context, target, visited = new Set()) => {
	if (name === target) {
		return true;
	}
	if (!name || visited.has(name)) {
		return false;
	}
	visited.add(name);
	for (const initializer of context.bindingInitializers.get(name) ?? []) {
		const unwrapped = unwrapNarrowingSyntax(initializer);
		if (
			unwrapped?.type === AST_NODE.identifier &&
			bindingAliasesName(unwrapped.name, context, target, visited)
		) {
			return true;
		}
	}
	return false;
};

// Every syntactic spelling of `path` that reaches the same storage through a
// binding alias, so `holder.run` also matches a mutation recorded as `h2.run`.
// Aliases compose: `const a = holder.nested` then `const b = a` means `b.run`
// and `holder.nested.run` are the same storage. Expand to a fixpoint so the
// relation is transitive regardless of how many hops the alias chain takes.
const collectAliasPaths = (path, context) => {
	const aliases = new Set([path]);
	const pending = [path];
	const expansionLimit =
		(context.bindingInitializers.size + 1) * MAX_ALIAS_RESOLVE_DEPTH;
	let expansions = 0;
	while (pending.length > 0 && expansions < expansionLimit) {
		const current = pending.shift();
		expansions += 1;
		for (const alias of deriveAliasPaths(current, context)) {
			if (aliases.has(alias)) {
				continue;
			}
			aliases.add(alias);
			pending.push(alias);
		}
	}
	return [...aliases];
};

// One expansion step of the alias relation: identifier aliases of the path root
// and bindings whose initializer is an ancestor path (or vice versa).
const deriveAliasPaths = (path, context) => {
	const root = getPathRoot(path);
	if (!root) {
		return [];
	}
	const derived = [];
	// A binding initialized with another binding aliases the same shared handle:
	// `const h2 = holder` means `h2.run` and `holder.run` mutate the same field.
	for (const [candidate] of context.bindingInitializers) {
		if (candidate === root) {
			continue;
		}
		const related =
			bindingAliasesName(candidate, context, root) ||
			bindingAliasesName(root, context, candidate);
		if (related) {
			derived.push(`${candidate}${path.slice(root.length)}`);
		}
	}
	// A binding initialized with an ancestor path aliases that container:
	// `const inner = holder.nested` makes `inner.run` and `holder.nested.run`
	// the same storage, so a mutation recorded on either spelling invalidates.
	// Rewrite the prefix in both directions so the check does not depend on
	// which spelling the narrowed path or the recorded mutation happens to use.
	for (const [candidate, initializers] of context.bindingInitializers) {
		for (const initializer of initializers ?? []) {
			const initKey = getNarrowingKey(initializer);
			if (!initKey) {
				continue;
			}
			if (isProperPathPrefix(initKey, path)) {
				derived.push(`${candidate}${path.slice(initKey.length)}`);
			}
			if (isProperPathPrefix(candidate, path)) {
				derived.push(`${initKey}${path.slice(candidate.length)}`);
			}
		}
	}
	return derived;
};

export const isPathMutated = (path, context) => {
	if (!path) {
		return false;
	}
	const candidates = collectAliasPaths(path, context);
	return [...context.mutatedPaths].some((mutated) => {
		return candidates.some((candidate) => {
			return isPathPrefix(mutated, candidate);
		});
	});
};

// A closure defined before a narrowing region can still mutate the receiver
// when it is called inside the region: `const clear = () => { reading.value =
// null }` captures `reading` from its enclosing scope. Calls are analyzed by
// the name they bind, so the checker records, for every named function, the
// paths it writes without declaring them locally. A call to such a function
// (or passing it as a callback) escapes the receiver and invalidates its paths.
//
// An alias binding can be assigned more than once (`let alias = fallback;
// alias = reading`), so each name keeps every candidate path it may hold. A
// write through the alias connects to all of them; any assignment whose value
// cannot be traced to a path marks the alias as unknown, which widens the write
// to a wildcard instead of dropping it as a local.
const createAliasEntry = () => {
	return { keys: new Set(), unknown: false };
};

const getAliasEntry = (aliases, name) => {
	let entry = aliases.get(name);
	if (!entry) {
		entry = createAliasEntry();
		aliases.set(name, entry);
	}
	return entry;
};

const collectAliasValueKeys = (value) => {
	const keys = collectCompositeNarrowingKeys(value, []);
	return keys;
};

// A value whose storage cannot be traced to a path widens the alias to a
// wildcard. A call may return any handle; a conditional/logical selection is
// untraceable as soon as either of its branches is.
const isUntraceableAliasValue = (value) => {
	const unwrapped = unwrapNarrowingSyntax(value);
	if (!unwrapped) {
		return false;
	}
	if (unwrapped.type === AST_NODE.callExpression) {
		return true;
	}
	if (unwrapped.type === AST_NODE.conditionalExpression) {
		return (
			isUntraceableAliasValue(unwrapped.consequent) ||
			isUntraceableAliasValue(unwrapped.alternate)
		);
	}
	if (
		unwrapped.type === AST_NODE.binaryExpression &&
		SELECTION_OPERATORS.has(unwrapped.operator)
	) {
		return (
			isUntraceableAliasValue(unwrapped.left) ||
			isUntraceableAliasValue(unwrapped.right)
		);
	}
	return false;
};

// A binding annotated with a primitive type (or a union of primitives) cannot
// hold an object handle, so a call in its initializer cannot alias a receiver:
// `const incoming: u8 | null = port.read()` is a value copy. When the annotation
// is absent or denotes an object, a call may return a handle and is treated as
// an unknown alias (fail-closed).
export const hasPrimitiveAliasAnnotation = (declaration) => {
	const annotation =
		declaration?.typeAnnotation ?? declaration?.id?.typeAnnotation;
	const members = annotation?.members;
	if (!members || members.length === 0) {
		return false;
	}
	return members.every((member) => {
		return member?.name === NULL_TYPE || DATA_TYPES.has(member.name);
	});
};

export const recordAliasValue = (aliases, name, value, allowUnknown) => {
	if (!name) {
		return;
	}
	const keys = collectAliasValueKeys(value);
	const untraceable = allowUnknown && isUntraceableAliasValue(value);
	// A plain write (`alias = null`, `box.field = clear`) is not an alias of a
	// path; skipping it avoids creating an empty entry that would shadow the
	// real receiver alias on the same path.
	if (keys.length === 0 && !untraceable) {
		return;
	}
	const entry = getAliasEntry(aliases, name);
	for (const key of keys) {
		entry.keys.add(key);
	}
	// Fail-closed: a later assignment to an untraceable value widens the alias
	// even when an earlier assignment already contributed candidate paths.
	// Dropping the unknown value because a candidate exists would let a write
	// through the alias miss the storage the call actually returned.
	if (untraceable) {
		entry.unknown = true;
	}
};

// Expand a written path through the alias bindings it may denote. Resolution is
// a worklist over every candidate the alias can hold. Reaching the depth limit
// or a cycle means the final storage cannot be proven, so the caller widens to a
// wildcard instead of keeping a partial path.
// The alias entry that applies to a path: an alias can be bound to a whole
// member path (`box.reader = reading`), so the longest matching prefix wins.
const findAliasEntry = (aliases, path) => {
	const parts = path.split(NARROWING_PATH_SEPARATOR);
	for (let length = parts.length; length > 0; length -= 1) {
		const prefix = parts.slice(0, length).join(NARROWING_PATH_SEPARATOR);
		// A multi-segment entry equal to the written path is the assignment
		// target itself (`target.run = clear`), not an alias to follow for that
		// same write; only proper prefixes rewrite a write to another storage.
		if (prefix === path && parts.length > 1) {
			continue;
		}
		const entry = aliases.get(prefix);
		if (entry) {
			return { prefix, entry };
		}
	}
	return null;
};

export const resolveAliasKeys = (key, aliases) => {
	const resolvedKeys = new Set();
	let unknown = false;
	if (!key) {
		return { keys: resolvedKeys, unknown };
	}
	if (!aliases || aliases.size === 0) {
		resolvedKeys.add(key);
		return { keys: resolvedKeys, unknown };
	}
	const visited = new Set();
	const pending = [{ path: key, depth: 0 }];
	while (pending.length > 0) {
		const current = pending.pop();
		if (current.depth >= MAX_ALIAS_RESOLVE_DEPTH) {
			unknown = true;
			continue;
		}
		const match = findAliasEntry(aliases, current.path);
		if (!match) {
			resolvedKeys.add(current.path);
			continue;
		}
		if (match.entry.unknown) {
			unknown = true;
		}
		if (match.entry.keys.size === 0) {
			resolvedKeys.add(current.path);
			continue;
		}
		for (const base of match.entry.keys) {
			const next = `${base}${current.path.slice(match.prefix.length)}`;
			if (visited.has(next)) {
				unknown = true;
				continue;
			}
			visited.add(next);
			pending.push({ path: next, depth: current.depth + 1 });
		}
	}
	return { keys: resolvedKeys, unknown };
};

export const addFunctionWriteKey = (key, boundNames, keys, aliases) => {
	if (!key) {
		return;
	}
	const resolved = resolveAliasKeys(key, aliases);
	if (resolved.unknown) {
		keys.add(WILDCARD_WRITE_KEY);
		return;
	}
	for (const path of resolved.keys) {
		const rootName = getPathRoot(path);
		if (!rootName || boundNames.has(rootName)) {
			continue;
		}
		keys.add(path);
	}
};
