import { AST_NODE } from "../constants.js";
import { checkFunctionCallArguments } from "./arguments-walk.js";
import { checkCapturedFieldAccess } from "./captured-field-checks.js";
import {
	collectClosureCapturedFields,
	collectClosureCapturedFieldTypes,
	collectClosureFactories,
} from "./closure-analysis.js";
import { checkClosureUsage } from "./closure-checks.js";
import { buildCheckContext } from "./context.js";
import { checkTopLevelDeclarations } from "./declarations.js";
import { collectObjectLiteralTypes } from "./expression-objects.js";
import {
	checkExpressionStatements,
	checkFunctionReturnChecks,
	checkLiteralAndArrayUsage,
	checkMissingInitializers,
	checkNullInitializerAnnotations,
	checkRequiredFunctionsAndSetup,
	checkUnusedImports,
} from "./final-checks.js";
import { collectImportAliases, makeResolveImportedName } from "./imports.js";
import {
	buildImportedValueTypes,
	buildLibraryFunctionDefinitions,
	flattenLibraryObjectTypes,
} from "./library-types.js";
import { checkMemberAccess } from "./member-access-checks.js";
import {
	checkAnnotationsAndReturns,
	checkMethodCalls,
} from "./method-checks.js";
import { collectNullNarrowing } from "./narrowing-collect.js";
import { checkNullableUses } from "./nullable-checks.js";
import { resolveDefinitionReturnType } from "./overloads.js";
import {
	checkAsyncBuiltinCalls,
	checkAwaitUsage,
	checkCallExpressionTargets,
	checkSwitchStatements,
	checkUnreachableCode,
} from "./passes.js";
import { runRangeCheck } from "./range-walk.js";
import {
	checkScopeDuplicates,
	checkUndefinedReferences,
	checkUsedBeforeDeclaration,
	collectReferences,
} from "./references-checks.js";
import {
	collectObjectMethodReturnTypes,
	resolveProjectTypes,
} from "./return-projects.js";
import { checkTemplateLiteralExpressions } from "./template-literal-checks.js";
import { checkThisUsage, dropThisCascadeDiagnostics } from "./this-usage.js";
import { checkTypeArguments } from "./type-arguments.js";
import { resolveWordDataType } from "./type-resolution.js";
import { checkTypeUnions } from "./union-checks.js";
import {
	checkPreferConst,
	checkUnusedDeclarations,
	collectUsageInfo,
} from "./usage-walks.js";
import { collectVariableTypes } from "./variables.js";
import { checkVoidValueUsage } from "./void-checks.js";
import { SCOPE_NODE_TYPES } from "./walk.js";

const compareErrorsByPosition = (first, second) => {
	const firstLine = first.location?.start?.line ?? Number.MAX_SAFE_INTEGER;
	const secondLine = second.location?.start?.line ?? Number.MAX_SAFE_INTEGER;
	if (firstLine !== secondLine) {
		return firstLine - secondLine;
	}
	const firstColumn = first.location?.start?.column ?? Number.MAX_SAFE_INTEGER;
	const secondColumn =
		second.location?.start?.column ?? Number.MAX_SAFE_INTEGER;
	return firstColumn - secondColumn;
};

