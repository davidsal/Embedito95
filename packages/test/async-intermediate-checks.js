// Regression for the async lowering of a local whose initializer is an
// inferred anonymous object shape (a helper with no `: Type` annotation). The
// task struct must keep its own fields and store the local as a SINGLE field
// typed with the shape, instead of letting the shape's `;`/`:` separators split
// `name`/`age` into extra task members (which broke both the intermediate
// re-check and the generated C++).
import { execFile } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
	AST_NODE,
	BUILD_DIRECTORY_NAME,
	buildLibraryFunctionReturnTypes,
	CONFIG_FILE,
	CORE_LIBRARIES_DIRECTORY_NAME,
	check,
	ENTRY_OPTION,
	JSON_INDENTATION,
	loadLocalModules,
	loadProjectEngine,
	loadProjectLibraries,
	mergeModuleLibraries,
	PROJECT_TYPE,
	parse,
	resolvePlatformTypes,
	shared,
	tokenize,
	UTF8,
} from "embedito95-core";
import { isEntryDocument } from "../lsp/src/server/shared/libraries.js";
import { compileArduinoSketch } from "./compile-check-compilers.js";
import { probeArduinoAvailability } from "./compile-check-probes.js";
import {
	ASYNC_INTERMEDIATE_TEMP_DIRECTORY_PREFIX,
	BUILD_COMMAND,
	CLI_PATH,
	NODE_EXECUTABLE,
	REGISTRY_LIBRARIES_DIRECTORY,
} from "./constants.js";
import { createProject } from "./project-setup.js";
import { expectEqual } from "./reporting.js";
import { parseSource } from "./src/language/language-snapshot-harness.mjs";

const runProcess = promisify(execFile);

const PROJECT_NAME = "arduino-nano";
const PLATFORM_NAME = "arduino-nano";
const ENTRY_FILE_NAME = "main.e95";
const TASK_TYPE_NAME = "_AsyncTestAsyncTask";
const PERSONA_SHAPE_TYPE = "object:{name:string;age:i8}";
const NESTED_SHAPE_TYPE =
	"object:{name:string;direccion:object:{ciudad:string}}";
const READ_VALUE_TASK_SOURCE = [
	"const readValue = async (): i16 => {",
	"    return 1",
	"}",
].join("\n");

// The child task slot is an optional `_AsyncTaskItem` handle. Once the parent
// has read the child's value and marked it CONSUMED it must reset the field to
// a null handle, otherwise the child stays alive until the parent dies.
const CHILD_TASK_TYPE = "mod_async_task::_AsyncTaskItem";
const CHILD_RELEASE_SUFFIX = ` = nullable<core_object::Object<${CHILD_TASK_TYPE}>>{ true, core_object::Object<${CHILD_TASK_TYPE}>::null() };`;

const childReleaseLine = (fieldName) => {
	return `task->${fieldName}${CHILD_RELEASE_SUFFIX}`;
};

const childConsumedLine = (fieldName) => {
	return `task->${fieldName}.value->status = mod_async_task::_AsyncTaskStatus::CONSUMED;`;
};

// Asserts the final C++ resets the child handle AFTER marking it CONSUMED, so
// the value read just before stays valid (the parent keeps its own copy).
const checkChildReleasedAfterConsumed = (main, label, fieldName) => {
	const releaseIndex = main.indexOf(childReleaseLine(fieldName));
	const consumedIndex = main.indexOf(childConsumedLine(fieldName));
	return [
		expectEqual(
			`${label}: final main releases the child task handle`,
			releaseIndex !== -1,
			true,
		),
		expectEqual(
			`${label}: child handle is released after the value is consumed`,
			consumedIndex !== -1 && releaseIndex > consumedIndex,
			true,
		),
	];
};

