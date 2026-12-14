// Host behaviour guard for T-064 (mini task 8) on STM32-LL serial: a handle
// returned for a selector outside the Serial enum must report `isValid()`
// false and every method must be a safe no-op returning neutral values instead
// of dereferencing an empty body (undefined behaviour). The generated snapshot
// translation unit is compiled verbatim against the host LL stand-ins.

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// On the ARM target `i32` (int32_t) is a distinct type from `int`, so the
// serial engine declares both `send(i32)` and `send(int)` overloads. On the
// 64-bit host `int32_t` aliases `int`, which would make those two declarations
// redefinition errors. Widening the host `int` token around the snapshot
// translation units keeps the two overloads distinct; the test only calls the
// inactive-handle no-op paths. System headers are already included above so
// this does not leak into the host libc declarations.
#define int long
#include "packages/test/src/stm32-bluepill/snapshots/engine/type/core_string.cpp"
#include "packages/test/src/stm32-bluepill/snapshots/engine/serial/core_serial.cpp"
#undef int

namespace core_gpio {

const _e95_PinInfo _e95_PINS[36] = {};

void _e95_setPinAlternate(Pin pin) {
	(void)pin;
}

void setMode(Pin pin, PinMode mode) {
	(void)pin;
	(void)mode;
}

} // namespace core_gpio

namespace core_time {

static u32 hostMillis = 0;

u32 getMillis() {
	hostMillis += 1000;
	return hostMillis;
}

} // namespace core_time

static const u8 INVALID_SERIAL_SELECTOR = 99;
static const u32 SERIAL_BAUD_RATE = 9600;
static const u32 SERIAL_TIMEOUT_MILLIS = 1000;
static const u8 PAYLOAD_BYTE = 0x42;
static const u16 BLOCK_MAXIMUM = 4;

static int failures = 0;

#define CHECK(condition)                                                         \
	do {                                                                         \
		if (!(condition)) {                                                       \
			failures++;                                                            \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);            \
		}                                                                        \
	} while (0)

static void scenarioInvalidSerialSelectorIsInactive() {
	const core_serial::SerialPort port =
		core_serial::getSerial((core_serial::Serial)INVALID_SERIAL_SELECTOR);

	CHECK(!port.isValid());
	port.initialize(SERIAL_BAUD_RATE);
	port.close();
	port.flushOutput();
	port.send("inactive");
	port.send(PAYLOAD_BYTE);
	port.sendLine("inactive");
	port.sendLine(PAYLOAD_BYTE);
	CHECK(port.read().isNull);
	CHECK(port.peekByte().isNull);
	CHECK(port.getWriteSpace() == 0);

	core_array::Array<u8> payload;
	payload.push(PAYLOAD_BYTE);
	CHECK(port.readBlock(BLOCK_MAXIMUM).length() == 0);
	CHECK(port.readBlockUntil('\n', BLOCK_MAXIMUM).length() == 0);
	port.sendBuffer(payload);
	CHECK(port.readLine().length() == 0);
	CHECK(port.readTextUntil(';').length() == 0);
	CHECK(port.readText().length() == 0);
	CHECK(!port.findText("needle"));
	CHECK(!port.findTextUntil("needle", ';'));
	CHECK(port.readInteger() == 0);
	CHECK(port.readFloat() == 0);
	port.setReadTimeout(SERIAL_TIMEOUT_MILLIS);
	CHECK(port.getReadTimeout() == 0);
	CHECK(!port.hasData());
}

int main() {
	scenarioInvalidSerialSelectorIsInactive();

	if (failures == 0) {
		printf("STM32 serial invalid handle selector: all scenarios passed\n");
		return 0;
	}
	printf("STM32 serial invalid handle selector: %d check(s) failed\n", failures);
	return 1;
}
