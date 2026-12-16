import { existsSync, readFileSync, realpathSync } from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	sep as pathSeparator,
	relative,
	resolve,
} from "node:path";
import {
	CONFIG_FILE,
	ERROR_CODE,
	INVALID_CONFIG_JSON_MESSAGE,
	PROJECT_TYPE,
	UTF8,
} from "../constants.js";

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

const aliasConfigError = (detail) => {
	return {
		code: ERROR_CODE.invalidModuleAliasConfig,
		params: { detail },
	};
};

const readConfiguration = (configurationPath) => {
	try {
		return { value: JSON.parse(readFileSync(configurationPath, UTF8)) };
	} catch {
		return null;
	}
};

const readAliasesField = (projectRoot) => {
	const configurationPath = join(projectRoot, CONFIG_FILE);
	if (!existsSync(configurationPath)) {
		return { aliases: {} };
	}
	const loadedConfiguration = readConfiguration(configurationPath);
	if (loadedConfiguration === null) {
		return {
			aliases: {},
			error: aliasConfigError(INVALID_CONFIG_JSON_MESSAGE),
		};
	}
	const configuration = loadedConfiguration.value;
	if (
		!configuration ||
		typeof configuration !== "object" ||
		Array.isArray(configuration) ||
		configuration.type !== PROJECT_TYPE
	) {
		return { aliases: {} };
	}
	const aliases = configuration.aliases;
	if (aliases === undefined) {
		return { aliases: {} };
	}
	if (!aliases || typeof aliases !== "object" || Array.isArray(aliases)) {
		return {
			aliases: {},
			error: aliasConfigError(
				"'aliases' must be an object mapping alias names to paths",
			),
		};
	}
	return { aliases };
};

export const loadProjectAliases = (projectRoot) => {
	if (!projectRoot) {
		return emptyAliases(null);
	}
	const configured = readAliasesField(projectRoot);
	const entries = new Map();
	for (const [rawName, path] of Object.entries(configured.aliases)) {
		if (typeof rawName !== "string" || rawName.length === 0) {
			continue;
		}
		// Aliases that normalize to the same name (e.g. `ui` and `@ui`) collide:
		// the last entry in config.json wins, matching plain object key order.
		entries.set(normalizeAliasName(rawName), path);
	}
	return { projectRoot, entries, error: configured.error ?? null };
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

// Resolves symlinks on the longest existing prefix while preserving the
// remaining (possibly not yet created) segments, so containment checks reject
// aliases that escape through a symlink without requiring the target to exist.
const resolveRealPath = (targetPath) => {
	let currentPath = targetPath;
	const missingSegments = [];
	while (true) {
		try {
			const realPath = realpathSync(currentPath);
			return join(realPath, ...missingSegments.reverse());
		} catch {
			const parentPath = dirname(currentPath);
			if (parentPath === currentPath) {
				return targetPath;
			}
			missingSegments.push(basename(currentPath));
			currentPath = parentPath;
		}
	}
};

const isContainedInProject = (projectRoot, candidatePath) => {
	if (!isWithinProjectRoot(projectRoot, candidatePath)) {
		return false;
	}
	return isWithinProjectRoot(
		resolveRealPath(projectRoot),
		resolveRealPath(candidatePath),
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
	if (aliases.error) {
		return { error: aliases.error };
	}
	const { aliasPath, remainder } = resolveAliasBase(source, entries);
	if (typeof aliasPath !== "string" || aliasPath.length === 0) {
		return aliasError(ERROR_CODE.invalidModuleAlias, source);
	}
	if (isAbsolute(aliasPath)) {
		return aliasError(ERROR_CODE.moduleAliasOutsideProject, source);
	}
	const basePath = resolve(projectRoot, aliasPath);
	if (!isContainedInProject(projectRoot, basePath)) {
		return aliasError(ERROR_CODE.moduleAliasOutsideProject, source);
	}
	const candidatePath = remainder ? resolve(basePath, remainder) : basePath;
	if (!isContainedInProject(projectRoot, candidatePath)) {
		return aliasError(ERROR_CODE.moduleAliasOutsideProject, source);
	}
	return { path: candidatePath };
};
