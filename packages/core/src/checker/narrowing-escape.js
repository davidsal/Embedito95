import { AST_NODE } from "../constants.js";
import {
	aliasKeyEscapesPath,
	collectCompositeNarrowingKeys,
	getNarrowingKey,
	SELECTION_OPERATORS,
	unwrapNarrowingSyntax,
	writeKeyEscapesPath,
} from "./narrowing.js";
import {
	collectReturnKeys,
	functionWritesPath,
} from "./narrowing-function-effects.js";
import {
	collectFunctionAliases,
	collectFunctionBoundNames,
} from "./narrowing-function-scope.js";
import {
	collectObjectLiterals,
	resolveFunctionReference,
} from "./narrowing-references.js";
import { unwrapParentheses } from "./types.js";

// A call can mutate the object it receives: `clear(reading)` or
// `reading.clear()` may set `reading.value` to null from inside the callee,
// because `Object<T>` is passed as a shared handle. The root receiver that
// appears as a (proper) prefix of a narrowed path in the callee position or in
// any argument therefore invalidates that path. Passing the narrowed leaf itself
// (`take(reading.value)`) is a value copy and does not.
export const callMutatesPath = (node, name, analysis) => {
	if (node?.type !== AST_NODE.callExpression) {
		return false;
	}
	const callee = node.callee;
	const calleeReceiver =
		callee?.type === AST_NODE.memberExpression ? callee.object : callee;
	const receiverKeys = [getNarrowingKey(calleeReceiver)];
	for (const argument of node.arguments ?? []) {
		collectCompositeNarrowingKeys(argument, receiverKeys);
		// A helper that returns the receiver it was given hands out the same
		// alias: `kill(identity(getReader()))` forwards `getReader()`'s root to
		// `kill`, so the argument's return keys escape like a direct copy.
		receiverKeys.push(...collectCallReturnKeys(argument, analysis));
	}
	if (
		receiverKeys.some((key) => {
			return key && aliasKeyEscapesPath(key, name);
		})
	) {
		return true;
	}
	return callRunsCapturedWrite(node, name, analysis);
};

// Function values stored in an object literal that is passed to a call. The
// callee may invoke any of them, so an argument such as `invoke(holder)` where
// `holder.run` resolves to a tracked writer is an escape even though the
// argument itself is not a function.
const collectObjectMemberReferences = (node, context, references) => {
	const literals = collectObjectLiterals(node, context, new Set(), []);
	for (const literal of literals) {
		for (const property of literal.properties ?? []) {
			const value = unwrapParentheses(property?.value);
			if (!value) {
				continue;
			}
			if (value.type === AST_NODE.functionExpression) {
				references.push({ inlineFunction: value });
				continue;
			}
			const reference = resolveFunctionReference(value, context);
			if (reference) {
				references.push(reference);
			}
		}
	}
	return references;
};

const callRunsCapturedWrite = (node, name, analysis) => {
	const capturedWrites = analysis?.capturedWrites;
	const context = analysis?.context;
	if (!capturedWrites || !context) {
		return false;
	}
	const references = [];
	const calleeReference = resolveFunctionReference(node.callee, context);
	if (calleeReference) {
		references.push(calleeReference);
	}
	for (const argument of node.arguments ?? []) {
		const reference = resolveFunctionReference(argument, context);
		if (reference) {
			references.push(reference);
		}
		collectObjectMemberReferences(argument, context, references);
	}
	return references.some((reference) => {
		if (reference.inlineFunction) {
			return functionWritesPath(reference.inlineFunction, name, context);
		}
		// A function value whose concrete function is unknown (callback
		// parameter, local of function type, function-typed field) may run a
		// tracked writer: treat the call as an escape.
		if (reference.unknown) {
			return true;
		}
		const writeKeys = capturedWrites.get(reference.name);
		if (!writeKeys) {
			return false;
		}
		for (const writeKey of writeKeys) {
			if (writeKeyEscapesPath(writeKey, name)) {
				return true;
			}
		}
		return false;
	});
};