export const check = (ast, libs = {}) => {
	const {
		isLibrary = false,
		isEntry = !isLibrary,
		knownLibraries = new Set(),
		libraryFunctions = {},
		libraryTypes = {},
		libraryEnumInfo = {},
		libraryObjectTypes = {},
		libraryExports = {},
		wordSize = 32,
		platformTypes = null,
		coreLibraryPackages = new Set(),
		libraryPackage = null,
	} = libs;
	const isCoreLibrary =
		Boolean(libraryPackage) && coreLibraryPackages.has(libraryPackage);
	const errors = [];
	const wordType = resolveWordDataType(wordSize);
	const importAliases = collectImportAliases(ast);
	const resolveImportedName = makeResolveImportedName(importAliases);
	const libFunctionDefinitions = buildLibraryFunctionDefinitions(
		libraryFunctions,
		ast,
	);
	const resolveImportedFunction = (name) => {
		return libFunctionDefinitions[name];
	};
	const resolveLibraryCallType = (name, argumentTypes = []) => {
		return resolveDefinitionReturnType(
			libFunctionDefinitions[name],
			argumentTypes,
			wordSize,
		);
	};

	const objectTypes = flattenLibraryObjectTypes(libraryObjectTypes);
	const objectTypeNames = new Set(Object.keys(objectTypes));

	const importedEnumTypeNames = new Set();
	for (const info of Object.values(libraryEnumInfo)) {
		for (const name of info.typeNames ?? []) {
			importedEnumTypeNames.add(name);
		}
	}
	const libNameToType = {};
	for (const types of Object.values(libraryTypes)) {
		for (const [name, type] of Object.entries(types)) {
			libNameToType[name] = type;
		}
	}
	const importedValueTypes = buildImportedValueTypes(
		ast,
		libraryTypes,
		importedEnumTypeNames,
	);
	const resolveImportedType = (name) => {
		return importedValueTypes[name] ?? null;
	};

	const projectTypes = resolveProjectTypes(
		ast,
		wordType,
		resolveLibraryCallType,
		wordSize,
		objectTypes,
		resolveImportedFunction,
		resolveImportedType,
	);
	let { variableTypes } = projectTypes;
	const { userFunctionReturnTypes, resolveCallType } = projectTypes;
	const narrowingRegions = collectNullNarrowing(ast);

	const defined = new Map();
	const imported = [];
	const importedNames = new Set();
	const enumMemberNames = new Set();
	const exported = [];

	const enumTypes = new Set();
	const functionParameterCount = {};
	const functionDefinitions = {};
	for (const [name, definition] of Object.entries(libFunctionDefinitions)) {
		functionParameterCount[name] = definition.params.length;
		functionDefinitions[name] = definition;
	}

	const libEnumTypeNames = new Set();
	const libEnumMemberToType = {};
	const libEnumMembersByType = {};
	// Enum member names are module-local, but the unqualified lookup is global.
	// Two libraries can declare the same member (DigitalLevel.LOW and
	// InterruptMode.LOW). An exported constant with that name wins, and the
	// first enum keeps the unqualified name; qualified access still resolves
	// through libEnumMembersByType.
	const registerEnumMembers = (members) => {
		for (const [member, typeName] of Object.entries(members)) {
			const exportedType = libNameToType[member];
			if (exportedType !== undefined && exportedType !== typeName) {
				continue;
			}
			const registeredType = libEnumMemberToType[member];
			if (registeredType !== undefined && registeredType !== typeName) {
				continue;
			}
			libEnumMemberToType[member] = typeName;
		}
	};
	for (const info of Object.values(libraryEnumInfo)) {
		for (const name of info.typeNames) {
			libEnumTypeNames.add(name);
			libEnumMembersByType[name] = new Set();
		}
		for (const [member, typeName] of Object.entries(info.members)) {
			if (libEnumMembersByType[typeName]) {
				libEnumMembersByType[typeName].add(member);
			}
		}
		registerEnumMembers(info.members);
	}

	const scopeNodeTypes = new Set([
		...SCOPE_NODE_TYPES,
		AST_NODE.functionExpression,
	]);

	const state = {
		ast,
		libs,
		isLibrary,
		isEntry,
		isCoreLibrary,
		knownLibraries,
		libraryExports,
		platformTypes,
		errors,
		wordType,
		wordSize,
		objectTypes,
		objectTypeNames,
		localObjectTypeNames: new Set(),
		closureStatefulTypeNames: new Set(),
		variableTypes,
		resolveCallType,
		narrowingRegions,
		defined,
		imported,
		importedNames,
		enumMemberNames,
		exported,
		enumTypes,
		functionParameterCount,
		functionDefinitions,
		libNameToType,
		libEnumTypeNames,
		libEnumMemberToType,
		libEnumMembersByType,
		resolveImportedName,
		resolveImportedFunction,
		resolveLibraryCallType,
		scopeNodeTypes,
		calls: [],
		referencedNames: new Set(),
		referencedTypes: new Set(),
		localDeclarations: [],
		typeDeclarations: [],
		enumDeclarations: [],
		unusedNames: new Set(),
		topLevelSet: new Set(ast.body),
		referenced: new Set(),
	};

	checkTopLevelDeclarations(state);
	checkTypeArguments(state);

	// Local type declarations populate `objectTypes` above. Recollect the
	// variable types now so declarations whose initializer reads a local object
	// field (`const copy = obj.field`) resolve the field instead of staying
	// `UNRESOLVED_TYPE`. Narrowing is applied, so a copy of a narrowed member
	// carries its non-null type.
	variableTypes = collectVariableTypes(
		ast,
		wordType,
		resolveCallType,
		wordSize,
		objectTypes,
		resolveImportedFunction,
		narrowingRegions,
		resolveImportedType,
	);
	state.variableTypes = variableTypes;

	for (const factory of collectClosureFactories(ast, objectTypes)) {
		if (Object.keys(objectTypes[factory.returnType]?.fields ?? {}).length > 0) {
			state.closureStatefulTypeNames.add(factory.returnType);
		}
	}

	for (const [typeName, capturedFieldTypes] of collectClosureCapturedFieldTypes(
		ast,
		objectTypes,
	)) {
		if (objectTypes[typeName]) {
			objectTypes[typeName].capturedFieldTypes = capturedFieldTypes;
			state.closureStatefulTypeNames.add(typeName);
		}
	}

	const context = buildCheckContext({
		ast,
		errors,
		objectTypes,
		variableTypes,
		libEnumMemberToType,
		libEnumMembersByType,
		libEnumTypeNames,
		enumTypes,
		functionDefinitions,
		resolveImportedName,
		resolveImportedFunction,
		wordSize,
		resolveCallType,
		narrowingRegions,
		allowNullObjectDefaults: !isEntry,
	});
	state.context = context;
	state.targetTypeStack = [];
	state.objectLiteralTypeMap = collectObjectLiteralTypes(ast, objectTypes);
	state.capturedFields = collectClosureCapturedFields(ast, objectTypes);

	checkClosureUsage(state);
	checkCapturedFieldAccess(state);
	runRangeCheck(state);
	collectUsageInfo(state);
	checkUnusedDeclarations(state);
	checkPreferConst(state);
	checkFunctionCallArguments(state);
	checkMethodCalls(state);
	checkNullableUses(state);

	state.objectMethodReturnTypes = collectObjectMethodReturnTypes(
		ast,
		objectTypes,
	);
	checkAnnotationsAndReturns(state);
	checkTypeUnions(state);

	checkMemberAccess(state);
	checkCallExpressionTargets(state);
	checkTemplateLiteralExpressions(state);
	checkAwaitUsage(state);
	checkAsyncBuiltinCalls(state);
	checkUnreachableCode(ast, errors, libs.source);
	checkSwitchStatements(state);

	checkLiteralAndArrayUsage(state);
	checkMissingInitializers(state);
	checkNullInitializerAnnotations(state);
	checkVoidValueUsage(state);
	checkThisUsage(state);
	checkUndefinedReferences(state);
	checkUsedBeforeDeclaration(state);
	checkScopeDuplicates(state);
	checkRequiredFunctionsAndSetup(state);
	collectReferences(state);
	checkExpressionStatements(state);
	checkFunctionReturnChecks(state);
	checkUnusedImports(state);

	errors.sort(compareErrorsByPosition);

	const focusedErrors = dropThisCascadeDiagnostics(
		errors,
		state.thisRootedRanges,
	);

	return {
		ast,
		errors: focusedErrors,
		exported,
		variableTypes,
		userFunctionReturnTypes,
	};
};
