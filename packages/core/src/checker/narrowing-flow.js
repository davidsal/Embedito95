import { AST_NODE } from "../constants.js";
import { isAssignmentToName } from "./narrowing-invalidation.js";
import { endsWithReturn } from "./statement-flow.js";
import { unwrapParentheses } from "./types.js";

const isTerminalStatement = (statement) => {
	return (
		statement?.type === AST_NODE.returnStatement ||
		statement?.type === AST_NODE.breakStatement
	);
};

const loopTestMayExit = (test) => {
	if (!test) {
		return false;
	}
	const node = unwrapParentheses(test);
	if (node?.type === AST_NODE.literal) {
		return node.value !== true;
	}
	return true;
};

const loopTestMayEnter = (test) => {
	if (!test) {
		return true;
	}
	const node = unwrapParentheses(test);
	if (node?.type === AST_NODE.literal) {
		return node.value !== false;
	}
	return true;
};

const keepBreakAssignment = (_statement, state) => {
	return state;
};

const advanceBreakAssignment = (statement, state, name, analysis) => {
	return (
		state || statementFallsThroughWithAssignment(statement, name, analysis)
	);
};

const sequenceReachesBreak = (
	statements,
	startIndex,
	state,
	advanceState,
	name,
	analysis,
) => {
	const statement = statements[startIndex];
	if (!statement) {
		return false;
	}
	if (statementReachesBreak(statement, state, advanceState, name, analysis)) {
		return true;
	}
	if (!statementMayFallThrough(statement)) {
		return false;
	}
	return sequenceReachesBreak(
		statements,
		startIndex + 1,
		advanceState(statement, state, name, analysis),
		advanceState,
		name,
		analysis,
	);
};

const statementReachesBreak = (
	statement,
	state,
	advanceState,
	name,
	analysis,
) => {
	if (!statement) {
		return false;
	}
	if (statement.type === AST_NODE.breakStatement) {
		return state;
	}
	if (statement.type === AST_NODE.blockStatement) {
		return sequenceReachesBreak(
			statement.body ?? [],
			0,
			state,
			advanceState,
			name,
			analysis,
		);
	}
	if (statement.type === AST_NODE.ifStatement) {
		return (
			statementReachesBreak(
				statement.consequent,
				state,
				advanceState,
				name,
				analysis,
			) ||
			statementReachesBreak(
				statement.alternate,
				state,
				advanceState,
				name,
				analysis,
			)
		);
	}
	return false;
};

const statementBreaksWithAssignment = (statement, name, analysis) => {
	return statementReachesBreak(
		statement,
		false,
		advanceBreakAssignment,
		name,
		analysis,
	);
};

const statementReachesAnyBreak = (statement) => {
	return statementReachesBreak(
		statement,
		true,
		keepBreakAssignment,
		null,
		null,
	);
};

const loopMayFallThrough = (statement) => {
	if (loopTestMayExit(statement.test)) {
		return true;
	}
	const testMayEnter =
		statement.type === AST_NODE.doWhileStatement ||
		loopTestMayEnter(statement.test);
	return testMayEnter && statementReachesAnyBreak(statement.body);
};

const loopFallsThroughWithAssignment = (statement, name, analysis) => {
	if (isAssignmentToName(statement.test, name, analysis)) {
		return true;
	}
	const testMayEnter =
		statement.type === AST_NODE.doWhileStatement ||
		loopTestMayEnter(statement.test);
	const testAllowsExit = loopTestMayExit(statement.test);
	const breakFallsThrough =
		testMayEnter &&
		statementBreaksWithAssignment(statement.body, name, analysis);
	const loopCanExit = loopMayFallThrough(statement);
	const forInitAssigns =
		statement.type === AST_NODE.forStatement &&
		isAssignmentToName(statement.init, name, analysis) &&
		loopCanExit;
	const forUpdateAssigns =
		statement.type === AST_NODE.forStatement &&
		isAssignmentToName(statement.update, name, analysis) &&
		statementMayFallThrough(statement.body) &&
		loopCanExit;
	if (forInitAssigns || forUpdateAssigns) {
		return true;
	}
	if (!testAllowsExit) {
		return breakFallsThrough;
	}
	return (
		breakFallsThrough ||
		(testMayEnter &&
			statementFallsThroughWithAssignment(statement.body, name, analysis))
	);
};

