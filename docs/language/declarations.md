# Declarations

## `const` and `let`

`const` is immutable and `let` is mutable. Both infer their type or accept an
explicit annotation:

```e95
const INTERVAL = 1000        // smallest fitting type: i16
const TIMEOUT: u32 = 2000    // explicit type
let counter = 0              // word type: i16 on AVR, i32 on ARM
let temperature: f32 = 0.0   // explicit type
```

- A constant takes the smallest integer type that fits, preferring signed:
  `100` is `i8` and `200` is `u8`.
- A variable takes the architecture word when inferred: `i16` on AVR and
  `i32` on ARM.
- An annotation narrows or widens the value with an automatic cast. Narrowing is
  never rejected and is not underlined; only the symbol hover notes the possible
  loss of precision, range or sign.
- A bare `null` initializer requires an annotation: `let x = null` has no type to
  infer from, so write `let x: T | null = null`. Only nullable declarations may
  start as `null`.

## Scope and shadowing

Every declaration has a lexical scope:

- Module declarations (`const`, `let`, `type`, `enum` and `import` bindings)
  are visible throughout the whole module.
- A function's parameters and its body share one scope. A local in the body
  cannot reuse a parameter's name (or the function's own name), and a
  parameter cannot be repeated.
- Blocks, loops and `switch` bodies create nested lexical scopes. A nested
  block may shadow an outer local or a module/import binding, and the inner
  binding is the one used inside that block. Sibling blocks and sibling
  functions do not see each other's locals.
- Redeclaring the same name in the same scope is an error
  (`duplicateDeclaration`). Shadowing in a nested scope or at module scope is
  legal.
- Lexical resolution applies to the checker, codegen, hover, completions and
  go-to-definition: a name always resolves to the innermost visible
  declaration. Hover reports the inner declaration's type and documentation,
  and completions only offer bindings visible at the cursor (without duplicate
  shadowed names).
- Go-to-definition covers local variables, constants, parameters, imports,
  module functions and their aliases, types and enums (including their use in
  type annotations and enum member access), and local module bindings: a
  shadowed name jumps to the declaration visible in its scope. An import jumps
  to its exported target declaration in the library or local module when
  available (only exported symbols are matched), and otherwise to the import
  specifier. Type and enum names follow the same lexical scope rules as
  values.

```e95
const SPEED = 10

const run = (speed: i16) => {
    const offset = 1
    if (speed > 0) {
        const SPEED = 20
        // Here SPEED is the block-local 20.
    }
    // Here SPEED is the module-level 10.
}
```

## Functions

Functions are arrow functions assigned to `const`. Parameters need an explicit
type, including callback parameters, which use a function type; the return type
is inferred from the returns or declared after the parameters:

```e95
const add = (a: i16, b: i16): i16 => {
    return a + b
}

const run = (callback: () => void) => {
    callback()
}

const blink = () => {
    setDigital(LED_BUILTIN, HIGH)
}
```

