import { AST_NODE } from "../constants.js";
import { getNarrowingKey, LOCATION_PROPERTY } from "./narrowing.js";
import { collectCapturedWrites } from "./narrowing-captured.js";
import { statementFallsThroughWithAssignment } from "./narrowing-flow.js";
import {
	findFirstAssignmentLocation,
	narrowingSurvivesTest,
} from "./narrowing-invalidation.js";
import { attachNestedFunctionBarriers } from "./narrowing-regions.js";
import {
	collectAliasCopyScopes,
	createNarrowingRegion,
	hasLiveAliasCopyBefore,
} from "./narrowing-shadows.js";
import { endsWithReturn } from "./statement-flow.js";
import { isNullLiteralNode, unwrapParentheses } from "./types.js";

const analyzeNarrowingTest = (test, polarity) => {
	const node = unwrapParentheses(test);
	if (!node) {
		return [];
	}
	if (node.type === AST_NODE.binaryExpression) {
		if (node.operator === "&&") {
			return polarity
				? [
						...analyzeNarrowingTest(node.left, true),
						...analyzeNarrowingTest(node.right, true),
					]
				: [];
		}
		if (node.operator === "||") {
			return polarity
				? []
				: [
						...analyzeNarrowingTest(node.left, false),
						...analyzeNarrowingTest(node.right, false),
					];
		}
		if (node.operator !== "==" && node.operator !== "!=") {
			return [];
		}
		const nullOnLeft = isNullLiteralNode(node.left);
		const nullOnRight = isNullLiteralNode(node.right);
		if (nullOnLeft === nullOnRight) {
			return [];
		}
		const other = nullOnLeft ? node.right : node.left;
		const key = getNarrowingKey(other);
		if (!key) {
			return [];
		}
		const isEquality = node.operator === "==";
		return [
			{
				name: key,
				isNotNull: isEquality ? !polarity : polarity,
				loc: node.loc ?? null,
			},
		];
	}
	if (node.type === AST_NODE.unaryExpression && node.operator === "!") {
		return analyzeNarrowingTest(node.argument, !polarity);
	}
	const key = getNarrowingKey(node);
	return polarity && key
		? [{ name: key, isNotNull: true, loc: node.loc ?? null }]
		: [];
};

const collectNonNullNarrowings = (test, polarity) => {
	return analyzeNarrowingTest(test, polarity).filter((entry) => {
		return entry.isNotNull;
	});
};

const analyzeAfterNarrowings = (test) => {
	const node = unwrapParentheses(test);
	if (!node) {
		return [];
	}
	if (node.type === AST_NODE.unaryExpression && node.operator === "!") {
		const key = getNarrowingKey(node.argument);
		return key ? [{ name: key, isNotNull: true, loc: node.loc ?? null }] : [];
	}
	if (node.type === AST_NODE.binaryExpression && node.operator === "==") {
		const nullOnLeft = isNullLiteralNode(node.left);
		const nullOnRight = isNullLiteralNode(node.right);
		if (nullOnLeft === nullOnRight) {
			return [];
		}
		const other = nullOnLeft ? node.right : node.left;
		const key = getNarrowingKey(other);
		return key ? [{ name: key, isNotNull: true, loc: node.loc ?? null }] : [];
	}
	return [];
};

const pushNarrowingRegions = (
	regions,
	narrowings,
	loc,
	node,
	testNode,
	analysis,
) => {
	if (!loc) {
		return;
	}
	for (const narrowing of narrowings) {
		if (!narrowingSurvivesTest(narrowing, testNode, analysis)) {
			continue;
		}
		regions.push(createNarrowingRegion(narrowing.name, loc, node, analysis));
	}
};

const pushBranchNarrowingRegions = (
	regions,
	narrowings,
	branchNode,
	loc,
	testNode,
	analysis,
) => {
	if (!loc) {
		return;
	}
	for (const narrowing of narrowings) {
		if (!narrowingSurvivesTest(narrowing, testNode, analysis)) {
			continue;
		}
		regions.push(
			createNarrowingRegion(narrowing.name, loc, branchNode, analysis),
		);
	}
};

const resolveAfterRegionEnd = (
	body,
	statementIndex,
	name,
	fallbackEnd,
	analysis,
) => {
	const statementsAfter = body.slice(statementIndex + 1);
	const invalidationLocation = findFirstAssignmentLocation(
		statementsAfter,
		name,
		analysis,
	);
	return (
		invalidationLocation?.end ?? invalidationLocation?.start ?? fallbackEnd
	);
};

