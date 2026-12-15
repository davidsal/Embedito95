// Host behaviour guard for T-064 (mini task 9): the STM32-LL peripheral
// singletons returned by `getSerial`, `getSPI` and `getI2C` must share one
// `body_` per selector. The generated snapshot translation units are compiled
// verbatim against the host LL stand-ins. Replacing the `static` local in the
// emitted definitions with a per-call construction makes each scenario below
// fail (the second handle starts with a fresh body and misses the first
// handle's state).

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// On the ARM target `i32` (int32_t) is a distinct type from `int`, so the
// serial engine declares both `send(i32)` and `send(int)` overloads. On the
// 64-bit host `int32_t` aliases `int`, which would make those two declarations
// redefinition errors. Widening the host `int` token around the snapshot
// translation units keeps the two overloads distinct; the test only calls the
// u32 timeout and handle identity paths. System headers are already included
// above so this does not leak into the host libc declarations.
#define int long
#include "packages/test/src/stm32-bluepill/snapshots/engine/type/core_string.cpp"
#include "packages/test/src/stm32-bluepill/snapshots/engine/i2c/core_i2c.cpp"
#include "packages/test/src/stm32-bluepill/snapshots/engine/serial/core_serial.cpp"
#include "packages/test/src/stm32-bluepill/snapshots/engine/spi/core_spi.cpp"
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

u32 getMillis() {
	return 0;
}

} // namespace core_time

static const u32 SERIAL_TIMEOUT_MILLIS = 4321;
static const u16 SPI_FIRST_DIVIDER = 8;
static const u16 SPI_SECOND_DIVIDER = 16;
static const u16 SPI_THIRD_DIVIDER = 128;
static const u8 I2C_DEVICE_ADDRESS = 0x20;
static const u8 I2C_PAYLOAD_BYTE = 0x42;

static int failures = 0;

#define CHECK(condition)                                                         \
	do {                                                                         \
		if (!(condition)) {                                                        \
			failures++;                                                              \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);              \
		}                                                                          \
	} while (0)

static void resetHardware() {
	e95Spi1Registers = SPI_TypeDef();
	e95Spi2Registers = SPI_TypeDef();
	e95I2c1Registers = I2C_TypeDef();
	e95I2c2Registers = I2C_TypeDef();
	e95I2cNackPhase = E95_I2C_NACK_NONE;
	e95I2cPhase = E95_I2C_PHASE_IDLE;
	e95I2cStartCount = 0;
	e95I2cStopCount = 0;
}

static void scenarioSerialHandlesShareBody() {
	const core_serial::SerialPort first =
		core_serial::getSerial(core_serial::Serial::SERIAL_1);
	const core_serial::SerialPort second =
		core_serial::getSerial(core_serial::Serial::SERIAL_1);

	first.setReadTimeout(SERIAL_TIMEOUT_MILLIS);
	CHECK(second.getReadTimeout() == SERIAL_TIMEOUT_MILLIS);
}

static void scenarioSpiHandlesShareBody() {
	resetHardware();
	const core_spi::SpiBus first =
		core_spi::getSPI(core_spi::SPI::SPI_1);
	const core_spi::SpiBus second =
		core_spi::getSPI(core_spi::SPI::SPI_1);

	first.beginTransaction(
		SPI_FIRST_DIVIDER,
		core_spi::SpiClockMode::MODE_1,
		core_spi::SpiBitOrder::LSB_FIRST);
	first.beginTransaction(
		SPI_SECOND_DIVIDER,
		core_spi::SpiClockMode::MODE_2,
		core_spi::SpiBitOrder::MSB_FIRST);
	const u32 expectedControlRegister = SPI1->CR1;

	// The shared body already holds two nested transactions, so the third is
	// rejected. A per-call body would be empty and would rewrite CR1.
	second.beginTransaction(
		SPI_THIRD_DIVIDER,
		core_spi::SpiClockMode::MODE_3,
		core_spi::SpiBitOrder::LSB_FIRST);
	CHECK(SPI1->CR1 == expectedControlRegister);
}

static void scenarioI2CHandlesShareBody() {
	resetHardware();
	const core_i2c::I2CBus first =
		core_i2c::getI2C(core_i2c::I2C::I2C_1);
	const core_i2c::I2CBus second =
		core_i2c::getI2C(core_i2c::I2C::I2C_1);

	first.beginWrite(I2C_DEVICE_ADDRESS);
	first.sendByte(I2C_PAYLOAD_BYTE);
	const core_i2c::I2CStatus status = second.endWrite();

	CHECK(status == core_i2c::I2CStatus::OK);
	CHECK(e95I2cStartCount == 1);
	CHECK(e95I2cStopCount == 1);
}

int main() {
	scenarioSerialHandlesShareBody();
	scenarioSpiHandlesShareBody();
	scenarioI2CHandlesShareBody();

	if (failures == 0) {
		printf("STM32 singleton identity: handles share one body per selector\n");
		return 0;
	}
	printf("STM32 singleton identity: %d check(s) failed\n", failures);
	return 1;
}
