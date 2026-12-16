---
"embedito95-core": patch
"embedito95-cli": patch
---

Scope-aware LSP completions and go-to-definition. Completions filter user declarations and parameters by the cursor's lexical scope and deduplicate shadowed names; the language server now answers `textDocument/definition` for locals, constants, parameters, imports and shadowed names, resolving imports to the library declaration when its source is available. Completions also handle array literal receivers, multiline receivers and template interpolations, unify signature details across methods and library exports, expose `AsyncTask.completed`, preserve optional `| null` details, and hover applies nullable narrowing.
