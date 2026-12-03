import { AST_NODE, ERROR_CODE, TOKEN_TYPE } from "../constants.js";
import { makeDiagnostic } from "../errors.js";
import { parseExpression } from "./expressions.js";
import { parseIdentifier } from "./imports.js";
import {
	extendLocation,
	getTokenEnd,
	makeLocation,
	makeTokenRange,
} from "./location.js";
import {
	acceptSemicolon,
	consume,
	expectRequired,
	peek,
	reportParserError,
	reportUnexpectedToken,
} from "./token-stream.js";
import {
	ASSIGNMENT_OPERATORS,
	BINARY_PRECEDENCE,
	formatToken,
	isExpressionStart,
	isNameToken,
	UNARY_OPERATORS,
	UPDATE_OPERATORS,
} from "./tokens.js";
import {
	parseParameter,
	parseTypeAnnotation,
	parseTypeParameters,
	parseTypeUnion,
	toSignatureParameter,
	toTypeAnnotation,
} from "./types.js";

const isNullOnlyTypeAnnotation = (context) => {
	const firstToken = context.tokens[context.position];
	return (
		firstToken?.type === TOKEN_TYPE.keyword &&
		firstToken.value === "null" &&
		context.tokens[context.position + 1]?.type !== TOKEN_TYPE.pipe
	);
};

const parseVariableDeclarator = (context) => {
	const identifier = parseIdentifier(context);
	if (peek(context).type === TOKEN_TYPE.colon) {
		consume(context);
		if (!isNullOnlyTypeAnnotation(context)) {
			const parsed = parseTypeAnnotation(context);
			if (parsed) {
				identifier.typeAnnotation = parsed;
			}
		}
	}
	const equalsToken = peek(context);
	if (equalsToken.type === TOKEN_TYPE.equal) {
		consume(context);
		const nextToken = peek(context);
		if (!isExpressionStart(nextToken)) {
			if (nextToken.type === TOKEN_TYPE.eof) {
				reportUnexpectedToken(context, "(), async () or expression", nextToken);
			} else {
				reportParserError(
					context,
					makeDiagnostic({
						code: ERROR_CODE.unexpectedToken,
						params: {
							expected: "(), async () or expression",
							found: `'${nextToken.value ?? formatToken(nextToken)}'`,
						},
						location: makeTokenRange(nextToken),
					}),
				);
			}
			return {
				type: AST_NODE.variableDeclarator,
				id: identifier,
				init: null,
				loc: makeLocation(identifier, peek(context)),
			};
		}
		const initializer = parseExpression(context);
		return {
			type: AST_NODE.variableDeclarator,
			id: identifier,
			init: initializer,
			loc: makeLocation(identifier, peek(context)),
		};
	}
	return {
		type: AST_NODE.variableDeclarator,
		id: identifier,
		init: null,
		loc: makeLocation(identifier, peek(context)),
	};
};

export const parseVariableDeclaration = (context) => {
	const start = consume(context);
	const kind = start.value;
	if (peek(context).type !== TOKEN_TYPE.identifier) {
		reportUnexpectedToken(context, "identifier");
		return {
			type: AST_NODE.variableDeclaration,
			kind,
			declarations: [],
			loc: makeLocation(start, peek(context)),
		};
	}
	const declarator = parseVariableDeclarator(context);
	if (declarator.init === null) {
		const next = peek(context);
		const declaratorLine = declarator.id?.loc?.end?.line;
		if (
			declaratorLine &&
			next.type !== TOKEN_TYPE.eof &&
			next.type !== TOKEN_TYPE.semicolon &&
			next.type !== TOKEN_TYPE.rightBrace &&
			next.line === declaratorLine
		) {
			reportUnexpectedToken(context, "'=', ';' or newline", next);
		}
	}
	acceptSemicolon(context);
	const end = peek(context);
	return {
		type: AST_NODE.variableDeclaration,
		kind,
		declarations: [declarator],
		loc: makeLocation(start, end),
	};
};