const BASE_ASYNC_SOURCE = [
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	READ_VALUE_TASK_SOURCE,
	"const asyncTest = async () => {",
	"    const persona = getPersona()",
	"    await readValue()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const USED_PERSONA_SOURCE = [
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	READ_VALUE_TASK_SOURCE,
	"const probe = (value: string) => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    const persona = getPersona()",
	"    await readValue()",
	"    probe(persona.name)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probe(persona.name)",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const NESTED_SHAPE_SOURCE = [
	"const getPersona = () => {",
	'    return { name: "David", direccion: { ciudad: "Madrid" } }',
	"}",
	READ_VALUE_TASK_SOURCE,
	"const asyncTest = async () => {",
	"    const persona = getPersona()",
	"    await readValue()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const NOMINAL_SOURCE = [
	"type Persona = { name: string, age: i8 }",
	"const getPersona = (): Persona => {",
	'    return { name: "David", age: 31 }',
	"}",
	READ_VALUE_TASK_SOURCE,
	"const asyncTest = async () => {",
	"    const persona = getPersona()",
	"    await readValue()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const ASYNC_OBJECT_RETURN_SOURCE = [
	READ_VALUE_TASK_SOURCE,
	"const getPersona = async () => {",
	"    await readValue()",
	'    return { name: "David", age: 31 }',
	"}",
	"const probe = (value: string) => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    const persona = await getPersona()",
	"    const first = persona.name",
	"    const second = persona.name",
	"    probe(first)",
	"    probe(second)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const ASYNC_RETURN_ALIAS_COLLISION_SOURCE = [
	"type _getPersonaReturn = { label: string }",
	"type getPersonaReturn = { label: string }",
	READ_VALUE_TASK_SOURCE,
	"const getPersona = async () => {",
	"    await readValue()",
	'    return { name: "David", age: 31 }',
	"}",
	"const probe = (value: string) => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    const persona = await getPersona()",
	"    probe(persona.name)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const ASYNC_NOMINAL_RETURN_SOURCE = [
	"type Persona = { name: string, age: i8 }",
	"const getPersona = async (): Persona => {",
	'    return { name: "David", age: 31 }',
	"}",
	READ_VALUE_TASK_SOURCE,
	"const probe = (value: string) => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    const persona = await getPersona()",
	"    probe(persona.name)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const ASYNC_SCALAR_RETURN_SOURCE = [
	"const readCount = async (): u8 => {",
	"    return 7",
	"}",
	"const asyncTest = async () => {",
	"    const value = await readCount()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const MIXED_RETURN_SOURCE = [
	READ_VALUE_TASK_SOURCE,
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	"const getPersonaRemote = async () => {",
	"    await readValue()",
	'    return { name: "David", age: 31 }',
	"}",
	"const probe = (value: string) => {",
	"    return value",
	"}",
	"const syncTest = async () => {",
	"    const persona = getPersona()",
	"    probe(persona.name)",
	"}",
	"const asyncTest = async () => {",
	"    const persona = await getPersonaRemote()",
	"    probe(persona.name)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    syncTest()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A sync helper's inferred return shape is synthesized as `_<helper>Return`.
// The `_` prefix is what keeps it apart from user types: without it, a user type
// named `getPersonaReturn` and the shape struct collide and the generated `.ino`
// declares the same `struct` twice.
const SYNC_RETURN_COLLISION_SOURCE = [
	"type getPersonaReturn = { x: i32 }",
	"const probeString = (value: string) => {",
	"    return value",
	"}",
	"const probeInteger = (value: i32) => {",
	"    return value",
	"}",
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probeString(persona.name)",
	"    const q: getPersonaReturn = { x: 1 }",
	"    probeInteger(q.x)",
	"}",
	"main()",
].join("\n");

const SYNC_RETURN_NAMES_SOURCE = [
	"const probeString = (value: string) => {",
	"    return value",
	"}",
	"const probeInteger = (value: i32) => {",
	"    return value",
	"}",
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probeString(persona.name)",
	"    const point = { x: 1, y: 2 }",
	"    probeInteger(point.x)",
	"}",
	"main()",
].join("\n");

const SYNC_RETURN_PREFIX_COLLISION_SOURCE = [
	"type _getPersonaReturn = { label: string }",
	"const probeString = (value: string) => {",
	"    return value",
	"}",
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probeString(persona.name)",
	'    const q: _getPersonaReturn = { label: "x" }',
	"    probeString(q.label)",
	"}",
	"main()",
].join("\n");

const SYNC_RETURN_SHAPE_VARIANTS_SOURCE = [
	"type Personas = { items: object:{name:string;age:i8}[] }",
	"const probeInteger = (value: i8) => {",
	"    return value",
	"}",
	"const readShape = (enabled: boolean) => {",
	"    if (enabled) {",
	"        return { x: 1, y: 2 }",
	"    }",
	"    return null",
	"}",
	"const makeNested = () => {",
	"    const origin = { x: 1, y: 2 }",
	"    return { origin: origin, w: 10 }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const shape = readShape(true)",
	"    if (shape != null) {",
	"        probeInteger(shape.x)",
	"    }",
	"    const personas: Personas = { items: [] }",
	"    probeInteger(personas.items[0].age)",
	"    const nested = makeNested()",
	"    probeInteger(nested.origin.x)",
	"}",
	"main()",
].join("\n");

// released right after the child is marked CONSUMED.
const ASYNC_BARE_AWAIT_SOURCE = [
	"const readCount = async (): u8 => {",
	"    return 7",
	"}",
	"const asyncTest = async () => {",
	"    await readCount()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// Regression: chained expression awaits. Each awaited child gets its own slot
// and is released after its value is copied into the parent task.
const ASYNC_CHAINED_AWAIT_SOURCE = [
	"const readFirst = async (): u8 => {",
	"    return 1",
	"}",
	"const readSecond = async (): u8 => {",
	"    return 2",
	"}",
	"const asyncTest = async () => {",
	"    const first = await readFirst()",
	"    const second = await readSecond()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const ARRAY_SHAPE_SOURCE = [
	"type Personas = { items: object:{name:string;age:i8}[] }",
	"const getPersonas = (): Personas => {",
	"    return { items: [] }",
	"}",
	READ_VALUE_TASK_SOURCE,
	"const asyncTest = async () => {",
	"    const personas = getPersonas()",
	"    await readValue()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const INTERPOLATION_REGRESSION_SOURCE = [
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	"const probe = (value: string) => {",
	"    return value",
	"}",
	READ_VALUE_TASK_SOURCE,
	"const asyncTest = async () => {",
	"    const persona = getPersona()",
	"    await readValue()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    const text = `${persona.name}`",
	"    probe(text)",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// The core timers are inlined into the caller's task instead of spawning a
// child task, so `await sleep(ms)` must add `childSleepMilliseconds` /
// `childSleepStart` to the task. This is the literal symptom of the original
// bug: the inferred-shape split used to leave those fields undeclared.
const ASYNC_LIBRARY_PACKAGE = "@embedito95/async";
const TIME_LIBRARY_PACKAGE = "@embedito95/time";
const ASYNC_LIBRARY_DIRECTORY_NAME = "async";
const TIME_LIBRARY_DIRECTORY_NAME = "time";
const SLEEP_MILLISECONDS_FIELD = "childSleepMilliseconds";
const SLEEP_START_FIELD = "childSleepStart";

const SLEEP_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	"const asyncTest = async () => {",
	"    const persona = getPersona()",
	"    await sleep(1000)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const SLEEP_USED_PERSONA_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const getPersona = () => {",
	'    return { name: "David", age: 31 }',
	"}",
	"const probe = (value: string) => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    const persona = getPersona()",
	"    await sleep(1000)",
	"    probe(persona.name)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const persona = getPersona()",
	"    probe(persona.name)",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// `await sleep(ms)` is inlined in expression positions too. These sources put it
// in every shape that consumes its value: an initializer whose value is never
// read, a call argument, an `if` condition and a `return`. None of them may
// spawn a real SLEEP child task, and none may materialize the value as an
// `AsyncTask` cast (the awaited value is a plain `null`).
const INLINE_EXPRESSION_DECLARATION_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const asyncTest = async () => {",
	"    const t = await sleep(100)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const INLINE_EXPRESSION_ARGUMENT_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const probe = (value: u8 | null): boolean => {",
	"    return value != null",
	"}",
	"const asyncTest = async () => {",
	"    probe(await sleep(100))",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const INLINE_EXPRESSION_CONDITION_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const probe = (value: boolean): boolean => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    if (await sleep(100)) {",
	"        probe(true)",
	"    } else {",
	"        probe(false)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const INLINE_EXPRESSION_RETURN_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const asyncTest = async (): AsyncTask => {",
	"    return await sleep(100)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A `return` that is MORE than the inline timer must keep the rest of the
// expression: the await is replaced by its null value and the surrounding call
// is still evaluated (and its result stored as the task payload). The parent
// then reads that payload through `<task>.value`; a discarded `value` field
// would make the parent fail with `no member 'value'`.
const RETURN_WITH_INLINE_AWAIT_CALL_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const consume = (value: u8 | null): boolean => {",
	"    return value != null",
	"}",
	"const probe = (value: boolean): boolean => {",
	"    return value",
	"}",
	"const asyncTest = async (): boolean => {",
	"    return consume(await sleep(100))",
	"}",
	"const parent = async () => {",
	"    const ok = await asyncTest()",
	"    probe(ok)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    parent()",
	"}",
	"main()",
].join("\n");

// Same for a comparison: the operand and the comparison are preserved, only
// the inline timer await becomes its null value.
const RETURN_WITH_INLINE_AWAIT_COMPARISON_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const asyncTest = async (): boolean => {",
	"    return (await sleep(100)) == null",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// An unread local whose initializer is MORE than the inline timer keeps the
// assignment (and thus the call's side effects): only a pure timer initializer
// can be dropped without losing behaviour.
const UNUSED_LOCAL_WITH_INLINE_AWAIT_CALL_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const consume = (value: u8 | null): boolean => {",
	"    return value != null",
	"}",
	"const asyncTest = async () => {",
	"    const t = consume(await sleep(100))",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// The local `value` collides with the payload field name. The unread pure-timer
// local is dropped, so `addReturnValueField` must look at the SURVIVING fields
// and still declare the payload (`value: i32`), which `return 42` writes to.
const RETURN_VALUE_LOCAL_COLLIDES_WITH_PAYLOAD_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const asyncTest = async (): i32 => {",
	"    const value = await sleep(100)",
	"    return 42",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// All the inline timers of a task share ONE pair of fields
// (`childSleepMilliseconds` / `childSleepStart`) because the awaits run
// sequentially. This source has three consecutive sleeps plus one in each
// branch of an `if`/`else`, so a per-site scheme would need five suffixed pairs.
const MULTI_SLEEP_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const probe = (value: boolean): boolean => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    await sleep(10)",
	"    await sleep(20)",
	"    await sleep(30)",
	"    if (probe(true)) {",
	"        await sleep(40)",
	"    } else {",
	"        await sleep(50)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// Two inline timers in the SAME expression: the lowering must set the second
// timer only after the step that waits for the first one has elapsed, reusing
// the same pair of fields.
const SAME_EXPRESSION_SLEEP_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const consumePair = (first: AsyncTask, second: AsyncTask): boolean => {",
	"    return first.completed && second.completed",
	"}",
	"const asyncTest = async () => {",
	"    consumePair(await sleep(1), await sleep(2))",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// The blink tester reproducer: a task combining the inlined timers of task 40
// (shared `childSleep*` pair) with task 39 (the awaited value read back). The
// read declaration stores its value in a field typed EXACTLY `null`, so the
// wrapper literal default must be `null` (not `0`) and the final C++ must still
// compare it with `== null` and evaluate the `if (await sleep(ms))` condition.
const FADE_REPRODUCER_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const probe = (value: u8): u8 => {",
	"    return value",
	"}",
	"const fade = async () => {",
	"    await sleep(16)",
	"    probe(1)",
	"    await sleep(16)",
	"    probe(2)",
	"    const t = await sleep(16)",
	"    if (t == null) {",
	"        probe(3)",
	"    }",
	"    if (await sleep(16)) {",
	"        probe(4)",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    fade()",
	"}",
	"main()",
].join("\n");
const FADE_TASK_TYPE_NAME = "_FadeAsyncTask";

// A nullable local that crosses an `await` must be stored in the task state,
// which becomes a shared `Object<T>` handle exactly like any other task. The
// nullable field keeps its `nullable<T>` storage, so the generated C++ must
// default it to `nullable<f32>{ true, 0.0f }` (null, not `0`) and the handler
// must mutate the state in place through `pointer()`.
const NULLABLE_STATE_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const readTemperature = (): f32 | null => {",
	"    return 21.5",
	"}",
	"const probeTemperature = (value: f32 | null): boolean => {",
	"    return value != null",
	"}",
	"const asyncTest = async () => {",
	"    const celsius = readTemperature()",
	"    await sleep()",
	"    probeTemperature(celsius)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// The same nullable local crossing an `await`, but narrowed with `== null` in
// the source. After the hoisted local is rewritten to `task.celsius`, the null
// test and the `else` use both become member-path accesses, so the narrowing
// must follow the member path: the non-null branch emits `task->celsius.value`
// without an explicit `as f32` cast.
const NARROWED_NULLABLE_STATE_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const readTemperature = (): f32 | null => {",
	"    return 21.5",
	"}",
	"const formatReading = (value: f32): f32 => {",
	"    return value",
	"}",
	"const asyncTest = async () => {",
	"    let celsius: f32 | null = readTemperature()",
	"    await sleep()",
	"    if (celsius == null) {",
	"        formatReading(0)",
	"    } else {",
	"        formatReading(celsius)",
	"        celsius = readTemperature()",
	"    }",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A nullable ARRAY local (`u8[] | null`) keeps the task state as a shared
// `Object<T>` handle: the array payload is owned inside the nullable wrapper, so
// the field must default to an empty `core_array::Array<E>()`, not the scalar
// `0` (which did not compile against the whole `nullable<Array<E>>`).
const NULLABLE_ARRAY_STATE_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const probeBytes = (value: u8[] | null): boolean => {",
	"    return value != null",
	"}",
	"const probeWords = (value: i16[] | null): boolean => {",
	"    return value != null",
	"}",
	"const asyncTest = async () => {",
	"    const bytes: u8[] | null = null",
	"    const words: i16[] | null = null",
	"    await sleep()",
	"    probeBytes(bytes)",
	"    probeWords(words)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// An array literal assigned to a nullable array local crossing an `await` has no
// expression type of its own, so the state assignment must build the payload
// element-wise and wrap it engaged. Emitting the bare brace list
// (`task->bytes = { 1, 2, 3 };`) does not compile: `nullable<core_array::Array<E>>`
// has no matching `operator=`. Covers every payload family (`u8`, `i16`, `string`
// and a named object handle).
const NULLABLE_ARRAY_STATE_VALUE_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"type Point = { x: i16, y: i16 }",
	"const probeBytes = (value: u8[] | null): boolean => {",
	"    return value != null",
	"}",
	"const probeWords = (value: i16[] | null): boolean => {",
	"    return value != null",
	"}",
	"const probeTexts = (value: string[] | null): boolean => {",
	"    return value != null",
	"}",
	"const probePoints = (value: Point[] | null): boolean => {",
	"    return value != null",
	"}",
	"const asyncTest = async () => {",
	"    const bytes: u8[] | null = [1, 2, 3]",
	"    const words: i16[] | null = [4, 5]",
	'    const texts: string[] | null = ["a", "b"]',
	"    const points: Point[] | null = [{ x: 1, y: 2 }]",
	"    const empty: u8[] | null = []",
	"    await sleep()",
	"    probeBytes(bytes)",
	"    probeWords(words)",
	"    probeTexts(texts)",
	"    probePoints(points)",
	"    probeBytes(empty)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    const syncBytes: u8[] | null = [6, 7]",
	"    probeBytes(syncBytes)",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A `for` init clause declares a nullable local and initializes it to `null`.
// The declaration renderer must emit the typed null payload (`Array<E>::null()`,
// `String::null()`) for the destination type instead of the generic
// `nullable<u8>{ true, 0 }`, which does not compile against
// `nullable<core_array::Array<E>>`. `[]` stays the engaged empty array, so the
// null must never fall back to `Array<E>()`.
const NULLABLE_FOR_INIT_SOURCE = [
	"const probeBytes = (value: u8[] | null): boolean => {",
	"    return value != null",
	"}",
	"const probeText = (value: string | null): boolean => {",
	"    return value != null",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    for (let bytes: u8[] | null = null; false; ) {",
	"        probeBytes(bytes)",
	"    }",
	"    for (let text: string | null = null; false; ) {",
	"        probeText(text)",
	"    }",
	"}",
	"main()",
].join("\n");

// One nullable local per supported payload family crossing an `await`: boolean,
// enum, software f64, string and a named object handle. Each must keep its typed
// `nullable<...>` null default inside the `Object<T>` task state.
const NULLABLE_STATE_TYPES_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"enum Color { RED, GREEN }",
	"type Point = { x: i16, y: i16 }",
	"const readFlag = (): boolean | null => {",
	"    return null",
	"}",
	"const readColor = (): Color | null => {",
	"    return null",
	"}",
	"const readPrecise = (): f64 | null => {",
	"    return null",
	"}",
	"const readText = (): string | null => {",
	"    return null",
	"}",
	"const readPoint = (): Point | null => {",
	"    return null",
	"}",
	"const probeFlag = (value: boolean | null): boolean => {",
	"    return value != null",
	"}",
	"const probeColor = (value: Color | null): boolean => {",
	"    return value != null",
	"}",
	"const probePrecise = (value: f64 | null): boolean => {",
	"    return value != null",
	"}",
	"const probeText = (value: string | null): boolean => {",
	"    return value != null",
	"}",
	"const probePoint = (value: Point | null): boolean => {",
	"    return value != null",
	"}",
	"const asyncTest = async () => {",
	"    const flag = readFlag()",
	"    const color = readColor()",
	"    const precise = readPrecise()",
	"    const text = readText()",
	"    const point = readPoint()",
	"    await sleep()",
	"    probeFlag(flag)",
	"    probeColor(color)",
	"    probePrecise(precise)",
	"    probeText(text)",
	"    probePoint(point)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A nullable local initialized with a REAL value (not `null`) must store the
// value wrapped as engaged (`nullable<T>{ false, value }`), while the task state
// default stays disengaged. Covers both the declaration and a later assignment.
const NULLABLE_STATE_VALUE_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const probe = (value: f32 | null): boolean => {",
	"    return value != null",
	"}",
	"const asyncTest = async () => {",
	"    const direct: f32 | null = 21.5",
	"    let assigned: f32 | null = null",
	"    assigned = 42.5",
	"    await sleep()",
	"    probe(direct)",
	"    probe(assigned)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A zero (explicit or defaulted) duration is a plain yield: no timer fields and
// no clock reads.
const ZERO_DURATION_SLEEP_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const asyncTest = async () => {",
	"    await sleep(0)",
	"    await sleep()",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A user-defined async function named `sleep` does NOT come from the core async
// package: it must keep the regular child-task lowering (a `_sleepAsyncAdd`
// wrapper plus a `childSleep` slot), never the inlined timer pair. Resolving by
// origin, not by spelling, is what tells the two apart.
const USER_SLEEP_SOURCE = [
	"const readValue = async (): i16 => {",
	"    return 1",
	"}",
	"const sleep = async (milliseconds: u32) => {",
	"    await readValue()",
	"}",
	"const asyncTest = async () => {",
	"    await sleep(10)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// An import alias of the core timer resolves to the same canonical `sleep`, so
// it must inline with the SAME `childSleepMilliseconds`/`childSleepStart` pair
// and never spawn a real `_SleepAsyncTask` child.
const ALIASED_SLEEP_SOURCE = [
	"import { sleep as espera } from '@embedito95/async'",
	"const asyncTest = async () => {",
	"    await espera(100)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A wrapper whose whole body forwards its only parameter to a core timer is
// inlined at the call site exactly like a direct timer await: no child task for
// `wait`, the caller's task gets the timer fields with the call-site duration.
const WRAPPER_SLEEP_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const wait = async (milliseconds: u32) => {",
	"    await sleep(milliseconds)",
	"}",
	"const asyncTest = async () => {",
	"    await wait(50)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// The inlined wrapper call also works in expression position.
const WRAPPER_SLEEP_EXPRESSION_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const wait = async (milliseconds: u32) => {",
	"    await sleep(milliseconds)",
	"}",
	"const asyncTest = async () => {",
	"    const t = await wait(50)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// A forwarded `sleepMicros` wrapper inlines with the MICROSECOND timer helpers
// and fields, never the millisecond ones.
const WRAPPER_SLEEP_MICROS_SOURCE = [
	"import { sleepMicros } from '@embedito95/async'",
	"const waitMicros = async (microseconds: u32) => {",
	"    await sleepMicros(microseconds)",
	"}",
	"const asyncTest = async () => {",
	"    await waitMicros(500)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// Negatives: any wrapper that is not exactly `await <core timer>(param)` keeps
// the child-task lowering.
const WRAPPER_TWO_STATEMENTS_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const readValue = (): u8 => {",
	"    return 1",
	"}",
	"const wait = async (milliseconds: u32) => {",
	"    await sleep(milliseconds)",
	"    readValue()",
	"}",
	"const asyncTest = async () => {",
	"    await wait(50)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const WRAPPER_TRANSFORMED_PARAMETER_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const wait = async (milliseconds: u32) => {",
	"    await sleep(milliseconds * 2)",
	"}",
	"const asyncTest = async () => {",
	"    await wait(50)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const WRAPPER_DEFAULT_PARAMETER_SOURCE = [
	"import { sleep } from '@embedito95/async'",
	"const wait = async (milliseconds: u32 = 10) => {",
	"    await sleep(milliseconds)",
	"}",
	"const asyncTest = async () => {",
	"    await wait(50)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

// The forwarded callee is a USER async `sleep`, not the core timer: it must not
// be treated as a wrapper of the library timer.
const WRAPPER_USER_SLEEP_SOURCE = [
	"const readValue = async (): i16 => {",
	"    return 1",
	"}",
	"const sleep = async (milliseconds: u32) => {",
	"    await readValue()",
	"}",
	"const wait = async (milliseconds: u32) => {",
	"    await sleep(milliseconds)",
	"}",
	"const asyncTest = async () => {",
	"    await wait(50)",
	"}",
	"const setup = () => {}",
	"const main = () => {",
	"    setup()",
	"    asyncTest()",
	"}",
	"main()",
].join("\n");

const SUFFIXED_SLEEP_FIELD_PATTERN = /childSleep(?:Milliseconds|Start)\d+/;
const SLEEP_MICROS_MILLISECONDS_FIELD = "childSleepMicrosMilliseconds";
const SLEEP_MICROS_START_FIELD = "childSleepMicrosStart";
const WAIT_CALL_PATTERN = /_addAsyncTask\([^)]*WAIT/;

const findTaskTypeMembers = (source, typeName = TASK_TYPE_NAME) => {
	const { ast } = parseSource(source);
	for (const statement of ast.body) {
		if (
			statement.type === AST_NODE.typeDeclaration &&
			statement.name === typeName
		) {
			return statement.members;
		}
	}
	return null;
};

const membersToMap = (members) => {
	const fields = {};
	for (const member of members ?? []) {
		fields[member.name] = member.returnType;
	}
	return fields;
};

const readBuiltMain = (projectDirectory) => {
	const path = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		PROJECT_NAME,
		`${PROJECT_NAME}.ino`,
	);
	return existsSync(path) ? readFileSync(path, UTF8) : "";
};

const STRUCT_OBJECT_PATTERN = /core_object::Object<([^>]+)>/g;

const findStructBody = (main, structName) => {
	const start = main.indexOf(`struct ${structName} {`);
	if (start === -1) {
		return "";
	}
	const end = main.indexOf("};", start);
	return end === -1 ? "" : main.slice(start, end);
};

const collectReferencedStructNames = (body) => {
	const names = new Set();
	for (const match of body.matchAll(STRUCT_OBJECT_PATTERN)) {
		names.add(match[1].replace(/^.*::/, ""));
	}
	return names;
};

// The FINAL `.ino` (not the intermediate) must declare every dependency before
// the struct that uses it, and emit the trace/TypeInfo of the shared task
// handle. A missing shape struct or a wrong order breaks the real C++ compile.
const checkGeneratedMainStructure = (projectDirectory, label, expectations) => {
	const main = readBuiltMain(projectDirectory);
	const taskIndex = main.indexOf(`struct ${TASK_TYPE_NAME}`);
	const results = [
		expectEqual(`${label}: final main is generated`, main.length > 0, true),
		expectEqual(
			`${label}: task trace function is emitted`,
			main.includes(`_e95Trace_${TASK_TYPE_NAME}`),
			true,
		),
		expectEqual(
			`${label}: task TypeInfo is emitted`,
			main.includes(`TypeInfoOf<${TASK_TYPE_NAME}>`),
			true,
		),
	];
	for (const structName of expectations.beforeTask ?? []) {
		const structIndex = main.indexOf(`struct ${structName}`);
		results.push(
			expectEqual(
				`${label}: ${structName} struct is emitted`,
				structIndex !== -1,
				true,
			),
		);
		results.push(
			expectEqual(
				`${label}: ${structName} is declared before ${TASK_TYPE_NAME}`,
				structIndex !== -1 && structIndex < taskIndex,
				true,
			),
		);
	}
	for (const owner of expectations.nestedDependencies ?? []) {
		const ownerIndex = main.indexOf(`struct ${owner} {`);
		const body = findStructBody(main, owner);
		for (const dependency of collectReferencedStructNames(body)) {
			const dependencyIndex = main.indexOf(`struct ${dependency} {`);
			// External/library types have no local `struct`; skip them.
			if (dependencyIndex === -1) {
				continue;
			}
			results.push(
				expectEqual(
					`${label}: ${dependency} is declared before ${owner}`,
					ownerIndex !== -1 && dependencyIndex < ownerIndex,
					true,
				),
			);
		}
	}
	for (const typeName of expectations.typeInfos ?? []) {
		results.push(
			expectEqual(
				`${label}: TypeInfo of ${typeName} is emitted`,
				main.includes(`TypeInfoOf<${typeName}>`),
				true,
			),
		);
	}
	return results;
};

const buildIntermediateMain = (
	source,
	{ libraries = null, librarySources = [] } = {},
) => {
	const { ast, comments } = parseSource(source);
	const { variableTypes, userFunctionReturnTypes, errors } = check(ast, {
		...(libraries ?? {}),
		isLibrary: false,
		comments,
		source,
		wordSize: 16,
	});
	if (errors.some((error) => error.severity === 0)) {
		return null;
	}
	const libraryTypeContext = libraries
		? {
				libraries,
				wordSize: 16,
				platformTypes: libraries.platformTypes,
			}
		: null;
	return shared.buildAsyncIntermediate(
		source,
		librarySources,
		{
			...buildLibraryFunctionReturnTypes(libraries?.libraryFunctions ?? {}),
			...Object.fromEntries(userFunctionReturnTypes ?? []),
		},
		variableTypes,
		libraryTypeContext,
	).main;
};

// Unit level: the real intermediate generator must keep `persona` as one field
// and must not hoist the shape's own fields into the task struct.
const checkIntermediateKeepsShapeAsSingleField = () => {
	const main = buildIntermediateMain(BASE_ASYNC_SOURCE);
	const fields = membersToMap(findTaskTypeMembers(main ?? ""));
	return [
		expectEqual(
			"async task keeps its own child field",
			Boolean(fields.childReadValue),
			true,
		),
		expectEqual(
			"async task stores the inferred shape local as one field",
			fields.persona,
			PERSONA_SHAPE_TYPE,
		),
		expectEqual(
			"async task does not merge the shape fields 'name'/'age'",
			[fields.name, fields.age].filter(Boolean).length,
			0,
		),
	];
};

const checkNestedShapeIntermediate = () => {
	const main = buildIntermediateMain(NESTED_SHAPE_SOURCE);
	const fields = membersToMap(findTaskTypeMembers(main ?? ""));
	return expectEqual(
		"async task stores a nested inferred shape as one field",
		fields.persona,
		NESTED_SHAPE_TYPE,
	);
};

const checkNominalShapeIntermediate = () => {
	const main = buildIntermediateMain(NOMINAL_SOURCE);
	const fields = membersToMap(findTaskTypeMembers(main ?? ""));
	return expectEqual(
		"async task keeps a nominal local type unchanged",
		fields.persona,
		"Persona",
	);
};

const checkAsyncObjectReturnIntermediate = () => {
	const main = buildIntermediateMain(ASYNC_OBJECT_RETURN_SOURCE) ?? "";
	const payload = membersToMap(
		findTaskTypeMembers(main, "_GetPersonaAsyncTask"),
	);
	const parent = membersToMap(findTaskTypeMembers(main, TASK_TYPE_NAME));
	return [
		expectEqual(
			"async object return: payload uses the named return type",
			payload.value,
			"_getPersonaReturn",
		),
		expectEqual(
			"async object return: awaited local uses the named return type",
			parent.persona,
			"_getPersonaReturn",
		),
		expectEqual(
			"async object return: parent keeps the await child task field",
			Boolean(parent.childGetPersona),
			true,
		),
	];
};

const checkAsyncNominalReturnIntermediate = () => {
	const main = buildIntermediateMain(ASYNC_NOMINAL_RETURN_SOURCE) ?? "";
	const payload = membersToMap(
		findTaskTypeMembers(main, "_GetPersonaAsyncTask"),
	);
	return expectEqual(
		"async nominal return: payload keeps the declared type",
		payload.value,
		"Persona",
	);
};

const checkAsyncScalarReturnIntermediate = () => {
	const main = buildIntermediateMain(ASYNC_SCALAR_RETURN_SOURCE) ?? "";
	const payload = membersToMap(
		findTaskTypeMembers(main, "_ReadCountAsyncTask"),
	);
	return expectEqual(
		"async scalar return: payload keeps the scalar type",
		payload.value,
		"u8",
	);
};

const checkMixedReturnAliasIntermediate = () => {
	const main = buildIntermediateMain(MIXED_RETURN_SOURCE) ?? "";
	const payload = membersToMap(
		findTaskTypeMembers(main, "_GetPersonaRemoteAsyncTask"),
	);
	const syncParent = membersToMap(
		findTaskTypeMembers(main, "_SyncTestAsyncTask"),
	);
	const asyncParent = membersToMap(findTaskTypeMembers(main, TASK_TYPE_NAME));
	return [
		expectEqual(
			"mixed return: async payload uses the shared alias",
			payload.value,
			"_getPersonaReturn",
		),
		expectEqual(
			"mixed return: sync-awaited field uses the shared alias",
			syncParent.persona,
			"_getPersonaReturn",
		),
		expectEqual(
			"mixed return: async-awaited field uses the shared alias",
			asyncParent.persona,
			"_getPersonaReturn",
		),
	];
};

const readAsyncLibrarySources = (libraries) => {
	return Object.values(libraries.librarySources ?? {}).map((sourcePath) => {
		return readFileSync(sourcePath, UTF8);
	});
};

const checkSleepIntermediate = (libraries) => {
	const main = buildIntermediateMain(SLEEP_SOURCE, {
		libraries,
		librarySources: readAsyncLibrarySources(libraries),
	});
	const fields = membersToMap(findTaskTypeMembers(main ?? ""));
	return [
		expectEqual(
			"async task keeps the inlined sleep duration field",
			fields[SLEEP_MILLISECONDS_FIELD],
			"u32",
		),
		expectEqual(
			"async task keeps the inlined sleep start field",
			fields[SLEEP_START_FIELD],
			"u32",
		),
		expectEqual(
			"async task still stores the inferred shape local as one field next to sleep",
			fields.persona,
			PERSONA_SHAPE_TYPE,
		),
		expectEqual(
			"async task does not merge the shape fields 'name'/'age' next to sleep",
			[fields.name, fields.age].filter(Boolean).length,
			0,
		),
	];
};

// Unit level: a forwarding wrapper inlines into the caller without creating a
// WAIT child slot.
const checkWrapperSleepIntermediate = (libraries) => {
	const main =
		buildIntermediateMain(WRAPPER_SLEEP_SOURCE, {
			libraries,
			librarySources: readAsyncLibrarySources(libraries),
		}) ?? "";
	const fields = membersToMap(findTaskTypeMembers(main));
	return [
		expectEqual(
			"wrapper inline: the caller keeps the inlined sleep duration field",
			fields[SLEEP_MILLISECONDS_FIELD],
			"u32",
		),
		expectEqual(
			"wrapper inline: the caller keeps the inlined sleep start field",
			fields[SLEEP_START_FIELD],
			"u32",
		),
		expectEqual(
			"wrapper inline: the caller does not allocate a WAIT child slot",
			Boolean(fields.childWait),
			false,
		),
		expectEqual(
			"wrapper inline: the call site uses the call argument as duration",
			main.includes("task.childSleepMilliseconds = 50"),
			true,
		),
		expectEqual(
			"wrapper inline: no WAIT add wrapper is referenced",
			main.includes("_waitAsyncAdd("),
			false,
		),
	];
};

const writeProjectConfiguration = (projectDirectory, core = []) => {
	mkdirSync(projectDirectory, { recursive: true });
	const configuration = {
		name: PROJECT_NAME,
		type: PROJECT_TYPE,
		platform: PLATFORM_NAME,
		core,
		libraries: [],
	};
	writeFileSync(
		join(projectDirectory, CONFIG_FILE),
		`${JSON.stringify(configuration, null, JSON_INDENTATION)}\n`,
		UTF8,
	);
};

// The real `@embedito95/async` library must be on disk for both the unit check
// (so `sleep` resolves to its async declaration) and the CLI build. `sleep`
// reads the clock through `@embedito95/time`, so its dependency is installed
// too. Copy the versioned registry sources instead of depending on the
// gitignored testers.
const installSleepCoreLibraries = (projectDirectory) => {
	for (const directoryName of [
		ASYNC_LIBRARY_DIRECTORY_NAME,
		TIME_LIBRARY_DIRECTORY_NAME,
	]) {
		cpSync(
			join(REGISTRY_LIBRARIES_DIRECTORY, directoryName),
			join(projectDirectory, CORE_LIBRARIES_DIRECTORY_NAME, directoryName),
			{ recursive: true },
		);
	}
};

const removeBuildDirectory = (projectDirectory) => {
	rmSync(join(projectDirectory, BUILD_DIRECTORY_NAME), {
		recursive: true,
		force: true,
	});
};

const writeEntry = (projectDirectory, source) => {
	writeFileSync(join(projectDirectory, ENTRY_FILE_NAME), source, UTF8);
};

const runBuild = async (projectDirectory) => {
	try {
		await runProcess(
			NODE_EXECUTABLE,
			[CLI_PATH, BUILD_COMMAND, ENTRY_OPTION, ENTRY_FILE_NAME],
			{
				cwd: projectDirectory,
				env: { ...process.env, INIT_CWD: projectDirectory },
				encoding: UTF8,
			},
		);
		return null;
	} catch (error) {
		return error;
	}
};

const readIntermediateMain = (projectDirectory) => {
	const path = join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		PROJECT_NAME,
		"intermediate",
		ENTRY_FILE_NAME,
	);
	return existsSync(path) ? readFileSync(path, UTF8) : "";
};

const checkBuildCase = async (
	projectDirectory,
	label,
	source,
	expectedType,
	expectations = {},
	fieldName = "persona",
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const fields = membersToMap(findTaskTypeMembers(intermediate));
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		...checkGeneratedMainStructure(projectDirectory, label, expectations),
		expectEqual(
			`intermediate keeps the task fields for ${label}`,
			Boolean(fields.childReadValue),
			true,
		),
		expectEqual(
			`intermediate types the local with its own type for ${label}`,
			fields[fieldName],
			expectedType,
		),
		expectEqual(
			`intermediate does not merge shape fields for ${label}`,
			[fields.name, fields.age].filter(Boolean).length,
			0,
		),
	];
};

const checkSleepBuildCase = async (
	projectDirectory,
	label,
	source,
	expectations = {},
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const fields = membersToMap(findTaskTypeMembers(intermediate));
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		...checkGeneratedMainStructure(projectDirectory, label, expectations),
		expectEqual(
			`intermediate keeps the inlined sleep duration field for ${label}`,
			fields[SLEEP_MILLISECONDS_FIELD],
			"u32",
		),
		expectEqual(
			`intermediate keeps the inlined sleep start field for ${label}`,
			fields[SLEEP_START_FIELD],
			"u32",
		),
		expectEqual(
			`intermediate types the local with its own type for ${label}`,
			fields.persona,
			PERSONA_SHAPE_TYPE,
		),
		expectEqual(
			`intermediate does not merge shape fields for ${label}`,
			[fields.name, fields.age].filter(Boolean).length,
			0,
		),
	];
};

const INLINED_SLEEP_TASK_CREATION_PATTERN = /_addAsyncTask\([^)]*SLEEP/;

const checkSnippetPresence = (label, source, snippet, expected) => {
	return expectEqual(
		`${label}: ${expected ? "keeps" : "omits"} '${snippet}'`,
		source.includes(snippet),
		expected,
	);
};

const checkInlinedAwaitExpressionBuildCase = async (
	projectDirectory,
	label,
	source,
	expectations = {},
) => {
	const {
		absentFields = [],
		intermediateIncludes = [],
		intermediateExcludes = [],
		mainIncludes = [],
		mainExcludes = [],
	} = expectations;
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fields = membersToMap(findTaskTypeMembers(intermediate));
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`intermediate keeps the inlined sleep duration field for ${label}`,
			fields[SLEEP_MILLISECONDS_FIELD],
			"u32",
		),
		expectEqual(
			`intermediate keeps the inlined sleep start field for ${label}`,
			fields[SLEEP_START_FIELD],
			"u32",
		),
		expectEqual(
			`intermediate does not allocate a child SLEEP task slot for ${label}`,
			intermediate.includes("childSleep?"),
			false,
		),
		expectEqual(
			`intermediate does not use the SLEEP add wrapper for ${label}`,
			intermediate.includes("_sleepAsyncAdd"),
			false,
		),
		...absentFields.map((fieldName) => {
			return expectEqual(
				`intermediate does not declare the unread field '${fieldName}' for ${label}`,
				Boolean(fields[fieldName]),
				false,
			);
		}),
		...intermediateIncludes.map((snippet) => {
			return checkSnippetPresence(
				`intermediate (${label})`,
				intermediate,
				snippet,
				true,
			);
		}),
		...intermediateExcludes.map((snippet) => {
			return checkSnippetPresence(
				`intermediate (${label})`,
				intermediate,
				snippet,
				false,
			);
		}),
		...mainIncludes.map((snippet) => {
			return checkSnippetPresence(`final main (${label})`, main, snippet, true);
		}),
		...mainExcludes.map((snippet) => {
			return checkSnippetPresence(
				`final main (${label})`,
				main,
				snippet,
				false,
			);
		}),
		expectEqual(
			`final main does not create a SLEEP task for ${label}`,
			INLINED_SLEEP_TASK_CREATION_PATTERN.test(main),
			false,
		),
		expectEqual(
			`final main does not instantiate _SleepAsyncTask for ${label}`,
			main.includes("_SleepAsyncTask"),
			false,
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
};

// A task's inline timers share one pair of fields. Asserts the pair is declared
// once (in the intermediate and in the final `.ino`) and that no numeric suffix
// from the old per-site scheme survives anywhere.
const checkSingleInlineTimerPairBuildCase = async (
	projectDirectory,
	label,
	source,
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const results = [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`${label}: intermediate declares exactly one sleep duration field`,
			countOccurrences(intermediate, `${SLEEP_MILLISECONDS_FIELD}: u32`),
			1,
		),
		expectEqual(
			`${label}: intermediate declares exactly one sleep start field`,
			countOccurrences(intermediate, `${SLEEP_START_FIELD}: u32`),
			1,
		),
		expectEqual(
			`${label}: intermediate has no per-site suffixed sleep fields`,
			SUFFIXED_SLEEP_FIELD_PATTERN.test(intermediate),
			false,
		),
		expectEqual(
			`${label}: final main declares exactly one sleep duration field`,
			countOccurrences(main, `u32 ${SLEEP_MILLISECONDS_FIELD};`),
			1,
		),
		expectEqual(
			`${label}: final main declares exactly one sleep start field`,
			countOccurrences(main, `u32 ${SLEEP_START_FIELD};`),
			1,
		),
		expectEqual(
			`${label}: final main has no per-site suffixed sleep fields`,
			SUFFIXED_SLEEP_FIELD_PATTERN.test(main),
			false,
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
	return results;
};

const checkInlinedWrapperBuildCase = async (
	projectDirectory,
	label,
	source,
	expectations = {},
) => {
	const {
		timerFields = [SLEEP_MILLISECONDS_FIELD, SLEEP_START_FIELD],
		absentFields = [],
		intermediateIncludes = [],
	} = expectations;
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fields = membersToMap(findTaskTypeMembers(intermediate));
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		...timerFields.map((fieldName) => {
			return expectEqual(
				`intermediate declares the inlined timer field '${fieldName}' for ${label}`,
				fields[fieldName],
				"u32",
			);
		}),
		...absentFields.map((fieldName) => {
			return expectEqual(
				`intermediate does not declare the field '${fieldName}' for ${label}`,
				Boolean(fields[fieldName]),
				false,
			);
		}),
		expectEqual(
			`intermediate does not allocate a child WAIT slot for ${label}`,
			Boolean(fields.childWait),
			false,
		),
		checkSnippetPresence(
			`intermediate (${label})`,
			intermediate,
			"_waitAsyncAdd(",
			false,
		),
		...intermediateIncludes.map((snippet) => {
			return checkSnippetPresence(
				`intermediate (${label})`,
				intermediate,
				snippet,
				true,
			);
		}),
		expectEqual(
			`final main does not create a WAIT child task for ${label}`,
			WAIT_CALL_PATTERN.test(main),
			false,
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
};

// A wrapper that does not match the forwarding shape keeps its child task: the
// caller gets a `childWait` slot and the `_waitAsyncAdd` wrapper, and never the
// inlined timer pair.
const checkWrapperChildTaskBuildCase = async (
	projectDirectory,
	label,
	source,
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fields = membersToMap(findTaskTypeMembers(intermediate));
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`${label}: the wrapper becomes a child task slot`,
			Boolean(fields.childWait),
			true,
		),
		expectEqual(
			`${label}: the wrapper call is not inlined as a millisecond timer`,
			Boolean(fields[SLEEP_MILLISECONDS_FIELD]),
			false,
		),
		expectEqual(
			`${label}: the wrapper call is not inlined as a microsecond timer`,
			Boolean(fields[SLEEP_MICROS_MILLISECONDS_FIELD]),
			false,
		),
		checkSnippetPresence(
			`intermediate (${label})`,
			intermediate,
			"_waitAsyncAdd(",
			true,
		),
		checkSnippetPresence(
			`intermediate (${label})`,
			intermediate,
			"task.childWait",
			true,
		),
		expectEqual(
			`${label}: the final main keeps the real WAIT child task`,
			main.includes("_WaitAsyncTask"),
			true,
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
};

// A user-defined async `sleep` must keep the child-task lowering: the parent
// task gets a `childSleep` slot, a real `_SleepAsyncTask` child and the
// `_sleepAsyncAdd` wrapper, and it must NEVER reuse the inlined timer fields.
const checkUserSleepNotInlinedBuildCase = async (
	projectDirectory,
	label,
	source,
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fields = membersToMap(findTaskTypeMembers(intermediate));
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`${label}: the user sleep becomes a child task slot`,
			Boolean(fields.childSleep),
			true,
		),
		expectEqual(
			`${label}: the user sleep does not declare the inline duration field`,
			Boolean(fields[SLEEP_MILLISECONDS_FIELD]),
			false,
		),
		expectEqual(
			`${label}: the user sleep does not declare the inline start field`,
			Boolean(fields[SLEEP_START_FIELD]),
			false,
		),
		checkSnippetPresence(
			`intermediate (${label})`,
			intermediate,
			"_sleepAsyncAdd(",
			true,
		),
		checkSnippetPresence(
			`intermediate (${label})`,
			intermediate,
			"task.childSleepMilliseconds",
			false,
		),
		expectEqual(
			`${label}: the final main keeps the real SLEEP child task`,
			main.includes("_SleepAsyncTask"),
			true,
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
};

// The blink reproducer combines task 40 (several inline timers sharing one
// pair) with task 39 (a read declaration + a falsy condition). The field is
// typed exactly `null`, so the wrapper initializer must default to `null`, the
// intermediate must re-check cleanly, and the final C++ must keep both the
// `t == null` comparison and the condition evaluation.
const checkNullOnlyFieldBuildCase = async (projectDirectory, label, source) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fields = membersToMap(
		findTaskTypeMembers(intermediate, FADE_TASK_TYPE_NAME),
	);
	const wrapperLiteral =
		intermediate.match(
			new RegExp(`const task: ${FADE_TASK_TYPE_NAME} = \\{([^}]*)\\}`),
		)?.[1] ?? "";
	const wrapperFields = wrapperLiteral.split(",").map((field) => {
		return field.trim();
	});
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`${label}: intermediate types the read field as null`,
			fields.t,
			"null",
		),
		expectEqual(
			`${label}: wrapper literal defaults the null field to null`,
			wrapperFields.includes("t: null"),
			true,
		),
		expectEqual(
			`${label}: wrapper literal does not default the null field to 0`,
			wrapperFields.includes("t: 0"),
			false,
		),
		expectEqual(`${label}: final main is generated`, main.length > 0, true),
		expectEqual(
			`${label}: final main keeps the 't == null' comparison`,
			main.includes("t.isNull"),
			true,
		),
		expectEqual(
			`${label}: final main keeps the falsy 'if (await sleep)' condition`,
			main.includes("nullable<u8>{ true, 0 }.isNull"),
			true,
		),
		expectEqual(
			`${label}: final main keeps both branches of the reproducer`,
			main.includes("probe(3)") && main.includes("probe(4)"),
			true,
		),
		expectEqual(
			`${label}: final wrapper defaults the null field to null`,
			main.includes("_FadeAsyncTask{ nullable<u8>{ true, 0 }"),
			true,
		),
		expectEqual(
			`${label}: intermediate declares exactly one sleep duration field`,
			countOccurrences(intermediate, `${SLEEP_MILLISECONDS_FIELD}: u32`),
			1,
		),
		expectEqual(
			`${label}: intermediate declares exactly one sleep start field`,
			countOccurrences(intermediate, `${SLEEP_START_FIELD}: u32`),
			1,
		),
		expectEqual(
			`${label}: intermediate has no per-site suffixed sleep fields`,
			SUFFIXED_SLEEP_FIELD_PATTERN.test(intermediate),
			false,
		),
		expectEqual(
			`${label}: final main declares exactly one sleep duration field`,
			countOccurrences(main, `u32 ${SLEEP_MILLISECONDS_FIELD};`),
			1,
		),
		expectEqual(
			`${label}: final main declares exactly one sleep start field`,
			countOccurrences(main, `u32 ${SLEEP_START_FIELD};`),
			1,
		),
		expectEqual(
			`${label}: final main has no per-site suffixed sleep fields`,
			SUFFIXED_SLEEP_FIELD_PATTERN.test(main),
			false,
		),
		expectEqual(
			`${label}: no _sleepAsyncAdd wrapper is emitted`,
			intermediate.includes("_sleepAsyncAdd"),
			false,
		),
		expectEqual(
			`${label}: no real SLEEP task is emitted`,
			main.includes("_SleepAsyncTask"),
			false,
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
};

const checkNullableStateFieldBuildCase = async (
	projectDirectory,
	label,
	source,
	{ includes = [] } = {},
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fields = membersToMap(
		findTaskTypeMembers(intermediate, TASK_TYPE_NAME),
	);
	const taskTypeLiteral = `${TASK_TYPE_NAME}{ nullable<f32>{ true, 0.0f }`;
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`${label}: intermediate keeps the nullable task field`,
			fields.celsius,
			"f32 | null",
		),
		expectEqual(
			`${label}: task state is emitted as a shared handle`,
			main.includes(`core_object::Object<${TASK_TYPE_NAME}> task`),
			true,
		),
		expectEqual(
			`${label}: task state is not emitted by value`,
			main.includes(`${TASK_TYPE_NAME} task = {`),
			false,
		),
		expectEqual(
			`${label}: nullable field defaults to its null value`,
			main.includes(taskTypeLiteral),
			true,
		),
		expectEqual(
			`${label}: handler mutates the state through the pointer`,
			main.includes(
				`${TASK_TYPE_NAME}* task = (${TASK_TYPE_NAME}*)(item->task.value.pointer());`,
			),
			true,
		),
		...includes.map((snippet) =>
			expectEqual(
				`${label}: final C++ includes '${snippet}'`,
				main.includes(snippet),
				true,
			),
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
};

// Generic assertion for a task state that must stay a shared `Object<T>` handle
// and default each nullable field to its own typed null value. `fields` maps the
// intermediate field name to its source type; `includes` are exact final-C++
// snippets the emission must contain (default literal, wrapped value, read).
const checkNullableTaskFieldBuildCase = async (
	projectDirectory,
	label,
	source,
	{ fields = {}, includes = [], checkDiagnostics = true } = {},
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fieldDefinitions = membersToMap(
		findTaskTypeMembers(intermediate, TASK_TYPE_NAME),
	);
	const fieldExpectations = Object.entries(fields).map(
		([fieldName, fieldType]) =>
			expectEqual(
				`${label}: intermediate types '${fieldName}' as '${fieldType}'`,
				fieldDefinitions[fieldName],
				fieldType,
			),
	);
	const includeExpectations = includes.map((snippet) =>
		expectEqual(
			`${label}: final C++ includes '${snippet}'`,
			main.includes(snippet),
			true,
		),
	);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`${label}: task state is emitted as a shared handle`,
			main.includes(`core_object::Object<${TASK_TYPE_NAME}> task`),
			true,
		),
		expectEqual(
			`${label}: task state is not emitted by value`,
			main.includes(`${TASK_TYPE_NAME} task = {`),
			false,
		),
		expectEqual(
			`${label}: handler mutates the state through the pointer`,
			main.includes(
				`${TASK_TYPE_NAME}* task = (${TASK_TYPE_NAME}*)(item->task.value.pointer());`,
			),
			true,
		),
		...fieldExpectations,
		...includeExpectations,
		...(checkDiagnostics
			? await checkIntermediateIsDiagnosticFree(projectDirectory, label)
			: []),
	];
};

// Regression for a nullable local declared in a `for` init clause. The
// declaration renderer used to fall back to the generic `null` literal
// (`nullable<u8>{ true, 0 }`) because the shared nullable-stored-value helper
// ignores null literals; the destination was `nullable<core_array::Array<E>>`,
// so the generated C++ never compiled. Build the real AVR project (with every
// core library installed) and compile the generated sketch with `arduino-cli`,
// so both the emitted text and the C++11 compilation are covered.
const NULLABLE_FOR_INIT_LABEL = "a nullable for-init declaration";
const NULLABLE_FOR_INIT_ARRAY_SNIPPET =
	"for (nullable<core_array::Array<u8>> bytes = nullable<core_array::Array<u8>>{ true, core_array::Array<u8>::null() }; false; )";
const NULLABLE_FOR_INIT_STRING_SNIPPET =
	"for (nullable<core_string::String> text = nullable<core_string::String>{ true, core_string::String::null() }; false; )";
const AVR_ARTIFACTS_DIRECTORY_NAME = "avr-artifacts";
const AVR_BUILD_DIRECTORY_NAME = "avr-build";
const AVR_CACHE_DIRECTORY_NAME = "avr-cache";

const compileForInitProjectOnAvr = async (
	projectDirectory,
	temporaryDirectory,
) => {
	const avrSkipReason = probeArduinoAvailability();

	if (avrSkipReason) {
		return expectEqual(
			`${NULLABLE_FOR_INIT_LABEL}: AVR compile skipped (${avrSkipReason})`,
			Boolean(avrSkipReason),
			true,
		);
	}

	try {
		await compileArduinoSketch({
			outputDirectory: join(
				projectDirectory,
				BUILD_DIRECTORY_NAME,
				PLATFORM_NAME,
			),
			artifactsDirectory: join(
				temporaryDirectory,
				AVR_ARTIFACTS_DIRECTORY_NAME,
			),
			platformName: PLATFORM_NAME,
			buildPath: join(temporaryDirectory, AVR_BUILD_DIRECTORY_NAME),
			buildCachePath: join(temporaryDirectory, AVR_CACHE_DIRECTORY_NAME),
		});
		return expectEqual(
			`${NULLABLE_FOR_INIT_LABEL}: generated C++ compiles on AVR`,
			null,
			null,
		);
	} catch (error) {
		return expectEqual(
			`${NULLABLE_FOR_INIT_LABEL}: generated C++ compiles on AVR`,
			`${error.message}`,
			null,
		);
	}
};

const checkNullableForInitAvrCompile = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), ASYNC_INTERMEDIATE_TEMP_DIRECTORY_PREFIX),
	);

	try {
		const projectDirectory = await createProject(
			temporaryDirectory,
			PLATFORM_NAME,
		);
		writeEntry(projectDirectory, NULLABLE_FOR_INIT_SOURCE);
		const buildError = await runBuild(projectDirectory);
		const main = readBuiltMain(projectDirectory);
		return [
			expectEqual(
				`${NULLABLE_FOR_INIT_LABEL}: build compiles`,
				buildError,
				null,
			),
			expectEqual(
				`${NULLABLE_FOR_INIT_LABEL}: null array payload uses Array::null()`,
				main.includes(NULLABLE_FOR_INIT_ARRAY_SNIPPET),
				true,
			),
			expectEqual(
				`${NULLABLE_FOR_INIT_LABEL}: null string payload uses String::null()`,
				main.includes(NULLABLE_FOR_INIT_STRING_SNIPPET),
				true,
			),
			await compileForInitProjectOnAvr(projectDirectory, temporaryDirectory),
		];
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};

// Verifies the two timers of one expression are sequential: the write of the
// second duration happens after the elapsed check that guards the first one.
const checkSameExpressionTimerSequence = (projectDirectory, label) => {
	const intermediate = readIntermediateMain(projectDirectory);
	const firstWrite = intermediate.indexOf(
		`task.${SLEEP_MILLISECONDS_FIELD} = 1`,
	);
	const elapsedCheck = intermediate.indexOf(
		`hasElapsed(task.${SLEEP_START_FIELD}, task.${SLEEP_MILLISECONDS_FIELD})`,
	);
	const secondWrite = intermediate.indexOf(
		`task.${SLEEP_MILLISECONDS_FIELD} = 2`,
	);
	return [
		expectEqual(
			`${label}: first sleep duration is set`,
			firstWrite !== -1,
			true,
		),
		expectEqual(
			`${label}: the sleep elapsed check is emitted`,
			elapsedCheck !== -1,
			true,
		),
		expectEqual(
			`${label}: second sleep duration is set`,
			secondWrite !== -1,
			true,
		),
		expectEqual(
			`${label}: the second sleep starts only after the first elapsed check`,
			firstWrite < elapsedCheck && elapsedCheck < secondWrite,
			true,
		),
	];
};

// A zero-duration inline timer must not declare fields nor read the clock.
const checkZeroDurationInlineTimerBuildCase = async (
	projectDirectory,
	label,
	source,
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`${label}: no sleep duration field is declared`,
			intermediate.includes(SLEEP_MILLISECONDS_FIELD),
			false,
		),
		expectEqual(
			`${label}: no sleep start field is declared`,
			intermediate.includes(SLEEP_START_FIELD),
			false,
		),
		expectEqual(
			`${label}: no millisecond clock read is emitted`,
			intermediate.includes("getMillis"),
			false,
		),
		expectEqual(
			`${label}: no elapsed check is emitted`,
			intermediate.includes("hasElapsed("),
			false,
		),
		...(await checkIntermediateIsDiagnosticFree(projectDirectory, label)),
	];
};

const checkAsyncReturnBuildCase = async (
	projectDirectory,
	label,
	source,
	taskTypeName,
	payloadMember,
	expectedType,
	childFieldName,
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const fields = membersToMap(findTaskTypeMembers(intermediate, taskTypeName));
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		...checkGeneratedMainStructure(projectDirectory, label, {
			beforeTask: [taskTypeName],
		}),
		...checkChildReleasedAfterConsumed(main, label, childFieldName),
		expectEqual(
			`intermediate types the async payload for ${label}`,
			fields[payloadMember],
			expectedType,
		),
		expectEqual(
			`final main declares the async payload for ${label}`,
			main.includes(`core_object::Object<${expectedType}> ${payloadMember};`),
			true,
		),
		expectEqual(
			`final main defaults the async payload without allocating for ${label}`,
			main.includes(`core_object::Object<${expectedType}>::null()`),
			true,
		),
		expectEqual(
			`final main has no empty object literal for ${label}`,
			main.includes('{ "", 0 }'),
			false,
		),
	];
};

const checkAsyncScalarReturnBuildCase = async (
	projectDirectory,
	label,
	source,
	childFieldName,
) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, source);
	const buildError = await runBuild(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			`final main keeps the scalar payload for ${label}`,
			main.includes("u8 value;"),
			true,
		),
		expectEqual(
			`final main does not allocate a payload handle for ${label}`,
			main.includes("core_object::Object<u8>"),
			false,
		),
		...checkChildReleasedAfterConsumed(main, label, childFieldName),
	];
};

const checkAsyncChainedAwaitBuildCase = async (projectDirectory) => {
	const label = "chained awaited children";
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, ASYNC_CHAINED_AWAIT_SOURCE);
	const buildError = await runBuild(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		...checkChildReleasedAfterConsumed(main, label, "childReadFirst"),
		...checkChildReleasedAfterConsumed(main, label, "childReadSecond"),
	];
};

const checkMixedReturnBuildCase = async (projectDirectory) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, MIXED_RETURN_SOURCE);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const syncParent = membersToMap(
		findTaskTypeMembers(intermediate, "_SyncTestAsyncTask"),
	);
	const asyncParent = membersToMap(
		findTaskTypeMembers(intermediate, TASK_TYPE_NAME),
	);
	return [
		expectEqual(
			"build compiles for a mixed sync/async return",
			buildError,
			null,
		),
		expectEqual(
			"mixed return: sync-awaited field uses the shared alias",
			syncParent.persona,
			"_getPersonaReturn",
		),
		expectEqual(
			"mixed return: async-awaited field uses the shared alias",
			asyncParent.persona,
			"_getPersonaReturn",
		),
		expectEqual(
			"mixed return: sync helper returns the shared alias",
			main.includes("core_object::Object<_getPersonaReturn> getPersona()"),
			true,
		),
		expectEqual(
			"mixed return: no duplicate alias for the same shape",
			main.includes("_getPersonaRemoteReturn"),
			false,
		),
		expectEqual(
			"mixed return: alias is declared with the synthesized `_` prefix",
			main.includes("struct _getPersonaReturn"),
			true,
		),
		expectEqual(
			"mixed return: no unprefixed alias is generated",
			main.includes("Object<getPersonaReturn>"),
			false,
		),
	];
};

const countOccurrences = (source, text) => {
	return source.split(text).length - 1;
};

const checkSyncReturnCollisionBuildCase = async (projectDirectory) => {
	const label = "a user type colliding with a sync return shape";
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, SYNC_RETURN_COLLISION_SOURCE);
	const buildError = await runBuild(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			"sync collision: the user type is declared exactly once",
			countOccurrences(main, "struct getPersonaReturn {"),
			1,
		),
		expectEqual(
			"sync collision: the inferred shape is synthesized with a `_` prefix",
			main.includes("struct _getPersonaReturn {"),
			true,
		),
		expectEqual(
			"sync collision: the helper returns the synthesized alias",
			main.includes("core_object::Object<_getPersonaReturn> getPersona()"),
			true,
		),
		expectEqual(
			"sync collision: no unprefixed alias is generated for the helper",
			main.includes("Object<getPersonaReturn> getPersona()"),
			false,
		),
		expectEqual(
			"sync collision: the user type stays usable",
			main.includes("core_object::Object<getPersonaReturn> q"),
			true,
		),
	];
};

const checkSyncReturnNamesBuildCase = async (projectDirectory) => {
	const label = "the default sync return names";
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, SYNC_RETURN_NAMES_SOURCE);
	const buildError = await runBuild(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			"sync names: the helper return shape gets the `_` prefix",
			main.includes("struct _getPersonaReturn {"),
			true,
		),
		expectEqual(
			"sync names: no unprefixed helper return struct is emitted",
			main.includes("struct getPersonaReturn {"),
			false,
		),
		expectEqual(
			"sync names: main's own return shape gets the `_` prefix",
			main.includes("struct _mainReturn {"),
			true,
		),
		expectEqual(
			"sync names: no unprefixed main return struct is emitted",
			main.includes("struct mainReturn {"),
			false,
		),
	];
};

const checkSyncReturnPrefixCollisionBuildCase = async (projectDirectory) => {
	const label = "a user type already using the synthesized prefix";
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, SYNC_RETURN_PREFIX_COLLISION_SOURCE);
	const buildError = await runBuild(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			"sync prefix collision: the user type keeps its declaration",
			main.includes("struct _getPersonaReturn {"),
			true,
		),
		expectEqual(
			"sync prefix collision: the synthesized alias takes a numeric suffix",
			main.includes("struct _getPersonaReturn1 {"),
			true,
		),
		expectEqual(
			"sync prefix collision: the helper returns the free alias",
			main.includes("core_object::Object<_getPersonaReturn1> getPersona()"),
			true,
		),
	];
};