// Return keys of an inline closure (`{ read: () => { return reading } }`). The
// named-function analysis only indexes declarations, so a closure stored in an
// object field or passed inline is analyzed on the spot: its return keys are the
// aliases it hands out, and a returned parameter forwards its call-site
// argument, exactly like a named function.
const collectInlineFunctionReturns = (functionNode, analysis) => {
	const keys = [];
	const returnedParams = [];
	const context = analysis?.context;
	if (!context) {
		return { keys, returnedParams };
	}
	const boundNames = new Set();
	for (const parameter of functionNode.params ?? []) {
		if (parameter?.name) {
			boundNames.add(parameter.name);
		}
	}
	collectFunctionBoundNames(functionNode.body, boundNames);
	const aliases = collectFunctionAliases(functionNode.body, new Map());
	const returnedCallNames = new Set();
	const returnedParamsSet = new Set();
	const parameterNames = (functionNode.params ?? []).map((parameter) => {
		return parameter?.name ?? null;
	});
	for (const key of collectReturnKeys(
		functionNode.body,
		context,
		boundNames,
		new Set(),
		returnedCallNames,
		aliases,
		parameterNames,
		returnedParamsSet,
	)) {
		keys.push(key);
	}
	// A returned call to a named helper forwards that helper's return keys, so
	// `read: () => getReader()` still hands out the receiver.
	for (const returnedCallName of returnedCallNames) {
		for (const key of analysis?.returnedKeys?.get(returnedCallName) ?? []) {
			keys.push(key);
		}
	}
	for (const index of returnedParamsSet) {
		returnedParams.push(index);
	}
	return { keys, returnedParams };
};

// Copying a receiver (or one of its ancestor paths) into a new binding creates
// an alias over the same shared handle: writes through the alias mutate the
// narrowed storage, so the narrowing must end at the copy. Copying the narrowed
// leaf itself (`const value = reading.value`) is a value copy and is safe.
// A helper that returns its own parameter forwards the alias of its argument:
// `identity(getReader())` hands out whatever `getReader()` returned, so the
// argument's return keys are propagated through the call chain.
export const collectCallReturnKeys = (node, analysis, visited = new Set()) => {
	const unwrapped = unwrapNarrowingSyntax(node);
	if (!unwrapped) {
		return [];
	}
	const context = analysis?.context;
	const returnedKeys = analysis?.returnedKeys;
	if (!context || !returnedKeys) {
		return [];
	}
	// A call selected by a conditional or logical expression is still made: the
	// receiver it returns escapes through whichever branch runs.
	if (unwrapped.type === AST_NODE.conditionalExpression) {
		return [
			...collectCallReturnKeys(unwrapped.consequent, analysis, visited),
			...collectCallReturnKeys(unwrapped.alternate, analysis, visited),
		];
	}
	if (
		unwrapped.type === AST_NODE.binaryExpression &&
		SELECTION_OPERATORS.has(unwrapped.operator)
	) {
		return [
			...collectCallReturnKeys(unwrapped.left, analysis, visited),
			...collectCallReturnKeys(unwrapped.right, analysis, visited),
		];
	}
	if (unwrapped.type !== AST_NODE.callExpression) {
		return [];
	}
	if (visited.has(unwrapped)) {
		return [];
	}
	visited.add(unwrapped);
	const reference = resolveFunctionReference(unwrapped.callee, context);
	if (!reference || reference.unknown) {
		return [];
	}
	let returnedKeyList = [];
	let returnedParams = null;
	if (reference.inlineFunction) {
		const inline = collectInlineFunctionReturns(
			reference.inlineFunction,
			analysis,
		);
		returnedKeyList = inline.keys;
		returnedParams = inline.returnedParams;
	} else {
		returnedKeyList = [...(returnedKeys.get(reference.name) ?? [])];
		returnedParams = analysis?.returnedParams?.get(reference.name);
	}
	const keys = [...returnedKeyList];
	if (returnedParams) {
		for (const index of returnedParams) {
			const argument = unwrapped.arguments?.[index];
			keys.push(...collectCompositeNarrowingKeys(argument, []));
			keys.push(...collectCallReturnKeys(argument, analysis, visited));
		}
	}
	return keys;
};
