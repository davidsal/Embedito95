---
"embedito95-core": patch
"embedito95-registry": patch
"embedito95-cli": patch
---

Support nullable fields in async task state. A `T | null` local that crosses an `await` keeps the task boxed as `Object<T>`, declarations/for-init/assignments emit typed null payloads, and `Array<T>::null()` represents a null array without allocating storage (distinct from the empty `[]`).
