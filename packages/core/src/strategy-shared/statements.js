import {
	decodeFunctionType,
	getNonNullableType,
	isNullableType,
	isNullLiteralNode,
	parseArrayType,
} from "../checker/index.js";
import { AST_NODE, DATA_TYPE } from "../constants.js";
import { renderAssignmentExpression } from "./assignment-render.js";
import { isFloatType } from "./c-types.js";
import { materializeFlashString } from "./cast.js";
import { renderCondition } from "./condition-render.js";
import {
	renderExpressionStatement,
	renderForInit,
	renderVariableDeclaration,
} from "./declaration-render.js";
import { renderExpression } from "./expression.js";
import { renderParameterDeclaration } from "./function-pointer.js";
import {
	renderArrayFieldValue,
	renderObjectHandleLiteral,
	renderObjectLiteralForType,
} from "./object-literal-render.js";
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

const renderStatement = (node, context, lines) => {
	context.floatContext = null;

	switch (node?.type) {
		case AST_NODE.blockStatement: {
			const block = renderBlock(node, context);
			lines.push(block);
			return;
		}
		case AST_NODE.variableDeclaration: {
			renderVariableDeclaration(node, context, lines);
			return;
		}
		case AST_NODE.expressionStatement: {
			renderExpressionStatement(node.expression, context, lines);
			return;
		}
		case AST_NODE.returnStatement: {
			renderReturnStatement(node, context, lines);
			return;
		}
		case AST_NODE.whileStatement: {
			const test = renderCondition(node.test, context, lines);
			const block = renderBlock(node.body, context);
			lines.push(`while (${test}) ${block}`);
			return;
		}
		case AST_NODE.doWhileStatement: {
			const block = renderBlock(node.body, context);
			const test = renderCondition(node.test, context, lines);
			lines.push(`do ${block} while (${test});`);
			return;
		}
		case AST_NODE.ifStatement: {
			const test = renderCondition(node.test, context, lines);
			const consequent = renderBlock(node.consequent, context);
			// `else if` is a nested if-statement, not a block, so it must be
			// rendered recursively; treating it as a block would drop every
			// branch after the first one.
			if (node.alternate?.type === AST_NODE.ifStatement) {
				const nested = [];
				renderStatement(node.alternate, context, nested);
				lines.push(`if (${test}) ${consequent} else ${nested.join("\n")}`);
			} else if (node.alternate) {
				lines.push(
					`if (${test}) ${consequent} else ${renderBlock(node.alternate, context)}`,
				);
			} else {
				lines.push(`if (${test}) ${consequent}`);
			}
			return;
		}
		case AST_NODE.forStatement: {
			const init = node.init ? renderForInit(node.init, context, lines) : "";
			const test = node.test ? renderCondition(node.test, context, lines) : "";
			const update = node.update
				? node.update.type === AST_NODE.assignmentExpression
					? renderAssignmentExpression(node.update, context, lines)
					: renderExpression(node.update, context, lines)
				: "";
			const block = renderBlock(node.body, context);
			lines.push(`for (${init}; ${test}; ${update}) ${block}`);
			return;
		}
		case AST_NODE.switchStatement: {
			const discriminant = renderGroupedExpression(
				node.discriminant,
				context,
				lines,
			);
			const body = renderSwitchCases(node.cases, context);
			lines.push(`switch (${discriminant}) ${body}`);
			return;
		}
		case AST_NODE.breakStatement: {
			lines.push("break;");
			return;
		}
		default:
			return;
	}
};

// A `return` initializes the function result, so float literals in the
// returned expression must use the return type as their float context.
const resolveReturnFloatContext = (returnType) => {
	const nonNullType = getNonNullableType(returnType);
	return isFloatType(nonNullType) ? nonNullType : null;
};

const renderReturnedAnonymousObject = (
	argument,
	returnType,
	context,
	lines,
) => {
	// A returned object literal is rendered against its declared type whenever
	// that type has storage fields: an anonymous shape OR a named object type.
	// Rendering it plain would emit the raw property list, so nullable/array
	// fields and optional+nullable collapsing (`return { data: [1, 2, 3] }`)
	// would produce invalid C++ or a silent null. A returned array literal is
	// likewise built against its declared array type so nested arrays and
	// FlashString leaves render recursively.
	const renderedObject = renderObjectLiteralForType(
		argument,
		returnType,
		context,
		lines,
	);
	if (renderedObject !== null) {
		return renderedObject;
	}
	const nonNullReturnType = getNonNullableType(returnType);
	if (
		argument?.type === AST_NODE.arrayLiteral &&
		parseArrayType(nonNullReturnType)
	) {
		return renderArrayFieldValue(argument, nonNullReturnType, context, lines);
	}
	return null;
};

const renderReturnStatement = (node, context, lines) => {
	const savedFloatContext = context.floatContext;
	context.floatContext = resolveReturnFloatContext(context.functionReturnType);
	renderReturnStatementBody(node, context, lines);
	context.floatContext = savedFloatContext;
};

