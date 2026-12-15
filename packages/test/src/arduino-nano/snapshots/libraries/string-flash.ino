// CORE
#include <core_gpio.h>
#include <core_async.h>
#include <core_time.h>
#include <core_system.h>
#include <core_type.h>
// MODULES
#include <mod_async_task.h>

struct _AnimateTextAsyncTask {
	i16 offset;
	u16 textLength;
	u8 fromIndex;
	u8 fromCharAt;
	u8 fromGetCharacter;
	u8 output;
	u32 childSleepMilliseconds;
	u32 childSleepStart;
};

const core_gpio::Pin TEXT_PIN = core_gpio::Pin::PIN_3;
const i8 TICK_INTERVAL = 10;
_E95_FLASH_STRING(text, "Embedito95 ");

u8 readFromIndex(u16 index) {
	return (u8)(text[index]);
}

u8 readFromCharAt(u16 index) {
	return (u8)(text.charAt(index));
}

u8 readFromGetCharacter(u16 index) {
	return (u8)(text.getCharacter(index));
}

core_object::Object<mod_async_task::_AsyncTaskItem> _animateTextAsyncAdd(boolean isChild) {
	core_object::Object<_AnimateTextAsyncTask> task = core_object::Object<_AnimateTextAsyncTask>(_AnimateTextAsyncTask{ 0, 0, 0, 0, 0, 0, 0, 0 });
	return mod_async_task::_addAsyncTask(task, mod_async_task::_AsyncTask::ANIMATE_TEXT, isChild);
}

void _animateTextAsyncHandler(core_object::Object<mod_async_task::_AsyncTaskItem> item) {
	_AnimateTextAsyncTask* task = (_AnimateTextAsyncTask*)(item->task.value.pointer());

	switch (item->step) {
		case 0:
			task->offset = 0;
			item->step = 1;
			break;
		case 1:
			task->textLength = text.length();
			task->fromIndex = readFromIndex(task->offset);
			task->fromCharAt = readFromCharAt(task->offset);
			task->fromGetCharacter = readFromGetCharacter(task->offset);
			task->output = (task->fromIndex == task->fromCharAt && task->fromIndex == task->fromGetCharacter) ? task->fromIndex : 0;
			core_gpio::setAnalog(TEXT_PIN, task->output);
			task->offset = task->offset + (i16)(1);
			if ((i32)(task->offset) >= (i32)(task->textLength)) {
				task->offset = 0;
			}
			task->childSleepMilliseconds = TICK_INTERVAL;
			task->childSleepStart = core_time::getMillis();
			item->step = 2;
			break;
		case 2:
			if (!(core_time::hasElapsed(task->childSleepStart, task->childSleepMilliseconds))) {
				return;
			}
			item->step = 1;
			break;
		default:
			break;
	}
}

void setup() {
	// SETUP
	core_gpio::setMode(TEXT_PIN, core_gpio::OUTPUT);

	// MAIN
	_animateTextAsyncAdd(false);
	core_object::Object<mod_async_task::_AsyncHandlers> handlers = core_object::Object<mod_async_task::_AsyncHandlers>(mod_async_task::_AsyncHandlers{ _animateTextAsyncHandler });
	mod_async_task::_asyncEventLoop(handlers);
}

void loop() {
}
