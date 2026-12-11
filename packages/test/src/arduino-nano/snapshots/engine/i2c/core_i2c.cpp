#include <Arduino.h>
#include <Wire.h>
#include "core_i2c.h"

namespace core_i2c {
namespace i2c_detail {

I2CBusBody *activeSlaveBody = nullptr;

} // namespace i2c_detail
} // namespace core_i2c