export const parseEnumDeclaration = (context) => {
	const start = consume(context);
	const nameToken = expectRequired(context, TOKEN_TYPE.identifier);
	const name = nameToken?.value ?? "?";
	const nameIdent = {
		type: AST_NODE.identifier,
		name,
		loc: makeLocation(nameToken ?? start, extendLocation(nameToken ?? start)),
	};
	expectRequired(context, TOKEN_TYPE.leftBrace);
	const members = [];
	while (
		peek(context).type !== TOKEN_TYPE.rightBrace &&
		peek(context).type !== TOKEN_TYPE.eof
	) {
		const memberToken =
			peek(context).type === TOKEN_TYPE.number
				? expectRequired(context, TOKEN_TYPE.number)
				: expectRequired(context, TOKEN_TYPE.identifier);
		if (!memberToken) {
			break;
		}
		let value = null;
		if (peek(context).type === TOKEN_TYPE.equal) {
			consume(context);
			value = parseExpression(context);
		}
		members.push({
			type: AST_NODE.identifier,
			name: memberToken.value,
			value,
			loc: makeLocation(memberToken, extendLocation(memberToken)),
		});
		if (peek(context).type === TOKEN_TYPE.comma) {
			consume(context);
			if (peek(context).type === TOKEN_TYPE.rightBrace) {
				break;
			}
		} else {
			break;
		}
	}
	const closingBrace = expectRequired(context, TOKEN_TYPE.rightBrace);
	return {
		type: AST_NODE.enumDeclaration,
		name,
		nameIdent,
		members,
		loc: makeLocation(start, closingBrace ?? peek(context)),
	};
};

// Detects a `name: ...` (optionally `name?: ...`) that begins a new member, so
// the recovery can stop before it and leave it in the stream to be parsed as a
// valid member instead of swallowing it as part of the returned expression.
const isTypeMemberStartAt = (context, position) => {
	const token = context.tokens[position];
	if (!isNameToken(token)) {
		return false;
	}
	let nextPosition = position + 1;
	if (context.tokens[nextPosition]?.type === TOKEN_TYPE.question) {
		nextPosition++;
	}
	return context.tokens[nextPosition]?.type === TOKEN_TYPE.colon;
};

const startsNextTypeMember = (context, previousToken) => {
	const token = peek(context);
	return (
		token.line > previousToken.line &&
		isTypeMemberStartAt(context, context.position)
	);
};

// A `type` member is a declaration only: it cannot carry a body or an
// expression after its field/function signature. The body start was already
// consumed; skip a balanced `{ ... }` block (or, for a bare expression, the
// tokens up to the next member separator, the next member on a later line, or
// the closing `}`) so a single actionable diagnostic replaces the cascade of
// unexpected-token errors.
const isBalancedOpenToken = (token) => {
	return (
		token.type === TOKEN_TYPE.leftBrace ||
		token.type === TOKEN_TYPE.leftParenthesis ||
		token.type === TOKEN_TYPE.leftBracket
	);
};

const isBalancedCloseToken = (token) => {
	return (
		token.type === TOKEN_TYPE.rightBrace ||
		token.type === TOKEN_TYPE.rightParenthesis ||
		token.type === TOKEN_TYPE.rightBracket
	);
};

const EXPECTED_CLOSER_BY_OPEN_TOKEN = {
	[TOKEN_TYPE.leftParenthesis]: TOKEN_TYPE.rightParenthesis,
	[TOKEN_TYPE.leftBracket]: TOKEN_TYPE.rightBracket,
	[TOKEN_TYPE.leftBrace]: TOKEN_TYPE.rightBrace,
};

// Pushes the closer that matches an opening token so recovery tracks nesting by
// delimiter type instead of a single counter. A type-mismatched closer can then
// be treated as unbalanced instead of silently closing the wrong level.
const pushExpectedCloser = (expectedClosers, token) => {
	const closer = EXPECTED_CLOSER_BY_OPEN_TOKEN[token.type];
	if (closer !== undefined) {
		expectedClosers.push(closer);
	}
};

const isExpectedCloser = (expectedClosers, token) => {
	return expectedClosers[expectedClosers.length - 1] === token.type;
};

// A structural `}` closes the `type` declaration, but recovery may also meet a
// `}` that closed a `{ ... }` opened inside the member expression. When an outer
// `(` or `[` is still open, the brace is only a nested closer if the remaining
// tokens can actually close those outer delimiters. Otherwise it is the type's
// structural close and must be left for the type parser so the rest of the
// module survives.
const hasOpenNonBraceDelimiter = (expectedClosers) => {
	return expectedClosers.some((closer) => {
		return (
			closer === TOKEN_TYPE.rightParenthesis ||
			closer === TOKEN_TYPE.rightBracket
		);
	});
};

// Tokens that may continue an expression across a line break (binary/unary and
// assignment operators, member access, calls, indexing, conditionals and
// arrows). Any other token starting a new line at the lookahead's initial
// nesting depth begins a new statement and ends the `type` scope.
const isExpressionContinuationToken = (token) => {
	return (
		token.type in BINARY_PRECEDENCE ||
		ASSIGNMENT_OPERATORS.has(token.type) ||
		UNARY_OPERATORS.has(token.type) ||
		UPDATE_OPERATORS.has(token.type) ||
		token.type === TOKEN_TYPE.dot ||
		token.type === TOKEN_TYPE.question ||
		token.type === TOKEN_TYPE.colon ||
		token.type === TOKEN_TYPE.comma ||
		token.type === TOKEN_TYPE.arrow ||
		token.type === TOKEN_TYPE.pipe ||
		token.type === TOKEN_TYPE.leftParenthesis ||
		token.type === TOKEN_TYPE.leftBracket
	);
};

