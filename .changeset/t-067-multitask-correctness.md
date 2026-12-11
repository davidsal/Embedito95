---
"embedito95-core": patch
"embedito95-registry": patch
"embedito95-cli": patch
---

Fix multitask correctness and codegen portability. The DHT22 library decodes negative temperatures, validates the checksum over the raw bytes and returns `null` outside -40..80 C without allocating on failure; `getFreeHeap` subtracts integer addresses instead of unrelated pointers; the gpio, i2c and canvas headers emit C++11 with single definitions; the checker rejects array literals assigned to non-array types; and the host harnesses link the shared I2C and canvas sources.
