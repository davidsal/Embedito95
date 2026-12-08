import { AST_NODE } from "../constants.js";
import {
	getNarrowingKey,
	SELECTION_OPERATORS,
	unwrapNarrowingSyntax,
} from "./narrowing.js";
import { isPathMutated } from "./narrowing-aliases.js";
import { unwrapParentheses } from "./types.js";

// Declared type names of the receiver, following selections and call returns.
// A conditional/logical receiver hands whichever branch runs to the call, so
// the member resolution must consider every branch's type: `(flag ? holderA :
// holderB).run()` with both typed `Holder` declares `run` even when the concrete
// value cannot be resolved.
const getDeclaredTypeNames = (node, context) => {
	const parenthesized = unwrapParentheses(node);
	// A cast declares the type it asserts: `(getHolder() as Holder)` is typed
	// `Holder` even when the operand is a call whose concrete return value is not
	// resolvable, so the asserted type drives the member/guard resolution. Fall
	// back to the operand when the cast has no resolvable target name.
	if (parenthesized?.type === AST_NODE.asExpression) {
		const targetName = parenthesized.targetType?.name;
		if (targetName) {
			return [targetName];
		}
		return getDeclaredTypeNames(parenthesized.expression, context);
	}
	const unwrapped = unwrapNarrowingSyntax(parenthesized);
	if (!unwrapped) {
		return [];
	}
	if (unwrapped.type === AST_NODE.identifier) {
		const names = context.variableTypeNames.get(unwrapped.name);
		return names ? [...names] : [];
	}
	if (unwrapped.type === AST_NODE.conditionalExpression) {
		return [
			...getDeclaredTypeNames(unwrapped.consequent, context),
			...getDeclaredTypeNames(unwrapped.alternate, context),
		];
	}
	if (
		unwrapped.type === AST_NODE.binaryExpression &&
		SELECTION_OPERATORS.has(unwrapped.operator)
	) {
		return [
			...getDeclaredTypeNames(unwrapped.left, context),
			...getDeclaredTypeNames(unwrapped.right, context),
		];
	}
	// A member access resolves to the declared type of that field: `transport`
	// typed `Transport` with `holder: Holder` makes `transport.holder` typed
	// `Holder`, so `transport.holder.run()` can see the function member.
	if (unwrapped.type === AST_NODE.memberExpression && !unwrapped.computed) {
		const propertyName =
			unwrapped.property?.type === AST_NODE.identifier
				? unwrapped.property.name
				: null;
		if (!propertyName) {
			return [];
		}
		const names = [];
		for (const typeName of getDeclaredTypeNames(unwrapped.object, context)) {
			const memberType = context.typeMemberTypes
				.get(typeName)
				?.get(propertyName);
			if (memberType) {
				names.push(memberType);
			}
		}
		return names;
	}
	if (unwrapped.type === AST_NODE.callExpression) {
		const callee = unwrapParentheses(unwrapped.callee);
		if (callee?.type === AST_NODE.identifier) {
			const functionNode = context.functionBodies.get(callee.name);
			const returnType =
				functionNode?.returnType?.name ??
				functionNode?.returnTypeAnnotation?.type ??
				null;
			return returnType ? [returnType] : [];
		}
	}
	return [];
};

// The value stored in a composite literal for `property`: `{ clear: clear }`
// yields the `clear` reference, `{ run: (value) => {...} }` the inline closure.
// Resolving the stored value keeps a direct method call precise instead of
// treating every function-typed field as an unknown escape.
const findObjectLiteralMember = (node, property) => {
	const unwrapped = unwrapParentheses(node);
	if (unwrapped?.type !== AST_NODE.objectLiteral) {
		return null;
	}
	for (const entry of unwrapped.properties ?? []) {
		const entryName =
			typeof entry?.key === "string" ? entry.key : (entry?.key?.name ?? null);
		if (entryName === property) {
			return entry.value ?? null;
		}
	}
	return null;
};

// The object literals an expression can denote, following binding aliases and
// nested literal members: `h2` aliases `holder`, and `holder.nested` yields the
// nested literal. Soundness over precision: every reachable literal is returned
// so a mutation through any alias is detected.
export const collectObjectLiterals = (
	node,
	context,
	visited,
	literals = [],
) => {
	const unwrapped = unwrapNarrowingSyntax(node);
	if (!unwrapped) {
		return literals;
	}
	if (unwrapped.type === AST_NODE.objectLiteral) {
		if (!literals.includes(unwrapped)) {
			literals.push(unwrapped);
		}
		return literals;
	}
	if (unwrapped.type === AST_NODE.identifier) {
		const name = unwrapped.name;
		if (!name || visited.has(name)) {
			return literals;
		}
		visited.add(name);
		for (const initializer of context.bindingInitializers.get(name) ?? []) {
			collectObjectLiterals(initializer, context, visited, literals);
		}
		return literals;
	}
	if (unwrapped.type === AST_NODE.memberExpression && !unwrapped.computed) {
		const propertyName =
			unwrapped.property?.type === AST_NODE.identifier
				? unwrapped.property.name
				: null;
		if (!propertyName) {
			return literals;
		}
		for (const objectLiteral of collectObjectLiterals(
			unwrapped.object,
			context,
			visited,
			[],
		)) {
			const memberValue = findObjectLiteralMember(objectLiteral, propertyName);
			if (memberValue) {
				collectObjectLiterals(memberValue, context, visited, literals);
			}
		}
		return literals;
	}
	// A container selected by a conditional or a logical/nullish expression is
	// handed to the call exactly like a direct argument: `invoke(flag ? holderA :
	// holderB)` receives whichever literal runs, so both sides are collected.
	if (unwrapped.type === AST_NODE.conditionalExpression) {
		collectObjectLiterals(unwrapped.consequent, context, visited, literals);
		collectObjectLiterals(unwrapped.alternate, context, visited, literals);
		return literals;
	}
	if (
		unwrapped.type === AST_NODE.binaryExpression &&
		SELECTION_OPERATORS.has(unwrapped.operator)
	) {
		collectObjectLiterals(unwrapped.left, context, visited, literals);
		collectObjectLiterals(unwrapped.right, context, visited, literals);
	}
	return literals;
};

