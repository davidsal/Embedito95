// Host behaviour guard for the generated AVR SPI and I2C engine headers when
// `getSPI`/`getI2C` receive a selector outside the bus enum. The handle must be
// inactive (`isValid()` false) and every method must be a safe no-op returning
// a neutral value instead of dereferencing an empty body (undefined behaviour).

#include <Arduino.h>
#include <SPI.h>

SPIClass SPI;

#include "packages/test/src/arduino-nano/snapshots/engine/spi/core_spi.h"
#include "packages/test/src/arduino-nano/snapshots/engine/i2c/core_i2c.cpp"

#include <stdint.h>
#include <stdio.h>

static const u8 INVALID_SPI_SELECTOR = 99;
static const u8 INVALID_I2C_SELECTOR = 99;
static const u8 TRANSFER_BYTE = 0xAA;
static const u16 TRANSFER_WORD = 0x1234;
static const u32 CLOCK_FREQUENCY = 100000;
static const u8 DEVICE_ADDRESS = 0x42;
static const u8 REGISTER_BYTE = 7;
static const u8 REQUEST_QUANTITY = 2;

static int failures = 0;

#define CHECK(condition)                                                         \
	do {                                                                         \
		if (!(condition)) {                                                       \
			failures++;                                                            \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);            \
		}                                                                        \
	} while (0)

static void scenarioInvalidSpiSelectorIsInactive() {
	const core_spi::SpiBus bus =
		core_spi::getSPI((core_spi::SPI)INVALID_SPI_SELECTOR);

	CHECK(!bus.isValid());
	bus.initialize();
	bus.setClockDivider(16);
	bus.setClockMode(core_spi::SpiClockMode::MODE_3);
	bus.setBitOrder(core_spi::SpiBitOrder::LSB_FIRST);
	bus.beginTransaction(8, core_spi::SpiClockMode::MODE_1, core_spi::SpiBitOrder::LSB_FIRST);
	bus.endTransaction();
	CHECK(bus.transfer(TRANSFER_BYTE) == 0);
	CHECK(bus.transfer16(TRANSFER_WORD) == 0);

	core_array::Array<u8> outgoing;
	outgoing.push(TRANSFER_BYTE);
	CHECK(bus.transferBuffer(outgoing).length() == 0);
	bus.write(outgoing);
	bus.close();
}

static void scenarioInvalidI2CSelectorIsInactive() {
	const core_i2c::I2CBus bus =
		core_i2c::getI2C((core_i2c::I2C)INVALID_I2C_SELECTOR);

	CHECK(!bus.isValid());
	bus.initialize();
	bus.setClock(CLOCK_FREQUENCY);
	bus.beginWrite(DEVICE_ADDRESS);
	bus.sendByte(REGISTER_BYTE);
	CHECK(bus.endWrite() == core_i2c::I2CStatus::OTHER);
	CHECK(bus.requestFrom(DEVICE_ADDRESS, REQUEST_QUANTITY) == 0);
	CHECK(bus.read() == 0);
	CHECK(bus.available() == 0);

	core_array::Array<u8> data;
	data.push(REGISTER_BYTE);
	bus.write(DEVICE_ADDRESS, data);
	bus.initializeSlave(DEVICE_ADDRESS);
	bus.onReceive(nullptr);
	bus.onRequest(nullptr);
	bus.sendResponse(data);
	bus.close();
}

int main() {
	scenarioInvalidSpiSelectorIsInactive();
	scenarioInvalidI2CSelectorIsInactive();

	if (failures == 0) {
		printf("Arduino invalid handle selectors: all scenarios passed\n");
		return 0;
	}
	printf("Arduino invalid handle selectors: %d check(s) failed\n", failures);
	return 1;
}
