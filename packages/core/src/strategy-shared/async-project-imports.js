import {
	collectReferencedNames,
	getImportEffectiveName,
} from "../checker/index.js";
import { AST_NODE } from "../constants.js";
import { parseStatements } from "./async-ast-utils.js";
import {
	ASYNC_INTERMEDIATE_IMPORT_SOURCE,
	INLINE_ASYNC_TIMERS,
} from "./async-constants.js";
import {
	collectDeclaredNames,
	insertImport,
	markExports,
} from "./async-import-partition.js";
import { pruneUnusedImports } from "./async-imports.js";
import { mergeLibraryImports } from "./async-imports-merge.js";

const SYNTHETIC_MODULE_SOURCE_PREFIX = "./__module_";

const createImportSpecifier = (name, fallbackLoc) => {
	const [statement] = parseStatements(`import { ${name} } from 'x'\n`);
	const [specifier] = statement.specifiers;
	if (fallbackLoc) {
		specifier.loc = fallbackLoc;
	}
	return specifier;
};

const findOrCreateImportStatement = (unit, target) => {
	const existing = unit.ast.body.find((statement) => {
		return (
			statement.type === AST_NODE.importDeclaration &&
			unit.importTargets.get(statement.source) === target
		);
	});
	if (existing) {
		return { statement: existing, source: existing.source };
	}
	const source = `${SYNTHETIC_MODULE_SOURCE_PREFIX}${target.namespace}`;
	const existingSynthetic = unit.ast.body.find((statement) => {
		return (
			statement.type === AST_NODE.importDeclaration &&
			statement.source === source
		);
	});
	if (existingSynthetic) {
		return { statement: existingSynthetic, source };
	}
	const location = unit.ast.body[0]?.loc ?? unit.ast.loc ?? null;
	const statement = {
		type: AST_NODE.importDeclaration,
		specifiers: [],
		source,
		sourceLoc: null,
		loc: location,
		export: false,
	};
	const firstImportIndex = unit.ast.body.findIndex((candidate) => {
		return candidate.type === AST_NODE.importDeclaration;
	});
	const insertIndex = firstImportIndex === -1 ? 0 : firstImportIndex + 1;
	unit.ast.body.splice(insertIndex, 0, statement);
	return { statement, source };
};

const addSpecifierIfMissing = (statement, name) => {
	const existing = (statement.specifiers ?? []).some((specifier) => {
		return (
			specifier.name === name &&
			!specifier.alias &&
			getImportEffectiveName(specifier) === name
		);
	});
	if (existing) {
		return;
	}
	statement.specifiers = [
		...(statement.specifiers ?? []),
		createImportSpecifier(name, statement.loc),
	];
};

export const collectTimerHelperImports = (libraries) => {
	const helperNames = new Set();
	for (const timer of INLINE_ASYNC_TIMERS.values()) {
		helperNames.add(timer.now);
		helperNames.add(timer.elapsed);
	}
	const imports = new Map();

	for (const library of libraries) {
		for (const statement of library.ast.body) {
			if (statement.type !== AST_NODE.importDeclaration) {
				continue;
			}
			for (const specifier of statement.specifiers ?? []) {
				if (!helperNames.has(specifier.name)) {
					continue;
				}
				imports.set(specifier.name, {
					source: statement.source,
					name: specifier.name,
				});
			}
		}
	}

	return imports;
};

export const addGeneratedModuleImports = (units) => {
	for (const unit of units) {
		const referenced = collectReferencedNames(unit.ast);
		const dependencyNamespaces = new Set();
		for (const target of units) {
			if (target === unit) {
				continue;
			}
			const names = [];
			for (const handle of target.handles) {
				for (const candidate of [
					handle.addName,
					handle.handlerName,
					handle.typeName,
				]) {
					if (referenced.has(candidate)) {
						names.push(candidate);
					}
				}
			}
			if (names.length === 0) {
				continue;
			}
			const { statement, source } = findOrCreateImportStatement(unit, target);
			for (const name of names) {
				addSpecifierIfMissing(statement, name);
			}
			dependencyNamespaces.add(target.namespace);
			unit.importTargets.set(statement.source, target);
			if (source.startsWith(SYNTHETIC_MODULE_SOURCE_PREFIX)) {
				unit.syntheticNamespaces = unit.syntheticNamespaces ?? new Set();
				unit.syntheticNamespaces.add(target.namespace);
			}
		}
		unit.dependencyNamespaces = dependencyNamespaces;
	}
};

export const addTimerHelperImports = (units, timerHelperImports) => {
	for (const unit of units) {
		const helperNames = new Set();
		for (const timerName of unit.inlineTimers?.values() ?? []) {
			const helpers = INLINE_ASYNC_TIMERS.get(timerName);
			if (!helpers) {
				continue;
			}
			for (const helper of [helpers.now, helpers.elapsed]) {
				if (timerHelperImports.has(helper)) {
					helperNames.add(helper);
				}
			}
		}
		if (helperNames.size === 0) {
			continue;
		}
		const bySource = new Map();
		for (const helper of helperNames) {
			const info = timerHelperImports.get(helper);
			if (!bySource.has(info.source)) {
				bySource.set(info.source, []);
			}
			bySource.get(info.source).push(helper);
		}
		for (const [source, names] of bySource) {
			const [statement] = parseStatements(
				`import { ${names.join(", ")} } from '${source}'\n`,
			);
			mergeLibraryImports(unit.ast, [statement]);
		}
	}
};

export const installSharedImports = (units, sharedAst) => {
	const sharedDeclaredNames = collectDeclaredNames(sharedAst.body);
	const neededNames = new Set();
	for (const unit of units) {
		const referenced = collectReferencedNames(unit.ast);
		const localDeclared = collectDeclaredNames(unit.ast.body);
		const needed = [...sharedDeclaredNames]
			.filter((name) => {
				return referenced.has(name) && !localDeclared.has(name);
			})
			.sort();
		if (needed.length > 0) {
			insertImport(unit.ast, needed, ASYNC_INTERMEDIATE_IMPORT_SOURCE);
			for (const name of needed) {
				neededNames.add(name);
			}
			unit.usesAsyncTaskModule = true;
		}
	}
	markExports(sharedAst.body, neededNames);
	return neededNames;
};

export const pruneUnitImports = (units) => {
	for (const unit of units) {
		if (!unit.isEntry) {
			unit.removedExportedAsync = unit.asyncDeclarations
				.filter((declaration) => {
					return declaration.exported;
				})
				.map((declaration) => {
					return declaration.name;
				});
		}
		pruneUnusedImports(unit.ast);
	}
};