// Resolves the stored value of a literal member to a function reference. An
// inline closure is analyzed on the spot; anything else goes through the normal
// reference resolution.
const resolveMemberFunctionValue = (value, context, visited) => {
	const unwrapped = unwrapParentheses(value);
	if (unwrapped?.type === AST_NODE.functionExpression) {
		return { inlineFunction: unwrapped };
	}
	return resolveFunctionReference(value, context, visited);
};

const referencesEqual = (left, right) => {
	if (!left || !right) {
		return left === right;
	}
	if (left.unknown && right.unknown) {
		return true;
	}
	if (left.inlineFunction || right.inlineFunction) {
		return left.inlineFunction === right.inlineFunction;
	}
	return left.name === right.name;
};

const dedupeReferences = (references) => {
	const unique = [];
	for (const reference of references) {
		if (!reference) {
			continue;
		}
		const alreadyPresent = unique.some((existing) => {
			return referencesEqual(existing, reference);
		});
		if (!alreadyPresent) {
			unique.push(reference);
		}
	}
	return unique;
};

// Resolves an expression to the function it denotes. A named module function
// (or an alias chain that ends at one) yields `{ name }`; a function-typed
// parameter/local or a function-typed field yields `{ unknown: true }`, because
// the concrete function is not tracked; anything else is not a function value.
// A name declared in more than one scope is ambiguous: its initializers are
// resolved independently and conflicting results collapse to `unknown` instead
// of silently picking whichever declaration the traversal saw last.
export const resolveFunctionReference = (
	node,
	context,
	visited = new Set(),
) => {
	const unwrapped = unwrapParentheses(node);
	if (!unwrapped) {
		return null;
	}
	if (unwrapped.type === AST_NODE.identifier) {
		const name = unwrapped.name;
		if (!name || visited.has(name)) {
			return null;
		}
		visited.add(name);
		const resolvedInitializers = [];
		for (const initializer of context.bindingInitializers.get(name) ?? []) {
			const resolved = resolveFunctionReference(
				initializer,
				context,
				new Set(visited),
			);
			if (resolved) {
				resolvedInitializers.push(resolved);
			}
		}
		const uniqueInitializers = dedupeReferences(resolvedInitializers);
		if (uniqueInitializers.length === 1) {
			return uniqueInitializers[0];
		}
		if (uniqueInitializers.length > 1) {
			return { unknown: true };
		}
		if (context.namedFunctionNames.has(name)) {
			return { name };
		}
		if (context.functionTypedBindings.has(name)) {
			return { unknown: true };
		}
		return null;
	}
	if (unwrapped.type === AST_NODE.memberExpression && !unwrapped.computed) {
		const propertyName =
			unwrapped.property?.type === AST_NODE.identifier
				? unwrapped.property.name
				: null;
		if (!propertyName) {
			return null;
		}
		const typeNames = getDeclaredTypeNames(unwrapped.object, context);
		const typeMemberIsFunction = typeNames.some((typeName) => {
			return context.functionTypeMembers.get(typeName)?.has(propertyName);
		});
		// A conditional/logical receiver whose branches can hold a function member
		// cannot be proven safe: whichever branch runs may be an opaque value whose
		// member is a writer. Fail-closed instead of trusting a single resolvable
		// branch (e.g. `(flag ? holderQuiet : holderParam).run()`).
		const receiver = unwrapNarrowingSyntax(unwrapped.object);
		const receiverIsSelection =
			receiver?.type === AST_NODE.conditionalExpression ||
			(receiver?.type === AST_NODE.binaryExpression &&
				SELECTION_OPERATORS.has(receiver.operator));
		if (receiverIsSelection && typeMemberIsFunction) {
			return { unknown: true };
		}
		const literals = collectObjectLiterals(
			unwrapped.object,
			context,
			new Set(),
			[],
		);
		const memberReferences = dedupeReferences(
			literals
				.map((literal) => {
					return findObjectLiteralMember(literal, propertyName);
				})
				.filter(Boolean)
				.map((value) => {
					return resolveMemberFunctionValue(value, context, new Set(visited));
				}),
		);
		const accessPath = getNarrowingKey(unwrapped);
		const memberIsFunction =
			memberReferences.length > 0 || typeMemberIsFunction;
		// The literal that supplied this function field has been mutated since it
		// was written (`holder.run = clear`, `holder = {...}`): the stored value is
		// stale, so the call may run any writer and must be treated as an escape.
		if (memberIsFunction && accessPath && isPathMutated(accessPath, context)) {
			return { unknown: true };
		}
		if (memberReferences.length === 1) {
			return memberReferences[0];
		}
		if (memberReferences.length > 1) {
			return { unknown: true };
		}
		if (typeMemberIsFunction) {
			return { unknown: true };
		}
	}
	return null;
};
