import {
	getNonNullableType,
	isFlashStringType,
	isNarrowedAt,
	isNullableType,
	isNullLiteralNode,
	isStringType,
	parseArrayType,
} from "../checker/index.js";
import { resolveObjectFieldType } from "../checker/object-shapes.js";
import { AST_NODE } from "../constants.js";
import { isFloatType } from "./c-types.js";
import {
	isFloatToIntegerCast,
	needsFlashStringMaterialization,
	storageCast,
} from "./cast.js";
// The assignment renderer depends on the expression renderer (one-way): callers
// reach this module through the `renderAssignmentExpression` hook injected into
// the render context, so `expression.js` never imports this module and the ESM
// graph stays acyclic between the two.
import {
	renderAssignmentTarget,
	renderExpression,
	resolveMemberReceiverType,
} from "./expression.js";
import {
	renderArrayFieldValue,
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

const resolveObjectAssignmentHandleTarget = (
	targetType,
	leftIsIdentifier,
	node,
	context,
) => {
	if (context.isObjectHandle?.(targetType)) {
		return targetType;
	}
	if (leftIsIdentifier || node.operator !== "=") {
		return null;
	}
	const memberType = resolveMemberReceiverType(node.left, context);
	if (memberType && context.isObjectHandle?.(memberType)) {
		return memberType;
	}
	return null;
};

// An array literal stored into a nullable array payload has no expression type
// of its own, so it must be built with the payload's element type and wrapped:
// `nullable<core_array::Array<E>>{ false, core_array::Array<E>(...) }`. The
// element-wise constructor is the same one object-field array literals use, so
// `E` is resolved once from the target type (never from the literal).
export const renderNullableArrayLiteral = (
	targetType,
	initNode,
	context,
	lines,
) => {
	if (initNode?.type !== AST_NODE.arrayLiteral) {
		return null;
	}
	const payloadType = getNonNullableType(targetType);
	if (!parseArrayType(payloadType)) {
		return null;
	}
	return renderArrayFieldValue(initNode, payloadType, context, lines);
};

// Resolves the declared type of an assignment target when it is nullable: an
// identifier whose type is nullable, or an optional object field (stored as
// `nullable<T>`). Lets `x = null` / `obj.field = null` emit the correctly typed
// `nullable<T>{ true, zero }` instead of the generic null literal.
const resolveNullableTargetType = (node, context) => {
	if (node?.type === AST_NODE.identifier) {
		const type = context.resolveNameType?.(node.name, node.loc) ?? null;
		return isNullableType(type) ? type : null;
	}
	if (node?.type === AST_NODE.memberExpression) {
		const receiverType =
			node.object?.type === AST_NODE.thisExpression
				? context.selfType
				: resolveMemberReceiverType(node.object, context);
		const field =
			context.objectTypes?.[receiverType]?.fields?.[node.property?.name];
		if (field?.optional || isNullableType(field?.type)) {
			return field.type;
		}
		return null;
	}
	return null;
};

// Wraps/unwraps the RHS of `target = value` when the target is nullable: a null
// RHS becomes `nullable<T>{ true, zero }`, a non-null value into a nullable
// target becomes `nullable<T>{ false, value }`.
const renderNullableAssignmentValue = (
	node,
	stored,
	rhsType,
	context,
	lines,
) => {
	if (node.operator !== "=") {
		return null;
	}
	const targetType = resolveNullableTargetType(node.left, context);
	if (!targetType) {
		return null;
	}
	const entry = resolveOptionalEntry(targetType, context);
	if (isNullLiteralNode(node.right)) {
		return renderOptionalNull(entry, context.float64Software);
	}
	const arrayLiteral = renderNullableArrayLiteral(
		targetType,
		node.right,
		context,
		lines,
	);
	if (arrayLiteral) {
		return renderOptionalWrap(entry, arrayLiteral, context.float64Software);
	}
	// A non-null object literal has no expression type of its own, so it is
	// always an engaged value for a nullable target.
	if (node.right?.type === AST_NODE.objectLiteral) {
		return renderOptionalWrap(entry, stored, context.float64Software);
	}
	if (!rhsType || isNullableType(rhsType)) {
		return null;
	}
	return renderOptionalWrap(entry, stored, context.float64Software);
};

const resolveIndexTargetType = (node, context) => {
	if (node?.type !== AST_NODE.indexExpression) {
		return null;
	}
	const elementType = parseArrayType(
		resolveMemberReceiverType(node.object, context),
	)?.elementType;
	return elementType &&
		(isStringType(elementType) || parseArrayType(elementType))
		? elementType
		: null;
};

// An array literal assigned to an array target only needs the typed,
// element-wise constructor when it contains FlashString leaves (which must be
// materialized) or nested arrays; plain numeric/empty literals keep their
// existing brace form.
const arrayLiteralNeedsTypedRender = (node, arrayType, context) => {
	const elementType = parseArrayType(arrayType)?.elementType;
	if (!elementType) {
		return false;
	}
	if (parseArrayType(elementType)) {
		return (node.elements ?? []).some((element) => {
			return (
				element?.type === AST_NODE.arrayLiteral &&
				arrayLiteralNeedsTypedRender(element, elementType, context)
			);
		});
	}
	return (node.elements ?? []).some((element) => {
		if (element?.type === AST_NODE.arrayLiteral) {
			return false;
		}
		const elementTypeName = expressionDataType(
			element,
			context.resolveNameType,
			context.ast,
			context.floatContext,
			context.resolveCallType,
			context.wordSize,
			makeThisFieldResolver(context),
			context.narrowingRegions,
			makeThisMethodResolver(context),
			context.objectTypes,
		);
		return isFlashStringType(getNonNullableType(elementTypeName));
	});
};

// Renders `target <op> value` using the declared type of the target. A plain
// `=` on a narrowed nullable must assign through the declared `nullable<T>`
// name (the RHS is wrapped by renderNullableAssignmentValue); only compound
// operators read the narrowed `.value`. Reused by expression statements, the
// generic expression path (assignment used as a value, e.g. in a ternary) and
// the for init/update clauses so none emits `<name>.value = nullable<T>{…}`.
export const renderAssignmentExpression = (node, context, lines) => {
	const leftIsIdentifier = node.left?.type === AST_NODE.identifier;
	const thisFieldType =
		node.left?.type === AST_NODE.memberExpression &&
		node.left.object?.type === AST_NODE.thisExpression
			? (context.objectTypes?.[context.selfType]?.fields?.[
					node.left.property?.name
				]?.type ?? null)
			: null;
	const memberFieldType =
		node.left?.type === AST_NODE.memberExpression && !thisFieldType
			? resolveObjectFieldType(
					resolveMemberReceiverType(node.left.object, context),
					node.left.property?.name,
					context.objectTypes,
				)
			: null;
	const indexElementType = resolveIndexTargetType(node.left, context);
	const targetName = leftIsIdentifier ? node.left?.name : null;
	const targetType = targetName
		? (context.resolveNameType(targetName) ?? null)
		: (thisFieldType ?? memberFieldType ?? indexElementType);
	context.floatContext = isFloatType(targetType) ? targetType : null;
	const isLiteral = node.right?.type === AST_NODE.literal;
	const rhsType = expressionDataType(
		node.right,
		context.resolveNameType,
		context.ast,
		context.floatContext,
		context.resolveCallType,
		context.wordSize,
		makeThisFieldResolver(context),
		context.narrowingRegions,
		makeThisMethodResolver(context),
		context.objectTypes,
	);
	const renderedLeft = leftIsIdentifier
		? node.operator !== "=" &&
			isNarrowedAt(node.left.name, node.left.loc, context.narrowingRegions) &&
			isNullableType(targetType)
			? `${targetName}.value`
			: targetName
		: node.operator === "="
			? renderAssignmentTarget(node.left, context, lines)
			: renderExpression(node.left, context, lines);
	const renderedArray =
		node.right?.type === AST_NODE.arrayLiteral &&
		parseArrayType(targetType) &&
		arrayLiteralNeedsTypedRender(node.right, targetType, context)
			? renderArrayFieldValue(node.right, targetType, context, lines)
			: null;
	const renderedValue =
		renderedArray ??
		renderObjectLiteralForType(node.right, targetType, context, lines);
	const rendered =
		renderedValue ?? renderGroupedExpression(node.right, context, lines);
	const handleTargetType = resolveObjectAssignmentHandleTarget(
		targetType,
		leftIsIdentifier,
		node,
		context,
	);
	const handleStorageType = handleTargetType
		? getNonNullableType(handleTargetType)
		: null;
	const objectLiteralInit =
		node.right?.type === AST_NODE.objectLiteral &&
		node.operator === "=" &&
		handleStorageType
			? `${context.toCType(handleStorageType)}(${context.objectStorageCType(handleStorageType)}${rendered})`
			: null;
	const floatTruncation = isFloatToIntegerCast(rhsType, targetType);
	const flashMaterialization = needsFlashStringMaterialization(
		targetType,
		rhsType,
	);
	const skipStorageCast =
		Boolean(objectLiteralInit) ||
		((isLiteral || Boolean(memberFieldType)) &&
			!floatTruncation &&
			!flashMaterialization);
	const stored = skipStorageCast
		? (objectLiteralInit ?? rendered)
		: storageCast(
				rendered,
				targetType,
				rhsType,
				context.wordCType,
				context.toCType,
			);
	const nullableStored = renderNullableAssignmentValue(
		node,
		stored,
		rhsType,
		context,
		lines,
	);
	return `${renderedLeft} ${node.operator} ${nullableStored ?? stored}`;
};
