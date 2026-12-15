// T-064: async functions exported by a local module must be lowered exactly like
// async functions in the entry file (task struct, `_add` wrapper, handler, the
// shared `async-task.e95` runtime and the event loop) instead of being emitted as
// a synchronous C++ function that blocks on `core_async::sleep`.
import { execFile } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { BUILD_DIRECTORY_NAME, UTF8 } from "embedito95-core";
import { compileArduinoSketch } from "./compile-check-compilers.js";
import { probeArduinoAvailability } from "./compile-check-probes.js";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_ASYNC_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const PROJECT_PLATFORM = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const WORKER_FILE_NAME = "worker.e95";
const WORKER_NAMESPACE = "mod_worker";
const ASYNC_NAMESPACE = "mod_async_task";
const WORKER_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"",
	"export const blink = async () => {",
	"  while (true) {",
	"    await sleep(100)",
	"  }",
	"}",
].join("\n");
const MODULE_ENTRY_SOURCE = [
	"import { blink } from './worker'",
	"",
	"const setup = () => {",
	"  blink()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");
const SINGLE_FILE_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"",
	"const blink = async () => {",
	"  while (true) {",
	"    await sleep(100)",
	"  }",
	"}",
	"",
	"const setup = () => {",
	"  blink()",
	"}",
	"",
	"const main = () => {",
	"  setup()",
	"}",
	"",
	"main()",
].join("\n");
const AVR_ARTIFACTS_DIRECTORY_NAME = "avr-artifacts";
const AVR_BUILD_DIRECTORY_NAME = "avr-build";
const AVR_CACHE_DIRECTORY_NAME = "avr-cache";
const runProcess = promisify(execFile);

const writeProjectFiles = (projectDirectory) => {
	writeFileSync(join(projectDirectory, WORKER_FILE_NAME), WORKER_SOURCE, UTF8);
	writeFileSync(
		join(projectDirectory, ENTRY_FILE_NAME),
		MODULE_ENTRY_SOURCE,
		UTF8,
	);
};

const buildProject = async (projectDirectory) => {
	await runProcess(NODE_EXECUTABLE, [CLI_PATH, BUILD_COMMAND], {
		cwd: projectDirectory,
		env: { ...process.env, INIT_CWD: projectDirectory },
		encoding: UTF8,
	});
};

const readBuildFile = (projectDirectory, ...segments) => {
	const path = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		PROJECT_PLATFORM,
		...segments,
	);
	return existsSync(path) ? readFileSync(path, UTF8) : "";
};

const checkEntryWiring = (entrySource) => {
	return [
		expectEqual(
			"entry setup queues the module async function through its add wrapper",
			entrySource.includes(`${WORKER_NAMESPACE}::_workerBlinkAsyncAdd(false);`),
			true,
		),
		expectEqual(
			"entry no longer calls the synchronous module function",
			entrySource.includes(`${WORKER_NAMESPACE}::blink();`),
			false,
		),
		expectEqual(
			"entry registers the module handler in the async dispatcher",
			entrySource.includes(
				`_AsyncHandlers{ ${WORKER_NAMESPACE}::_workerBlinkAsyncHandler }`,
			),
			true,
		),
		expectEqual(
			"entry drives the shared event loop",
			entrySource.includes(`${ASYNC_NAMESPACE}::_asyncEventLoop(`),
			true,
		),
	];
};

const checkModuleLowering = (projectDirectory) => {
	const header = readBuildFile(
		projectDirectory,
		"modules",
		"worker",
		`${WORKER_NAMESPACE}.h`,
	);
	const body = readBuildFile(
		projectDirectory,
		"modules",
		"worker",
		`${WORKER_NAMESPACE}.cpp`,
	);
	return [
		expectEqual(
			"module header declares the generated task struct",
			header.includes("struct _WorkerBlinkAsyncTask {"),
			true,
		),
		expectEqual(
			"module header declares the add wrapper and the handler",
			header.includes("_workerBlinkAsyncAdd(boolean isChild)") &&
				header.includes("_workerBlinkAsyncHandler("),
			true,
		),
		expectEqual(
			"module body enqueues the task instead of sleeping inline",
			body.includes(
				`_addAsyncTask(task, ${ASYNC_NAMESPACE}::_AsyncTask::WORKER_BLINK, isChild)`,
			),
			true,
		),
		expectEqual(
			"module body does not block on core_async::sleep",
			body.includes("core_async::sleep"),
			false,
		),
	];
};

