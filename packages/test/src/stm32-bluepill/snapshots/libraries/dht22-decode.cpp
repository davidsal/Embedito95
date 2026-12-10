// CORE
#include "core/serial/core_serial.h"
#include "core/gpio/core_gpio.h"
#include "core/time/core_time.h"
#include "core/system/core_system.h"
#include "core/type/core_type.h"
// LIBRARIES
#include "libraries/dht22/lib_dht22.h"

core_serial::SerialPort serial = core_serial::getSerial(core_serial::Serial::SERIAL_1);

void reportTemperature(u8 high, u8 low, f32 expected) {
	const f32 temperature = lib_dht22::decodeTemperature(high, low);
	if (temperature == expected) {
		serial.sendLine(1);
	} else {
		serial.sendLine(0);
	}
}

void reportRejected(u8 high, u8 low, u8 checksum) {
	const f32 temperature = lib_dht22::decodeTemperature(high, low);
	const boolean valid = ({ auto _e95_t0 = lib_dht22::hasValidChecksum(0, 0, high, low, checksum); (_e95_t0 ? lib_dht22::isTemperatureInRange(temperature) : _e95_t0); });
	if (valid) {
		serial.sendLine(0);
	} else {
		serial.sendLine(1);
	}
}

int main() {
	// SETUP
	initializeSystemClock();
	serial.initialize(9600);

	// MAIN
	reportTemperature(128, 10, -1.0f);
	reportTemperature(0, 0, 0.0f);
	reportTemperature(0, 250, 25.0f);
	reportTemperature(129, 144, -40.0f);
	reportRejected(0, 250, 251);
	reportRejected(129, 244, 117);
}
