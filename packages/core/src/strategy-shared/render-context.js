import {
	getNonNullableType,
	hasVisibleLocalBinding,
	isNullableType,
	isObjectShapeType,
	NULL_TYPE,
	parseArrayType,
	resolveVisibleReferenceBinding,
	walk,
} from "../checker/index.js";
import { AST_NODE, ENUM_C_TYPE_PREFIX, OBJECT_TYPE } from "../constants.js";
import { resolveAnonymousObjectTypeName } from "./anonymous-type-names.js";
import { dataTypeToCType, NULL_ONLY_C_TYPE, optionalName } from "./c-types.js";
import { usesFreeObjectMethods } from "./object-info.js";

const wrapObjectHandle = (isObjectHandleKey, key, valueCType) => {
	return isObjectHandleKey?.(key)
		? `core_object::Object<${valueCType}>`
		: valueCType;
};

const OBJECT_POINTER_C_TYPE = "core_mem::AnyObject";

const resolveObjectStorageCType = (
	userTypeNames,
	anonymousObjectTypes,
	currentFunctionName,
	type,
	importNamespaces,
) => {
	if (userTypeNames?.has(type)) {
		return type;
	}
	if (isObjectShapeType(type)) {
		return resolveAnonymousObjectTypeName(
			type,
			anonymousObjectTypes,
			currentFunctionName,
			userTypeNames,
		);
	}
	const namespace = importNamespaces?.get(type);
	if (namespace) {
		return `${namespace}::${type}`;
	}
	return null;
};

// True when `typeName`'s methods are emitted as FREE functions over an
// `Object<T> &self` handle (so `obj.method(args)` becomes `method(obj, args)`):
// only a stateful shared closure (captured fields) still does that. A callback
// record, a plain named type with function signatures, and a library callback
// record keep function-pointer MEMBER calls; a class-form closure does too.
const resolveUsesFreeObjectMethods = (
	typeName,
	objectTypes,
	objectHandlePredicate,
	libraryFreeMethodTypes,
) => {
	if (libraryFreeMethodTypes?.has(typeName)) {
		return true;
	}
	const info = objectTypes?.[typeName];
	if (!info) {
		return false;
	}
	return Boolean(
		objectHandlePredicate?.(typeName) && usesFreeObjectMethods(info),
	);
};

// Every identifier the program mentions (declarations, parameters, types,
// references and imports). Hoisted inline functions are file-scope C++ symbols,
// so their generated names must avoid colliding with any of these or two
// definitions would share a name and fail to compile.
const collectReservedNames = (ast) => {
	const names = new Set();
	walk(ast, {
		enter: (node) => {
			if (node.type === AST_NODE.identifier) {
				names.add(node.name);
			}
		},
	});
	return names;
};

