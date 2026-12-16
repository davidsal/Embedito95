# Embedito95 Language Support

Language support for **e95**, the Embedito95 language: a small TypeScript-like
language for microcontrollers that compiles to C++.

Features:

- Syntax highlighting for `.e95` files
- Diagnostics and type errors
- Hover with types, signatures and library documentation
- Go to definition (Cmd/Ctrl+click or F12) for locals, constants, parameters,
  imports and shadowed names
- Completions for the language and hardware libraries
- Semantic tokens

The language server is bundled in the extension; there is nothing else to
install.

To try go to definition in an e95 project, open `main.e95` and Cmd/Ctrl+click
(or press F12) on a name: a local variable, parameter or imported function jumps
to its declaration (imports open the library's `main.e95` or the local module
file when available, and otherwise stay on the import specifier), and when two
declarations share a name each use jumps to the declaration visible in its
scope. Hover also follows the same lexical binding for shadowed names.

- Documentation: https://github.com/davidsal/Embedito95
- License: AGPL-3.0-only