const referencedHandlesHavePrefix = (main, structName) => {
	const names = collectReferencedStructNames(findStructBody(main, structName));
	return names.size > 0 && [...names].every((name) => name.startsWith("_"));
};

const checkSyncReturnShapeVariantsBuildCase = async (projectDirectory) => {
	const label = "nested, array and nullable sync return shapes";
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, SYNC_RETURN_SHAPE_VARIANTS_SOURCE);
	const buildError = await runBuild(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			"sync variants: the nested return shape is synthesized with a `_` prefix",
			main.includes("struct _makeNestedReturn {"),
			true,
		),
		expectEqual(
			"sync variants: no unprefixed nested return struct is emitted",
			main.includes("struct makeNestedReturn {"),
			false,
		),
		expectEqual(
			"sync variants: the nested inner shape is synthesized with a `_` prefix",
			referencedHandlesHavePrefix(main, "_makeNestedReturn"),
			true,
		),
		expectEqual(
			"sync variants: the nullable return shape is synthesized with a `_` prefix",
			main.includes("struct _readShapeReturn {"),
			true,
		),
		expectEqual(
			"sync variants: the array element shape is referenced with a prefixed name",
			referencedHandlesHavePrefix(main, "Personas"),
			true,
		),
		expectEqual(
			"sync variants: the bare fallback name is not emitted",
			main.includes("struct AnonymousObject {"),
			false,
		),
	];
};

