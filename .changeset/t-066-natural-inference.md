---
"embedito95-core": patch
"embedito95-cli": patch
---

Infer natural return and declaration types without explicit annotations: `??`, ternary and `if`/`else` branches merge to the wider `i16`/`f32`/`f64` (never `void`, `i8` or a silent `f64`), narrowed member reads keep their declared float width, and a bare `null` initializer requires `T | null`. An anonymous object literal assigned to a nominal type must now be annotated (`const reading: Reading = { ... }`): the checker reports `objectLiteralRequiresAnnotation` instead of converting the shape at runtime, so no extra heap allocation is introduced. `void` results passed as arguments or used in comparisons are reported instead of reaching the C++ compiler.
