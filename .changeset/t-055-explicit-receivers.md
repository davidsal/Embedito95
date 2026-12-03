---
"embedito95-core": major
"embedito95-cli": major
---

Remove `this` from the language and make `type` a signatures-only contract. A function member is now a function-pointer field called with explicit arguments, public data is mutated through free functions that receive the handle, and private mutable state is expressed with closure factories. Anonymous objects can carry inline or referenced functions without accessing their own state, function-field signatures are fixed on reassignment, and library handles keep their native `.method()` calls.
