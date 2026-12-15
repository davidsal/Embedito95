import {
	parseArrayType,
	resolveArrayMethod,
	resolveMethodCallReturnType,
	resolveReceiverType,
} from "../checker/index.js";
import { AST_NODE } from "../constants.js";
import {
	renderCallArguments,
	renderMethodArguments,
	resolveCallSignature,
	resolveSignatureParamDefaults,
	resolveSignatureParamTypes,
} from "./call-arguments.js";
import { renderExpression } from "./expression.js";

const FREE_METHOD_RECEIVER_TEMP_PREFIX = "_e95_receiver";

// The binding visible at the call site, if any. A value binding (a parameter,
// an alias or a data variable) shadows an import; a local function declaration is
// still a binding, but it carries its own parameter metadata, so it must not be
// treated like a shadowed import.
const resolveVisibleBinding = (name, node, context) => {
	return context.resolveVisibleReferenceBinding?.(name, node?.loc) ?? null;
};

const suppressesLibraryBinding = (binding) => {
	return Boolean(binding) && !binding.functionExpression;
};

// Returns null when a value binding shadows the imported callee, so the renderer
// keeps the local C++ name and the local signature.
const resolveImportedCalleeName = (name, node, context) => {
	if (suppressesLibraryBinding(resolveVisibleBinding(name, node, context))) {
		return null;
	}
	return context.resolveImportedName?.(name) ?? name;
};

// Derive the temporary from the call site so two nested temporary receivers in
// the same expression do not shadow each other.
const makeFreeMethodReceiverTempName = (node) => {
	const line = node.loc?.start?.line ?? 0;
	const column = node.loc?.start?.column ?? 0;
	return `${FREE_METHOD_RECEIVER_TEMP_PREFIX}_${line}_${column}`;
};

const resolveContextReceiverType = (node, context) => {
	return resolveReceiverType(
		node,
		context.resolveNameType,
		context.resolveCallType,
		context.wordSize,
		context.objectTypes,
		{
			selfType: context.selfType ?? null,
			isObjectHandle: context.isObjectHandle,
		},
	);
};

const resolveMethodParamTypes = (methodName, receiverType, context) => {
	const arrayType = receiverType ? parseArrayType(receiverType) : null;
	if (arrayType) {
		const method = resolveArrayMethod(methodName, arrayType.elementType);
		return method ? method.params.map((param) => param.type) : null;
	}
	const method = receiverType
		? context.objectTypes?.[receiverType]?.methods?.[methodName]
		: null;
	return method?.params ? method.params.map((param) => param.type) : null;
};

const renderFreeObjectMethodCall = (
	methodName,
	receiverExpression,
	args,
	receiverType,
	context,
) => {
	const namespace = context.importNamespaces?.get(receiverType);
	const prefix = namespace ? `${namespace}::` : "";
	return `${prefix}${methodName}(${[receiverExpression, args].filter(Boolean).join(", ")})`;
};

const resolveLibraryNamespaceObject = (node, context) => {
	if (node?.type !== AST_NODE.identifier) {
		return null;
	}
	if (resolveVisibleBinding(node.name, node, context)) {
		return null;
	}
	const originalName = context.resolveImportedName?.(node.name) ?? node.name;
	if (!context.importNamespaces?.has(node.name)) {
		return null;
	}
	return context.libraryNamespaceObjects?.get(originalName) ?? null;
};

const unwrapParenthesizedReceiver = (node) => {
	return node?.type === AST_NODE.parenthesizedExpression
		? unwrapParenthesizedReceiver(node.expression)
		: node;
};

// A free method binds its handle by reference, so only an lvalue receiver can
// be passed directly. Calls, casts and conditionals with a non-lvalue branch
// produce a temporary.
const isAddressableReceiver = (node) => {
	const receiver = unwrapParenthesizedReceiver(node);
	if (!receiver) {
		return false;
	}
	if (
		receiver.type === AST_NODE.identifier ||
		receiver.type === AST_NODE.thisExpression
	) {
		return true;
	}
	if (
		receiver.type === AST_NODE.memberExpression ||
		receiver.type === AST_NODE.indexExpression
	) {
		return isAddressableReceiver(receiver.object);
	}
	if (receiver.type === AST_NODE.conditionalExpression) {
		return (
			isAddressableReceiver(receiver.consequent) &&
			isAddressableReceiver(receiver.alternate)
		);
	}
	return false;
};

const isTemporaryReceiver = (node) => {
	return !isAddressableReceiver(node);
};

const renderTemporaryReceiverSource = (node, context, lines) => {
	const receiver = unwrapParenthesizedReceiver(node);
	return receiver.type === AST_NODE.asExpression
		? renderExpression(receiver.expression, context, lines)
		: renderExpression(node, context, lines);
};

