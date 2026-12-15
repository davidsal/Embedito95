---
"embedito95-core": patch
"embedito95-registry": patch
"embedito95-cli": patch
---

Fix relative modules and peripheral singletons. Import aliases resolve to the right module, each module header includes its own libraries, library handles stay `Object<T>` at module level and as parameters, exported `Pin`/`PinMode` constants keep their nominal type, and async functions plus cross-module `await` are lowered to the shared event loop. Serial, SPI and I2C keep one instance per interface and return a safe inactive handle (with `isValid()`) for an invalid selector.
