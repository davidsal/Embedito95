// Host behaviour guard for T-064 (mini task 9): the AVR peripheral singletons
// returned by `getSerial`, `getSPI` and `getI2C` must share one `body_` per
// selector, so a state change made through one handle is visible through the
// next call. The generated snapshot headers and sources are compiled verbatim
// against the AVR host stand-ins. Replacing the `static` local with a per-call
// construction makes each scenario below fail (the second handle starts with a
// fresh body and does not observe the first handle's state).

#include <Arduino.h>
#include <SPI.h>

HardwareSerial Serial;
SPIClass SPI;

#include "../src/arduino-nano/snapshots/engine/serial/core_serial.cpp"
#include "../src/arduino-nano/snapshots/engine/spi/core_spi.h"
#include "../src/arduino-nano/snapshots/engine/i2c/core_i2c.cpp"

#include <stdint.h>
#include <stdio.h>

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

static void scenarioSerialHandlesShareBody() {
	const core_serial::SerialPort first =
		core_serial::getSerial(core_serial::Serial::SERIAL_1);
	const core_serial::SerialPort second =
		core_serial::getSerial(core_serial::Serial::SERIAL_1);

	first.setReadTimeout(SERIAL_TIMEOUT_MILLIS);
	CHECK(second.getReadTimeout() == SERIAL_TIMEOUT_MILLIS);
}

static void scenarioSpiHandlesShareBody() {
	SPI = SPIClass();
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
	const u8 expectedDivider = SPI.clockDivider;
	const u8 expectedMode = SPI.dataMode;
	const u8 expectedBitOrder = SPI.bitOrder;

	// The shared body already holds two nested transactions, so the third is
	// rejected. A per-call body would be empty and would apply these settings.
	second.beginTransaction(
		SPI_THIRD_DIVIDER,
		core_spi::SpiClockMode::MODE_3,
		core_spi::SpiBitOrder::LSB_FIRST);
	CHECK(SPI.clockDivider == expectedDivider);
	CHECK(SPI.dataMode == expectedMode);
	CHECK(SPI.bitOrder == expectedBitOrder);
}

static void scenarioI2CHandlesShareBody() {
	Wire.reset();
	const core_i2c::I2CBus first =
		core_i2c::getI2C(core_i2c::I2C::I2C_1);
	const core_i2c::I2CBus second =
		core_i2c::getI2C(core_i2c::I2C::I2C_1);

	first.beginWrite(I2C_DEVICE_ADDRESS);
	first.sendByte(I2C_PAYLOAD_BYTE);
	const core_i2c::I2CStatus status = second.endWrite();

	CHECK(status == core_i2c::I2CStatus::OK);
	CHECK(Wire.transmissionCount == 1);
}

int main() {
	scenarioSerialHandlesShareBody();
	scenarioSpiHandlesShareBody();
	scenarioI2CHandlesShareBody();

	if (failures == 0) {
		printf("AVR singleton identity: handles share one body per selector\n");
		return 0;
	}
	printf("AVR singleton identity: %d check(s) failed\n", failures);
	return 1;
}
