import {
	ASYNC_ADD_SUFFIX,
	ASYNC_HANDLER_SUFFIX,
	ASYNC_TYPE_SUFFIX,
	toAsyncTypeName,
	toHandlerFunctionName,
	toHandlerPropertyName,
	toUpperSnakeCase,
} from "./async-constants.js";
import {
	buildAddWrappers,
	buildHandleTypeNodes,
	findTypeInsertionIndex,
} from "./async-declarations.js";

const capitalizeFirst = (name) => {
	return name.charAt(0).toUpperCase() + name.slice(1);
};

export const makeHandlePrefix = (name) => {
	if (!name) {
		return "";
	}
	return name.replace(/[^A-Za-z0-9]/g, "");
};

export const buildHandleNames = (prefix, name) => {
	if (!prefix) {
		return {
			handlerName: toHandlerFunctionName(name),
			typeName: toAsyncTypeName(name),
			addName: `_${name}${ASYNC_ADD_SUFFIX}`,
			memberName: toUpperSnakeCase(name),
			handlerProperty: toHandlerPropertyName(name),
		};
	}
	const capitalized = capitalizeFirst(name);
	const capitalizedPrefix = capitalizeFirst(prefix);
	return {
		handlerName: `_${prefix}${capitalized}${ASYNC_HANDLER_SUFFIX}`,
		typeName: `_${capitalizedPrefix}${capitalized}${ASYNC_TYPE_SUFFIX}`,
		addName: `_${prefix}${capitalized}${ASYNC_ADD_SUFFIX}`,
		memberName: `${toUpperSnakeCase(prefix)}_${toUpperSnakeCase(name)}`,
		handlerProperty: `${prefix}${capitalized}${ASYNC_HANDLER_SUFFIX}`,
	};
};

export const insertHandleTypes = (
	unit,
	handles,
	sourceLineCount,
	lineOffset,
) => {
	if (handles.length === 0) {
		return;
	}
	const nodes = buildHandleTypeNodes(handles, sourceLineCount, lineOffset);
	if (!unit.isEntry) {
		for (const node of nodes) {
			node.export = true;
		}
	}
	const insertIndex = findTypeInsertionIndex(unit.ast);
	unit.ast.body.splice(insertIndex, 0, ...nodes);
};

export const insertHandleWrappers = (
	unit,
	handles,
	objectTypes,
	referencedNames,
) => {
	if (handles.length === 0) {
		return;
	}
	const statements = buildAddWrappers(
		handles,
		[],
		objectTypes,
		referencedNames,
	);
	if (!unit.isEntry) {
		for (const statement of statements) {
			statement.export = true;
		}
	}
	const firstHandle = handles[0]?.statement;
	const insertIndex = firstHandle
		? unit.ast.body.indexOf(firstHandle)
		: findTypeInsertionIndex(unit.ast);
	unit.ast.body.splice(insertIndex, 0, ...statements);
};
