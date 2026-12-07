---
"embedito95-core": patch
"embedito95-cli": patch
---

Narrow nullable member paths (`obj.field`, `task.field`) in the checker and C++ codegen, including invalidation on writes, alias/escape tracking and closures, so async task fields and data handles can be used after a `null` check without an explicit cast.