const startsNewStatementInLookahead = (
	token,
	previousToken,
	remainingClosers,
	initialCloserCount,
) => {
	return (
		remainingClosers.length === initialCloserCount &&
		token.line > previousToken.line &&
		!isBalancedCloseToken(token) &&
		!isExpressionContinuationToken(token)
	);
};

const canCloseOpenDelimiters = (context, expectedClosers) => {
	const remainingClosers = expectedClosers.slice(0, -1);
	const initialCloserCount = remainingClosers.length;
	let previousToken = context.tokens[context.position];
	for (
		let position = context.position + 1;
		position < context.tokens.length;
		position += 1
	) {
		const token = context.tokens[position];
		if (token.type === TOKEN_TYPE.eof) {
			return false;
		}
		// A new statement/declaration cannot belong to the member expression, so
		// the lookahead must not reach past it: the structural `}` already ended
		// the `type` and the brace under review is that structural close. The cut
		// only applies at the initial nesting depth and on a new line so a
		// statement keyword inside a trailing lambda (e.g. `return`) is ignored.
		if (
			startsNewStatementInLookahead(
				token,
				previousToken,
				remainingClosers,
				initialCloserCount,
			)
		) {
			return false;
		}
		previousToken = token;
		if (isBalancedOpenToken(token)) {
			pushExpectedCloser(remainingClosers, token);
			continue;
		}
		if (!isBalancedCloseToken(token)) {
			continue;
		}
		if (isExpectedCloser(remainingClosers, token)) {
			remainingClosers.pop();
			if (remainingClosers.length === 0) {
				return true;
			}
			continue;
		}
		if (token.type === TOKEN_TYPE.rightBrace) {
			return false;
		}
	}
	return false;
};

const recoverTypeMemberBody = (context, bodyStart, isBlock) => {
	// The body start was already consumed before recovery runs, so an opening
	// `{`, `(` or `[` is the first level of nesting, not a zero-depth token.
	const expectedClosers = [];
	pushExpectedCloser(expectedClosers, bodyStart);
	let lastToken = bodyStart;
	while (peek(context).type !== TOKEN_TYPE.eof) {
		const token = peek(context);
		if (!isBlock) {
			if (expectedClosers.length === 0) {
				if (
					isTypeMemberSeparator(token) ||
					startsNextTypeMember(context, lastToken)
				) {
					break;
				}
				// The structural `}` of the `type` closes the declaration; leave it
				// for the type parser so the rest of the module survives.
				if (token.type === TOKEN_TYPE.rightBrace) {
					break;
				}
			} else if (startsNextTypeMember(context, lastToken)) {
				// A member can start inside an unclosed delimiter: stop before it so
				// the next member is preserved instead of swallowed.
				break;
			}
		}
		if (isBalancedOpenToken(token)) {
			pushExpectedCloser(expectedClosers, token);
		} else if (isBalancedCloseToken(token)) {
			if (isExpectedCloser(expectedClosers, token)) {
				if (
					!isBlock &&
					token.type === TOKEN_TYPE.rightBrace &&
					hasOpenNonBraceDelimiter(expectedClosers) &&
					!canCloseOpenDelimiters(context, expectedClosers)
				) {
					// This `}` is the type's structural close, not the nested `{`'s
					// closer: leave it for the type parser so the declaration and the
					// following statements survive.
					break;
				}
				expectedClosers.pop();
				lastToken = consume(context);
				if (isBlock && expectedClosers.length === 0) {
					break;
				}
				continue;
			}
			if (token.type === TOKEN_TYPE.rightBrace) {
				if (isBlock) {
					// Even with an unclosed inner delimiter, the brace still closes
					// the function body being recovered.
					lastToken = consume(context);
					break;
				}
				break;
			}
			// An unbalanced `)`/`]`: absorb it into the recovered body so it does
			// not become a cascade of unexpected-token errors.
		}
		lastToken = consume(context);
	}
	return makeLocation(bodyStart, getTokenEnd(lastToken));
};

const reportTypeMemberBody = (context, bodyStart, isBlock) => {
	const location = recoverTypeMemberBody(context, bodyStart, isBlock);
	context.errors.push(
		makeDiagnostic({
			code: ERROR_CODE.typeMemberBodyNotSupported,
			location,
		}),
	);
};

