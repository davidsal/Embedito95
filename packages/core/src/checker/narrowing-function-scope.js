import { AST_NODE } from "../constants.js";
import {
	collectCompositeNarrowingKeys,
	getNarrowingKey,
	getWriteTargetKey,
	LOCATION_PROPERTY,
	unwrapNarrowingSyntax,
} from "./narrowing.js";
import {
	addFunctionWriteKey,
	hasPrimitiveAliasAnnotation,
	recordAliasValue,
} from "./narrowing-aliases.js";

// Type-declaration member kind for a method (`run(): void`), distinct from a
// field (`holder: Holder`). The parser stores it in `member.kind`.
const TYPE_MEMBER_KIND_METHOD = "method";

// Local bindings that alias a captured path: `const alias = reading` means a
// write through `alias.value` mutates `reading.value`, so the alias is expanded
// to the captured path before the bound-name filter drops it.
export const collectFunctionAliases = (node, aliases) => {
	if (!node || typeof node !== "object") {
		return aliases;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectFunctionAliases(item, aliases);
		}
		return aliases;
	}
	if (node.type === AST_NODE.functionExpression) {
		return aliases;
	}
	if (node.type === AST_NODE.variableDeclaration) {
		for (const declaration of node.declarations ?? []) {
			recordAliasValue(
				aliases,
				declaration?.id?.name,
				declaration?.init,
				!hasPrimitiveAliasAnnotation(declaration),
			);
		}
	}
	if (node.type === AST_NODE.assignmentExpression) {
		const target = unwrapNarrowingSyntax(node.left);
		// Any lvalue that stores the receiver aliases the same handle: a plain
		// binding or member path (`alias = reading`, `box.reader = reading`) and
		// an indexed element (`bag[0] = reading`, `arr[i].field = reading`) all
		// let later writes reach the receiver. The index has no single narrowing
		// key, so the root the index descends from is recorded as the target.
		const targetKey = getWriteTargetKey(target);
		if (targetKey) {
			recordAliasValue(aliases, targetKey, node.right, true);
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectFunctionAliases(value, aliases);
	}
	return aliases;
};

export const collectFunctionWriteKeys = (node, boundNames, keys, aliases) => {
	if (!node || typeof node !== "object") {
		return keys;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectFunctionWriteKeys(item, boundNames, keys, aliases);
		}
		return keys;
	}
	if (node.type === AST_NODE.functionExpression) {
		return keys;
	}
	if (node.type === AST_NODE.assignmentExpression) {
		addFunctionWriteKey(
			getWriteTargetKey(node.left),
			boundNames,
			keys,
			aliases,
		);
	}
	if (node.type === AST_NODE.updateExpression) {
		addFunctionWriteKey(
			getWriteTargetKey(node.argument),
			boundNames,
			keys,
			aliases,
		);
	}
	if (node.type === AST_NODE.callExpression) {
		const argumentKeys = [];
		for (const argument of node.arguments ?? []) {
			collectCompositeNarrowingKeys(argument, argumentKeys);
		}
		const callee = node.callee;
		if (callee?.type === AST_NODE.memberExpression) {
			argumentKeys.push(getNarrowingKey(callee.object));
		}
		for (const key of argumentKeys) {
			addFunctionWriteKey(key, boundNames, keys, aliases);
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectFunctionWriteKeys(value, boundNames, keys, aliases);
	}
	return keys;
};

// The names a function binds in its own scope: parameters and declarations of
// its body. Nested functions are a separate scope and are skipped.
export const collectFunctionBoundNames = (node, boundNames) => {
	if (!node || typeof node !== "object") {
		return boundNames;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectFunctionBoundNames(item, boundNames);
		}
		return boundNames;
	}
	if (node.type === AST_NODE.functionExpression) {
		return boundNames;
	}
	if (node.type === AST_NODE.variableDeclaration) {
		for (const declaration of node.declarations ?? []) {
			if (declaration?.id?.name) {
				boundNames.add(declaration.id.name);
			}
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectFunctionBoundNames(value, boundNames);
	}
	return boundNames;
};

export const collectNamedFunctionDeclarations = (node, declarations) => {
	if (!node || typeof node !== "object") {
		return declarations;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectNamedFunctionDeclarations(item, declarations);
		}
		return declarations;
	}
	if (node.type === AST_NODE.variableDeclaration) {
		for (const declaration of node.declarations ?? []) {
			if (
				declaration?.id?.name &&
				declaration?.init?.type === AST_NODE.functionExpression
			) {
				declarations.push({
					name: declaration.id.name,
					functionNode: declaration.init,
				});
			}
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectNamedFunctionDeclarations(value, declarations);
	}
	return declarations;
};

