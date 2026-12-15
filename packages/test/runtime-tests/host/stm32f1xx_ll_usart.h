#ifndef _E95_RUNTIME_HOST_STM32F1XX_LL_USART_H
#define _E95_RUNTIME_HOST_STM32F1XX_LL_USART_H
// Host stand-in for the STM32F1 LL USART header. It models the register slice
// the generated `core_serial.cpp` touches so the serial handle identity check
// can compile and run on the host. Transfer flags report an idle transmitter so
// the synchronous send helpers never spin in a host test.
#include <stdint.h>

struct USART_TypeDef {
	uint32_t CR1;
	uint32_t CR2;
	uint32_t CR3;
	uint32_t BRR;
	uint32_t SR;
	uint32_t DR;
};

inline USART_TypeDef e95Usart1Registers = {};
inline USART_TypeDef e95Usart2Registers = {};
inline USART_TypeDef e95Usart3Registers = {};

#define USART1 (&e95Usart1Registers)
#define USART2 (&e95Usart2Registers)
#define USART3 (&e95Usart3Registers)

static const uint32_t LL_USART_DATAWIDTH_8B = 0x00000000UL;
static const uint32_t LL_USART_STOPBITS_1 = 0x00000000UL;
static const uint32_t LL_USART_PARITY_NONE = 0x00000000UL;
static const uint32_t LL_USART_DIRECTION_TX_RX = 0x0000000CUL;

inline void LL_USART_SetBaudRate(
	USART_TypeDef *usart,
	uint32_t clock,
	uint32_t baudRate) {
	(void)usart;
	(void)clock;
	(void)baudRate;
}

inline void LL_USART_SetDataWidth(USART_TypeDef *usart, uint32_t dataWidth) {
	(void)usart;
	(void)dataWidth;
}

inline void LL_USART_SetStopBitsLength(USART_TypeDef *usart, uint32_t bits) {
	(void)usart;
	(void)bits;
}

inline void LL_USART_SetParity(USART_TypeDef *usart, uint32_t parity) {
	(void)usart;
	(void)parity;
}

inline void LL_USART_SetTransferDirection(
	USART_TypeDef *usart,
	uint32_t direction) {
	(void)usart;
	(void)direction;
}

inline void LL_USART_Enable(USART_TypeDef *usart) {
	(void)usart;
}

inline void LL_USART_Disable(USART_TypeDef *usart) {
	(void)usart;
}

inline uint32_t LL_USART_IsActiveFlag_RXNE(const USART_TypeDef *usart) {
	(void)usart;
	return 0;
}

inline uint32_t LL_USART_IsActiveFlag_TXE(const USART_TypeDef *usart) {
	(void)usart;
	return 1;
}

inline uint32_t LL_USART_IsActiveFlag_TC(const USART_TypeDef *usart) {
	(void)usart;
	return 1;
}

inline uint8_t LL_USART_ReceiveData8(const USART_TypeDef *usart) {
	(void)usart;
	return 0;
}

inline void LL_USART_TransmitData8(USART_TypeDef *usart, uint8_t data) {
	(void)usart;
	(void)data;
}

#endif
