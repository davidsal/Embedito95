const TRAILING_IDENTIFIER_PATTERN = /[a-zA-Z_$][a-zA-Z0-9_$]*$/;

export const getTrailingIdentifier = (text) => {
	return text.match(TRAILING_IDENTIFIER_PATTERN)?.[0] ?? null;
};
