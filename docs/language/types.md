# Types

| Type | Storage | Notes |
| --- | --- | --- |
| `i8`–`i128`, `u8`–`u128` | value | fixed-width signed/unsigned; 128-bit is software |
| `f32` | value | single precision |
| `f64` | value | double precision; native on STM32, portable software on AVR |
| `boolean` | value | `true` or `false` |
| `char` | value | one byte, single quotes (`'a'`) |
| `string` | heap handle | dynamic text, double quotes (`"hi"`), copy-on-write |
| `T[]` | heap handle | dynamic array; `[1, 2, 3]` is an array literal |
| `T[N]` | heap handle | capacity annotation; `N` is not reserved yet |
| object (`type`) | heap handle | fields stored inline in one block |
| `AsyncTask<T>` | heap handle | the only parameterized type; `await` yields `T` and `value` holds `T` |
| `T \| null` | same as `T` | the only union |
| `void` | — | no return value |

- `f64` is native on 32-bit targets such as the STM32 Blue Pill. On AVR it uses
  a portable IEEE-754 software implementation: same operations and precision,
  more flash usage and slower math. `f32` remains the recommended default there.
- `i128` and `u128` use a portable software implementation, since the MCUs do
  not have native 128-bit registers.
- `T[]` grows dynamically. `T[N]` parses, but `N` does not reserve storage yet;
  see [Engine](../engine.md#2-heap-fragmentation).
- `enum` values are integer-backed.
- `AsyncTask<T>` is the only parameterized type the language understands, and it
  is not a user-defined generic: an `async` function produces it, `await` yields
  its `T` payload, and the `value` field is typed `T`. A task without a payload
  is written as plain `AsyncTask`.
- Template literals with interpolation are also supported: `` `value: ${x}` ``.

## Function types

A function type declares the parameters and return type of a value:

```e95
const run = (callback: () => void) => {
    callback()
}

const each = (callback: (value: i16) => void) => {
    callback(1)
}

const compute = (getValue: () => i16): i16 => {
    return getValue()
}
```

Function types lower to C function pointers, so assignability is **exact**:
parameter count, parameter types and return type must match. In particular,
`() => i16` is not assignable to `() => void`, even though the result would be
discarded; the emitted C would not compile. There are no implicit conversions
between function types.

## Null and nullable

`null` is the absent value. The only union the language supports is `T | null`:

```e95
let reading: f32 | null = null
const name: string | null = null
```

- `null` has no type of its own, so a declaration initialized with a bare
  `null` needs an explicit annotation: `let x = null` reports
  `nullInitializerTypeAnnotation` (there is no `T` to infer or widen from).
  Write `let x: T | null = null`; the annotated form keeps working for scalars,
  arrays and handles (`let bytes: u8[] | null = null`).
- A union never combines different value types: `u8 | string` is invalid.
  `T | null` only adds the possibility of `null` to one type.
- A nullable value must be checked before arithmetic or member access. Using it
  directly reports `nullableOperation`.
- `!= null` and `== null` narrow the type inside `&&` and `||`, and
  `if (value)` treats `null` as false. The same narrowing applies to member
  paths: `if (obj.field != null)` makes `obj.field` non-null in the `then`
  branch (and `else` for `== null`), including when the path was rewritten by
  the async lowering (`task.field`).
- A narrowing ends as soon as its location can be written again. Assigning the
  path or any of its prefixes invalidates it: `reading = other` invalidates
  `reading.value`, and `a.b = other` invalidates `a.b.c`. Copying the receiver
  or an ancestor path into an alias also ends it, because `Object<T>` is a
  shared handle and writes through the alias mutate the same storage:
  `const alias = reading` invalidates `reading.value` (copying the narrowed leaf
  itself, `const value = reading.value`, is a value copy and does not). Storing
  the receiver into any target creates such an alias: `alias = reading`,
  `obj.field = reading` and `arr[i] = reading` all invalidate the receiver's
  paths. An alias binding is tracked per name across all of its assignments:
  `let alias = fallback; alias = reading; alias.value = null` writes the receiver
  because the binding holds it at the write. If the alias chain cannot be
  resolved with certainty (a cycle, more than 16 hops, or an assignment whose
  value cannot be traced, such as a call), the write widens to a wildcard that
  invalidates every narrowed path instead of being discarded as a local
  (fail-closed). This holds even when an earlier assignment already gave the
  binding a candidate path: `let alias = fallback; alias = getReader();
  alias.value = null` still widens, because the call may return the receiver.
  If an alias of the receiver is already in scope when the region
  starts,
  the path is not narrowed at all: `const alias = reading` before the `if`
  prevents narrowing it. This holds for module scope too: a copy made at the top
  level (`const globalAlias = reading`) is alive for every later region, so it
  blocks the narrowing in the functions that follow. An array or object literal
  that embeds the receiver (including nested literals) is such a copy:
  `const readers = [reading]`, `holder = { reader: reading }` and
  `consume([reading])` all keep the receiver's paths unnarrowed. Storing the
  receiver into a container element is the same alias through its root: after
  `bag[0] = reading` a later `bag[0].value = null` invalidates, and a writer
  that does this internally (`items[0] = reading; items[0].value = null`) is a
  writer of the captured path. An alias
  created by an assignment stays alive until the enclosing function body closes,
  not just until the assignment's block: `if (…) { alias = reading }` in a
  nested block still blocks a later `if (reading.value != null)` in the same
  function (same for `while`). A call also ends it when the object that owns the
  path is passed to the call or used as the receiver of a method call, because
  the callee may store or mutate it: `clear(reading)` and `reading.clear()`
  invalidate `reading.value` from the end of the call. The same applies when the
  receiver is the direct argument of a call that returns it:
  `identity(reading)` hands the handle to the callee, so the narrowing ends at
  that call, and `const copy = identity(reading)` creates a live alias. A
  receiver selected by a conditional, logical or nullish-coalescing expression
  is still handed to the call, so `kill(flag ? reading : other)` (and
  `kill(flag ? getReader() : other)`, or `kill(reading ?? other)`) invalidates
  like a direct argument. A method call whose receiver is itself selected
  (`(flag ? holderA : holderB).run()`, `(holderA ?? holderB).run()`) is a
  fail-closed escape when any branch or its declared type has a function member:
  the concrete branch cannot be proven safe even if the other branch is a pure
  literal or the branch is a call to a typed helper. An `as` cast is
  transparent: `(holderA as Holder).run()`, `(getHolder() as Holder).run()`,
  `(flag ? (holderA as Holder) : (holderB as Holder)).run()` and
  `((holderA as Holder) ?? (holderB as Holder)).run()` resolve like the uncast
  operands, and a cast branch still contributes its asserted type to the
  fail-closed guard. Passing
  the narrowed value itself (`take(reading.value)`, `formatReading(reading.value,
  …)`) is a copy and does not; arguments evaluated before the call keep their
  narrowing. A call that may mutate after the null check but still inside the
  same test (`a.x != null && reset(a)`) also ends it, so the branch is not
  narrowed. A nested binding that shadows the root name (`const reading = …`)
  hides the receiver only inside its own block: uses in that block are not
  narrowed and the outer narrowing resumes once the block closes; a nested
  function's own parameters and locals are a separate scope and do not affect
  it. A compound assignment to the narrowed path (`reading.value += 1`) reads
  the unwrapped value but is treated as a write, so the narrowing ends after it;
  a later use needs a fresh `!= null` check.
- A closure that captures the receiver and writes it is an escape when it runs.
  If a closure defined before the region (`const clear = () => { reading.value =
  null }`) is called inside the region, the receiver's paths are invalidated
  from that call on. The same happens when the writer is invoked indirectly:
  through an alias (`const reset = clear`), through a function-typed parameter,
  local or field (the concrete function cannot be proven safe), or when it is
  handed to a callback runner as an argument. The check is fail-closed: a
  function that calls a function-typed field of its own parameter
  (`const invoke = (target: Holder): void => { target.run() }`) cannot be proven
  to run a writer, so calling it inside the region invalidates the narrowing of
  any receiver, and a container handed to it through `flag ? holderA : holderB`
  or `holderA ?? holderB` is collected on both sides like a direct argument. A
  function-typed field is resolved
  to the value stored in the object literal, so a field holding a pure inline
  closure (`{ run: (value) => value }`) does not invalidate. That resolution
  follows the live value: once the literal is mutated (`holder.run = clear`) or
  the whole binding is reassigned (`holder = { run: clear }`), the initial value
  is stale and the call is treated as an unknown escape. It also follows aliases
  of the container and nested literals, so `const h2 = holder; h2.run()` and
  `holder.nested.run()` resolve to the stored writer instead of missing the
  escape. A binding that aliases a nested container (`const inner =
  holder.nested`) shares that storage too, so `inner.run = clear` makes the
  later `holder.nested.run()` run the writer. The alias relation is transitive:
  `const a = holder.nested; const b = a` and `const a = holder; const b =
  a.nested` both still share `holder.nested`, so a writer stored through `b`
  reaches `holder.nested.run()` at any hop count. A receiver whose declared type
  reaches the function member through a nested field (`transport: Transport`
  with `holder: Holder`) is also a fail-closed escape: `transport.holder.run()`
  invalidates even when the concrete value is an opaque parameter. A named
  function that calls a
  capturing writer is itself a writer: the
  writes propagate through wrapper chains (`step2` calling `step1` calling
  `clear`, including nested helpers) by transitive closure, and a wrapper that
  invokes an inline writer field (`const step = () => { holder.run() }` with
  `{ run: () => { reading.value = null } }`) inherits that closure's writes. A
  writer that
  mutates the receiver through an internal alias
  (`const clear = () => { const alias = reading; alias.value = null }`) is a
  writer of the captured path, whether it is called directly or handed as a
  callback. Binding resolution is per declaration, not per bare name: a local
  binding that shadows a module name in another function cannot hide the
  module-level writer, and an ambiguous name falls back to an escape. A helper
  that returns the receiver hands out an alias, so writing through the returned
  value (`const alias = getReader()`) invalidates too; a helper that returns an
  unrelated value does not. An inline closure stored in an object field or
  passed inline (`{ read: () => reading }`, or a local closure) is analyzed the
  same way, so `killer(holder.read())` and `const alias = holder.read()` still
  hand out the receiver. A helper that returns its own parameter forwards the
  alias of its argument, so `identity(getReader())` still hands out the receiver
  and writing through the result invalidates. Passing an object that carries a
  writer is an escape even when the object itself is not a function:
  `invoke(holder)` where `holder.run` resolves to `clear` invalidates, because
  the callee may call that field. A capturing closure that is never called does
  not invalidate anything, and a closure that only reads the captured receiver
  is not a write. Likewise, a call that neither receives the receiver nor runs a
  capturing closure (`log("ok")`) leaves the narrowing intact.
- A member narrowing never leaks into a nested function or callback: the closure
  can run later and receive a shadowing parameter, so its body stays unnarrowed
  and the outer narrowing resumes after the callback. Nested member paths
  (`a.b.c`) narrow and invalidate by whole path or prefix. A stateful closure's
  captured handle narrows by its declared name inside the closure
  (`reading.value`), even though the lowering emits it as `self->reading->value`;
  `this` is not part of the language, so `this.field` is never written by user
  code.
- A declaration that copies a member (`const copy = obj.field`, or an annotated
  `const copy: f32 = obj.field`) infers the field type; inside a narrowed region
  the copy takes the non-null type and is emitted unwrapped.
- `??` supplies a default, and `as T` asserts a non-null value. An `as` cast is
  the same handle as its operand, so `kill(reading as Reading)` and
  `const alias = reading as Reading; alias.value = null` invalidate exactly like
  the uncast receiver. The operand selected by `??` escapes the same way: passing
  or storing `reading ?? other` aliases whichever branch runs.
- Assigning a nullable value to a non-nullable target is an error; assigning a
  plain `T` or `null` to `T | null` is allowed.

## Floating point

- A float is used as the result only when it is requested: with a float literal
  (`1.5`), a float operand or an explicit `f32`/`f64` target.
- Number literals accept an exponent: `1e3`, `2E6`, `1.5e-3` and `-4e2` are
  valid. The sign belongs to the exponent, and an exponent without digits is a
  syntax error.
- Pure integer arithmetic stays integer, including division: `5 / 2` is `2`.
- Storing an integer result in a float variable converts it with an automatic
  cast, not an error. The editor does not underline it; only the symbol hover
  notes the possible precision loss.
- `%` is only defined for integers.
- A member read keeps its declared float width: a nullable `f32` member
  narrowed by a null check is returned as `f32`, and a `f64` member as `f64`.
  Return-type inference never widens a `f32` result to `f64` on its own; only an
  explicit cast, a float operand already of that width or a declared `f64`
  destination produces `f64`.

## Value behavior

| Type | `a = b` | `func(a)` | Caller sees writes via parameter? | `return a` | TS-like |
| --- | --- | --- | --- | --- | --- |
| `i8`–`i128`, `u8`–`u128` | independent copy | independent copy | no, the parameter is a copy | independent copy | yes |
| `f32`, `f64` | independent copy | independent copy | no, the parameter is a copy | independent copy | yes |
| `string` | shares text (CoW) | shares text (CoW) | no, the first write detaches | shares text (CoW) | yes |
| `T[]` | shares storage | shares storage | **yes, same storage** | shares storage | yes |

- **Copy:** independent values; changing one never changes the other.
- **Shares text (CoW):** same block until the first write. That write detaches a
  private block, so the other handle keeps the old text.
- **Shares storage:** same array storage. `push`, `pop` and element writes are
  visible through every handle.

Reassigning a parameter (`a = other`) is always local. Returning a local handle
transfers it; returning a shared one aliases it. Objects and `T[N]` arrays
follow the `T[]` rules.

In short: integers, floats and strings behave as values; arrays and objects
behave as references.

## Object literals and nominal types

A literal that is used as a nominal `type` needs an annotation at the
destination. Write it with its declared type:

```e95
type Reading = {
    value: i16 | null
    label: string
}

const reading: Reading = { value: 5, label: "ok" }
```

- Without the annotation the checker rejects the literal with
  `objectLiteralRequiresAnnotation`: an anonymous shape is never converted to a
  nominal type structurally. This also applies when a shape is stored in a
  variable and then assigned to the declared type (`const direct: Reading =
  reading`) or passed to a nominal parameter (`take(reading)`).
- An annotated literal that sits directly in a typed destination (a
  declaration, a field or an argument) is emitted as the target struct itself.
  Numeric fields widen losslessly (`i8` into `i16`, e.g.
  `nullable<i16>{ false, 5 }`) and the struct is built once, with no handle
  rebuild and no extra heap allocation.
- A type with methods is not satisfied from an unannotated shape: annotate the
  literal with the nominal type, or reference a named function, so the method
  becomes the declared function-pointer field.

## Numeric invariants

These invariants are the contract of the numeric type system. They are pinned
by hand in `packages/test/numeric-invariants-checks.js`; editing an expectation
there is a language change and needs human approval. The numeric no-regression
fixture against `main` (`d7972f8`) lives in
`packages/test/fixtures/numeric-baseline.json` (do not regenerate it without
approval).

- **INV-1 — int-first:** an all-integer operation stays integer (`1 + 2`).
- **INV-2 — float literal in a float context:** `1.5 + 2` keeps `f32`
  (the contextual `int <op> f32` table only promotes when the result has a
  float context; a bare unannotated result keeps the integer intermediate).
- **INV-3 — two float literals:** `1.5 + 2.5` is `f32`, never `f64`.
- **INV-4 — explicit `f64` operand wins:** `1.5 + x` with `x: f64` is `f64`.
- **INV-5 — explicit cast:** `1.5 as f64` is `f64`.
- **INV-6 — fields do not reclassify:** an object field type does not change
  the inferred type of the value expression; it only widens/boxes at emission.
- **INV-7 — no silent `f64` promotion:** a float literal infers as `f32`; only
  an explicit cast, a float operand already of that width, or a declared `f64`
  destination produces `f64`.
- **INV-8 — inferred returns keep their real width:** a `??` over a nullable
  `i16` member returns `i16`, a union of `i8` and `i16` branches returns `i16`,
  and a narrowed `f32`/`f64` member returns `f32`/`f64`; none fall back to
  `void`, narrow to `i8`, or widen to `f64`.
- **INV-9 — member operands keep their float width in context:** an `f32` member
  added in an `f32` context stays `f32` (never `f64`), and an `f64` member keeps
  `f64`.
- **INV-10 — `null` needs an annotation:** a bare `let x = null` reports
  `nullInitializerTypeAnnotation`; `let x: T | null = null` is accepted.
- **INV-11 — annotated literals widen, never narrow:** an object literal
  annotated at its declaration (or field/argument) is emitted directly as the
  target struct, widening numeric fields losslessly (`i8` into `i16`) with no
  handle rebuild or extra allocation; a lossy narrowing is rejected, and the
  same shape without an annotation reports `objectLiteralRequiresAnnotation`
  instead of being converted structurally.