const checkAsyncReturnAliasCollisionBuildCase = async (projectDirectory) => {
	const label = "a user type colliding with the return alias";
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, ASYNC_RETURN_ALIAS_COLLISION_SOURCE);
	const buildError = await runBuild(projectDirectory);
	const intermediate = readIntermediateMain(projectDirectory);
	const main = readBuiltMain(projectDirectory);
	const payload = membersToMap(
		findTaskTypeMembers(intermediate, "_GetPersonaAsyncTask"),
	);
	return [
		expectEqual(`build compiles for ${label}`, buildError, null),
		expectEqual(
			"collision: the inferred shape takes a free alias with the `_` prefix",
			payload.value,
			"_getPersonaReturn1",
		),
		expectEqual(
			"collision: the user type keeps its own declaration",
			main.includes("struct _getPersonaReturn {"),
			true,
		),
		expectEqual(
			"collision: the generated alias gets a numeric suffix",
			main.includes("struct _getPersonaReturn1 {"),
			true,
		),
		expectEqual(
			"collision: no unprefixed alias is generated",
			main.includes("Object<getPersonaReturn>"),
			false,
		),
	];
};

const checkIncrementalRebuild = async (projectDirectory) => {
	removeBuildDirectory(projectDirectory);
	writeEntry(projectDirectory, BASE_ASYNC_SOURCE);
	const firstError = await runBuild(projectDirectory);
	const secondError = await runBuild(projectDirectory);
	return [
		expectEqual("clean build succeeds", firstError, null),
		expectEqual("rebuild over the previous output succeeds", secondError, null),
	];
};

