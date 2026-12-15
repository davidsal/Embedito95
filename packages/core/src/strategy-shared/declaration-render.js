import {
	decodeFunctionType,
	decodeObjectShape,
	getNonNullableType,
	isFlashStringType,
	isNullableType,
	isNullLiteralNode,
	isObjectShapeType,
	parseArrayType,
	resolveVariableType,
} from "../checker/index.js";
import { evaluateConstant } from "../const-eval.js";
import {
	AST_NODE,
	CONST_KIND,
	DATA_TYPE,
	UNRESOLVED_TYPE,
} from "../constants.js";
import {
	renderAssignmentExpression,
	renderNullableArrayLiteral,
} from "./assignment-render.js";
import { isFloatType } from "./c-types.js";
import { storageCast } from "./cast.js";
import {
	renderArrayDeclaration,
	resolveArrayElementType,
} from "./collections.js";
import {
	isObjectHandleCast,
	renderExpression,
	renderFoldedValue,
} from "./expression.js";
import { formatFloat64Literal } from "./float-format.js";
import { renderDecodedFunctionPointer } from "./function-pointer.js";
import { renderObjectLiteralForType } from "./object-literal-render.js";
import {
	renderOptionalNull,
	renderOptionalWrap,
	resolveOptionalEntry,
} from "./optional-value.js";
import { renderGroupedExpression } from "./render-delegates.js";
import {
	expressionDataType,
	makeThisFieldResolver,
	makeThisMethodResolver,
} from "./type-resolve.js";

const renderDefaultInitializer = (variableType, context) => {
	if (variableType === DATA_TYPE.f64 && context.float64Software) {
		return formatFloat64Literal(0, true);
	}
	return "0";
};

// The resolver the declaration renderers pass to `resolveVariableType`, so an
// anonymous object literal declared locally infers imported function fields with
// their real signature instead of falling back to the word type.
const contextImportedFunctionResolver = (context) => {
	if (!context.libFunctionDefinitions) {
		return null;
	}
	return (name) => {
		return context.libFunctionDefinitions[name] ?? null;
	};
};

const renderNullableStoredValue = (
	targetType,
	initNode,
	rhsType,
	stored,
	context,
	lines,
	forceWrap = false,
) => {
	if (!isNullableType(targetType) || !initNode || isNullLiteralNode(initNode)) {
		return null;
	}
	const arrayLiteral = renderNullableArrayLiteral(
		targetType,
		initNode,
		context,
		lines,
	);
	if (arrayLiteral) {
		return renderOptionalWrap(
			resolveOptionalEntry(targetType, context),
			arrayLiteral,
			context.float64Software,
		);
	}
	const wrapsNonNullValue = forceWrap || (rhsType && !isNullableType(rhsType));
	return wrapsNonNullValue
		? renderOptionalWrap(
				resolveOptionalEntry(targetType, context),
				stored,
				context.float64Software,
			)
		: null;
};

export const renderVariableDeclaration = (node, context, lines) => {
	const declaration = node.declarations?.[0];
	const name = declaration?.id?.name;
	const annotation = declaration?.id?.typeAnnotation?.type;
	const init = declaration?.init;
	const annotationArray = parseArrayType(annotation);
	if (
		annotationArray ||
		(init?.type === AST_NODE.arrayLiteral && !isNullableType(annotation))
	) {
		const arrayInfo = annotationArray ?? {
			elementType: resolveArrayElementType(
				annotation,
				init,
				context,
				node.kind === "let",
			),
			capacity: null,
		};
		renderArrayDeclaration(declaration, arrayInfo, context, lines);
		return;
	}

	const resolvedType = resolveVariableType(
		context.ast,
		node,
		context.wordType,
		context.resolveNameType,
		context.resolveCallType,
		context.wordSize,
		context.objectTypes,
		contextImportedFunctionResolver(context),
		context.narrowingRegions,
	);
	const memberEnum =
		resolvedType === UNRESOLVED_TYPE &&
		declaration?.init?.type === AST_NODE.memberExpression
			? context.libEnumMemberToType?.[declaration.init.property?.name]
			: null;
	const variableType = memberEnum ?? resolvedType;
	const functionType = decodeFunctionType(variableType);
	if (functionType) {
		const renderedInit = declaration?.init
			? renderGroupedExpression(declaration.init, context, lines)
			: renderDefaultInitializer(variableType, context);
		lines.push(
			`${renderDecodedFunctionPointer(name, functionType, context.toCType)} = ${renderedInit};`,
		);
		return;
	}
	const isHandleCast = isObjectHandleCast(declaration?.init, context);
	const cType = isHandleCast
		? `${context.objectStorageCType(variableType)}*`
		: context.toCType(variableType);
	const isObjectType =
		Boolean(context.objectTypes?.[variableType]) ||
		Boolean(context.isObjectHandle?.(variableType)) ||
		// An anonymous object shape lowers to a record whose function-pointer
		// members are reassignable; a value record is mutable even when the
		// binding is declared `const`, so it must not be emitted as `const`.
		isObjectShapeType(variableType);
	const isHandleType = isObjectType || variableType === DATA_TYPE.string;
	const kindPrefix = node.kind === CONST_KIND && !isHandleType ? "const " : "";
	const floatContext = isFloatType(variableType) ? variableType : null;
	context.floatContext = floatContext;
	const rhsType = declaration?.init
		? expressionDataType(
				declaration.init,
				context.resolveNameType,
				context.ast,
				context.floatContext,
				context.resolveCallType,
				context.wordSize,
				makeThisFieldResolver(context),
				context.narrowingRegions,
				makeThisMethodResolver(context),
				context.objectTypes,
			)
		: null;
	// A FlashString initializer is materialized by storageCast; folding it to a
	// string literal here would hide that conversion from the generated C++.
	const foldedValue =
		declaration?.init &&
		declaration.init.type !== AST_NODE.literal &&
		declaration.init.type !== AST_NODE.functionExpression &&
		!isFlashStringType(getNonNullableType(rhsType))
			? evaluateConstant(context.ast, declaration.init, floatContext)
			: null;
	const nullInit =
		isNullLiteralNode(declaration?.init) && isNullableType(variableType)
			? renderOptionalNull(
					resolveOptionalEntry(variableType, context),
					context.float64Software,
				)
			: null;
	const nullableStorageType = getNonNullableType(variableType);
	const objectStorageFields = isObjectShapeType(nullableStorageType)
		? (decodeObjectShape(nullableStorageType) ?? null)
		: (context.objectTypes?.[nullableStorageType]?.fields ?? null);
	const typedObjectLiteralInit = objectStorageFields
		? renderObjectLiteralForType(
				declaration?.init,
				variableType,
				context,
				lines,
			)
		: null;
	const renderedInit =
		nullInit ??
		(typedObjectLiteralInit !== null
			? typedObjectLiteralInit
			: declaration?.init
				? foldedValue !== null
					? renderFoldedValue(
							foldedValue,
							variableType,
							context.float64Software,
						)
					: renderGroupedExpression(declaration.init, context, lines)
				: renderDefaultInitializer(variableType, context));
	const handleWrappedInit =
		typedObjectLiteralInit !== null &&
		context.isObjectHandle?.(nullableStorageType)
			? `${context.toCType(nullableStorageType)}(${context.objectStorageCType(nullableStorageType)}${typedObjectLiteralInit})`
			: renderedInit;
	const storedInit =
		declaration?.init?.type === AST_NODE.literal || foldedValue !== null
			? handleWrappedInit
			: storageCast(
					handleWrappedInit,
					variableType,
					rhsType,
					context.wordCType,
					context.toCType,
				);
	const nullableStoredInit = renderNullableStoredValue(
		variableType,
		declaration?.init,
		rhsType,
		storedInit,
		context,
		lines,
		typedObjectLiteralInit !== null,
	);
	lines.push(
		`${kindPrefix}${cType} ${name} = ${nullableStoredInit ?? storedInit};`,
	);
};

