import { existsSync, readFileSync } from "node:fs";
import {
	isAbsolute,
	join,
	sep as pathSeparator,
	relative,
	resolve,
} from "node:path";
import { CONFIG_FILE, ERROR_CODE, PROJECT_TYPE, UTF8 } from "../constants.js";

const DEFAULT_ALIAS_ROOT_DIRECTORY = "src";
const EMBEDITO95_PACKAGE_PREFIX = "@embedito95/";
const EMBEDITO95_PACKAGE_SCOPE = "@embedito95";

const emptyAliases = (projectRoot) => {
	return { projectRoot, entries: new Map() };
};

const normalizeAliasName = (name) => {
	if (name === "@") {
		return "";
	}
	if (name.startsWith("@/")) {
		return name.slice(2);
	}
	if (name.startsWith("@")) {
		return name.slice(1);
	}
	return name;
};

const readAliasesField = (projectRoot) => {
	const configurationPath = join(projectRoot, CONFIG_FILE);
	if (!existsSync(configurationPath)) {
		return {};
	}
	try {
		const configuration = JSON.parse(readFileSync(configurationPath, UTF8));
		if (configuration.type !== PROJECT_TYPE) {
			return {};
		}
		const aliases = configuration.aliases;
		if (!aliases || typeof aliases !== "object" || Array.isArray(aliases)) {
			return {};
		}
		return aliases;
	} catch {
		return {};
	}
};

export const loadProjectAliases = (projectRoot) => {
	if (!projectRoot) {
		return emptyAliases(null);
	}
	const configured = readAliasesField(projectRoot);
	const entries = new Map();
	for (const [rawName, path] of Object.entries(configured)) {
		if (typeof rawName !== "string" || rawName.length === 0) {
			continue;
		}
		entries.set(normalizeAliasName(rawName), path);
	}
	return { projectRoot, entries };
};

export const isRelativeModuleSource = (source) => {
	return (
		typeof source === "string" &&
		(source.startsWith("./") || source.startsWith("../"))
	);
};

export const isAliasModuleSource = (source) => {
	return (
		typeof source === "string" &&
		source.startsWith("@") &&
		source !== EMBEDITO95_PACKAGE_SCOPE &&
		!source.startsWith(EMBEDITO95_PACKAGE_PREFIX)
	);
};

export const isLocalModuleSource = (source) => {
	return isRelativeModuleSource(source) || isAliasModuleSource(source);
};

const isWithinProjectRoot = (projectRoot, candidatePath) => {
	const relativePath = relative(projectRoot, candidatePath);
	return (
		relativePath === "" ||
		(relativePath !== ".." &&
			!relativePath.startsWith(`..${pathSeparator}`) &&
			!isAbsolute(relativePath))
	);
};

const findAliasEntry = (entries, body) => {
	let matched = null;
	for (const [name, path] of entries) {
		if (name === "") {
			continue;
		}
		if (body !== name && !body.startsWith(`${name}/`)) {
			continue;
		}
		if (!matched || name.length > matched.name.length) {
			matched = { name, path };
		}
	}
	return matched;
};

const resolveAliasBase = (source, entries) => {
	if (source.startsWith("@/")) {
		const rootPath = entries.has("")
			? entries.get("")
			: DEFAULT_ALIAS_ROOT_DIRECTORY;
		return { aliasPath: rootPath, remainder: source.slice(2) };
	}
	const body = source.slice(1);
	const matched = findAliasEntry(entries, body);
	if (matched) {
		const remainder = body.slice(matched.name.length).replace(/^\//, "");
		return { aliasPath: matched.path, remainder };
	}
	const rootPath = entries.has("")
		? entries.get("")
		: DEFAULT_ALIAS_ROOT_DIRECTORY;
	return { aliasPath: rootPath, remainder: body };
};

const aliasError = (code, source) => {
	return { error: { code, params: { name: source } } };
};

export const resolveAliasedModulePath = (source, aliases) => {
	const { projectRoot, entries } = aliases;
	if (!projectRoot) {
		return aliasError(ERROR_CODE.unknownModuleAlias, source);
	}
	const { aliasPath, remainder } = resolveAliasBase(source, entries);
	if (typeof aliasPath !== "string" || aliasPath.length === 0) {
		return aliasError(ERROR_CODE.invalidModuleAlias, source);
	}
	if (isAbsolute(aliasPath)) {
		return aliasError(ERROR_CODE.moduleAliasOutsideProject, source);
	}
	const basePath = resolve(projectRoot, aliasPath);
	if (!isWithinProjectRoot(projectRoot, basePath)) {
		return aliasError(ERROR_CODE.moduleAliasOutsideProject, source);
	}
	const candidatePath = remainder ? resolve(basePath, remainder) : basePath;
	if (!isWithinProjectRoot(projectRoot, candidatePath)) {
		return aliasError(ERROR_CODE.moduleAliasOutsideProject, source);
	}
	return { path: candidatePath };
};
