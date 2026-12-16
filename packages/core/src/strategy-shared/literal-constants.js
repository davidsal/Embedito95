import {
	collectFunctionDeclarations,
	decodeFunctionType,
	getImportEffectiveName,
	inferLiteralType,
	isNullableType,
	isObjectShapeType,
	parseArrayType,
	resolveConstIntegerType,
} from "../checker/index.js";
import { evaluateConstant } from "../const-eval.js";
import {
	AST_NODE,
	CONST_KIND,
	DATA_TYPE,
	DATA_TYPE_TO_C_TYPE,
	FLASH_STRING_TYPE,
	QUOTE_DOUBLE,
} from "../constants.js";
import { optionalName, resolveLiteralCType } from "./c-types.js";
import { materializeFlashString } from "./cast.js";
import { renderExpression } from "./expression.js";
import { formatFloat32Value, formatFloat64Literal } from "./float-format.js";
import { renderDecodedFunctionPointer } from "./function-pointer.js";
import { renderTypedObjectLiteral } from "./object-literal-render.js";
import {
	renderOptionalNull,
	renderOptionalWrap,
	resolveOptionalEntry,
} from "./optional-value.js";
import { decodeEscapes } from "./rendering.js";

const STRING_C_TYPE = DATA_TYPE_TO_C_TYPE[DATA_TYPE.string];
const NULL_LITERAL_RAW = "null";

export const findDeclarationByName = (ast, name) => {
	for (const { statement, declaration } of collectFunctionDeclarations(ast)) {
		if (statement.kind !== CONST_KIND) {
			continue;
		}
		if (declaration.id?.name !== name) {
			continue;
		}
		return declaration;
	}
	return null;
};

const collectImportedConstantTypes = (ast, libraryTypes) => {
	const importedTypes = new Map();
	if (!libraryTypes) {
		return importedTypes;
	}
	for (const statement of ast.body) {
		if (statement.type !== AST_NODE.importDeclaration) {
			continue;
		}
		const types = libraryTypes[statement.source];
		if (!types) {
			continue;
		}
		for (const specifier of statement.specifiers) {
			const typeName = types[specifier.name];
			if (typeName !== undefined) {
				importedTypes.set(getImportEffectiveName(specifier), typeName);
			}
		}
	}
	return importedTypes;
};

export const extractLiteralConstants = (
	ast,
	variableTypes,
	renderContext,
	libraryTypes = null,
) => {
	const constants = [];
	const importedConstantTypes = collectImportedConstantTypes(ast, libraryTypes);

	for (const statement of ast.body) {
		if (statement.type !== AST_NODE.variableDeclaration) {
			continue;
		}
		if (statement.kind !== CONST_KIND && statement.kind !== "let") {
			continue;
		}
		const declaration = statement.declarations?.[0];
		if (!declaration?.id?.name) {
			continue;
		}
		const initializer = declaration.init;
		const resolvedType = variableTypes
			? variableTypes.get(declaration.id.name)
			: null;
		const importedType =
			!resolvedType && initializer?.type === AST_NODE.identifier
				? (importedConstantTypes.get(initializer.name) ?? null)
				: null;
		const effectiveType = resolvedType ?? importedType;
		const annotationType = declaration.id?.typeAnnotation?.type ?? null;
		const normalizedType =
			effectiveType === FLASH_STRING_TYPE ? DATA_TYPE.string : effectiveType;
		const initializerFlashString =
			initializer?.type === AST_NODE.identifier &&
			importedConstantTypes.get(initializer.name) === FLASH_STRING_TYPE;

		if (
			initializer?.type === AST_NODE.arrayLiteral ||
			parseArrayType(annotationType)
		) {
			continue;
		}

		let raw = null;
		let value = null;
		let renderedExpression = false;
		const stringLiteral =
			initializer?.type === AST_NODE.literal &&
			typeof initializer.value === "string" &&
			initializer.quote === QUOTE_DOUBLE;

		if (initializer?.type === AST_NODE.literal) {
			raw = initializer.raw;
			value = initializer.value;
		} else if (
			initializer &&
			initializer.type !== AST_NODE.functionExpression
		) {
			const floatContext =
				effectiveType === DATA_TYPE.f32 || effectiveType === DATA_TYPE.f64
					? effectiveType
					: null;
			const resolved = evaluateConstant(ast, initializer, floatContext);

			if (
				typeof resolved === "number" ||
				typeof resolved === "boolean" ||
				typeof resolved === "string"
			) {
				raw = String(resolved);
				value = resolved;
			} else if (renderContext) {
				const objectType = declaration.id?.typeAnnotation?.type ?? resolvedType;
				const hasObjectFields =
					objectType &&
					(Boolean(renderContext.objectTypes?.[objectType]?.fields) ||
						isObjectShapeType(objectType));
				const renderedObject =
					initializer?.type === AST_NODE.objectLiteral && hasObjectFields
						? renderTypedObjectLiteral(
								initializer,
								objectType,
								renderContext,
								[],
							)
						: renderExpression(initializer, renderContext, []);
				raw = renderedObject;
				renderedExpression = true;
			} else {
				continue;
			}
		} else {
			continue;
		}

		constants.push({
			name: declaration.id.name,
			raw,
			value,
			kind: statement.kind,
			line: statement.loc?.start?.line,
			annotated: Boolean(annotationType),
			flashString:
				statement.kind === CONST_KIND && !annotationType && stringLiteral,
			initializerFlashString,
			renderedExpression,
			type:
				annotationType ??
				normalizedType ??
				(initializer?.type === AST_NODE.literal
					? statement.kind === CONST_KIND &&
						typeof initializer.value === "number" &&
						Number.isInteger(initializer.value)
						? resolveConstIntegerType(initializer.value)
						: inferLiteralType(initializer.value)
					: null) ??
				null,
		});
	}

	return constants;
};