const intermediateDirectory = (projectDirectory) => {
	return join(
		projectDirectory,
		BUILD_DIRECTORY_NAME,
		PROJECT_NAME,
		"intermediate",
	);
};

const readIntermediateSource = (projectDirectory, fileName) => {
	const path = join(intermediateDirectory(projectDirectory), fileName);
	return existsSync(path) ? readFileSync(path, UTF8) : "";
};

const describeDiagnostics = (diagnostics) => {
	return diagnostics
		.map((diagnostic) => {
			const line = diagnostic.location?.start?.line ?? "?";
			return `${diagnostic.code}@${line}`;
		})
		.join(", ");
};

// Re-checks the written intermediate exactly like `checkIntermediate` does:
// `isEntry: false` for both files, the project libraries plus the async module
// they import, and the real platform types. This is the same pipeline the
// editor uses once the generated files are classified as generated output.
const collectIntermediateDiagnostics = async (projectDirectory) => {
	const platform = await loadProjectEngine(projectDirectory);
	const wordSize = platform?.specs?.wordSize ?? 16;
	const platformTypes = resolvePlatformTypes(platform);
	const projectLibraries = loadProjectLibraries(projectDirectory);
	const mainPath = join(
		intermediateDirectory(projectDirectory),
		ENTRY_FILE_NAME,
	);
	const asyncPath = join(
		intermediateDirectory(projectDirectory),
		shared.ASYNC_INTERMEDIATE_FILE_NAME,
	);
	const mainLibraries = mergeModuleLibraries(
		projectLibraries,
		loadLocalModules(mainPath).entryLibraries,
	);
	const diagnosticsOf = (path, libraries) => {
		if (!existsSync(path)) {
			return [];
		}
		const source = readFileSync(path, UTF8);
		const { ast } = parse(tokenize(source).tokens);
		const { errors } = check(ast, {
			...libraries,
			isLibrary: false,
			isEntry: false,
			source,
			wordSize,
			platformTypes,
		});
		return errors;
	};
	return {
		main: diagnosticsOf(mainPath, mainLibraries),
		async: diagnosticsOf(asyncPath, projectLibraries),
		lspIsEntry: isEntryDocument(dirname(mainPath), mainPath),
	};
};

