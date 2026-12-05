# Async and await

An `async` arrow returns a task, and `await` suspends it until the awaited task
completes:

```e95
const blink = async () => {
    while (true) {
        setDigital(LED_BUILTIN, HIGH)
        await sleep(500)
        setDigital(LED_BUILTIN, LOW)
        await sleep(500)
    }
}
```

- Tasks are protothreads scheduled by the event loop; they are not threads.
- `await sleep(ms)` yields the CPU for that time and `await sleep()` yields one
  event-loop pass.
- `delay(ms)` blocks and does not yield; inside tasks, use `await sleep(ms)`.
- Several async tasks started from `main` run cooperatively.
- On the `macos-arm64` host, the event loop returns when no task remains, so the
  program exits instead of looping forever.

## Wrappers around sleep

A wrapper whose whole body is a single `await sleep(parameter)` or
`await sleepMicros(parameter)` that forwards its only parameter is inlined at
the call site, so the caller waits inside its own task and no child task is
created for the wrapper:

```e95
const wait = async (milliseconds: u32) => {
    await sleep(milliseconds)
}

const blink = async () => {
    await wait(500) // waits in the blink task, no child task for wait
}
```

The call site's argument becomes the duration. Any other wrapper keeps the
regular behaviour of awaiting a child task: two or more statements in the body,
a transformed argument (`await sleep(milliseconds * 2)`), or a parameter with a
default value. A local `sleep` that is not the core timer is never treated as
one.

See [Engine](../engine.md) for scheduling and task storage.

## Task state

A local that is read after an `await` is moved into the task's state struct.
The task is stored behind a shared `Object<T>` handle, so a field is kept in
place and the handler mutates it through its pointer.

The state may hold any value the runtime can own inside that handle:

- scalars (`u8`, `i16`, `f32`, `f64`, `char`, `boolean`), `string` and enums;
- named object handles;
- arrays whose element is a scalar, `string` or a named object handle;
- nullable versions of any of the above (`f32 | null`, `string | null`,
  `Point | null`, `u8[] | null`, …). A nullable field is stored as
  `nullable<T>` and stays disengaged (`null`) until the first step assigns a
  value, so its C++ default is `nullable<T>{ true, <zero> }`. For a nullable
  array the null payload is `Array<E>::null()`: it creates no `Storage` box and
  reserves no heap. That is distinct from the empty array `[]`, which does
  construct `Array<E>()` (and therefore allocates its shared `Storage`).

Arrays only have non-nullable elements: the syntax does not express
`(T | null)[]`, so an array of nullable elements cannot appear in task state.
