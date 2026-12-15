import { collectReferencedNames } from "../checker/index.js";
import { tokenize } from "../lexer/index.js";
import { parse } from "../parser/index.js";
import { rewriteAsyncCallsToTargets } from "./async-call-rewrite.js";
import {
	collectImportedNames,
	collectLibraryAsync,
	parseLibraries,
} from "./async-collect.js";
import { ASYNC_TYPE_LINE_OFFSET } from "./async-constants.js";
import {
	buildAddTaskStatement,
	buildAddWrappers,
	injectAsyncDeclarations,
} from "./async-declarations.js";
import {
	appendEventLoopCallToMain,
	buildEventLoopProgramNodes,
	injectTaskQueue,
} from "./async-event-loop.js";
import { pruneUnusedImports } from "./async-imports.js";
import { mergeLibraryImports } from "./async-imports-merge.js";
import {
	insertHandleTypes,
	insertHandleWrappers,
} from "./async-project-handles.js";
import {
	addGeneratedModuleImports,
	addTimerHelperImports,
	collectTimerHelperImports,
	installSharedImports,
	pruneUnitImports,
} from "./async-project-imports.js";
import {
	buildUnitContexts,
	prepareUnitMetadata,
} from "./async-project-metadata.js";
import {
	buildUnitAsyncMaps,
	collectReturnAliases,
	desugarUnitDeclarations,
} from "./async-project-units.js";
import {
	formatAsyncIntermediate,
	formatMainIntermediate,
} from "./async-spacing.js";

const allHandles = (units, libraryHandles) => {
	return [
		...units.flatMap((unit) => {
			return unit.handles;
		}),
		...libraryHandles,
	];
};

const buildSharedAsyncProgram = ({
	units,
	libraries,
	options,
	globalReferencedNames,
	objectTypes,
	combinedReturnTypes,
	combinedAsyncNames,
	combinedAsyncParams,
	combinedImported,
	projectSourceLineCount,
}) => {
	const synthesizedComments = [];
	const { handles: libraryHandles, importNodes } = collectLibraryAsync(
		libraries,
		projectSourceLineCount + ASYNC_TYPE_LINE_OFFSET,
		combinedImported,
		combinedReturnTypes,
		combinedAsyncNames,
		combinedAsyncParams,
	);
	const { tokens: emptyTokens } = tokenize("");
	const sharedAst = parse(emptyTokens).ast;
	const everyHandle = allHandles(units, libraryHandles);
	const declarations = injectAsyncDeclarations(
		sharedAst,
		everyHandle,
		projectSourceLineCount,
		{
			typeHandles: libraryHandles,
		},
	);
	if (everyHandle.length > 0) {
		injectTaskQueue(
			sharedAst,
			everyHandle,
			projectSourceLineCount,
			declarations.insertIndex,
		);
	}
	const addTaskStatement = buildAddTaskStatement(projectSourceLineCount);
	const libraryWrappers = buildAddWrappers(
		libraryHandles,
		synthesizedComments,
		objectTypes,
		globalReferencedNames,
	);
	sharedAst.body.push(addTaskStatement, ...libraryWrappers);
	sharedAst.body.push(
		...libraryHandles.map((handle) => {
			return handle.statement;
		}),
	);
	const entryLikeHandles = units.flatMap((unit) => {
		return unit.handles;
	});
	const { eventLoop, handlersType } = buildEventLoopProgramNodes(
		entryLikeHandles,
		libraryHandles,
		options,
	);
	sharedAst.body.push(handlersType, eventLoop);
	mergeLibraryImports(sharedAst, importNodes);
	return { sharedAst, synthesizedComments };
};

const writeUnitCalls = (unit, targets) => {
	if (targets.size === 0) {
		return;
	}
	rewriteAsyncCallsToTargets(unit.ast, targets);
};

const collectCombinedImportedNames = (units, libraries) => {
	const combinedImported = new Set(
		units.flatMap((unit) => {
			return [...collectImportedNames(unit.ast)];
		}),
	);
	for (const library of libraries) {
		for (const name of collectImportedNames(library.ast)) {
			combinedImported.add(name);
		}
	}
	return combinedImported;
};

const combineAsyncMaps = (units, libraryTypeImports) => {
	const combinedReturnTypes = {};
	const combinedAsyncNames = new Set();
	const combinedAsyncParams = new Map();
	for (const unit of units) {
		Object.assign(combinedReturnTypes, unit.returnTypes);
		for (const name of unit.asyncFunctionNames) {
			combinedAsyncNames.add(name);
		}
		for (const [name, params] of unit.asyncParams) {
			combinedAsyncParams.set(name, params);
		}
	}
	for (const declaration of libraryTypeImports.values()) {
		combinedAsyncNames.add(declaration.name);
		combinedAsyncParams.set(declaration.name, declaration.params);
	}
	return {
		combinedReturnTypes,
		combinedAsyncNames,
		combinedAsyncParams,
	};
};