const statementsMayFallThrough = (statements) => {
	return statements.every((statement) => {
		return statementMayFallThrough(statement);
	});
};

const switchStatementsFallThroughWithAssignment = (
	cases,
	caseIndex,
	statementIndex,
	hasAssigned,
	name,
	analysis,
) => {
	const consequent = cases[caseIndex]?.consequent ?? [];
	const statement = consequent[statementIndex];
	if (!statement) {
		if (caseIndex + 1 >= cases.length) {
			return hasAssigned;
		}
		return switchStatementsFallThroughWithAssignment(
			cases,
			caseIndex + 1,
			0,
			hasAssigned,
			name,
			analysis,
		);
	}
	if (statement.type === AST_NODE.breakStatement) {
		return hasAssigned;
	}
	if (!statementMayFallThrough(statement)) {
		return false;
	}
	return switchStatementsFallThroughWithAssignment(
		cases,
		caseIndex,
		statementIndex + 1,
		hasAssigned ||
			statementFallsThroughWithAssignment(statement, name, analysis),
		name,
		analysis,
	);
};

const switchFallsThroughWithAssignment = (statement, name, analysis) => {
	const cases = statement.cases ?? [];
	return cases.some((_switchCase, caseIndex) => {
		return switchStatementsFallThroughWithAssignment(
			cases,
			caseIndex,
			0,
			false,
			name,
			analysis,
		);
	});
};

const sequenceFallsThroughWithAssignment = (
	statements,
	startIndex,
	name,
	analysis,
) => {
	const statement = statements[startIndex];
	if (!statement) {
		return false;
	}
	if (
		statementMayFallThrough(statement) &&
		sequenceFallsThroughWithAssignment(
			statements,
			startIndex + 1,
			name,
			analysis,
		)
	) {
		return true;
	}
	return (
		statementFallsThroughWithAssignment(statement, name, analysis) &&
		statementsMayFallThrough(statements.slice(startIndex + 1))
	);
};

export const statementFallsThroughWithAssignment = (
	statement,
	name,
	analysis,
) => {
	if (!statement) {
		return false;
	}
	if (statement.type === AST_NODE.expressionStatement) {
		return isAssignmentToName(statement.expression, name, analysis);
	}
	if (statement.type === AST_NODE.blockStatement) {
		return sequenceFallsThroughWithAssignment(
			statement.body ?? [],
			0,
			name,
			analysis,
		);
	}
	if (statement.type === AST_NODE.ifStatement) {
		return (
			statementFallsThroughWithAssignment(
				statement.consequent,
				name,
				analysis,
			) ||
			statementFallsThroughWithAssignment(statement.alternate, name, analysis)
		);
	}
	if (statement.type === AST_NODE.switchStatement) {
		return switchFallsThroughWithAssignment(statement, name, analysis);
	}
	if (
		statement.type === AST_NODE.whileStatement ||
		statement.type === AST_NODE.forStatement ||
		statement.type === AST_NODE.doWhileStatement
	) {
		return loopFallsThroughWithAssignment(statement, name, analysis);
	}
	return false;
};

const statementMayFallThrough = (statement) => {
	if (!statement) {
		return true;
	}
	if (isTerminalStatement(statement)) {
		return false;
	}
	if (statement.type === AST_NODE.blockStatement) {
		return statementsMayFallThrough(statement.body ?? []);
	}
	if (statement.type === AST_NODE.ifStatement) {
		if (!statement.alternate) {
			return true;
		}
		return (
			statementMayFallThrough(statement.consequent) ||
			statementMayFallThrough(statement.alternate)
		);
	}
	if (statement.type === AST_NODE.switchStatement) {
		return !endsWithReturn(statement);
	}
	if (
		statement.type === AST_NODE.whileStatement ||
		statement.type === AST_NODE.forStatement ||
		statement.type === AST_NODE.doWhileStatement
	) {
		return loopMayFallThrough(statement);
	}
	return true;
};