const resolveConstantRaw = (constant, constantCType, float64Software) => {
	if (constantCType === DATA_TYPE.f32) {
		return Number.isInteger(constant.value)
			? String(constant.value)
			: `${formatFloat32Value(constant.value)}f`;
	}

	if (constantCType === DATA_TYPE.f64) {
		return formatFloat64Literal(constant.value, Boolean(float64Software));
	}

	return constant.raw;
};

// A module-level `let` owns storage, so its C type is the resolved annotation
// (or the platform word type when unannotated). A nullable annotation
// (`T | null`) lowers to `nullable<T>` and wraps its init the same way a local
// declaration does: `{ true, zero }` for `null`, `{ false, value }` otherwise.
const resolveLetConstantType = (constant, wordCType, renderContext) => {
	const nullable = isNullableType(constant.type);
	const entry = nullable
		? resolveOptionalEntry(constant.type, renderContext)
		: null;
	const cType = nullable
		? optionalName(entry.ctype)
		: (DATA_TYPE_TO_C_TYPE[constant.type] ?? wordCType);
	return {
		nullable,
		entry,
		cType,
		storedCType: nullable ? entry.ctype : cType,
	};
};

const resolveConstantCType = (constant, userTypeNames, importNamespaces) => {
	return (
		DATA_TYPE_TO_C_TYPE[constant.type] ??
		(userTypeNames?.has(constant.type)
			? constant.type
			: importNamespaces?.has(constant.type)
				? `${importNamespaces.get(constant.type)}::${constant.type}`
				: resolveLiteralCType(constant.value))
	);
};

const renderLetConstant = (constant, wordCType, renderContext) => {
	const { nullable, entry, cType, storedCType } = resolveLetConstantType(
		constant,
		wordCType,
		renderContext,
	);
	const rendered =
		storedCType === STRING_C_TYPE
			? `core_string::String(${JSON.stringify(decodeEscapes(constant.raw))})`
			: storedCType === DATA_TYPE.f64
				? resolveConstantRaw(
						constant,
						storedCType,
						renderContext?.float64Software,
					)
				: constant.raw;
	if (!nullable) {
		return `${cType} ${constant.name} = ${rendered};`;
	}
	const stored =
		constant.raw === NULL_LITERAL_RAW
			? renderOptionalNull(entry)
			: renderOptionalWrap(entry, rendered);
	return `${cType} ${constant.name} = ${stored};`;
};