export const makeRenderContext = ({
	ast,
	sourceLines,
	types,
	wordType,
	wordSize,
	wordCType,
	enumNames,
	enumTypeNames = null,
	libEnumMemberToType,
	libParamTypes,
	libParamDefaults = null,
	libFunctionDefinitions = null,
	resolveCallType,
	objectTypes,
	narrowingRegions,
	resolveImportedName,
	renderStringLiteral,
	userTypeNames,
	flashStrings,
	anonymousObjectTypes = {},
	userObjectMethods = null,
	importNamespaces = null,
	libraryNamespaceObjects = null,
	libEnumNamespaces = null,
	closureFactoryTypes = null,
	currentNamespace = null,
	objectHandlePredicate = null,
	libraryFreeMethodTypes = null,
	resolveImportedType = null,
	resolveLibraryEnumMember = null,
	renderFunctionExpression = null,
	renderHoistedFunctionExpression = null,
	renderAssignmentExpression,
	float64Software = false,
}) => {
	let currentFunctionName = null;
	// Inline functions of anonymous object literals are hoisted to named file-scope
	// functions (a lambda returning a non-trivial type inside an aggregate ICEs
	// avr-gcc 7.3 with -flto). The registry keeps the name/definition pairs so the
	// emitter can print prototypes before the constants that reference them and
	// definitions afterwards.
	const hoistedFunctions = [];
	const hoistedFunctionNameByNode = new WeakMap();
	const reservedNames = collectReservedNames(ast);
	let hoistedFunctionCounter = 0;
	const resolveCType = (type) => {
		const arrayType = parseArrayType(type);
		if (arrayType) {
			const elementCType = resolveCType(arrayType.elementType);
			return `core_array::Array<${elementCType}>`;
		}
		if (enumNames?.has(type)) {
			const enumNamespace = libEnumNamespaces.get(type);
			if (enumNamespace) {
				return enumNamespace === currentNamespace
					? type
					: `${enumNamespace}::${type}`;
			}
			return `${ENUM_C_TYPE_PREFIX}${type}`;
		}
		if (userTypeNames?.has(type)) {
			return wrapObjectHandle(objectHandlePredicate, type, type);
		}
		if (type === OBJECT_TYPE) {
			return OBJECT_POINTER_C_TYPE;
		}
		// `null` is nullable but has no non-null member: stripping its nulls
		// would recurse forever. Use the same representation as a null literal.
		if (type === NULL_TYPE) {
			return NULL_ONLY_C_TYPE;
		}
		if (isNullableType(type)) {
			const nonNullType = getNonNullableType(type);
			return optionalName(resolveCType(nonNullType));
		}
		if (isObjectShapeType(type)) {
			return wrapObjectHandle(
				objectHandlePredicate,
				type,
				resolveAnonymousObjectTypeName(
					type,
					anonymousObjectTypes,
					currentFunctionName,
					userTypeNames,
				),
			);
		}
		const namespace = importNamespaces?.get(type);
		if (namespace) {
			// A library type may itself be a SHARED closure lowered to an
			// `Object<T>` handle by the library compile; wrap it exactly like a
			// local handle. Plain library data types stay value structs.
			return wrapObjectHandle(
				objectHandlePredicate,
				type,
				`${namespace}::${type}`,
			);
		}
		return dataTypeToCType(type, wordCType);
	};
	return {
		ast,
		sourceLines,
		types,
		wordType,
		wordSize,
		wordCType,
		enumNames,
		enumTypeNames,
		libEnumMemberToType,
		libParamTypes,
		libParamDefaults,
		libFunctionDefinitions,
		resolveCallType,
		objectTypes,
		narrowingRegions,
		resolveImportedName,
		renderStringLiteral,
		flashStrings,
		selfFields: null,
		floatContext: null,
		float64Software,
		currentNamespace,
		functionReturnType: null,
		userObjectMethods,
		userTypeNames,
		importNamespaces,
		libraryNamespaceObjects,
		resolveLibraryEnumMember,
		anonymousObjectTypes,
		closureFactoryTypes,
		renderFunctionExpression,
		renderHoistedFunctionExpression,
		renderAssignmentExpression,
		getHoistedFunctions: () => hoistedFunctions,
		getHoistedFunctionName: (node) =>
			hoistedFunctionNameByNode.get(node) ?? null,
		createHoistedFunctionName: () => {
			let name = `_e95AnonymousFunction${++hoistedFunctionCounter}`;
			while (reservedNames.has(name)) {
				name = `_e95AnonymousFunction${++hoistedFunctionCounter}`;
			}
			reservedNames.add(name);
			return name;
		},
		registerHoistedFunction: (node, name, definition) => {
			hoistedFunctionNameByNode.set(node, name);
			hoistedFunctions.push({ name, definition });
		},
		getCurrentFunctionName: () => currentFunctionName,
		setCurrentFunctionName: (name) => {
			currentFunctionName = name;
		},
		resolveNameType: (name, loc) => {
			const resolved = types.resolve(name, loc);
			if (resolved !== undefined && resolved !== null) {
				return resolved;
			}
			return resolveImportedType?.(name) ?? undefined;
		},
		hasVisibleLocalBinding: (name, loc) => {
			return hasVisibleLocalBinding(ast, name, loc);
		},
		resolveVisibleReferenceBinding: (name, loc) => {
			return resolveVisibleReferenceBinding(ast, name, loc);
		},
		toCType: resolveCType,
		isObjectHandle: (key) => {
			const nonNullKey = isNullableType(key) ? getNonNullableType(key) : key;
			return Boolean(objectHandlePredicate?.(nonNullKey));
		},
		objectStorageCType: (type) => {
			return resolveObjectStorageCType(
				userTypeNames,
				anonymousObjectTypes,
				currentFunctionName,
				type,
				importNamespaces,
			);
		},
		usesFreeObjectMethods: (typeName) =>
			resolveUsesFreeObjectMethods(
				typeName,
				objectTypes,
				objectHandlePredicate,
				libraryFreeMethodTypes,
			),
	};
};