const isTypeMemberBodyStart = (context) => {
	const token = peek(context);
	if (token.type === TOKEN_TYPE.leftBrace) {
		return true;
	}
	if (!isExpressionStart(token)) {
		return false;
	}
	const previousToken = context.tokens[context.position - 1];
	return Boolean(previousToken) && token.line === previousToken.line;
};

const parseTypeMethodSignature = (context) => {
	const params = [];
	while (
		peek(context).type !== TOKEN_TYPE.rightParenthesis &&
		peek(context).type !== TOKEN_TYPE.eof
	) {
		const param = parseParameter(context);
		params.push(toSignatureParameter(param));
		if (peek(context).type === TOKEN_TYPE.comma) {
			consume(context);
		}
	}
	expectRequired(context, TOKEN_TYPE.rightParenthesis);
	expectRequired(context, TOKEN_TYPE.arrow);
	if (peek(context).type === TOKEN_TYPE.leftBrace) {
		const bodyStart = consume(context);
		reportTypeMemberBody(context, bodyStart, true);
		return {
			params,
			returnType: null,
			returnTypeAnnotation: null,
		};
	}
	const parsedReturnType = parseTypeUnion(context);
	return {
		params,
		returnType: parsedReturnType?.name ?? null,
		returnTypeAnnotation: toTypeAnnotation(parsedReturnType),
	};
};

const parseTypeMember = (context) => {
	const memberToken = isNameToken(peek(context))
		? consume(context)
		: expectRequired(context, TOKEN_TYPE.identifier);
	if (!memberToken) {
		return null;
	}
	const memberName = memberToken.value;
	const memberStart = memberToken;
	let optional = false;
	if (peek(context).type === TOKEN_TYPE.question) {
		optional = true;
		consume(context);
	}
	expectRequired(context, TOKEN_TYPE.colon);
	let isMethod = false;
	let params = [];
	let returnType = null;
	let returnTypeAnnotation = null;
	if (peek(context).type === TOKEN_TYPE.leftParenthesis) {
		isMethod = true;
		consume(context);
		const signature = parseTypeMethodSignature(context);
		params = signature.params;
		returnType = signature.returnType;
		returnTypeAnnotation = signature.returnTypeAnnotation;
	} else {
		const parsedReturnType = parseTypeUnion(context);
		if (parsedReturnType) {
			returnType = parsedReturnType.name;
			returnTypeAnnotation = toTypeAnnotation(parsedReturnType);
		}
	}
	if (isTypeMemberBodyStart(context)) {
		const bodyStart = consume(context);
		reportTypeMemberBody(
			context,
			bodyStart,
			bodyStart.type === TOKEN_TYPE.leftBrace,
		);
	}
	return {
		kind: isMethod ? "method" : "field",
		name: memberName,
		params,
		returnType,
		returnTypeAnnotation,
		optional,
		loc: makeLocation(
			memberStart,
			extendLocation(context.tokens[context.position - 1] ?? memberToken),
		),
	};
};

const isTypeMemberSeparator = (token) => {
	return token.type === TOKEN_TYPE.comma || token.type === TOKEN_TYPE.semicolon;
};

const collectTypeMembers = (context) => {
	const members = [];
	while (
		peek(context).type !== TOKEN_TYPE.rightBrace &&
		peek(context).type !== TOKEN_TYPE.eof
	) {
		if (isTypeMemberSeparator(peek(context))) {
			consume(context);
			continue;
		}
		const member = parseTypeMember(context);
		if (!member) {
			break;
		}
		members.push(member);
		if (isTypeMemberSeparator(peek(context))) {
			consume(context);
		}
	}
	return members;
};

export const parseTypeDeclaration = (context) => {
	const start = consume(context);
	const nameToken = expectRequired(context, TOKEN_TYPE.identifier);
	const name = nameToken?.value ?? "?";
	const nameIdent = {
		type: AST_NODE.identifier,
		name,
		loc: makeLocation(nameToken ?? start, extendLocation(nameToken ?? start)),
	};
	const typeParameters =
		peek(context).type === TOKEN_TYPE.lessThan
			? parseTypeParameters(context)
			: null;
	expectRequired(context, TOKEN_TYPE.equal);
	expectRequired(context, TOKEN_TYPE.leftBrace);
	const members = collectTypeMembers(context);
	const closingBrace = expectRequired(context, TOKEN_TYPE.rightBrace);
	return {
		type: AST_NODE.typeDeclaration,
		name,
		nameIdent,
		typeParameters,
		members,
		loc: makeLocation(start, closingBrace ?? peek(context)),
	};
};