// A function-type annotation (`() => void`, `(value: f32) => void`) marks a
// binding that holds a function value. The parser exposes the signature on
// `functionType`, so no type resolution is needed to recognize it.
const getFunctionTypeAnnotation = (annotation) => {
	if (!annotation) {
		return null;
	}
	return annotation.functionType ?? null;
};

// Members declared as methods (`{ clear: () => void }`) or fields whose type is
// a function signature hold function values. When the stored value cannot be
// resolved (a parameter or a field assigned at runtime), calling through one of
// them may run a tracked writer, so the fallback is an escape.
export const collectFunctionTypeMembers = (node, membersByType) => {
	if (!node || typeof node !== "object") {
		return membersByType;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectFunctionTypeMembers(item, membersByType);
		}
		return membersByType;
	}
	if (node.type === AST_NODE.typeDeclaration && node.name) {
		const memberNames = new Set();
		for (const member of node.members ?? []) {
			if (
				member?.kind === TYPE_MEMBER_KIND_METHOD ||
				member?.returnTypeAnnotation?.functionType
			) {
				memberNames.add(member.name);
			}
		}
		if (memberNames.size > 0) {
			membersByType.set(node.name, memberNames);
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectFunctionTypeMembers(value, membersByType);
	}
	return membersByType;
};

// Declared member types of every object type: `Transport = { holder: Holder }`
// maps `Transport.holder` to `Holder`, so a member receiver can resolve the type
// of the nested field it selects (`transport.holder.run()`).
export const collectTypeMemberTypes = (node, memberTypesByType) => {
	if (!node || typeof node !== "object") {
		return memberTypesByType;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectTypeMemberTypes(item, memberTypesByType);
		}
		return memberTypesByType;
	}
	if (node.type === AST_NODE.typeDeclaration && node.name) {
		const memberTypes = new Map();
		for (const member of node.members ?? []) {
			const memberType =
				member?.returnType ?? member?.returnTypeAnnotation?.type ?? null;
			if (member?.name && memberType) {
				memberTypes.set(member.name, memberType);
			}
		}
		if (memberTypes.size > 0) {
			memberTypesByType.set(node.name, memberTypes);
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectTypeMemberTypes(value, memberTypesByType);
	}
	return memberTypesByType;
};

// Bindings whose value is a function of unknown identity: parameters and
// locals annotated with a function type. A call through one of them cannot be
// matched to a write set, so it is treated conservatively as an escape.
export const collectFunctionTypedBindings = (context, node) => {
	if (!node || typeof node !== "object") {
		return context;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectFunctionTypedBindings(context, item);
		}
		return context;
	}
	const addTypeName = (name, typeName) => {
		let names = context.variableTypeNames.get(name);
		if (!names) {
			names = new Set();
			context.variableTypeNames.set(name, names);
		}
		names.add(typeName);
	};
	const addInitializer = (name, init) => {
		if (!init) {
			return;
		}
		let initializers = context.bindingInitializers.get(name);
		if (!initializers) {
			initializers = [];
			context.bindingInitializers.set(name, initializers);
		}
		initializers.push(init);
	};
	if (node.type === AST_NODE.functionExpression) {
		for (const parameter of node.params ?? []) {
			if (!parameter?.name) {
				continue;
			}
			const annotation = parameter.typeAnnotation ?? parameter.functionType;
			if (getFunctionTypeAnnotation(annotation)) {
				context.functionTypedBindings.add(parameter.name);
			} else if (annotation?.type) {
				addTypeName(parameter.name, annotation.type);
			}
		}
	}
	if (node.type === AST_NODE.variableDeclaration) {
		for (const declaration of node.declarations ?? []) {
			const name = declaration?.id?.name;
			if (!name) {
				continue;
			}
			const annotation =
				declaration.typeAnnotation ?? declaration.id?.typeAnnotation;
			if (getFunctionTypeAnnotation(annotation)) {
				context.functionTypedBindings.add(name);
			}
			if (annotation?.type && !annotation.functionType) {
				addTypeName(name, annotation.type);
			}
			addInitializer(name, declaration.init);
		}
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectFunctionTypedBindings(context, value);
	}
	return context;
};
