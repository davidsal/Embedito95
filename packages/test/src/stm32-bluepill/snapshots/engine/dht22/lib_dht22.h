#ifndef LIB_DHT22_H
#define LIB_DHT22_H

// CORE
#include "../../core/serial/core_serial.h"
#include "../../core/gpio/core_gpio.h"
#include "../../core/time/core_time.h"
#include "../../core/system/core_system.h"
#include "../../core/type/core_type.h"

namespace lib_dht22 {

typedef enum : u8 {
	TEMPERATURE,
	HUMIDITY
} Type;

struct Dht22Sensor {
	core_gpio::Pin pin;
	f32 lastTemperature;
	f32 lastHumidity;
	u32 lastFetch;
};

struct SensorReading {
	f32 humidity;
	f32 temperature;
};

nullable<f32> getTemperature(core_object::Object<Dht22Sensor> &self);
nullable<f32> getHumidity(core_object::Object<Dht22Sensor> &self);
nullable<f32> getReading(core_object::Object<Dht22Sensor> &self, Type type);
core_object::Object<Dht22Sensor> getSensor(core_gpio::Pin pin);
boolean waitForLevelChange(core_gpio::Pin pin, core_gpio::DigitalLevel level);
nullable<u8> readByte(core_gpio::Pin pin);
f32 decodeTemperature(u8 temperatureHigh, u8 temperatureLow);
boolean hasValidChecksum(u8 humidityHigh, u8 humidityLow, u8 temperatureHigh, u8 temperatureLow, u8 checksum);
boolean isTemperatureInRange(f32 temperature);
f32 decodeHumidity(u8 humidityHigh, u8 humidityLow);
nullable<core_object::Object<SensorReading>> readSensor(core_gpio::Pin pin);
f32 getReadingValue(nullable<core_object::Object<SensorReading>> reading, Type type);

const u32 READ_INTERVAL_MICROS = 2000000;
const u32 READ_TIMEOUT_MICROS = 10000;
const u16 BYTE_SCALE = 256;
const f32 TENTH_DIVISOR = 10;
const f32 EMPTY_READING_VALUE = 0;
const u8 TEMPERATURE_SIGN_FLAG = 128;
const f32 MINIMUM_TEMPERATURE = -40;
const f32 MAXIMUM_TEMPERATURE = 80;

}

#endif