# embedito95-cli

## 2.0.0

### Major Changes

- 30ebabf: Remove `this` from the language and make `type` a signatures-only contract. A function member is now a function-pointer field called with explicit arguments, public data is mutated through free functions that receive the handle, and private mutable state is expressed with closure factories. Anonymous objects can carry inline or referenced functions without accessing their own state, function-field signatures are fixed on reassignment, and library handles keep their native `.method()` calls.

### Patch Changes

- fbff41c: Scope-aware LSP completions and go-to-definition. Completions filter user declarations and parameters by the cursor's lexical scope and deduplicate shadowed names; the language server now answers `textDocument/definition` for locals, constants, parameters, imports, shadowed names, functions, aliases and local modules, resolving imports to the library declaration when its source is available. Go-to-definition also resolves `type` and `enum` references in annotations (parameters, returns, object fields, arrays, nullable unions and generic arguments) and `Enum.Member` owners, keeping type and value namespaces separate so a local value never hides a module type; hover resolves the innermost lexical binding (including shadowed functions and parameters) and exposes `AsyncTask.completed`. Completions handle array literal receivers, multiline receivers and template interpolations, unify signature details across methods and library exports, and preserve optional `| null` details; hover applies nullable narrowing. Project diagnostics report a malformed `config.json` globally (even without aliased imports) with the same message as core/CLI, and module alias containment uses `realpath` to reject symlink escapes outside the project root while allowing internal symlinks.
- d7972f8: Support nullable fields in async task state. A `T | null` local that crosses an `await` keeps the task boxed as `Object<T>`, declarations/for-init/assignments emit typed null payloads, and `Array<T>::null()` represents a null array without allocating storage (distinct from the empty `[]`).
- 33f5384: Fix relative modules and peripheral singletons. Import aliases resolve to the right module, each module header includes its own libraries, library handles stay `Object<T>` at module level and as parameters, exported `Pin`/`PinMode` constants keep their nominal type, and async functions plus cross-module `await` are lowered to the shared event loop. Serial, SPI and I2C keep one instance per interface and return a safe inactive handle (with `isValid()`) for an invalid selector.
- c4d8d79: Narrow nullable member paths (`obj.field`, `task.field`) in the checker and C++ codegen, including invalidation on writes, alias/escape tracking and closures, so async task fields and data handles can be used after a `null` check without an explicit cast.
- a216b14: Infer natural return and declaration types without explicit annotations: `??`, ternary and `if`/`else` branches merge to the wider `i16`/`f32`/`f64` (never `void`, `i8` or a silent `f64`), narrowed member reads keep their declared float width, and a bare `null` initializer requires `T | null`. An anonymous object literal assigned to a nominal type must now be annotated (`const reading: Reading = { ... }`): the checker reports `objectLiteralRequiresAnnotation` instead of converting the shape at runtime, so no extra heap allocation is introduced. `void` results passed as arguments or used in comparisons are reported instead of reaching the C++ compiler.
- 9edd1d5: Fix multitask correctness and codegen portability. The DHT22 library decodes negative temperatures, validates the checksum over the raw bytes and returns `null` outside -40..80 C without allocating on failure; `getFreeHeap` subtracts integer addresses instead of unrelated pointers; the gpio, i2c and canvas headers emit C++11 with single definitions; the checker rejects array literals assigned to non-array types; and the host harnesses link the shared I2C and canvas sources.
- 48cd963: Add read-only `FlashString` access (`length()`, `charAt()`, `operator[]`) and `@`/`@/` module aliases.
  
  - `FlashString` reads bytes from flash without materializing `String` or allocating on the heap, and returns `'\0'` for out-of-range indices.
  - Checker, codegen and LSP treat unannotated constant string literals as read-only `FlashString`; copies, arguments, returns and assignments materialize `String` explicitly. Exported module literals keep their read-only type.
  - Module aliases resolve `@display` and `@/display` to `src/display` by default, with configurable `aliases` in `config.json` and rejection of missing or escaping paths.
  - Scroll patterns use a module-level `const text` from flash with zero allocations per tick.
- Updated dependencies [fbff41c]
- Updated dependencies [30ebabf]
- Updated dependencies [d7972f8]
- Updated dependencies [33f5384]
- Updated dependencies [c4d8d79]
- Updated dependencies [a216b14]
- Updated dependencies [9edd1d5]
- Updated dependencies [48cd963]
  - embedito95-core@1.0.0
  - embedito95-registry@0.3.1

## 1.1.2

### Patch Changes

- 4830cad: Stop reporting implicit numeric conversions as diagnostics; the loss of precision, sign or range is now reported on hover only, next to the converted argument.
- Updated dependencies [4830cad]
  - embedito95-core@0.4.1

## 1.1.1

### Patch Changes