const checkIntermediateIsDiagnosticFree = async (projectDirectory, label) => {
	const result = await collectIntermediateDiagnostics(projectDirectory);
	return [
		expectEqual(
			`${label}: intermediate main has no diagnostics (${describeDiagnostics(result.main)})`,
			result.main.length,
			0,
		),
		expectEqual(
			`${label}: intermediate async module has no diagnostics (${describeDiagnostics(result.async)})`,
			result.async.length,
			0,
		),
		expectEqual(
			`${label}: the editor does not treat the generated intermediate as an entry`,
			result.lspIsEntry,
			false,
		),
	];
};

const checkInlinedSleepOutput = (projectDirectory) => {
	const main = readIntermediateSource(projectDirectory, ENTRY_FILE_NAME);
	const asyncModule = readIntermediateSource(
		projectDirectory,
		shared.ASYNC_INTERMEDIATE_FILE_NAME,
	);
	return [
		expectEqual(
			"inlined await sleep: no orphan _sleepAsyncAdd wrapper is emitted",
			asyncModule.includes("_sleepAsyncAdd"),
			false,
		),
		expectEqual(
			"inlined await sleep: the event-loop handler is still emitted",
			asyncModule.includes("_sleepAsyncHandler"),
			true,
		),
		expectEqual(
			"inlined await sleep: no stale enum member is left behind",
			main.includes("childSleepMilliseconds"),
			true,
		),
	];
};

