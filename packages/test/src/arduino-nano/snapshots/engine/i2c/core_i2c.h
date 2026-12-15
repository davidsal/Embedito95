#ifndef _E95_I2C_H
#define _E95_I2C_H

#include <Arduino.h>
#include <Wire.h>
#include <core_type.h>
#include <core_array.h>
#include <core_memory.h>

namespace core_i2c {

// Shared I2C transaction rules, platform-agnostic.
// Single source of truth, inlined into each platform's I2C implementation
// through the `_e95_replace_i2cCommon` marker. It is self-contained (only
// `<stdint.h>` types) so the host can compile and exercise it directly in
// runtime-tests/i2c-arduino-config.test.cpp against a fake bus.
//
// The transaction capacity is the same on every target: a write transaction
// holds at most 32 bytes, so a program that queues more sees the same
// `DATA_TOO_LONG` result regardless of the platform that runs it.

namespace i2c_detail {

const uint8_t TRANSACTION_CAPACITY = 32;

// The slave response buffer mirrors the platform bus buffer: a response larger
// than this is truncated to the bytes the bus can hold.
const uint8_t RESPONSE_CAPACITY = 32;

} // namespace i2c_detail

// Result of ending a write transaction. The numeric codes are part of the
// public contract and are the same on every target.
typedef enum : uint8_t {
	OK = 0,
	DATA_TOO_LONG = 1,
	ADDRESS_NACK = 2,
	DATA_NACK = 3,
	OTHER = 4
} I2CStatus;

struct I2CBusBody {
	TwoWire *handle;
	u8 sda;
	u8 scl;
	u8 writeAddress = 0;
	u8 writeLength = 0;
	bool writeActive = false;
	bool writeOverflowed = false;
	void (*receiveHandler)() = nullptr;
	void (*requestHandler)() = nullptr;
	u8 responseBuffer[i2c_detail::RESPONSE_CAPACITY] = {};
	u8 responseLength = 0;
	bool requestActive = false;
};

namespace i2c_detail {

// The platform registers one C callback per bus, but the callback receives no
// bus argument. Only one bus can listen as a slave at a time, so the most
// recently configured bus owns the dispatch.
extern I2CBusBody *activeSlaveBody;

inline void dispatchReceive(int count) {
	(void)count;
	if (activeSlaveBody == nullptr || activeSlaveBody->receiveHandler == nullptr) {
		return;
	}
	activeSlaveBody->receiveHandler();
}

inline void dispatchRequest() {
	if (activeSlaveBody == nullptr) {
		return;
	}
	I2CBusBody *body = activeSlaveBody;
	body->responseLength = 0;
	body->requestActive = true;
	if (body->requestHandler != nullptr) {
		body->requestHandler();
	}
	for (u8 index = 0; index < body->responseLength; index++) {
		body->handle->write(body->responseBuffer[index]);
	}
	body->requestActive = false;
}

} // namespace i2c_detail

namespace i2c_detail {

// The platform end-transmission codes share the order of I2CStatus, so any
// code past the last documented one collapses to OTHER.
inline I2CStatus resolveArduinoStatus(u8 rawStatus) {
	if (rawStatus > (u8)I2CStatus::OTHER) {
		return I2CStatus::OTHER;
	}
	return (I2CStatus)rawStatus;
}

} // namespace i2c_detail

// An I2CBus obtained from an unknown selector is inactive: it owns no body,
// `isValid()` reports false, and every method below is a safe no-op. This keeps
// a selector outside the I2C enum from dereferencing an empty handle.
class I2CBus {
public:
	I2CBus() : body_() {}

	I2CBus(TwoWire &handle, u8 sda, u8 scl) {
		this->body_ = core_mem::Ref<I2CBusBody>::emplace();
		this->body_->handle = &handle;
		this->body_->sda = sda;
		this->body_->scl = scl;
	}

	bool isValid() const {
		return body_.hasValue();
	}

	void initialize() const {
		if (!isValid()) {
			return;
		}
#if defined(ARDUINO_ARCH_ESP32)
		body_->handle->begin(body_->sda, body_->scl);
#else
		body_->handle->begin();
#endif
	}

	void setClock(u32 frequency) const {
		if (!isValid()) {
			return;
		}
		body_->handle->setClock(frequency);
	}

