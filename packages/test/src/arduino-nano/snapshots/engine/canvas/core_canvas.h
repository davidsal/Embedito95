#ifndef _E95_CANVAS_H
#define _E95_CANVAS_H

#include <Arduino.h>
#include <avr/pgmspace.h>

namespace core_canvas {

#define _E95_GLYPH_WIDTH 5
#define _E95_FONT_FIRST_CHAR 0x20
#define _E95_FONT_LAST_CHAR 0x7E

// Single definition lives in core_canvas.cpp so every translation unit that
// includes this header shares one copy in flash instead of its own.
extern const u8 FONT_5X7[(_E95_FONT_LAST_CHAR - _E95_FONT_FIRST_CHAR + 1)][_E95_GLYPH_WIDTH] PROGMEM;

inline u8 getGlyphColumn(char character, u8 columnIndex) {
	if (columnIndex >= _E95_GLYPH_WIDTH) {
		return 0;
	}
	if (character < _E95_FONT_FIRST_CHAR || character > _E95_FONT_LAST_CHAR) {
		return 0;
	}
	return pgm_read_byte(&FONT_5X7[character - _E95_FONT_FIRST_CHAR][columnIndex]);
}

} // namespace core_canvas

#endif
