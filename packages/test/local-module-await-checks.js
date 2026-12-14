// T-064 mini task 14: `await work()` where `work` is an `async` function
// exported by another local module must type-check as an `AsyncTask` (entry ->
// module and module -> module) and lower to the same child-task wait as a
// single-file await instead of failing or blocking on `core_async::sleep`.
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
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { BUILD_DIRECTORY_NAME, UTF8 } from "embedito95-core";
import { onHover } from "../lsp/src/server/hover/index.js";
import { compileArduinoSketch } from "./compile-check-compilers.js";
import { probeArduinoAvailability } from "./compile-check-probes.js";
import {
	BUILD_COMMAND,
	CLI_PATH,
	LOCAL_MODULE_AWAIT_TEMP_DIRECTORY_PREFIX,
	NODE_EXECUTABLE,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";

const PROJECT_PLATFORM = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const WORKER_FILE_NAME = "worker.e95";
const RUNNER_FILE_NAME = "runner.e95";
const WORKER_NAMESPACE = "mod_worker";
const RUNNER_NAMESPACE = "mod_runner";
const AVR_ARTIFACTS_DIRECTORY_NAME = "avr-artifacts";
const AVR_BUILD_DIRECTORY_NAME = "avr-build";
const AVR_CACHE_DIRECTORY_NAME = "avr-cache";
const WORKER_SOURCE = `import { sleep } from '@embedito95/async'

export const work = async () => {
    let counter = 0
    while (counter < 3) {
        counter = counter + 1
        await sleep(50)
    }
}`;
const ENTRY_AWAIT_MODULE_SOURCE = `import { work } from './worker'

const runner = async () => {
    await work()
    await work()
}

const setup = () => {
    runner()
}

const main = () => {
    setup()
}

main()`;
const RUNNER_SOURCE = `import { work } from './worker'

export const run = async () => {
    await work()
    await work()
}`;
const ENTRY_AWAIT_RUNNER_SOURCE = `import { run } from './runner'

const setup = () => {
    run()
}

const main = () => {
    setup()
}

main()`;
const ENTRY_RUNNER_ADD_CALL = "_runnerAsyncAdd(false);";
const RUNNER_RUN_ADD_CALL = `${RUNNER_NAMESPACE}::_runnerRunAsyncAdd(false);`;
const WORKER_WORK_ADD_CALL = `${WORKER_NAMESPACE}::_workerWorkAsyncAdd(true)`;
const WORKER_SYNC_CALL = `${WORKER_NAMESPACE}::work();`;
const BLOCKING_SLEEP_CALL = "core_async::sleep";
const ASYNC_STATUS_COMPLETED = "mod_async_task::_AsyncTaskStatus::COMPLETED";
const WORKER_HANDLER_NAME = `${WORKER_NAMESPACE}::_workerWorkAsyncHandler`;
const RUNNER_HANDLER_NAME = `${RUNNER_NAMESPACE}::_runnerRunAsyncHandler`;
const WORKER_TASK_STRUCT = "struct _WorkerWorkAsyncTask {";
const RUNNER_TASK_STRUCT = "struct _RunnerRunAsyncTask {";
const EVENT_LOOP_CALL = "mod_async_task::_asyncEventLoop(";
const HOVER_WORK_TEXT = "const work(): AsyncTask";
const AWAIT_WORK_MARKER = "work()";
const runProcess = promisify(execFile);

const writeProjectFiles = (projectDirectory, files) => {
	for (const [fileName, source] of Object.entries(files)) {
		writeFileSync(join(projectDirectory, fileName), source, UTF8);
	}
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

const findHoverPosition = (source, marker, offset = 0) => {
	const markerIndex = source.indexOf(marker) + offset;
	const beforeMarker = source.slice(0, markerIndex);
	const lines = beforeMarker.split("\n");
	return {
		line: lines.length - 1,
		character: lines[lines.length - 1].length,
	};
};

const hoverDocument = async (documentUri, source, position) => {
	const documents = new Map([
		[
			documentUri,
			{
				uri: documentUri,
				getText: () => {
					return source;
				},
			},
		],
	]);
	const hover = await onHover(
		{ textDocument: { uri: documentUri }, position },
		documents,
	);
	return hover?.contents?.value ?? "";
};

const checkEntryAwaitModule = (projectDirectory) => {
	const entrySource = readBuildFile(
		projectDirectory,
		`${PROJECT_PLATFORM}.ino`,
	);
	const workerHeader = readBuildFile(
		projectDirectory,
		"modules",
		"worker",
		`${WORKER_NAMESPACE}.h`,
	);
	const workerBody = readBuildFile(
		projectDirectory,
		"modules",
		"worker",
		`${WORKER_NAMESPACE}.cpp`,
	);
	return [
		expectEqual(
			"entry awaits the imported work task as a child and drives the event loop",
			[
				entrySource.includes(ENTRY_RUNNER_ADD_CALL),
				entrySource.includes(WORKER_WORK_ADD_CALL),
				entrySource.includes(ASYNC_STATUS_COMPLETED),
				entrySource.includes(EVENT_LOOP_CALL),
				entrySource.includes(WORKER_HANDLER_NAME),
				workerHeader.includes(WORKER_TASK_STRUCT),
				workerHeader.includes("_workerWorkAsyncAdd("),
			].join("|"),
			[true, true, true, true, true, true, true].join("|"),
		),
		expectEqual(
			"entry and worker module never call synchronously or block on sleep",
			[
				entrySource.includes(WORKER_SYNC_CALL),
				entrySource.includes(BLOCKING_SLEEP_CALL),
				workerBody.includes(BLOCKING_SLEEP_CALL),
			].join("|"),
			[false, false, false].join("|"),
		),
	];
};

const checkModuleAwaitModule = (projectDirectory) => {
	const entrySource = readBuildFile(
		projectDirectory,
		`${PROJECT_PLATFORM}.ino`,
	);
	const runnerHeader = readBuildFile(
		projectDirectory,
		"modules",
		"runner",
		`${RUNNER_NAMESPACE}.h`,
	);
	const runnerBody = readBuildFile(
		projectDirectory,
		"modules",
		"runner",
		`${RUNNER_NAMESPACE}.cpp`,
	);
	return [
		expectEqual(
			"entry queues the runner and registers both module async handlers",
			[
				entrySource.includes(RUNNER_RUN_ADD_CALL),
				entrySource.includes(WORKER_HANDLER_NAME),
				entrySource.includes(RUNNER_HANDLER_NAME),
				runnerHeader.includes(RUNNER_TASK_STRUCT),
				runnerHeader.includes("_runnerRunAsyncAdd("),
			].join("|"),
			[true, true, true, true, true].join("|"),
		),
		expectEqual(
			"runner module waits on the imported work task as a child",
			[
				runnerBody.includes(WORKER_WORK_ADD_CALL),
				runnerBody.includes(ASYNC_STATUS_COMPLETED),
			].join("|"),
			[true, true].join("|"),
		),
		expectEqual(
			"runner module never calls the worker synchronously or blocks on sleep",
			[
				runnerBody.includes(WORKER_SYNC_CALL),
				runnerBody.includes(BLOCKING_SLEEP_CALL),
			].join("|"),
			[false, false].join("|"),
		),
	];
};

const checkAwaitHover = async (projectDirectory, fileName, source) => {
	const documentUri = pathToFileURL(join(projectDirectory, fileName)).href;
	const hover = await hoverDocument(
		documentUri,
		source,
		findHoverPosition(source, AWAIT_WORK_MARKER, 1),
	);
	return expectEqual(
		`hover on the imported async function in ${fileName} shows AsyncTask`,
		hover.includes(HOVER_WORK_TEXT),
		true,
	);
};

const compileProjectOnAvr = async (
	projectDirectory,
	temporaryDirectory,
	label,
) => {
	const avrSkipReason = probeArduinoAvailability();

	if (avrSkipReason) {
		return expectEqual(
			`${label} AVR compile skipped (${avrSkipReason})`,
			true,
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
		return expectEqual(`${label} generated C++ compiles on AVR`, null, null);
	} catch (error) {
		return expectEqual(
			`${label} generated C++ compiles on AVR`,
			`${error.message}`,
			null,
		);
	}
};

const runEntryAwaitModuleScenario = async (projectDirectory) => {
	writeProjectFiles(projectDirectory, {
		[WORKER_FILE_NAME]: WORKER_SOURCE,
		[ENTRY_FILE_NAME]: ENTRY_AWAIT_MODULE_SOURCE,
	});
	await buildProject(projectDirectory);
	return [
		...checkEntryAwaitModule(projectDirectory),
		await checkAwaitHover(
			projectDirectory,
			ENTRY_FILE_NAME,
			ENTRY_AWAIT_MODULE_SOURCE,
		),
	];
};

const runModuleAwaitModuleScenario = async (
	projectDirectory,
	temporaryDirectory,
) => {
	writeProjectFiles(projectDirectory, {
		[WORKER_FILE_NAME]: WORKER_SOURCE,
		[RUNNER_FILE_NAME]: RUNNER_SOURCE,
		[ENTRY_FILE_NAME]: ENTRY_AWAIT_RUNNER_SOURCE,
	});
	await buildProject(projectDirectory);
	return [
		...checkModuleAwaitModule(projectDirectory),
		await checkAwaitHover(projectDirectory, RUNNER_FILE_NAME, RUNNER_SOURCE),
		await compileProjectOnAvr(
			projectDirectory,
			temporaryDirectory,
			"module-to-module await",
		),
	];
};

export const runLocalModuleAwaitChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), LOCAL_MODULE_AWAIT_TEMP_DIRECTORY_PREFIX),
	);
	try {
		const projectDirectory = await createProject(
			temporaryDirectory,
			PROJECT_PLATFORM,
		);
		return [
			...(await runEntryAwaitModuleScenario(projectDirectory)),
			...(await runModuleAwaitModuleScenario(
				projectDirectory,
				temporaryDirectory,
			)),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
