import {
	collectFunctionDeclarations,
	getImportEffectiveName,
} from "../checker/index.js";
import { AST_NODE } from "../constants.js";
import {
	collectLocalReturnTypes,
	collectObjectTypes,
} from "./async-collect.js";
import { makeHandlePrefix } from "./async-project-handles.js";

const collectUnitAsyncDeclarations = (ast) => {
	const declarations = [];

	for (const statement of ast.body) {
		if (statement.type !== AST_NODE.variableDeclaration) {
			continue;
		}
		const declarator = statement.declarations?.[0];
		const init = declarator?.init;
		if (
			!declarator?.id?.name ||
			init?.type !== AST_NODE.functionExpression ||
			init.async !== true
		) {
			continue;
		}
		declarations.push({
			statement,
			declarator,
			init,
			name: declarator.id.name,
			exported: statement.export === true,
		});
	}

	return declarations;
};

const collectLibraryAsyncDeclarations = (libraries) => {
	const byName = new Map();

	for (const library of libraries) {
		for (const statement of library.ast.body) {
			if (statement.type !== AST_NODE.variableDeclaration) {
				continue;
			}
			const declarator = statement.declarations?.[0];
			const init = declarator?.init;
			if (
				!declarator?.id?.name ||
				init?.type !== AST_NODE.functionExpression ||
				init.async !== true
			) {
				continue;
			}
			byName.set(declarator.id.name, {
				name: declarator.id.name,
				params: init.params ?? [],
				library,
			});
		}
	}

	return byName;
};

const collectUnitImportedTargets = (unit, modulesByPath) => {
	const targets = new Map();
	for (const imported of unit.imports ?? []) {
		const target = modulesByPath.get(imported.path);
		if (target) {
			targets.set(imported.source, target);
		}
	}
	return targets;
};

const collectModuleExportReturnTypes = (unit) => {
	const returnTypes = {};
	for (const { declaration } of collectFunctionDeclarations(unit.ast)) {
		const name = declaration?.id?.name;
		if (!name) {
			continue;
		}
		const returnType =
			declaration.init?.returnType?.name ?? unit.returnTypes?.[name] ?? null;
		if (returnType) {
			returnTypes[name] = returnType;
		}
	}
	return returnTypes;
};

export const buildUnitContexts = (entry, modules, libraries) => {
	const units = [
		{
			...entry,
			id: "entry",
			isEntry: true,
			prefix: "",
			imports: entry.imports ?? [],
			exportReturnTypes: {},
		},
		...modules.map((moduleUnit) => {
			return {
				...moduleUnit,
				isEntry: false,
				prefix: makeHandlePrefix(moduleUnit.name),
				imports: moduleUnit.imports ?? [],
			};
		}),
	];
	const modulesByPath = new Map(
		units.map((unit) => {
			return [unit.path, unit];
		}),
	);

	for (const unit of units) {
		unit.importTargets = collectUnitImportedTargets(unit, modulesByPath);
		unit.asyncDeclarations = collectUnitAsyncDeclarations(unit.ast);
		unit.handles = [];
		unit.exportReturnTypes = collectModuleExportReturnTypes(unit);
	}

	const libraryAsync = collectLibraryAsyncDeclarations(libraries);
	for (const unit of units) {
		unit.libraryAsyncImports = new Map();
		for (const statement of unit.ast.body) {
			if (
				statement.type !== AST_NODE.importDeclaration ||
				unit.importTargets.has(statement.source)
			) {
				continue;
			}
			for (const specifier of statement.specifiers ?? []) {
				const declaration = libraryAsync.get(specifier.name);
				if (!declaration) {
					continue;
				}
				const localName = getImportEffectiveName(specifier);
				unit.libraryAsyncImports.set(localName, declaration);
			}
		}
	}

	return { units, modulesByPath };
};

export const prepareUnitMetadata = (units, libraries) => {
	const objectTypes = collectObjectTypes([
		...units.map((unit) => {
			return unit.ast;
		}),
		...libraries.map((library) => {
			return library.ast;
		}),
	]);

	const libraryTypeImports = new Map();
	for (const unit of units) {
		for (const statement of unit.ast.body) {
			if (
				statement.type !== AST_NODE.importDeclaration ||
				unit.importTargets.has(statement.source)
			) {
				continue;
			}
			for (const specifier of statement.specifiers ?? []) {
				const declaration = unit.libraryAsyncImports.get(
					getImportEffectiveName(specifier),
				);
				if (declaration) {
					libraryTypeImports.set(specifier.name, declaration);
				}
			}
		}
	}

	for (const unit of units) {
		unit.returnTypes = {
			...(unit.returnTypes ?? {}),
			...collectLocalReturnTypes(unit.ast),
		};
	}

	for (const unit of units) {
		for (const [source, target] of unit.importTargets) {
			for (const statement of unit.ast.body) {
				if (
					statement.type !== AST_NODE.importDeclaration ||
					statement.source !== source
				) {
					continue;
				}
				for (const specifier of statement.specifiers ?? []) {
					const localName = getImportEffectiveName(specifier);
					const returnType = target.exportReturnTypes?.[specifier.name];
					if (returnType) {
						unit.returnTypes[localName] = returnType;
					}
				}
			}
		}
		for (const [localName, declaration] of unit.libraryAsyncImports) {
			const returnType = unit.returnTypes[declaration.name];
			if (returnType) {
				unit.returnTypes[localName] = returnType;
			}
		}
	}

	return { objectTypes, libraryTypeImports };
};