const collectIfStatementNarrowings = (
	statement,
	body,
	statementIndex,
	regions,
	analysis,
) => {
	if (statement?.type !== AST_NODE.ifStatement) {
		return;
	}
	pushBranchNarrowingRegions(
		regions,
		collectNonNullNarrowings(statement.test, true),
		statement.consequent,
		statement.consequent?.loc,
		statement.test,
		analysis,
	);
	pushBranchNarrowingRegions(
		regions,
		collectNonNullNarrowings(statement.test, false),
		statement.alternate,
		statement.alternate?.loc,
		statement.test,
		analysis,
	);
	const after = analyzeAfterNarrowings(statement.test);
	if (
		after.length === 0 ||
		!statement.loc?.end ||
		!endsWithReturn(statement.consequent)
	) {
		return;
	}
	const fallbackEnd = body[body.length - 1]?.loc?.end ?? statement.loc.end;
	for (const narrowing of after) {
		if (
			statementFallsThroughWithAssignment(
				statement.alternate,
				narrowing.name,
				analysis,
			) ||
			!narrowingSurvivesTest(narrowing, statement.test, analysis)
		) {
			continue;
		}
		const regionEnd = resolveAfterRegionEnd(
			body,
			statementIndex,
			narrowing.name,
			fallbackEnd,
			analysis,
		);
		const statementsAfter = body.slice(statementIndex + 1);
		regions.push(
			createNarrowingRegion(
				narrowing.name,
				{ start: statement.loc.end, end: regionEnd },
				statementsAfter,
				analysis,
			),
		);
	}
};

const collectExpressionNarrowings = (node, regions, analysis) => {
	if (
		node?.type === AST_NODE.binaryExpression &&
		(node.operator === "&&" || node.operator === "||")
	) {
		pushNarrowingRegions(
			regions,
			collectNonNullNarrowings(node.left, node.operator === "&&"),
			node.right?.loc,
			node.right,
			node.left,
			analysis,
		);
	}
	if (node?.type === AST_NODE.conditionalExpression) {
		pushNarrowingRegions(
			regions,
			collectNonNullNarrowings(node.test, true),
			node.consequent?.loc,
			node.consequent,
			node.test,
			analysis,
		);
		pushNarrowingRegions(
			regions,
			collectNonNullNarrowings(node.test, false),
			node.alternate?.loc,
			node.alternate,
			node.test,
			analysis,
		);
	}
	if (node?.type === AST_NODE.whileStatement) {
		pushNarrowingRegions(
			regions,
			collectNonNullNarrowings(node.test, true),
			node.body?.loc,
			node.body,
			node.test,
			analysis,
		);
	}
};

const visitStatementList = (statements, regions, analysis) => {
	for (let index = 0; index < statements.length; index += 1) {
		collectIfStatementNarrowings(
			statements[index],
			statements,
			index,
			regions,
			analysis,
		);
		visitNarrowingNodes(statements[index], regions, analysis);
	}
};

const visitNarrowingNodes = (node, regions, analysis) => {
	if (node?.type === AST_NODE.blockStatement) {
		visitStatementList(node.body ?? [], regions, analysis);
		return;
	}
	// The async lowering moves the body into a step-machine `switch`: the `if`
	// statements that give a local its narrowing now live in a case's consequent
	// list, not directly in a block body, so walk those lists as well.
	if (node?.type === AST_NODE.switchStatement) {
		for (const switchCase of node.cases ?? []) {
			visitStatementList(switchCase.consequent ?? [], regions, analysis);
		}
		return;
	}
	collectExpressionNarrowings(node, regions, analysis);
	for (const [key, value] of Object.entries(node ?? {})) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				visitNarrowingNodes(item, regions, analysis);
			}
		} else if (value && typeof value === "object") {
			visitNarrowingNodes(value, regions, analysis);
		}
	}
};

export const collectNullNarrowing = (ast) => {
	const regions = [];
	const analysis = collectCapturedWrites(ast);
	visitNarrowingNodes(ast, regions, analysis);
	// Module-level copies are alive for every later region: the program range is
	// their scope end, so an alias created at the top level blocks the narrowing
	// in the functions that follow it.
	const programEnd = ast.loc?.end ?? null;
	const aliasCopies = collectAliasCopyScopes(
		ast,
		programEnd,
		programEnd,
		[],
		programEnd !== null,
		analysis,
	);
	const liveRegions = regions.filter((region) => {
		return !hasLiveAliasCopyBefore(aliasCopies, region.name, region.loc);
	});
	return attachNestedFunctionBarriers(liveRegions, ast);
};
