---
"embedito95-core": patch
"embedito95-registry": patch
"embedito95-cli": patch
---

Add read-only `FlashString` access (`length()`, `charAt()`, `operator[]`) and `@`/`@/` module aliases.

- `FlashString` reads bytes from flash without materializing `String` or allocating on the heap, and returns `'\0'` for out-of-range indices.
- Checker, codegen and LSP treat unannotated constant string literals as read-only `FlashString`; copies, arguments, returns and assignments materialize `String` explicitly. Exported module literals keep their read-only type.
- Module aliases resolve `@display` and `@/display` to `src/display` by default, with configurable `aliases` in `config.json` and rejection of missing or escaping paths.
- Scroll patterns use a module-level `const text` from flash with zero allocations per tick.