- 987388f: Fix formatter comment placement, LSP completions and checker diagnostics (unknown members, unused locals and parameters, entry-point calls, template literals), and stabilize async codegen for anonymous shapes and awaited object results. Synthesized return types now use the `_` prefix to avoid colliding with user types.
- 2522828: Cast integer arguments to the selected signature when calling overloaded library functions, so generated C++ no longer fails with ambiguous overloads.
- Updated dependencies [987388f]
- Updated dependencies [2522828]
  - embedito95-core@0.4.0

## 1.1.0

### Minor Changes

- 8bf49e6: Add the `macos-arm64` host target with a POSIX strategy: native `f64`/`i128`, `console` over stdout, host `time`/`async`, `compile` with `clang++` and `run` with clean signal handling. Untyped `let` now widens to the platform word size (`i16`/`i32`/`i64`).
- d2c0110: Add the refcount cycle collector and its `enableCycleCollector` switch in `config.json`, and forward the resolved `E95_CYCLES` value to every compiled translation unit so project, core, library, module and async code always agrees.
- 02c764c: Declare every `math` helper per numeric width. Floating-point helpers get an `f32` and an `f64` overload: an `f64` argument keeps double precision instead of narrowing silently, the result follows the selected overload (so `const r = square(value)` infers `f64`), integer arguments pick `f32` when they fit in 2^24 and `f64` otherwise, and narrowing emits a visible cast plus a non-blocking warning. The generated `e95_config.h` now carries `E95_FLOAT64_SOFTWARE`, so shared C++ picks the native or software `f64` implementation from the platform mode. `interpolateRange`, `clamp`, `absolute`, `minimum` and `maximum` also get an `i32`, a `u32` and an `i64` overload: the integer overload now follows the same promotion as the binary operators, so all-unsigned arguments stay on the cheap `u32` path, `u8` + signed resolves to `i16`, `u16` + signed to `i32` and `u32` + signed (for example `clamp(u32, i32, i32)`) to `i64`, keeping the unsigned magnitude instead of wrapping it negative. `u32` overloads do their ratio in 64-bit intermediates. `u64` stays without an overload, falls back to `i64` with an explicit cast plus a non-blocking warning, and the bit helpers keep their fixed `u32`/`u8` signatures. Core library sources can now write one declaration per width family (`f32 | f64`, `i32 | i64 | u32`), which the compiler expands to the same concrete overloads before type checking; user code still rejects width unions.

### Patch Changes

- 3c8106c: Publish under `AGPL-3.0-only WITH LicenseRef-Embedito95-Runtime-Exception-1.0` and ship `LICENSE` plus `LICENSE-EXCEPTION.md` in every package tarball, so scanners and SBOMs see the runtime exception instead of plain AGPL.
- Updated dependencies [8bf49e6]
- Updated dependencies [3c8106c]
- Updated dependencies [12c0f6f]
- Updated dependencies [d2c0110]
- Updated dependencies [02c764c]
  - embedito95-core@0.3.0
  - embedito95-registry@0.3.0

## 1.0.3

### Patch Changes

- ee0d2e1: Add `AsyncTask<T>` as the only parameterized type in the language and reflect its payload in hover. The CLI bundles `embedito95-core` and `embedito95-registry`, so the new parser/checker behavior ships with it; the LSP and VS Code extension are versioned and synchronized with the CLI.
- 50cb5ae: Declare callbacks with function types such as `() => void` and `(value: i16) => void`, lowering them to C function pointers with exact signature assignability. The CLI bundles `embedito95-core` and `embedito95-registry`, so the parser/checker/codegen behavior ships with it; hover now shows callback parameter types. The LSP and VS Code extension are versioned and synchronized with the CLI.
- d9f15d0: Delegate automatically to the project's pinned `embedito95Version` when it differs from the running CLI, with `--force` and `EMBEDITO95_SKIP_VERSION_CHECK=1` escape hatches, and inherit the parent project's version in `init --library`.
- Updated dependencies [ee0d2e1]
- Updated dependencies [50cb5ae]
  - embedito95-core@0.2.1
  - embedito95-registry@0.2.1

## 1.0.2

### Patch Changes

- 9d1ee2e: Resolve workspace protocols in bundled manifests so upgrading the CLI no longer fails with `EUNSUPPORTEDPROTOCOL`.

## 1.0.1

### Patch Changes

- bf982a1: Bundle the VS Code extension in the CLI package and tie its version to the CLI.

## 1.0.0

### Major Changes

- 32d6751: Breaking: project configs list library package names instead of versioned maps, and built-in libraries no longer carry their own version.

### Patch Changes

- 5b32d79: Bundle embedito95-core and embedito95-registry inside the CLI package so `npx embedito95-cli` installs a single tarball.
- Updated dependencies [32d6751]
  - embedito95-core@0.2.0
  - embedito95-registry@0.2.0