// A free method takes the handle by reference, so it cannot bind a temporary
// (e.g. the result of `makeCounter(5)`). Bind it to a local first; the copy is a
// handle copy, so it still shares the same storage.
const renderTemporaryFreeMethodCall = (
	node,
	methodName,
	args,
	receiverType,
	context,
	lines,
) => {
	const receiverSource = renderTemporaryReceiverSource(node, context, lines);
	const temporaryName = makeFreeMethodReceiverTempName(node);
	const call = renderFreeObjectMethodCall(
		methodName,
		temporaryName,
		args,
		receiverType,
		context,
	);
	const capture = context.getCurrentFunctionName?.() ? "[&]" : "[]";
	return `(${capture}() { auto ${temporaryName} = ${receiverSource}; return ${call}; })()`;
};

export const renderCallExpression = (node, context, lines) => {
	const calleeName = node.callee?.name;
	// A value binding that shadows an import must not inherit the library's
	// parameter metadata; the local signature wins. A local function declaration
	// keeps its own metadata (already present in `libParamTypes`).
	const shadowedImport =
		Boolean(calleeName) &&
		suppressesLibraryBinding(
			resolveVisibleBinding(calleeName, node.callee, context),
		);
	const paramTypes =
		calleeName && !shadowedImport ? context.libParamTypes?.[calleeName] : null;
	const paramDefaults =
		calleeName && !shadowedImport
			? context.libParamDefaults?.[calleeName]
			: null;

	if (node.callee?.type === AST_NODE.identifier && calleeName) {
		const originalName = resolveImportedCalleeName(
			calleeName,
			node.callee,
			context,
		);
		const factoryType = calleeName
			? context.closureFactoryTypes?.get(calleeName)
			: null;
		if (factoryType) {
			const args = renderCallArguments(
				node,
				paramTypes,
				paramDefaults,
				false,
				context,
				lines,
			);
			const namespace = context.importNamespaces?.get(calleeName);
			return `${namespace ? `${namespace}::` : ""}${originalName}(${args})`;
		}
	}

	if (node.callee?.type === AST_NODE.memberExpression) {
		const methodName = node.callee.property?.name;
		const receiverNode = node.callee.object;
		const namespaceObject = resolveLibraryNamespaceObject(
			receiverNode,
			context,
		);
		if (namespaceObject) {
			const args = renderMethodArguments(node, context, lines);
			return `${namespaceObject}::${methodName}(${args})`;
		}
		if (receiverNode?.type === AST_NODE.thisExpression) {
			const args = renderMethodArguments(node, context, lines);
			if (context.isPlainFunction) {
				return `${methodName}(${args})`;
			}
			return `${methodName}(${["self", args].filter(Boolean).join(", ")})`;
		}
		const receiverType = resolveContextReceiverType(receiverNode, context);
		const isObjectMethod = Boolean(
			receiverType &&
				resolveMethodCallReturnType(
					receiverType,
					methodName,
					context.objectTypes,
				),
		);
		if (isObjectMethod) {
			const args = renderMethodArguments(
				node,
				context,
				lines,
				resolveMethodParamTypes(methodName, receiverType, context),
			);
			// A shared closure's (or a plain handle type's) methods are free
			// functions over the handle, so `obj.method(args)` becomes
			// `method(obj, args)`; a library-shared closure additionally prefixes
			// the library namespace. A CALLBACK RECORD handle keeps a real member
			// call, but through the handle (`obj->method(args)`); class-form
			// closures use `.`.
			if (context.usesFreeObjectMethods?.(receiverType)) {
				if (isTemporaryReceiver(receiverNode)) {
					return renderTemporaryFreeMethodCall(
						receiverNode,
						methodName,
						args,
						receiverType,
						context,
						lines,
					);
				}
				return renderFreeObjectMethodCall(
					methodName,
					renderExpression(receiverNode, context, lines),
					args,
					receiverType,
					context,
				);
			}
			const receiver = renderExpression(receiverNode, context, lines);
			if (context.isObjectHandle?.(receiverType)) {
				return `${receiver}->${methodName}(${args})`;
			}
			return `${receiver}.${methodName}(${args})`;
		}
	}

	const signature = calleeName
		? resolveCallSignature(node, calleeName, context)
		: null;
	const resolvedParamTypes = resolveSignatureParamTypes(signature);
	const resolvedParamDefaults = resolveSignatureParamDefaults(signature);
	const definition = calleeName
		? context.libFunctionDefinitions?.[calleeName]
		: null;
	const overloadedCallee = (definition?.signatures?.length ?? 0) > 1;
	// An overloaded callee can hold two same-rank integer signatures (i32 and
	// u32) under one name, so every integer argument spells out the selected
	// parameter type to keep the generated C++ call unambiguous.

	return `${renderExpression(node.callee, context, lines)}(${renderCallArguments(
		node,
		resolvedParamTypes ?? paramTypes,
		resolvedParamDefaults ?? paramDefaults,
		Boolean(signature),
		context,
		lines,
		overloadedCallee,
	)})`;
};