export const renderLiteralConstant = (
	constant,
	wordCType,
	flashStrings,
	userTypeNames,
	importNamespaces = null,
	objectTypeNames = null,
	renderContext = null,
) => {
	if (constant.kind === "let") {
		return renderLetConstant(constant, wordCType, renderContext);
	}

	// A function alias (`const h = someFunction`) is a function pointer, not the
	// word type: emit `ret (*h)(params) = someFunction;`.
	const functionType = decodeFunctionType(constant.type);
	if (functionType && renderContext) {
		return `${renderDecodedFunctionPointer(constant.name, functionType, renderContext.toCType)} = ${constant.raw};`;
	}

	// A data-object constant of a handle type (numeric-only, so no flash-string
	// `F("...")` which is illegal at global scope on AVR) must be a shared handle
	// at file scope. A braced init (`{ 0, 0 }`) is the value struct and must be
	// wrapped into the handle; any other init is already a handle expression.
	const handleType = renderContext?.isObjectHandle?.(constant.type)
		? renderContext.toCType(constant.type)
		: null;
	if (handleType) {
		const rawIsBraced = constant.raw?.trimStart().startsWith("{") ?? false;
		const init = rawIsBraced
			? `${handleType}(${renderContext.objectStorageCType(constant.type)}${constant.raw})`
			: constant.raw;
		// Handles are mutable (methods may write internal state through the box),
		// so the binding must NOT be `const`; `const` in the source only prevents
		// reassigning the handle, which codegen never does.
		return `${handleType} ${constant.name} = ${init};`;
	}

	if (isObjectShapeType(constant.type)) {
		// A non-handle anonymous shape (e.g. it only holds function pointers) is
		// a plain value struct, so it keeps its synthesized struct name instead of
		// falling back to the word type. Its function-pointer members are
		// reassignable, so the binding must NOT be `const` or a later
		// `record.callback = other` would be invalid C++.
		const structName = renderContext?.toCType(constant.type);
		if (structName) {
			return `${structName} ${constant.name} = ${constant.raw};`;
		}
	}

	const constantCType = resolveConstantCType(
		constant,
		userTypeNames,
		importNamespaces,
	);

	if (constantCType === "char") {
		return `const char ${constant.name} = '${constant.raw}';`;
	}

	if (constantCType === "core_string::String") {
		// A runtime expression (call, identifier, slice, …) is already C++ and
		// must be assigned directly; stringifying it would use the expression
		// text as literal contents. Only an unannotated top-level string
		// literal lowers to a flash-stored FlashString.
		if (constant.renderedExpression) {
			const initializer = materializeFlashString(
				constant.raw,
				constant.type,
				constant.initializerFlashString ? FLASH_STRING_TYPE : null,
				renderContext?.toCType,
			);
			return `core_string::String ${constant.name} = ${initializer};`;
		}
		const rendered = JSON.stringify(decodeEscapes(constant.raw));
		if (flashStrings && constant.flashString) {
			return `_E95_FLASH_STRING(${constant.name}, ${rendered});`;
		}
		const constPrefix =
			constant.annotated || !constant.flashString ? "" : "const ";
		return `${constPrefix}core_string::String ${constant.name} = core_string::String(${rendered});`;
	}

	const raw = resolveConstantRaw(
		constant,
		constantCType,
		renderContext?.float64Software,
	);
	const isObject = objectTypeNames?.has(constant.type);
	const constPrefix = isObject ? "" : "const ";

	return `${constPrefix}${constantCType} ${constant.name} = ${raw};`;
};

// Namespace-scope bindings that lower to mutable C++ storage (handles, value
// structs, function pointers, arrays, `let`) cannot be defined in a header that
// several translation units include: each TU would emit the same symbol and the
// linker would report multiple definitions. For split libraries/modules the
// header carries an `extern` declaration and the `.cpp` the single definition.
// `const` scalars/enums/strings have internal linkage and stay defined in the
// header. Returns null when the binding belongs in the header as a definition.
export const renderLiteralConstantDeclaration = (
	constant,
	wordCType,
	flashStrings,
	userTypeNames,
	importNamespaces = null,
	objectTypeNames = null,
	renderContext = null,
) => {
	if (constant.kind === "let") {
		const { cType } = resolveLetConstantType(
			constant,
			wordCType,
			renderContext,
		);
		return `extern ${cType} ${constant.name};`;
	}

	const functionType = decodeFunctionType(constant.type);
	if (functionType && renderContext) {
		return `extern ${renderDecodedFunctionPointer(constant.name, functionType, renderContext.toCType)};`;
	}

	if (renderContext?.isObjectHandle?.(constant.type)) {
		return `extern ${renderContext.toCType(constant.type)} ${constant.name};`;
	}

	if (isObjectShapeType(constant.type)) {
		const structName = renderContext?.toCType(constant.type);
		if (structName) {
			return `extern ${structName} ${constant.name};`;
		}
	}

	const constantCType = resolveConstantCType(
		constant,
		userTypeNames,
		importNamespaces,
	);
	if (
		constantCType === "core_string::String" &&
		(!constant.flashString || !flashStrings)
	) {
		return `extern core_string::String ${constant.name};`;
	}
	if (
		constantCType === "char" ||
		constantCType === "core_string::String" ||
		!objectTypeNames?.has(constant.type)
	) {
		return null;
	}
	return `extern ${constantCType} ${constant.name};`;
};
