// T-055: a module constant may reference a user function (`{ run: localFunction }`).
// In a split library the constant lives in the header, so the function prototype
// must be emitted before it or the initializer would name an undeclared function.
import { parse, shared, tokenize } from "embedito95-core";
import { expectEqual } from "./reporting.js";

const WORD_SIZE = 16;

const SOURCE = [
	"const localFunction = (value: i16): i16 => { return value + 1 }",
	"const holder = { run: localFunction }",
].join("\n");

const buildLibraryHeader = () => {
	const { tokens } = tokenize(SOURCE);
	const { ast } = parse(tokens, SOURCE);
	const generated = shared.generateCode({
		ast,
		sourceLines: SOURCE.split("\n"),
		platform: { specs: { wordSize: WORD_SIZE }, float64: "native" },
		libraryFunctions: {},
		libraryNamespaces: {},
		libraryModules: {},
		mainGenerator: (body) => {
			return String(body);
		},
		splitLibrary: true,
	});
	return generated.libraryHeaderNamespace;
};

const checkPrototypePrecedesConstant = () => {
	const header = buildLibraryHeader();
	const prototypeIndex = header.indexOf("i16 localFunction(i16 value);");
	const constantIndex = header.indexOf("holder");
	const ordered =
		prototypeIndex !== -1 &&
		constantIndex !== -1 &&
		prototypeIndex < constantIndex;
	return expectEqual(
		"split library emits the function prototype before the module constant",
		ordered,
		true,
	);
};

export const runCodegenLibraryPrototypeChecks = () => {
	return [checkPrototypePrecedesConstant()];
};