const checkSharedAsyncRuntime = (projectDirectory) => {
	const header = readBuildFile(
		projectDirectory,
		"modules",
		"async_task",
		`${ASYNC_NAMESPACE}.h`,
	);
	const intermediate = readBuildFile(
		projectDirectory,
		"intermediate",
		"async-task.e95",
	);
	return [
		expectEqual(
			"shared runtime declares the event loop and the async enum",
			header.includes("_asyncEventLoop(") && header.includes("_AsyncTask"),
			true,
		),
		expectEqual(
			"shared runtime intermediate is emitted",
			intermediate.length > 0,
			true,
		),
	];
};

const checkSingleFileEquivalence = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_ASYNC_TEMP_DIRECTORY_PREFIX),
	);
	try {
		const projectDirectory = await createProject(
			temporaryDirectory,
			PROJECT_PLATFORM,
		);
		writeFileSync(
			join(projectDirectory, ENTRY_FILE_NAME),
			SINGLE_FILE_SOURCE,
			UTF8,
		);
		await buildProject(projectDirectory);
		const entrySource = readBuildFile(
			projectDirectory,
			`${PROJECT_PLATFORM}.ino`,
		);
		return [
			expectEqual(
				"single-file async uses the add wrapper in the entry",
				entrySource.includes("_blinkAsyncAdd(false);"),
				true,
			),
			expectEqual(
				"single-file async drives the event loop",
				entrySource.includes("_asyncEventLoop("),
				true,
			),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};

const compileModuleAsyncOnAvr = async (
	projectDirectory,
	temporaryDirectory,
) => {
	const avrSkipReason = probeArduinoAvailability();

	if (avrSkipReason) {
		return expectEqual(
			`module async AVR compile skipped (${avrSkipReason})`,
			Boolean(avrSkipReason),
			true,
		);
	}

	try {
		await compileArduinoSketch({
			outputDirectory: join(
				projectDirectory,
				BUILD_DIRECTORY_NAME,
				PROJECT_PLATFORM,
			),
			artifactsDirectory: join(
				temporaryDirectory,
				AVR_ARTIFACTS_DIRECTORY_NAME,
			),
			platformName: PROJECT_PLATFORM,
			buildPath: join(temporaryDirectory, AVR_BUILD_DIRECTORY_NAME),
			buildCachePath: join(temporaryDirectory, AVR_CACHE_DIRECTORY_NAME),
		});
		return expectEqual(
			"module async generated C++ compiles on AVR",
			null,
			null,
		);
	} catch (error) {
		return expectEqual(
			"module async generated C++ compiles on AVR",
			`${error.message}`,
			null,
		);
	}
};

export const runLocalModuleAsyncChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_ASYNC_TEMP_DIRECTORY_PREFIX),
	);
	try {
		const projectDirectory = await createProject(
			temporaryDirectory,
			PROJECT_PLATFORM,
		);
		writeProjectFiles(projectDirectory);
		await buildProject(projectDirectory);
		const entrySource = readBuildFile(
			projectDirectory,
			`${PROJECT_PLATFORM}.ino`,
		);
		return [
			...checkEntryWiring(entrySource),
			...checkModuleLowering(projectDirectory),
			...checkSharedAsyncRuntime(projectDirectory),
			...(await checkSingleFileEquivalence()),
			await compileModuleAsyncOnAvr(projectDirectory, temporaryDirectory),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