export const renderForInit = (node, context, lines) => {
	if (node.type === AST_NODE.assignmentExpression) {
		return renderAssignmentExpression(node, context, lines);
	}
	if (node.type === AST_NODE.variableDeclaration) {
		const declaration = node.declarations?.[0];
		const resolvedType = resolveVariableType(
			context.ast,
			node,
			context.wordType,
			context.resolveNameType,
			context.resolveCallType,
			context.wordSize,
			context.objectTypes,
			contextImportedFunctionResolver(context),
			context.narrowingRegions,
		);
		const memberEnum =
			resolvedType === UNRESOLVED_TYPE &&
			declaration?.init?.type === AST_NODE.memberExpression
				? context.libEnumMemberToType?.[declaration.init.property?.name]
				: null;
		const variableType = memberEnum ?? resolvedType;
		const functionType = decodeFunctionType(variableType);
		if (functionType) {
			const renderedInit = declaration?.init
				? renderGroupedExpression(declaration.init, context, lines)
				: renderDefaultInitializer(variableType, context);
			return `${renderDecodedFunctionPointer(declaration?.id?.name, functionType, context.toCType)} = ${renderedInit}`;
		}
		const renderedInit = declaration?.init
			? renderGroupedExpression(declaration.init, context, lines)
			: renderDefaultInitializer(variableType, context);
		const rhsType = declaration?.init
			? expressionDataType(
					declaration.init,
					context.resolveNameType,
					context.ast,
					context.floatContext,
					context.resolveCallType,
					context.wordSize,
					makeThisFieldResolver(context),
					context.narrowingRegions,
					makeThisMethodResolver(context),
					context.objectTypes,
				)
			: null;
		// A `for` init clause cannot fall back to the generic `null` literal: the
		// declaration's type is known, so a null initializer must emit the typed
		// null payload (`Array<E>::null()`, `String::null()`, …) exactly like the
		// standalone declaration renderer does. `renderNullableStoredValue`
		// deliberately ignores null literals (its callers wrap them separately),
		// so handle that case here before it.
		const nullInit =
			isNullLiteralNode(declaration?.init) && isNullableType(variableType)
				? renderOptionalNull(
						resolveOptionalEntry(variableType, context),
						context.float64Software,
					)
				: null;
		const nullableInit =
			nullInit ??
			renderNullableStoredValue(
				variableType,
				declaration?.init,
				rhsType,
				renderedInit,
				context,
				lines,
			);
		return `${context.toCType(variableType)} ${declaration?.id?.name} = ${nullableInit ?? renderedInit}`;
	}
	return renderExpression(node, context, lines);
};

export const renderExpressionStatement = (node, context, lines) => {
	if (node.type === AST_NODE.assignmentExpression) {
		lines.push(`${renderAssignmentExpression(node, context, lines)};`);
		return;
	}
	const rendered = renderExpression(node, context, lines);
	lines.push(`${rendered};`);
};
