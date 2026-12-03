// CORE
#include <core_serial.h>
#include <core_system.h>
#include <core_type.h>
#include <core_time.h>

struct Accumulator {
	i16 total;
	i16 (*add)(i16);
};

core_serial::SerialPort serial = core_serial::getSerial(core_serial::Serial::SERIAL_1);

i16 addOne(i16 value) {
	return value + (i16)(1);
}

void setup() {
	// SETUP
	serial.initialize(9600);

	// MAIN
	core_object::Object<Accumulator> named = core_object::Object<Accumulator>(Accumulator{ 3, addOne });
	serial.sendLine(named->add(2));
	core_object::Object<Accumulator> doubler = core_object::Object<Accumulator>(Accumulator{ 10, [](i16 value) -> i16 {
		return value * (i16)(2);
	} });
	serial.sendLine(doubler->add(5));
}

void loop() {
}