Arrow functions can capture local state where the runtime supports a closure; see
[Closures](#closures).

- The return type is inferred from the returned expressions. A `??` default, a
  ternary and an `if`/`else` pair merge the branch types: an `i8` literal widens
  to the wider integer branch (`-1` with `i16` is `i16`) and never narrows back
  to `i8`. A nullable float member read after its null check keeps its declared
  width (`f32` stays `f32`, `f64` stays `f64`), and an unnarrowed nullable
  member returns `T | null` instead of `void`. The merge is compile-time only
  and adds no runtime cost.

## Objects

`type` declares the shape of an object. Object literals are written with `{}`.
Optional fields use `?`:

```e95
type Point = {
    x: i16
    y: i16
}

type SensorConfig = {
    pin: i16
    label: string
    isValid?: boolean
}

const origin: Point = { x: 0, y: 0 }
const config: SensorConfig = { pin: 3, label: "dht22" }
```

- Missing required fields are an error; optional fields may be omitted.
- A literal used as a nominal `type` needs an annotation at the destination
  (declaration, field or argument): `const origin: Point = { x: 0, y: 0 }`.
  An unannotated shape (or a variable holding it) assigned to a nominal type is
  rejected with `objectLiteralRequiresAnnotation`; it is never converted
  structurally. An annotated literal is emitted directly as the target struct,
  with lossless numeric widening (`i8` into `i16`) and no extra allocation. A
  lossy narrowing is rejected.
- Objects are heap-backed handles that share storage when copied. An untyped
  literal with function fields, with or without data fields, is materialized as a
  by-value struct instead of a handle; untyped literals without function fields
  and nominal `type`s stay reference-counted handles (`Object<T>`).
- A `type` declares only data fields and function signatures; it never contains
  method bodies, logic or code. A **callback record** - an untyped function-only
  literal, or a nominal `type` with no captured state (0 data fields and at
  least one method) - stores its methods as function-pointer fields with no
  implicit receiver: a call passes every argument explicitly and there is no
  `this`. A nominal `type` with only signatures whose methods capture state
  through a closure factory is different: its methods lower to free functions
  over the `Object<T>` handle (`self`), because the captured state lives in the
  handle. e95 still never writes `this`; a `.method()` call lowers to that free
  function with the handle. A closure with captured state follows the same rule
  even when it is exported from a library: it still lowers to free functions
  over `Object<T>& self`, exactly like a local closure. Only **native library
  handles** - those backed by native C++ class metadata rather than by this
  closure model - keep `.method()` through that native metadata.
- Public data is mutated with a free function that receives the handle:

```e95
type Counter = {
    value: i16
}

const increment = (counter: Counter) => {
    counter.value = counter.value + 1
}

const counter: Counter = { value: 0 }
increment(counter)
```

- A function-typed member is a plain function-pointer field. A literal stores a
  named function or an inline arrow in the slot, and calling it passes the
  arguments explicitly:

```e95
type Handler = {
    onEvent: (value: i16) => void
}

const handleEvent = (value: i16) => {
    if (value == 0) {
        return
    }
}

const handler: Handler = { onEvent: handleEvent }
handler.onEvent(42)
```

For private mutable state use a closure factory; see [Closures](#closures).
Anonymous object literals without a declared `type` may carry data and
functions too; see [Anonymous objects](#anonymous-objects).

### Anonymous objects

An object literal without a declared `type` gets an inferred shape. It can hold
data fields and function fields, either referenced by name or written inline.
A function field calls through a pointer, so it receives only the arguments you
pass: it cannot read or mutate the state of the object that holds it, because
there is no `this`. It also cannot capture local state
(`anonymousObjectFunctionCapture`). A function field may use its own parameters,
module-level values and built-ins. Its signature is fixed: it can be reassigned
to another function with the same signature, but a function with a different
signature is rejected (`functionFieldSignatureMismatch`).

```e95
const format = (value: i16): string => {
    if (value == 0) {
        return "zero"
    }
    return "non-zero"
}

const widget = { value: 5, format: format }

const main = () => {
    widget.format(widget.value)
}
```

The state lives in `widget` and `format` only sees the value handed to it as an
argument. To keep private mutable state, use a [closure factory](#closures)
instead.

## Enums

`enum` declares integer-backed members. Members take consecutive values from `0`
unless an explicit value is given:

```e95
enum Mode {
    OFF,
    ON
}

enum Level {
    LOW = 1,
    HIGH = 10
}
```

- `Mode.OFF` is `0` and `Mode.ON` is `1`.
- A `switch` over an enum must cover every member unless it has a `default`.
- Both `type` and `enum` can be exported.

## Closures

A closure factory returns an object literal whose function fields are inline
arrows that capture the factory's locals. This is the only way to keep private
mutable state: the state lives in the captured locals, not in the object that
is returned.

```e95
type Counter = {
    increment: () => void
    getValue: () => i16
}

const makeCounter = (): Counter => {
    let count: i16 = 0

    return {
        increment: () => {
            count = count + 1
        },
        getValue: () => {
            return count
        }
    }
}
```

- A stateful closure lowers to a shared `Object<T>` handle whose struct holds
  the captured locals as fields, and each method lowers to a free function over
  that handle (`Object<T> &self`). e95 code still writes `counter.increment()`;
  the call site lowers to the free function with the handle, never to `this`.
- Each call to `makeCounter` captures fresh locals, so every counter has
  independent state.
- A function field of a plain [anonymous object](#anonymous-objects) only
  receives its explicit arguments and cannot reach that object's own state;
  a captured local is what gives a function private mutable state.
- A local closure can also be returned by reference as a property:
  `return { paint: paint }`.
- Closure forms are restricted: a local closure outside a factory or a nested
  closure property is rejected with a diagnostic.
- Callbacks handed to interrupt, timer and I2C APIs cannot capture state; pass a
  named function or a captureless inline arrow whose signature matches the
  declared function type exactly. See [Callbacks](control-flow.md#callbacks).