	void close() const {
		if (!isValid()) {
			return;
		}
		body_->writeActive = false;
		body_->writeLength = 0;
		body_->writeOverflowed = false;
		body_->receiveHandler = nullptr;
		body_->requestHandler = nullptr;
		body_->responseLength = 0;
		body_->requestActive = false;
		if (i2c_detail::activeSlaveBody == body_.pointer()) {
			i2c_detail::activeSlaveBody = nullptr;
		}
		body_->handle->end();
	}

	void beginWrite(u8 address) const {
		if (!isValid()) {
			return;
		}
		body_->writeAddress = address;
		body_->writeLength = 0;
		body_->writeOverflowed = false;
		body_->writeActive = true;
		body_->handle->beginTransmission(address);
	}

	void sendByte(u8 value) const {
		if (!isValid()) {
			return;
		}
		if (!body_->writeActive) {
			return;
		}
		if (body_->writeLength >= i2c_detail::TRANSACTION_CAPACITY) {
			body_->writeOverflowed = true;
			return;
		}
		body_->handle->write(value);
		body_->writeLength = body_->writeLength + 1;
	}

	I2CStatus endWrite() const {
		if (!isValid()) {
			return I2CStatus::OTHER;
		}
		if (!body_->writeActive) {
			return I2CStatus::OTHER;
		}
		body_->writeActive = false;
		const u8 rawStatus = (u8)body_->handle->endTransmission();
		if (body_->writeOverflowed) {
			return I2CStatus::DATA_TOO_LONG;
		}
		return i2c_detail::resolveArduinoStatus(rawStatus);
	}

	void write(u8 address, const core_array::Array<u8> &data) const {
		beginWrite(address);
		for (u16 index = 0; index < data.length(); index++) {
			sendByte(data[index]);
		}
		endWrite();
	}

	u8 requestFrom(u8 address, u8 quantity) const {
		if (!isValid()) {
			return 0;
		}
		return (u8)body_->handle->requestFrom(address, quantity);
	}

	u8 read() const {
		if (!isValid()) {
			return 0;
		}
		return (u8)body_->handle->read();
	}

	u8 available() const {
		if (!isValid()) {
			return 0;
		}
		return (u8)body_->handle->available();
	}

	void initializeSlave(u8 address) const {
		if (!isValid()) {
			return;
		}
		body_->handle->begin(address);
		body_->handle->onReceive(i2c_detail::dispatchReceive);
		body_->handle->onRequest(i2c_detail::dispatchRequest);
		body_->responseLength = 0;
		body_->requestActive = false;
		i2c_detail::activeSlaveBody = body_.pointer();
	}

	void onReceive(void (*handler)()) const {
		if (!isValid()) {
			return;
		}
		body_->receiveHandler = handler;
		body_->handle->onReceive(i2c_detail::dispatchReceive);
		i2c_detail::activeSlaveBody = body_.pointer();
	}

	void onRequest(void (*handler)()) const {
		if (!isValid()) {
			return;
		}
		body_->requestHandler = handler;
		body_->handle->onRequest(i2c_detail::dispatchRequest);
		i2c_detail::activeSlaveBody = body_.pointer();
	}

	void sendResponse(const core_array::Array<u8> &data) const {
		if (!isValid()) {
			return;
		}
		if (!body_->requestActive) {
			return;
		}
		for (u16 index = 0; index < data.length(); index++) {
			if (body_->responseLength >= i2c_detail::RESPONSE_CAPACITY) {
				return;
			}
			body_->responseBuffer[body_->responseLength] = data[index];
			body_->responseLength = body_->responseLength + 1;
		}
	}

	inline bool operator==(const I2CBus &other) const {
		if (!body_.hasValue() && !other.body_.hasValue()) {
			return true;
		}
		if (!body_.hasValue() || !other.body_.hasValue()) {
			return false;
		}
		return (
			body_->handle == other.body_->handle &&
			body_->sda == other.body_->sda &&
			body_->scl == other.body_->scl
		);
	}

	inline bool operator!=(const I2CBus &other) const {
		return !(*this == other);
	}

private:
	mutable core_mem::Ref<I2CBusBody> body_;
};

typedef enum : u8 {
	I2C_1 = 1
} I2C;


inline I2CBus getI2C(I2C selector) {
	switch (selector) {
		case I2C::I2C_1: {
			static I2CBus bus(Wire, A4, A5);
			return bus;
		}
		default:
			// An unknown selector yields an inactive handle (isValid() reports false).
			return I2CBus();
	}
}

} // namespace core_i2c

#endif
