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

A nullable local that crosses an `await` is rewritten to `task.<name>`. Null
checks keep narrowing the member path: the non-null branch reads
`task.<name>.value` directly, so no `as T` cast is needed. The narrowing is
dropped if the field is reassigned inside the branch, if the receiver is copied
into an alias (including a module-level alias or one created by a call),
passed to a call that may store or mutate it (`identity(task.<name>)`), or if a
closure that captures the receiver and writes it runs inside the branch. A
writer reaches the branch directly, through an alias, through a function-typed
parameter/local/field, as a callback argument, or through a named wrapper that
calls it (transitively across wrapper chains, including a wrapper that invokes
an inline writer field). A function-typed field is resolved
to the value stored in its literal; a field mutated anywhere in the module
(`holder.run = clear`, conservatively even inside a function that never runs) or
a container reassigned (`holder = { run: clear }`) is treated as an unknown
escape; the resolution also follows container aliases and nested literals. A writer that mutates the receiver through an internal alias is
still a writer of the captured path, and a shadowing local in another function
does not hide a module-level writer. Storing the receiver into an indexed target
(`bag[0] = reading`) aliases the receiver through the array root, so a later
write through the element invalidates. A helper that returns the receiver and is
written through the returned alias also drops the narrowing; one that returns an
unrelated value does not, and a helper that returns its own parameter forwards
the alias of its argument (`identity(getReader())` hands out the receiver).
Passing an object that carries a writer (`invoke(holder)` where `holder.run` is
`clear`) drops the narrowing too, because the callee may call that field. A
capturing closure that is never called, and calls that neither receive the
receiver nor run such a closure, leave the narrowing intact. A call through a
function-typed field of a callee's parameter (`invoke(target)` where `invoke`
runs `target.run()`) cannot be resolved to a concrete function, so it is a
fail-closed escape: the narrowing is dropped and a container handed through
`?:`/`??` is collected on both sides. A method call on a receiver selected by
`?:`/`??` is a fail-closed escape when a branch or its declared type has a
function member, even if another branch is a pure literal or a typed call
(`(flag ? holderA : holderB).run()`). An `as` cast is transparent, so
`(holderA as Holder).run()` and `((holderA as Holder) ?? (holderB as Holder)).run()`
resolve like the uncast operands, and a receiver whose declared type reaches the
member through a nested field (`transport.holder.run()`) is also a fail-closed
escape. An alias that is reassigned
(`let alias = fallback; alias = reading; alias.value = null`) still reaches the
receiver; a chain that cannot be resolved (a cycle, more than 16 hops, or a call
value) widens to a wildcard and drops the narrowing, even when an earlier
assignment already provided a candidate path (`let alias = fallback; alias =
getReader()`). A member narrowing
from outside a callback does not leak into it; the narrowed non-null branch
resumes after the callback returns. Reading a narrowed member into a copy
(`const value = task.<name>`) infers the non-null type and emits the unwrapped
value.

Arrays only have non-nullable elements: the syntax does not express
`(T | null)[]`, so an array of nullable elements cannot appear in task state.
