import {
	collectFunctionDeclarations,
	getImportEffectiveName,
} from "../checker/index.js";
import { AST_NODE } from "../constants.js";
import { rebaseLines } from "./async-ast-utils.js";
import {
	ASYNC_ADD_SUFFIX,
	ASYNC_TYPE_LINE_OFFSET,
	SYNTHESIZED_LINE_OFFSET,
	SYNTHESIZED_STRIDE,
	toAsyncTypeName,
} from "./async-constants.js";
import { desugarAsyncFunction } from "./async-desugar-function.js";
import {
	collectInlineTimers,
	collectInlineWrappers,
} from "./async-inline-timers.js";
import { buildHandleNames } from "./async-project-handles.js";
import {
	applyAsyncReturnAliases,
	insertReturnAliasTypes,
} from "./async-return-aliases.js";

export const collectReturnAliases = (
	unit,
	unitReturnTypes,
	sourceLineCount,
) => {
	const functions = collectFunctionDeclarations(unit.ast).map(
		({ declaration }) => {
			return {
				name: declaration?.id?.name,
				init: declaration?.init ?? null,
			};
		},
	);
	const asyncNames = new Set(
		unit.asyncDeclarations.map((declaration) => {
			return declaration.name;
		}),
	);
	const aliased = applyAsyncReturnAliases(
		unit.ast,
		functions,
		asyncNames,
		unitReturnTypes,
	);
	insertReturnAliasTypes(
		unit.ast,
		aliased.aliases,
		sourceLineCount + ASYNC_TYPE_LINE_OFFSET,
	);
	return aliased.returnTypes;
};

export const buildUnitAsyncMaps = (unit) => {
	const asyncParams = new Map();
	const asyncFunctionNames = new Set();
	const asyncTaskTypes = new Map();
	for (const declaration of unit.asyncDeclarations) {
		asyncParams.set(declaration.name, declaration.init.params ?? []);
		asyncFunctionNames.add(declaration.name);
		asyncTaskTypes.set(
			declaration.name,
			buildHandleNames(unit.prefix, declaration.name).typeName,
		);
	}
	for (const [source, target] of unit.importTargets) {
		for (const declaration of target.asyncDeclarations) {
			if (!declaration.exported) {
				continue;
			}
			const handleNames = buildHandleNames(target.prefix, declaration.name);
			for (const statement of unit.ast.body) {
				if (
					statement.type !== AST_NODE.importDeclaration ||
					statement.source !== source
				) {
					continue;
				}
				for (const specifier of statement.specifiers ?? []) {
					if (specifier.name !== declaration.name) {
						continue;
					}
					const localName = getImportEffectiveName(specifier);
					asyncParams.set(localName, declaration.init.params ?? []);
					asyncFunctionNames.add(localName);
					asyncTaskTypes.set(localName, handleNames.typeName);
					unit.pendingCallTargets = unit.pendingCallTargets ?? new Map();
					unit.pendingCallTargets.set(localName, {
						params: declaration.init.params ?? [],
						addName: handleNames.addName,
					});
				}
			}
		}
	}
	for (const [localName, declaration] of unit.libraryAsyncImports) {
		asyncParams.set(localName, declaration.params);
		asyncFunctionNames.add(localName);
		asyncTaskTypes.set(localName, toAsyncTypeName(declaration.name));
		unit.pendingCallTargets = unit.pendingCallTargets ?? new Map();
		unit.pendingCallTargets.set(localName, {
			params: declaration.params,
			addName: `_${declaration.name}${ASYNC_ADD_SUFFIX}`,
		});
	}
	unit.asyncParams = asyncParams;
	unit.asyncFunctionNames = asyncFunctionNames;
	unit.asyncTaskTypes = asyncTaskTypes;
};

export const desugarUnitDeclarations = (unit, unitReturnTypes) => {
	const sourceLineCount = unit.source.split("\n").length;
	const inlineTimers = collectInlineTimers(
		unit.ast,
		new Set(
			unit.asyncDeclarations.map((declaration) => {
				return declaration.name;
			}),
		),
	);
	const inlineWrappers = collectInlineWrappers(unit.ast, inlineTimers);
	unit.inlineTimers = inlineTimers;
	unit.inlineWrappers = inlineWrappers;
	let declarationIndex = 0;

	for (const declaration of unit.asyncDeclarations) {
		const names = buildHandleNames(unit.prefix, declaration.name);
		const offset =
			sourceLineCount +
			SYNTHESIZED_LINE_OFFSET +
			declarationIndex * SYNTHESIZED_STRIDE;
		declarationIndex += 1;
		const desugared = desugarAsyncFunction(
			names.handlerName,
			names.typeName,
			declaration.init,
			unit.source,
			unitReturnTypes,
			unit.asyncFunctionNames,
			inlineTimers,
			inlineWrappers,
			unit.asyncParams,
			unit.variableTypes ?? null,
			unitReturnTypes[declaration.name] ?? null,
			unit.asyncTaskTypes,
		);
		declaration.declarator.id.name = names.handlerName;
		if (desugared.statement) {
			rebaseLines(desugared.statement, offset);
			declaration.declarator.init = desugared.statement.declarations[0].init;
		} else {
			declaration.init.async = false;
		}
		if (!unit.isEntry) {
			declaration.statement.export = true;
		}
		const handle = {
			statement: declaration.statement,
			name: declaration.name,
			typeName: names.typeName,
			offset,
			fields: desugared.fields,
			params: desugared.params,
			childNames: desugared.childNames,
			childType: desugared.childType,
			handlerName: names.handlerName,
			handlerReferenceName: names.handlerName,
			handlerProperty: names.handlerProperty,
			addName: names.addName,
			memberName: names.memberName,
			owner: unit.isEntry ? "entry" : "module",
			exported: declaration.exported,
		};
		unit.handles.push(handle);
		unit.asyncTaskTypes.set(declaration.name, names.typeName);
		unit.asyncCallTarget = unit.asyncCallTarget ?? new Map();
		unit.asyncCallTarget.set(declaration.name, {
			params: desugared.params,
			addName: names.addName,
		});
	}
};
