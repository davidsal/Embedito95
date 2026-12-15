#ifndef _E95_SPI_H
#define _E95_SPI_H

#include <Arduino.h>
#include <SPI.h>
#include <core_type.h>
#include <core_array.h>
#include <core_memory.h>

namespace core_spi {

// Shared SPI helpers, platform-agnostic.
// Single source of truth, inlined into each platform's SPI implementation
// through the `_e95_replace_spiCommon` marker. It is self-contained (only
// `<stdint.h>` types) so the host can compile and exercise it directly in
// runtime-tests/spi-transfer.test.cpp against a fake bus.
//
// Four pieces live here:
//   - the divisor set the bus clock API accepts (same unit on every target);
//   - the transaction depth cap, shared so every target rejects the same extra
//     nesting level;
//   - the buffer-transfer loop, which walks the outgoing buffer through
//     `bus.transfer(byte)` and, when `received` is not null, collects the bytes
//     read back position by position. Passing a null `received` discards them,
//     so the very same loop backs both the buffer transfer and the plain write
//     without duplicating the iteration;
//   - the word-transfer helper, which splits a 16-bit value into two bytes and
//     reassembles the received bytes following the configured bit order.

namespace spi_detail {

const uint16_t CLOCK_DIVISOR_2 = 2;
const uint16_t CLOCK_DIVISOR_4 = 4;
const uint16_t CLOCK_DIVISOR_8 = 8;
const uint16_t CLOCK_DIVISOR_16 = 16;
const uint16_t CLOCK_DIVISOR_32 = 32;
const uint16_t CLOCK_DIVISOR_64 = 64;
const uint16_t CLOCK_DIVISOR_128 = 128;
const uint16_t CLOCK_DIVISOR_256 = 256;

const uint8_t TRANSACTION_DEPTH_CAPACITY = 2;

const uint16_t WORD_LOW_BYTE_MASK = 0x00FF;
const uint8_t BYTE_BIT_COUNT = 8;

template <typename BusType, typename BufferType>
void transferBytes(const BusType &bus, const BufferType &input, BufferType *received) {
	for (uint16_t index = 0; index < input.length(); index++) {
		const uint8_t result = bus.transfer(input[index]);
		if (received != nullptr) {
			received->push(result);
		}
	}
}

// Sends the two bytes of `value` and reassembles the two received bytes with
// the same significance: most-significant byte first, or least-significant byte
// first, matching the order the bus uses for each byte's bits.
template <typename BusType>
uint16_t transferWord(const BusType &bus, uint16_t value, bool isLeastSignificantBitFirst) {
	const uint8_t lowByte = (uint8_t)(value & WORD_LOW_BYTE_MASK);
	const uint8_t highByte = (uint8_t)(value >> BYTE_BIT_COUNT);

	if (isLeastSignificantBitFirst) {
		const uint8_t receivedLowByte = bus.transfer(lowByte);
		const uint8_t receivedHighByte = bus.transfer(highByte);
		return (uint16_t)(((uint16_t)receivedHighByte << BYTE_BIT_COUNT) | receivedLowByte);
	}

	const uint8_t receivedHighByte = bus.transfer(highByte);
	const uint8_t receivedLowByte = bus.transfer(lowByte);
	return (uint16_t)(((uint16_t)receivedHighByte << BYTE_BIT_COUNT) | receivedLowByte);
}

} // namespace spi_detail

typedef enum : u8 {
	MSB_FIRST = 0,
	LSB_FIRST = 1
} SpiBitOrder;

typedef enum : u8 {
	MODE_0 = 0,
	MODE_1 = 1,
	MODE_2 = 2,
	MODE_3 = 3
} SpiClockMode;

namespace spi_detail {

// Maps the bus divisor to the AVR divider selector the SPI library expects.
// The AVR prescaler has no divisor above 128.
inline u8 resolveClockDivider(u16 divider) {
	switch (divider) {
		case CLOCK_DIVISOR_2: {
			return SPI_CLOCK_DIV2;
		}
		case CLOCK_DIVISOR_8: {
			return SPI_CLOCK_DIV8;
		}
		case CLOCK_DIVISOR_16: {
			return SPI_CLOCK_DIV16;
		}
		case CLOCK_DIVISOR_32: {
			return SPI_CLOCK_DIV32;
		}
		case CLOCK_DIVISOR_64: {
			return SPI_CLOCK_DIV64;
		}
		case CLOCK_DIVISOR_128: {
			return SPI_CLOCK_DIV128;
		}
		default: {
			return SPI_CLOCK_DIV4;
		}
	}
}

inline u8 resolveBitOrder(SpiBitOrder order) {
	if (order == SpiBitOrder::MSB_FIRST) {
		return MSBFIRST;
	}
	return LSBFIRST;
}

inline u8 resolveClockMode(SpiClockMode mode) {
	switch (mode) {
		case SpiClockMode::MODE_1: {
			return SPI_MODE1;
		}
		case SpiClockMode::MODE_2: {
			return SPI_MODE2;
		}
		case SpiClockMode::MODE_3: {
			return SPI_MODE3;
		}
		default: {
			return SPI_MODE0;
		}
	}
}

} // namespace spi_detail

struct SpiSavedSettings {
	u16 clockDivider;
	SpiClockMode clockMode;
	SpiBitOrder bitOrder;
};

struct SpiBusBody {
	SPIClass *handle;
	u16 clockDivider = spi_detail::CLOCK_DIVISOR_4;
	SpiClockMode clockMode = SpiClockMode::MODE_0;
	SpiBitOrder bitOrder = SpiBitOrder::MSB_FIRST;
	u8 transactionDepth = 0;
	SpiSavedSettings savedSettings[spi_detail::TRANSACTION_DEPTH_CAPACITY] = {};
};

// An SpiBus obtained from an unknown selector is inactive: it owns no body,
// `isValid()` reports false, and every method below is a safe no-op. This keeps
// a selector outside the SPI enum from dereferencing an empty handle.
class SpiBus {
public:
	SpiBus() : body_() {}

