#include <stdint.h>
#include <stdlib.h>
#include <avr/pgmspace.h>
#include "core_system.h"

extern unsigned int __heap_start;
extern void *__brkval;

namespace core_system {

_e95_replace_freeHeapType getFreeHeap() {
	char top;
	char *heapTop = __brkval ? (char *)__brkval : (char *)&__heap_start;
	uintptr_t stackAddress = reinterpret_cast<uintptr_t>(&top);
	uintptr_t heapAddress = reinterpret_cast<uintptr_t>(heapTop);
	return stackAddress > heapAddress ? stackAddress - heapAddress : 0;
}

}
