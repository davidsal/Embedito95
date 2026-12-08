import { AST_NODE, DATA_TYPE, ERROR_CODE } from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import {
	collectAsyncDeclarations,
	collectInlineTimers,
	collectInlineWrappers,
} from "../strategy-shared/async-inline-timers.js";
import { parseAsyncTaskType } from "./async-task-type.js";
import { resolveCheckExpressionType } from "./comparisons.js";
import { collectFunctionDeclarations } from "./declaration-accessors.js";
import {
	findFunctionReferenceSignature,
	findReferencedFunctionExpression,
} from "./expression-objects.js";
import { COMPARISON_OPERATORS } from "./types.js";
import { walk } from "./walk.js";

// `void` is the absence of a value. A call to a function that returns nothing is
// a statement, not an expression: passing its result as an argument or using it
// as an operand would emit C++ that `avr-g++` rejects with "invalid use of void
// expression". The checker reports it at the argument/operation instead.

// A local arrow with a `return <value>` has a value type, even when the
// project-wide inference could not resolve it (for example, a member read over a
// local object type during the early type-collection pass). Such a function is
// never treated as `void`, so an argument never gets a false positive.
const hasValuedReturn = (functionExpression) => {
	let found = false;
	walk(functionExpression.body, {
		enter: (node) => {
			if (found) {
				return false;
			}
			if (node.type === AST_NODE.returnStatement && node.argument) {
				found = true;
				return false;
			}
			return undefined;
		},
	});
	return found;
};

const collectLocalFunctionExpressions = (ast) => {
	const functions = new Map();
	for (const { declaration } of collectFunctionDeclarations(ast)) {
		const name = declaration.id?.name;
		if (name) {
			functions.set(name, declaration.init);
		}
	}
	return functions;
};

const isDefinitiveVoidFunction = (functionExpression) => {
	// An `async` function returns a task handle, never `void`: calling it as an
	// argument/operand must not be reported as using a void expression.
	if (functionExpression?.async === true) {
		return false;
	}
	if (functionExpression?.returnType?.name) {
		return functionExpression.returnType.name === DATA_TYPE.void;
	}
	return !hasValuedReturn(functionExpression);
};

// A function-typed binding (a parameter or a local annotated `() => void`) holds
// a function whose body is not visible at the call site. Its annotation still
// declares the return type, so resolve the reference signature by lexical scope.
// An `async` arrow always yields a task handle: it is never treated as `void`,
// even though its body has no valued `return` and the inference reports `void`.
const resolveFunctionTypeReturn = (state, callNode) => {
	const name = callNode.callee.name;
	const signature = findFunctionReferenceSignature(
		state.ast,
		name,
		(referenceName, location) => {
			return state.variableTypes.resolve(referenceName, location);
		},
		state.resolveCallType,
		state.wordSize,
		state.objectTypes,
		(referenceName) => {
			return state.functionDefinitions[
				state.resolveImportedName(referenceName)
			];
		},
		callNode.callee.loc,
	);
	if (!signature?.returnType) {
		return null;
	}
	if (signature.returnType !== DATA_TYPE.void) {
		return signature.returnType;
	}
	const referenced = findReferencedFunctionExpression(
		state.ast,
		name,
		callNode.callee.loc,
	);
	return referenced?.async === true ? null : signature.returnType;
};

const isDefinitiveVoidCall = (state, callNode, localFunctions) => {
	const calleeType = callNode?.callee?.type;
	if (calleeType === AST_NODE.identifier) {
		const name = callNode.callee.name;
		const local = localFunctions.get(name);
		if (local) {
			return isDefinitiveVoidFunction(local);
		}
		const functionTypeReturn = resolveFunctionTypeReturn(state, callNode);
		if (functionTypeReturn) {
			return functionTypeReturn === DATA_TYPE.void;
		}
		return (
			resolveCheckExpressionType(state.context, callNode) === DATA_TYPE.void
		);
	}
	// A method call (`holder.run()`) exposes its return type through the receiver
	// type, so `resolveCheckExpressionType` resolves it like any other call.
	if (calleeType === AST_NODE.memberExpression) {
		return (
			resolveCheckExpressionType(state.context, callNode) === DATA_TYPE.void
		);
	}
	return false;
};

// A local async function declared with a valued `return` (or a non-void
// annotation) produces a task payload, even when the project-wide inference
// could not resolve it. Such a function is never treated as yielding `void`.
const asyncYieldsVoid = (functionExpression) => {
	if (functionExpression?.returnType?.name) {
		return functionExpression.returnType.name === DATA_TYPE.void;
	}
	return !hasValuedReturn(functionExpression);
};