const renderReturnStatementBody = (node, context, lines) => {
	const argument = node.argument;
	if (!argument) {
		lines.push("return;");
		return;
	}
	const returnType = context.functionReturnType;
	if (isNullableType(returnType)) {
		if (isNullLiteralNode(argument)) {
			const entry = resolveOptionalEntry(returnType, context);
			lines.push(
				`return ${renderOptionalNull(entry, context.float64Software)};`,
			);
			return;
		}
		const argumentType = expressionDataType(
			argument,
			context.resolveNameType,
			context.ast,
			undefined,
			context.resolveCallType,
			context.wordSize,
			makeThisFieldResolver(context),
			context.narrowingRegions,
			makeThisMethodResolver(context),
			context.objectTypes,
		);
		const nonNullType = getNonNullableType(returnType);
		const rendered =
			renderReturnedAnonymousObject(argument, nonNullType, context, lines) ??
			renderGroupedExpression(argument, context, lines);
		if (isNullableType(argumentType)) {
			lines.push(`return ${rendered};`);
			return;
		}
		const entry = resolveOptionalEntry(returnType, context);
		const renderedValue =
			renderObjectHandleLiteral(argument, nonNullType, context, lines) ??
			rendered;
		const materializedValue = materializeFlashString(
			renderedValue,
			nonNullType,
			argumentType,
			context.toCType,
		);
		lines.push(
			`return ${renderOptionalWrap(entry, materializedValue, context.float64Software)};`,
		);
		return;
	}
	const rendered =
		renderReturnedAnonymousObject(argument, returnType, context, lines) ??
		renderGroupedExpression(argument, context, lines);
	if (
		argument?.type === AST_NODE.objectLiteral &&
		context.isObjectHandle?.(returnType)
	) {
		lines.push(
			`return ${context.toCType(returnType)}(${context.objectStorageCType(returnType)}${rendered});`,
		);
		return;
	}
	const argumentType = expressionDataType(
		argument,
		context.resolveNameType,
		context.ast,
		undefined,
		context.resolveCallType,
		context.wordSize,
		makeThisFieldResolver(context),
		context.narrowingRegions,
		makeThisMethodResolver(context),
		context.objectTypes,
	);
	const materialized = materializeFlashString(
		rendered,
		returnType,
		argumentType,
		context.toCType,
	);
	lines.push(`return ${materialized};`);
};

const renderStatementList = (statements, context, lines) => {
	for (const statement of statements ?? []) {
		const statementStartLine = statement.loc?.start?.line;

		if (
			statementStartLine &&
			context.sourceLines?.[statementStartLine - 2]?.trim() === ""
		) {
			lines.push("");
		}

		renderStatement(statement, context, lines);
	}
};

const renderBracedLines = (lines) => {
	if (lines.length === 0) {
		return "{}";
	}
	return `{\n${lines.map((line) => (line ? `\t${line}` : "")).join("\n")}\n}`;
};

const renderBlock = (node, context) => {
	const lines = [];
	renderStatementList(node.body, context, lines);
	return renderBracedLines(lines);
};

const renderSwitchCases = (cases, context) => {
	const lines = [];
	for (const switchCase of cases) {
		if (switchCase.test) {
			const test = renderGroupedExpression(switchCase.test, context, lines);
			lines.push(`case ${test}:`);
		} else {
			lines.push("default:");
		}
		const consequent = [];
		renderStatementList(switchCase.consequent, context, consequent);
		for (const line of consequent) {
			lines.push(line ? `\t${line}` : "");
		}
	}
	return renderBracedLines(lines);
};

export const renderFunctionBody = (functionExpression, context) => {
	const lines = [];
	renderStatementList(functionExpression.body?.body, context, lines);
	return lines;
};

// The parameters and return type of an inline function expression. The return
// type comes from the arrow when annotated, otherwise from the declared method
// signature; an explicit return type is required because C++ would otherwise
// deduce the PROMOTED type of the return expression (e.g. `i16 + i16` -> `int`).
const resolveInlineFunctionSignature = (
	functionExpression,
	context,
	methodDefinition,
) => {
	const params = (functionExpression.params ?? [])
		.map((param) => {
			return renderParameterDeclaration(param, context.toCType);
		})
		.join(", ");
	const returnType =
		functionExpression.returnType?.name ??
		methodDefinition?.returnType ??
		decodeFunctionType(methodDefinition?.type)?.returnType ??
		DATA_TYPE.void;
	return { params, returnType };
};

const renderInlineFunctionBody = (functionExpression, context, returnType) => {
	const savedReturnType = context.functionReturnType;
	context.functionReturnType = returnType;
	const body = renderFunctionBody(functionExpression, context)
		.map((line) => (line ? `\t${line}` : ""))
		.join("\n");
	context.functionReturnType = savedReturnType;
	return body;
};

// Renders an inline callback-record method (`{ onEvent: (value) => {...} }`) as a
// CAPTURELESS C++ lambda: it converts implicitly to the slot's function-pointer
// type, so the struct shape is unchanged.
export const renderFunctionExpression = (
	functionExpression,
	context,
	methodDefinition = null,
) => {
	const { params, returnType } = resolveInlineFunctionSignature(
		functionExpression,
		context,
		methodDefinition,
	);
	const body = renderInlineFunctionBody(
		functionExpression,
		context,
		returnType,
	);
	return `[](${params}) -> ${context.toCType(returnType)} {\n${body}\n}`;
};

// Hoists an inline function of an ANONYMOUS object literal to a named file-scope
// function and returns its name, so the aggregate stores a plain function
// pointer instead of a lambda. avr-gcc 7.3 (`-flto -Os`) hits an internal
// compiler error on a lambda returning a non-trivial type inside an aggregate;
// a named function avoids it and is equally valid C++11. The name is stable per
// node so rendering the same literal twice reuses the same hoisted function.
export const renderHoistedFunctionExpression = (
	functionExpression,
	context,
	methodDefinition = null,
) => {
	const existingName = context.getHoistedFunctionName?.(functionExpression);
	if (existingName) {
		return existingName;
	}
	const name = context.createHoistedFunctionName();
	const { params, returnType } = resolveInlineFunctionSignature(
		functionExpression,
		context,
		methodDefinition,
	);
	const body = renderInlineFunctionBody(
		functionExpression,
		context,
		returnType,
	);
	const definition = `${context.toCType(returnType)} ${name}(${params}) {\n${body}\n}`;
	context.registerHoistedFunction(functionExpression, name, definition);
	return name;
};
