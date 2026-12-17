# embedito95-registry

## 0.3.1

### Patch Changes

- d7972f8: Support nullable fields in async task state. A `T | null` local that crosses an `await` keeps the task boxed as `Object<T>`, declarations/for-init/assignments emit typed null payloads, and `Array<T>::null()` represents a null array without allocating storage (distinct from the empty `[]`).
- 33f5384: Fix relative modules and peripheral singletons. Import aliases resolve to the right module, each module header includes its own libraries, library handles stay `Object<T>` at module level and as parameters, exported `Pin`/`PinMode` constants keep their nominal type, and async functions plus cross-module `await` are lowered to the shared event loop. Serial, SPI and I2C keep one instance per interface and return a safe inactive handle (with `isValid()`) for an invalid selector.
- 9edd1d5: Fix multitask correctness and codegen portability. The DHT22 library decodes negative temperatures, validates the checksum over the raw bytes and returns `null` outside -40..80 C without allocating on failure; `getFreeHeap` subtracts integer addresses instead of unrelated pointers; the gpio, i2c and canvas headers emit C++11 with single definitions; the checker rejects array literals assigned to non-array types; and the host harnesses link the shared I2C and canvas sources.
- 48cd963: Add read-only `FlashString` access (`length()`, `charAt()`, `operator[]`) and `@`/`@/` module aliases.
  
  - `FlashString` reads bytes from flash without materializing `String` or allocating on the heap, and returns `'\0'` for out-of-range indices.
  - Checker, codegen and LSP treat unannotated constant string literals as read-only `FlashString`; copies, arguments, returns and assignments materialize `String` explicitly. Exported module literals keep their read-only type.
  - Module aliases resolve `@display` and `@/display` to `src/display` by default, with configurable `aliases` in `config.json` and rejection of missing or escaping paths.
  - Scroll patterns use a module-level `const text` from flash with zero allocations per tick.

## 0.3.0

### Minor Changes

- 8bf49e6: Add the `macos-arm64` host target with a POSIX strategy: native `f64`/`i128`, `console` over stdout, host `time`/`async`, `compile` with `clang++` and `run` with clean signal handling. Untyped `let` now widens to the platform word size (`i16`/`i32`/`i64`).
- d2c0110: Add the refcount cycle collector and its `enableCycleCollector` switch in `config.json`, and forward the resolved `E95_CYCLES` value to every compiled translation unit so project, core, library, module and async code always agrees.
- 02c764c: Declare every `math` helper per numeric width. Floating-point helpers get an `f32` and an `f64` overload: an `f64` argument keeps double precision instead of narrowing silently, the result follows the selected overload (so `const r = square(value)` infers `f64`), integer arguments pick `f32` when they fit in 2^24 and `f64` otherwise, and narrowing emits a visible cast plus a non-blocking warning. The generated `e95_config.h` now carries `E95_FLOAT64_SOFTWARE`, so shared C++ picks the native or software `f64` implementation from the platform mode. `interpolateRange`, `clamp`, `absolute`, `minimum` and `maximum` also get an `i32`, a `u32` and an `i64` overload: the integer overload now follows the same promotion as the binary operators, so all-unsigned arguments stay on the cheap `u32` path, `u8` + signed resolves to `i16`, `u16` + signed to `i32` and `u32` + signed (for example `clamp(u32, i32, i32)`) to `i64`, keeping the unsigned magnitude instead of wrapping it negative. `u32` overloads do their ratio in 64-bit intermediates. `u64` stays without an overload, falls back to `i64` with an explicit cast plus a non-blocking warning, and the bit helpers keep their fixed `u32`/`u8` signatures. Core library sources can now write one declaration per width family (`f32 | f64`, `i32 | i64 | u32`), which the compiler expands to the same concrete overloads before type checking; user code still rejects width unions.

### Patch Changes

- 3c8106c: Publish under `AGPL-3.0-only WITH LicenseRef-Embedito95-Runtime-Exception-1.0` and ship `LICENSE` plus `LICENSE-EXCEPTION.md` in every package tarball, so scanners and SBOMs see the runtime exception instead of plain AGPL.

## 0.2.1

### Patch Changes

- ee0d2e1: Add `AsyncTask<T>` as the only parameterized type in the language and reflect its payload in hover. The CLI bundles `embedito95-core` and `embedito95-registry`, so the new parser/checker behavior ships with it; the LSP and VS Code extension are versioned and synchronized with the CLI.
- 50cb5ae: Declare callbacks with function types such as `() => void` and `(value: i16) => void`, lowering them to C function pointers with exact signature assignability. The CLI bundles `embedito95-core` and `embedito95-registry`, so the parser/checker/codegen behavior ships with it; hover now shows callback parameter types. The LSP and VS Code extension are versioned and synchronized with the CLI.

## 0.2.0

### Minor Changes

- 32d6751: Add portable f64 support for targets without a native double, plus exponent literals.