	SpiBus(SPIClass &handle) {
		this->body_ = core_mem::Ref<SpiBusBody>::emplace();
		this->body_->handle = &handle;
	}

	bool isValid() const {
		return body_.hasValue();
	}

	void initialize() const {
		if (!isValid()) {
			return;
		}
		body_->handle->begin();
		applyDefaultConfiguration();
	}

	void close() const {
		if (!isValid()) {
			return;
		}
		body_->handle->end();
		applyDefaultConfiguration();
	}

	void setClockDivider(u16 divider) const {
		if (!isValid()) {
			return;
		}
		body_->clockDivider = divider;
		body_->handle->setClockDivider(spi_detail::resolveClockDivider(divider));
	}

	void setBitOrder(SpiBitOrder order) const {
		if (!isValid()) {
			return;
		}
		body_->bitOrder = order;
		body_->handle->setBitOrder(spi_detail::resolveBitOrder(order));
	}

	void setClockMode(SpiClockMode mode) const {
		if (!isValid()) {
			return;
		}
		body_->clockMode = mode;
		body_->handle->setDataMode(spi_detail::resolveClockMode(mode));
	}

	void beginTransaction(u16 clockDivider, SpiClockMode mode, SpiBitOrder bitOrder) const {
		if (!isValid()) {
			return;
		}
		if (body_->transactionDepth >= spi_detail::TRANSACTION_DEPTH_CAPACITY) {
			return;
		}
		SpiSavedSettings &saved = body_->savedSettings[body_->transactionDepth];
		saved.clockDivider = body_->clockDivider;
		saved.clockMode = body_->clockMode;
		saved.bitOrder = body_->bitOrder;
		body_->transactionDepth++;
		setClockDivider(clockDivider);
		setClockMode(mode);
		setBitOrder(bitOrder);
	}

	void endTransaction() const {
		if (!isValid()) {
			return;
		}
		if (body_->transactionDepth == 0) {
			return;
		}
		body_->transactionDepth--;
		const SpiSavedSettings &saved = body_->savedSettings[body_->transactionDepth];
		setClockDivider(saved.clockDivider);
		setClockMode(saved.clockMode);
		setBitOrder(saved.bitOrder);
	}

	u8 transfer(u8 data) const {
		if (!isValid()) {
			return 0;
		}
		return (u8)body_->handle->transfer(data);
	}

	u16 transfer16(u16 value) const {
		if (!isValid()) {
			return 0;
		}
		return spi_detail::transferWord(
			*this,
			value,
			body_->bitOrder == SpiBitOrder::LSB_FIRST);
	}

	core_array::Array<u8> transferBuffer(const core_array::Array<u8> &data) const {
		core_array::Array<u8> received;
		if (!isValid()) {
			return received;
		}
		spi_detail::transferBytes(*this, data, &received);
		return received;
	}

	void write(const core_array::Array<u8> &data) const {
		if (!isValid()) {
			return;
		}
		core_array::Array<u8> *discard = nullptr;
		spi_detail::transferBytes(*this, data, discard);
	}

	inline bool operator==(const SpiBus &other) const {
		if (!body_.hasValue() && !other.body_.hasValue()) {
			return true;
		}
		if (!body_.hasValue() || !other.body_.hasValue()) {
			return false;
		}
		return body_->handle == other.body_->handle;
	}

	inline bool operator!=(const SpiBus &other) const {
		return !(*this == other);
	}

private:
	// begin()/end() only toggle the peripheral enable bit (SPE); they leave the
	// clock divider, clock mode and bit order in SPCR untouched. Reapply the
	// defaults through the same setters so the hardware and the tracked copy
	// stay in sync; otherwise a later transaction saves stale tracked values.
	void applyDefaultConfiguration() const {
		setClockDivider(spi_detail::CLOCK_DIVISOR_4);
		setClockMode(SpiClockMode::MODE_0);
		setBitOrder(SpiBitOrder::MSB_FIRST);
		body_->transactionDepth = 0;
	}

	// The handle is logically immutable; its payload holds the live bus state
	// (tracked settings and transaction stack), mutated by the const methods.
	mutable core_mem::Ref<SpiBusBody> body_;
};

typedef enum : u8 {
	SPI_1 = 1
} SPI;


inline SpiBus getSPI(SPI selector) {
	switch (selector) {
		case SPI::SPI_1: {
			static SpiBus bus(::SPI);
			return bus;
		}
		default:
			// An unknown selector yields an inactive handle (isValid() reports false).
			return SpiBus();
	}
}

} // namespace core_spi

#endif