const lowerUnitDeclarations = (units) => {
	const unitReturnTypes = new Map();
	for (const unit of units) {
		const sourceLineCount = unit.source.split("\n").length;
		unitReturnTypes.set(
			unit,
			collectReturnAliases(unit, unit.returnTypes, sourceLineCount),
		);
	}
	for (const unit of units) {
		desugarUnitDeclarations(unit, unitReturnTypes.get(unit));
	}
	for (const unit of units) {
		const targets = new Map(unit.pendingCallTargets ?? []);
		for (const [name, target] of unit.asyncCallTarget ?? []) {
			targets.set(name, target);
		}
		writeUnitCalls(unit, targets);
	}
};

const insertUnitDeclarations = (units, objectTypes, globalReferencedNames) => {
	for (const unit of units) {
		const sourceLineCount = unit.source.split("\n").length;
		insertHandleTypes(
			unit,
			unit.handles,
			sourceLineCount,
			sourceLineCount + ASYNC_TYPE_LINE_OFFSET,
		);
		insertHandleWrappers(
			unit,
			unit.handles,
			objectTypes,
			globalReferencedNames,
		);
	}
};

const collectGlobalReferencedNames = (units) => {
	return new Set(
		units.flatMap((unit) => {
			return [...collectReferencedNames(unit.ast)];
		}),
	);
};

const buildModuleResults = (units, globalReferencedNames) => {
	return new Map(
		units
			.filter((unit) => {
				return !unit.isEntry;
			})
			.map((unit) => {
				return [
					unit.path,
					{
						source: formatMainIntermediate(unit.ast, unit.source),
						ast: unit.ast,
						removedExportedAsync: unit.removedExportedAsync ?? [],
						generatedExportNames: unit.handles.flatMap((handle) => {
							const names = [handle.handlerName, handle.typeName];
							if (globalReferencedNames.has(handle.addName)) {
								names.push(handle.addName);
							}
							return names;
						}),
						dependencyNamespaces: unit.dependencyNamespaces ?? new Set(),
						syntheticNamespaces: unit.syntheticNamespaces ?? new Set(),
						usesAsyncTaskModule: Boolean(unit.usesAsyncTaskModule),
					},
				];
			}),
	);
};

export const buildAsyncProjectIntermediate = ({
	entry,
	modules = [],
	librarySources = [],
	libraryTypeContext = null,
	options = {},
}) => {
	const libraries = parseLibraries(librarySources, libraryTypeContext);
	const { units } = buildUnitContexts(entry, modules, libraries);
	const combinedImported = collectCombinedImportedNames(units, libraries);
	const { objectTypes, libraryTypeImports } = prepareUnitMetadata(
		units,
		libraries,
	);
	for (const unit of units) {
		buildUnitAsyncMaps(unit);
	}
	const { combinedReturnTypes, combinedAsyncNames, combinedAsyncParams } =
		combineAsyncMaps(units, libraryTypeImports);
	lowerUnitDeclarations(units);
	appendEventLoopCallToMain(
		entry.ast,
		units.flatMap((unit) => {
			return unit.handles;
		}),
	);
	const globalReferencedNames = collectGlobalReferencedNames(units);
	insertUnitDeclarations(units, objectTypes, globalReferencedNames);
	const shared = buildSharedAsyncProgram({
		units,
		libraries,
		options,
		globalReferencedNames,
		objectTypes,
		combinedReturnTypes,
		combinedAsyncNames,
		combinedAsyncParams,
		combinedImported,
		projectSourceLineCount: entry.source.split("\n").length,
	});
	addGeneratedModuleImports(units);
	addTimerHelperImports(units, collectTimerHelperImports(libraries));
	installSharedImports(units, shared.sharedAst);
	pruneUnitImports(units);
	pruneUnusedImports(shared.sharedAst);
	const moduleResults = buildModuleResults(units, globalReferencedNames);
	const entryUnit = units.find((unit) => {
		return unit.isEntry;
	});
	return {
		main: formatMainIntermediate(entry.ast, entry.source),
		async:
			shared.sharedAst.body.length > 0
				? formatAsyncIntermediate(
						shared.sharedAst,
						shared.synthesizedComments,
						entry.source,
					)
				: null,
		entrySyntheticNamespaces: entryUnit.syntheticNamespaces ?? new Set(),
		modules: moduleResults,
	};
};
