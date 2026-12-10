#include "lib_dht22.h"

namespace lib_dht22 {

nullable<f32> getTemperature(core_object::Object<Dht22Sensor> &self) {
	return getReading(self, Type::TEMPERATURE);
}

nullable<f32> getHumidity(core_object::Object<Dht22Sensor> &self) {
	return getReading(self, Type::HUMIDITY);
}

nullable<f32> getReading(core_object::Object<Dht22Sensor> &self, Type type) {
	if (core_time::hasElapsedMicros(self->lastFetch, READ_INTERVAL_MICROS)) {
		nullable<core_object::Object<SensorReading>> result = readSensor(self->pin);

		if (result.isNull) {
			return nullable<f32>{ true, 0.0f };
		}

		self->lastFetch = core_time::getMicros();
		self->lastTemperature = getReadingValue(result, Type::TEMPERATURE);
		self->lastHumidity = getReadingValue(result, Type::HUMIDITY);
	}

	if (type == Type::TEMPERATURE) {
		return nullable<f32>{ false, self->lastTemperature };
	}

	return nullable<f32>{ false, self->lastHumidity };
}

core_object::Object<Dht22Sensor> getSensor(core_gpio::Pin pin) {
	return core_object::Object<Dht22Sensor>(Dht22Sensor{ pin, 0.0f, 0.0f, 0 });
}

boolean waitForLevelChange(core_gpio::Pin pin, core_gpio::DigitalLevel level) {
	const u32 start = core_time::getMicros();

	while (core_gpio::getDigital(pin) == level) {
		if (core_time::hasElapsedMicros(start, READ_TIMEOUT_MICROS)) {
			return false;
		}
	}

	return true;
}

nullable<u8> readByte(core_gpio::Pin pin) {
	u8 value = 0;

	for (i32 bit = 0; bit < (i32)(8); bit += 1) {
		if (!(waitForLevelChange(pin, core_gpio::HIGH))) {
			return nullable<u8>{ true, 0 };
		}

		if (!(waitForLevelChange(pin, core_gpio::LOW))) {
			return nullable<u8>{ true, 0 };
		}

		core_time::delayMicros(40);

		if (core_gpio::getDigital(pin) == core_gpio::HIGH) {
			value = (u8)(((i32)(value) * (i32)(2)) + (i32)(1));
		} else {
			value = (u8)((i32)(value) * (i32)(2));
		}
	}

	return nullable<u8>{ false, value };
}

f32 decodeTemperature(u8 temperatureHigh, u8 temperatureLow) {
	const boolean isNegative = temperatureHigh >= TEMPERATURE_SIGN_FLAG;
	const u8 magnitudeHigh = (u8)(isNegative ? ((i32)(temperatureHigh) - (i32)(TEMPERATURE_SIGN_FLAG)) : temperatureHigh);
	const u16 magnitude = (u16)(((i32)(((u16)(magnitudeHigh))) * (i32)(BYTE_SCALE)) + (i32)(((u16)(temperatureLow))));
	const f32 celsius = ((f32)(magnitude)) / TENTH_DIVISOR;

	if (isNegative) {
		return -celsius;
	}

	return celsius;
}

boolean hasValidChecksum(u8 humidityHigh, u8 humidityLow, u8 temperatureHigh, u8 temperatureLow, u8 checksum) {
	const u16 sum = (u16)((((i32)(((u16)(humidityHigh))) + (i32)(((u16)(humidityLow)))) + (i32)(((u16)(temperatureHigh)))) + (i32)(((u16)(temperatureLow))));
	return ((i32)(sum) % (i32)(BYTE_SCALE)) == ((u16)(checksum));
}

boolean isTemperatureInRange(f32 temperature) {
	return (temperature >= MINIMUM_TEMPERATURE != 0 ? temperature <= MAXIMUM_TEMPERATURE : temperature >= MINIMUM_TEMPERATURE);
}

f32 decodeHumidity(u8 humidityHigh, u8 humidityLow) {
	return ((f32)((((i32)(((u16)(humidityHigh))) * (i32)(BYTE_SCALE)) + (i32)(((u16)(humidityLow)))))) / TENTH_DIVISOR;
}

nullable<core_object::Object<SensorReading>> readSensor(core_gpio::Pin pin) {
	core_gpio::setMode(pin, core_gpio::OUTPUT);
	core_gpio::setDigital(pin, core_gpio::LOW);
	core_time::delayMicros(20000);
	core_gpio::setMode(pin, core_gpio::INPUT);
	core_time::delayMicros(50);

	if (!(waitForLevelChange(pin, core_gpio::LOW))) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}

	if (!(waitForLevelChange(pin, core_gpio::HIGH))) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}

	const nullable<u8> humidityHigh = readByte(pin);
	const nullable<u8> humidityLow = readByte(pin);
	const nullable<u8> temperatureHigh = readByte(pin);
	const nullable<u8> temperatureLow = readByte(pin);
	const nullable<u8> checksum = readByte(pin);

	if (humidityHigh.isNull) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}
	if (humidityLow.isNull) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}
	if (temperatureHigh.isNull) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}
	if (temperatureLow.isNull) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}
	if (checksum.isNull) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}

	const f32 humidity = decodeHumidity(humidityHigh.value, humidityLow.value);
	const f32 temperature = decodeTemperature(temperatureHigh.value, temperatureLow.value);

	if (!(hasValidChecksum(humidityHigh.value, humidityLow.value, temperatureHigh.value, temperatureLow.value, checksum.value))) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}

	if (!(isTemperatureInRange(temperature))) {
		return nullable<core_object::Object<SensorReading>>{ true, core_object::Object<SensorReading>::null() };
	}

	core_object::Object<SensorReading> reading = core_object::Object<SensorReading>(SensorReading{ humidity, temperature });
	return nullable<core_object::Object<SensorReading>>{ false, reading };
}

f32 getReadingValue(nullable<core_object::Object<SensorReading>> reading, Type type) {
	if (reading.isNull) {
		return EMPTY_READING_VALUE;
	}

	if (type == Type::TEMPERATURE) {
		return reading.value->temperature;
	}

	return reading.value->humidity;
}

}