const checkRealAwaitKeepsWrapper = (projectDirectory) => {
	const main = readIntermediateSource(projectDirectory, ENTRY_FILE_NAME);
	return [
		expectEqual(
			"real await: the add wrapper is still generated",
			main.includes("const _getPersonaAsyncAdd"),
			true,
		),
		expectEqual(
			"real await: the child task is created through the add wrapper",
			main.includes("_getPersonaAsyncAdd(true)"),
			true,
		),
	];
};

// The wrapper dead-code filter only prunes generated `_<name>AsyncAdd` helpers
// that no lowered call site references. A real (non-generated) unused function
// must still produce the warning.
const checkUnusedUserFunctionStillReported = () => {
	const source = [
		"const unusedHelper = () => {}",
		"const main = () => {}",
		"main()",
	].join("\n");
	const { ast } = parse(tokenize(source).tokens);
	const { errors } = check(ast, {
		isLibrary: false,
		isEntry: true,
		source,
		wordSize: 16,
	});
	const reported = errors.some((error) => {
		return (
			error.code === "error.unusedFunction" &&
			error.params?.name === "unusedHelper"
		);
	});
	return expectEqual(
		"unusedFunction still warns about a real unused user function",
		reported,
		true,
	);
};

export const runAsyncIntermediateChecks = async () => {
	const temporaryDirectory = mkdtempSync(
		join(tmpdir(), ASYNC_INTERMEDIATE_TEMP_DIRECTORY_PREFIX),
	);
	const projectDirectory = join(temporaryDirectory, PROJECT_NAME);

	try {
		writeProjectConfiguration(projectDirectory, [
			ASYNC_LIBRARY_PACKAGE,
			TIME_LIBRARY_PACKAGE,
		]);
		installSleepCoreLibraries(projectDirectory);
		const libraries = loadProjectLibraries(projectDirectory);
		const results = [
			...checkIntermediateKeepsShapeAsSingleField(),
			checkNestedShapeIntermediate(),
			checkNominalShapeIntermediate(),
			...checkAsyncObjectReturnIntermediate(),
			checkAsyncNominalReturnIntermediate(),
			checkAsyncScalarReturnIntermediate(),
			...checkMixedReturnAliasIntermediate(),
			...checkSleepIntermediate(libraries),
			...checkWrapperSleepIntermediate(libraries),
		];
		results.push(
			...(await checkBuildCase(
				projectDirectory,
				"an unused inferred-shape local",
				BASE_ASYNC_SOURCE,
				PERSONA_SHAPE_TYPE,
				{ beforeTask: ["_getPersonaReturn"] },
			)),
		);
		results.push(
			...(await checkBuildCase(
				projectDirectory,
				"an inferred-shape local read after await",
				USED_PERSONA_SOURCE,
				PERSONA_SHAPE_TYPE,
				{ beforeTask: ["_getPersonaReturn"] },
			)),
		);
		results.push(
			...(await checkBuildCase(
				projectDirectory,
				"a nested inferred shape",
				NESTED_SHAPE_SOURCE,
				NESTED_SHAPE_TYPE,
				{
					beforeTask: ["_getPersonaReturn"],
					nestedDependencies: ["_getPersonaReturn"],
				},
			)),
		);
		results.push(
			...(await checkBuildCase(
				projectDirectory,
				"a nominal annotated type",
				NOMINAL_SOURCE,
				"Persona",
				{ beforeTask: ["Persona"] },
			)),
		);
		results.push(
			...(await checkBuildCase(
				projectDirectory,
				"a template interpolation over the shape",
				INTERPOLATION_REGRESSION_SOURCE,
				PERSONA_SHAPE_TYPE,
				{ beforeTask: ["_getPersonaReturn"] },
			)),
		);
		results.push(
			...(await checkBuildCase(
				projectDirectory,
				"an array of shapes in a named type",
				ARRAY_SHAPE_SOURCE,
				"Personas",
				{
					beforeTask: ["Personas"],
					nestedDependencies: ["Personas"],
					typeInfos: ["Personas"],
				},
				"personas",
			)),
		);
		results.push(
			...(await checkAsyncReturnBuildCase(
				projectDirectory,
				"an async helper returning an inferred object",
				ASYNC_OBJECT_RETURN_SOURCE,
				"_GetPersonaAsyncTask",
				"value",
				"_getPersonaReturn",
				"childGetPersona",
			)),
		);
		results.push(
			...(await checkAsyncReturnBuildCase(
				projectDirectory,
				"an async helper returning a nominal object",
				ASYNC_NOMINAL_RETURN_SOURCE,
				"_GetPersonaAsyncTask",
				"value",
				"Persona",
				"childGetPersona",
			)),
		);
		results.push(
			...(await checkAsyncScalarReturnBuildCase(
				projectDirectory,
				"an async helper returning a scalar",
				ASYNC_SCALAR_RETURN_SOURCE,
				"childReadCount",
			)),
		);
		results.push(
			...(await checkAsyncScalarReturnBuildCase(
				projectDirectory,
				"a bare await without capturing the value",
				ASYNC_BARE_AWAIT_SOURCE,
				"childReadCount",
			)),
		);
		results.push(...(await checkAsyncChainedAwaitBuildCase(projectDirectory)));
		results.push(...(await checkMixedReturnBuildCase(projectDirectory)));
		results.push(
			...(await checkAsyncReturnAliasCollisionBuildCase(projectDirectory)),
		);
		results.push(
			...(await checkSyncReturnCollisionBuildCase(projectDirectory)),
		);
		results.push(...(await checkSyncReturnNamesBuildCase(projectDirectory)));
		results.push(
			...(await checkSyncReturnPrefixCollisionBuildCase(projectDirectory)),
		);
		results.push(
			...(await checkSyncReturnShapeVariantsBuildCase(projectDirectory)),
		);
		results.push(
			...(await checkSleepBuildCase(
				projectDirectory,
				"an inferred-shape local with awaited sleep",
				SLEEP_SOURCE,
				{ beforeTask: ["_getPersonaReturn"] },
			)),
		);
		results.push(
			...(await checkSleepBuildCase(
				projectDirectory,
				"an inferred-shape local read after awaited sleep",
				SLEEP_USED_PERSONA_SOURCE,
				{ beforeTask: ["_getPersonaReturn"] },
			)),
		);
		results.push(
			...(await checkZeroDurationInlineTimerBuildCase(
				projectDirectory,
				"zero-duration awaited sleeps",
				ZERO_DURATION_SLEEP_SOURCE,
			)),
		);
		results.push(
			...(await checkUserSleepNotInlinedBuildCase(
				projectDirectory,
				"a user-defined async sleep",
				USER_SLEEP_SOURCE,
			)),
		);
		results.push(
			...(await checkInlinedWrapperBuildCase(
				projectDirectory,
				"a forwarding millisecond wrapper",
				WRAPPER_SLEEP_SOURCE,
				{
					intermediateIncludes: [
						"task.childSleepMilliseconds = 50",
						"task.childSleepStart = getMillis()",
					],
				},
			)),
		);
		results.push(
			...(await checkInlinedWrapperBuildCase(
				projectDirectory,
				"a forwarding wrapper in an unread declaration",
				WRAPPER_SLEEP_EXPRESSION_SOURCE,
				{
					absentFields: ["t"],
					intermediateIncludes: ["task.childSleepMilliseconds = 50"],
				},
			)),
		);
		results.push(
			...(await checkInlinedWrapperBuildCase(
				projectDirectory,
				"a forwarding microsecond wrapper",
				WRAPPER_SLEEP_MICROS_SOURCE,
				{
					timerFields: [
						SLEEP_MICROS_MILLISECONDS_FIELD,
						SLEEP_MICROS_START_FIELD,
					],
					intermediateIncludes: [
						"task.childSleepMicrosMilliseconds = 500",
						"task.childSleepMicrosStart = getMicros()",
						"hasElapsedMicros(",
					],
				},
			)),
		);
		results.push(
			...(await checkWrapperChildTaskBuildCase(
				projectDirectory,
				"a wrapper with two statements",
				WRAPPER_TWO_STATEMENTS_SOURCE,
			)),
		);
		results.push(
			...(await checkWrapperChildTaskBuildCase(
				projectDirectory,
				"a wrapper transforming its parameter",
				WRAPPER_TRANSFORMED_PARAMETER_SOURCE,
			)),
		);
		results.push(
			...(await checkWrapperChildTaskBuildCase(
				projectDirectory,
				"a wrapper with a defaulted parameter",
				WRAPPER_DEFAULT_PARAMETER_SOURCE,
			)),
		);
		results.push(
			...(await checkWrapperChildTaskBuildCase(
				projectDirectory,
				"a wrapper forwarding a user sleep",
				WRAPPER_USER_SLEEP_SOURCE,
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an aliased core sleep",
				ALIASED_SLEEP_SOURCE,
				{
					intermediateIncludes: ["task.childSleepMilliseconds = 100"],
					intermediateExcludes: ["_EsperaAsyncAdd"],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an awaited sleep in an unread declaration",
				INLINE_EXPRESSION_DECLARATION_SOURCE,
				{
					absentFields: ["t"],
					intermediateIncludes: ["task.childSleepMilliseconds = 100"],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an awaited sleep as a call argument",
				INLINE_EXPRESSION_ARGUMENT_SOURCE,
				{
					intermediateIncludes: ["probe(null)"],
					intermediateExcludes: ["as AsyncTask"],
					mainIncludes: ["probe(nullable<u8>{ true, 0 })"],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an awaited sleep in an if condition",
				INLINE_EXPRESSION_CONDITION_SOURCE,
				{
					intermediateIncludes: ["if (null)", "probe(true)", "probe(false)"],
					intermediateExcludes: ["as AsyncTask"],
					mainExcludes: ["if (true)"],
					mainIncludes: ["nullable<u8>{ true, 0 }.isNull"],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an awaited sleep in a return",
				INLINE_EXPRESSION_RETURN_SOURCE,
				{
					intermediateExcludes: ["as AsyncTask", "task.value ="],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an awaited sleep inside a returned call",
				RETURN_WITH_INLINE_AWAIT_CALL_SOURCE,
				{
					intermediateIncludes: ["task.value = consume(null)"],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an awaited sleep inside a returned comparison",
				RETURN_WITH_INLINE_AWAIT_COMPARISON_SOURCE,
				{
					intermediateIncludes: ["(null) == null", "task.value ="],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"an awaited sleep inside an unread call initializer",
				UNUSED_LOCAL_WITH_INLINE_AWAIT_CALL_SOURCE,
				{
					intermediateIncludes: ["task.t = consume(null)"],
				},
			)),
		);
		results.push(
			...(await checkInlinedAwaitExpressionBuildCase(
				projectDirectory,
				"a dropped local colliding with the return payload",
				RETURN_VALUE_LOCAL_COLLIDES_WITH_PAYLOAD_SOURCE,
				{
					intermediateIncludes: ["value: i32", "task.value = 42"],
				},
			)),
		);
		results.push(
			...(await checkSingleInlineTimerPairBuildCase(
				projectDirectory,
				"several awaited sleeps in one task",
				MULTI_SLEEP_SOURCE,
			)),
		);
		results.push(
			...(await checkSingleInlineTimerPairBuildCase(
				projectDirectory,
				"two awaited sleeps in one expression",
				SAME_EXPRESSION_SLEEP_SOURCE,
			)),
		);
		results.push(
			...checkSameExpressionTimerSequence(
				projectDirectory,
				"two awaited sleeps in one expression",
			),
		);
		results.push(
			...(await checkIntermediateIsDiagnosticFree(
				projectDirectory,
				"an inferred-shape local read after awaited sleep",
			)),
		);
		results.push(...checkInlinedSleepOutput(projectDirectory));
		results.push(
			...(await checkNullOnlyFieldBuildCase(
				projectDirectory,
				"the blink read declaration and falsy condition",
				FADE_REPRODUCER_SOURCE,
			)),
		);
		results.push(
			...(await checkNullableStateFieldBuildCase(
				projectDirectory,
				"a nullable local crossing an await",
				NULLABLE_STATE_SOURCE,
			)),
		);
		results.push(
			...(await checkNullableStateFieldBuildCase(
				projectDirectory,
				"a nullable local narrowed with == null across an await",
				NARROWED_NULLABLE_STATE_SOURCE,
				{
					includes: [
						"if (task->celsius.isNull) {",
						"formatReading(task->celsius.value);",
						"task->celsius = readTemperature();",
					],
				},
			)),
		);
		results.push(
			...(await checkNullableTaskFieldBuildCase(
				projectDirectory,
				"nullable array locals crossing an await",
				NULLABLE_ARRAY_STATE_SOURCE,
				{
					fields: {
						bytes: "u8[] | null",
						words: "i16[] | null",
					},
					includes: [
						"nullable<core_array::Array<u8>>{ true, core_array::Array<u8>::null() }",
						"nullable<core_array::Array<i16>>{ true, core_array::Array<i16>::null() }",
						"probeBytes(task->bytes);",
						"probeWords(task->words);",
					],
				},
			)),
		);
		results.push(
			...(await checkNullableTaskFieldBuildCase(
				projectDirectory,
				"nullable array locals initialized with array literals",
				NULLABLE_ARRAY_STATE_VALUE_SOURCE,
				{
					fields: {
						bytes: "u8[] | null",
						words: "i16[] | null",
						texts: "string[] | null",
						points: "Point[] | null",
						empty: "u8[] | null",
					},
					includes: [
						"task->bytes = nullable<core_array::Array<u8>>{ false, core_array::Array<u8>(1, 2, 3) };",
						"task->words = nullable<core_array::Array<i16>>{ false, core_array::Array<i16>(4, 5) };",
						'task->texts = nullable<core_array::Array<core_string::String>>{ false, core_array::Array<core_string::String>(F("a"), F("b")) };',
						"task->points = nullable<core_array::Array<core_object::Object<Point>>>{ false, core_array::Array<core_object::Object<Point>>(core_object::Object<Point>(Point{ 1, 2 })) };",
						"task->empty = nullable<core_array::Array<u8>>{ false, core_array::Array<u8>() };",
						"probeBytes(task->bytes);",
						"probeWords(task->words);",
						"probeTexts(task->texts);",
						"probePoints(task->points);",
						"probeBytes(task->empty);",
						"const nullable<core_array::Array<u8>> syncBytes = nullable<core_array::Array<u8>>{ false, core_array::Array<u8>(6, 7) };",
					],
				},
			)),
		);
		results.push(...(await checkNullableForInitAvrCompile()));
		results.push(
			...(await checkNullableTaskFieldBuildCase(
				projectDirectory,
				"nullable task fields of every payload family",
				NULLABLE_STATE_TYPES_SOURCE,
				{
					// The enum only appears in type annotations (the C++ field is
					// `i16`), so the intermediate reports it as unused; that warning
					// is expected here and not part of the field-rendering contract.
					checkDiagnostics: false,
					fields: {
						flag: "boolean | null",
						color: "Color | null",
						precise: "f64 | null",
						text: "string | null",
						point: "Point | null",
					},
					includes: [
						"nullable<boolean>{ true, false }",
						"nullable<i16>{ true, static_cast<i16>(0) }",
						"nullable<f64>{ true, f64::fromBits(0x00000000u, 0x00000000u) }",
						"nullable<core_string::String>{ true, core_string::String::null() }",
						"nullable<core_object::Object<Point>>{ true, core_object::Object<Point>::null() }",
						"probePoint(task->point);",
					],
				},
			)),
		);
		results.push(
			...(await checkNullableTaskFieldBuildCase(
				projectDirectory,
				"a nullable local initialized with a real value",
				NULLABLE_STATE_VALUE_SOURCE,
				{
					fields: {
						direct: "f32 | null",
						assigned: "f32 | null",
					},
					includes: [
						"nullable<f32>{ true, 0.0f }",
						"task->direct = nullable<f32>{ false, 21.5f };",
						"task->assigned = nullable<f32>{ false, 42.5f };",
						"probe(task->direct);",
						"probe(task->assigned);",
					],
				},
			)),
		);
		removeBuildDirectory(projectDirectory);
		writeEntry(projectDirectory, ASYNC_OBJECT_RETURN_SOURCE);
		const realAwaitBuildError = await runBuild(projectDirectory);
		results.push(
			expectEqual(
				"build compiles for a real awaited async helper",
				realAwaitBuildError,
				null,
			),
		);
		results.push(...checkRealAwaitKeepsWrapper(projectDirectory));
		results.push(
			...(await checkIntermediateIsDiagnosticFree(
				projectDirectory,
				"an async helper returning an inferred object",
			)),
		);
		results.push(checkUnusedUserFunctionStillReported());
		results.push(...(await checkIncrementalRebuild(projectDirectory)));
		return results;
	} finally {
		rmSync(temporaryDirectory, { recursive: true, force: true });
	}
};