// An `await` of a core timer is lowered to a plain `null` value (the timer
// reports progress through the task state), so it is a real value, never
// `void`. Same for wrappers that forward their only parameter to a core timer.
// `collectInlineAwaitNames` mirrors the async lowering's inline set.
const collectInlineAwaitNames = (ast) => {
	const localAsyncNames = new Set(
		collectAsyncDeclarations(ast, "").map((declaration) => {
			return declaration.name;
		}),
	);
	const inlineTimers = collectInlineTimers(ast, localAsyncNames);
	const inlineWrappers = collectInlineWrappers(ast, inlineTimers);
	return new Set([...inlineTimers.keys(), ...inlineWrappers.keys()]);
};

// `await task` yields the task payload. Awaiting an `AsyncTask` with no payload
// (`AsyncTask` or `AsyncTask<void>`) produces no value, so using it as an
// argument/array element is the same `void` misuse. A task with a real payload
// (`AsyncTask<i16>`) is a value and must not be reported.
const isVoidAwaitExpression = (
	state,
	awaitNode,
	localFunctions,
	inlineAwaitNames,
) => {
	const argument = awaitNode.argument;
	if (
		argument?.type === AST_NODE.callExpression &&
		argument.callee?.type === AST_NODE.identifier
	) {
		const name = argument.callee.name;
		if (inlineAwaitNames.has(name)) {
			return false;
		}
		const local = localFunctions.get(name);
		if (local) {
			return local.async === true && asyncYieldsVoid(local);
		}
	}
	const argumentType = resolveCheckExpressionType(state.context, argument);
	const parsed = parseAsyncTaskType(argumentType);
	if (!parsed) {
		return false;
	}
	return !parsed.argumentType || parsed.argumentType === DATA_TYPE.void;
};

const isVoidExpression = (state, node, localFunctions, inlineAwaitNames) => {
	if (node?.type === AST_NODE.parenthesizedExpression) {
		return isVoidExpression(
			state,
			node.expression,
			localFunctions,
			inlineAwaitNames,
		);
	}
	if (node?.type === AST_NODE.awaitExpression) {
		return isVoidAwaitExpression(state, node, localFunctions, inlineAwaitNames);
	}
	return (
		node?.type === AST_NODE.callExpression &&
		isDefinitiveVoidCall(state, node, localFunctions)
	);
};

const checkVoidArguments = (state, node, localFunctions, inlineAwaitNames) => {
	for (const argument of node.arguments ?? []) {
		if (!isVoidExpression(state, argument, localFunctions, inlineAwaitNames)) {
			continue;
		}
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.voidArgument,
				params: {},
				location: argument.loc,
			}),
		);
	}
};

// A `void` call cannot be an array literal element either: the element type is
// inferred from the (absent) value, which would emit an invalid element. The
// diagnostic anchors on the offending element, like an argument.
const checkVoidArrayElements = (
	state,
	node,
	localFunctions,
	inlineAwaitNames,
) => {
	for (const element of node.elements ?? []) {
		if (!isVoidExpression(state, element, localFunctions, inlineAwaitNames)) {
			continue;
		}
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.voidArgument,
				params: {},
				location: element.loc,
			}),
		);
	}
};

const checkVoidComparisonOperands = (
	state,
	node,
	localFunctions,
	inlineAwaitNames,
) => {
	if (!COMPARISON_OPERATORS.has(node.operator)) {
		return;
	}
	for (const operand of [node.left, node.right]) {
		if (!isVoidExpression(state, operand, localFunctions, inlineAwaitNames)) {
			continue;
		}
		state.errors.push(
			makeDiagnostic({
				code: ERROR_CODE.voidComparison,
				params: { operator: node.operator },
				location: node.loc,
			}),
		);
	}
};

export const checkVoidValueUsage = (state) => {
	const localFunctions = collectLocalFunctionExpressions(state.ast);
	const inlineAwaitNames = collectInlineAwaitNames(state.ast);
	walk(state.ast, {
		enter: (node) => {
			if (node.type === AST_NODE.callExpression) {
				checkVoidArguments(state, node, localFunctions, inlineAwaitNames);
				return;
			}
			if (node.type === AST_NODE.binaryExpression) {
				checkVoidComparisonOperands(
					state,
					node,
					localFunctions,
					inlineAwaitNames,
				);
				return;
			}
			if (node.type === AST_NODE.arrayLiteral) {
				checkVoidArrayElements(state, node, localFunctions, inlineAwaitNames);
			}
		},
	});
};
