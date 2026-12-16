// CORE
#include "core/gpio/core_gpio.h"
#include "core/async/core_async.h"
#include "core/time/core_time.h"
#include "core/system/core_system.h"
#include "core/type/core_type.h"
// MODULES
#include "modules/async_task/mod_async_task.h"

struct Box {
	core_array::Array<core_string::String> names;
};

struct _AnimateTextAsyncTask {
	i32 offset;
	u16 textLength;
	u8 fromIndex;
	u8 fromCharAt;
	u8 fromGetCharacter;
	u8 output;
	u32 childSleepMilliseconds;
	u32 childSleepStart;
};

inline void _e95Trace_Box(void *box, core_mem::TraceVisitor visit) {
	core_mem::RefBox<Box> *typed = (core_mem::RefBox<Box> *)box;
	Box *value = &typed->value;
	value->names.traceChild(visit);
}

namespace core_mem {
template <>
struct TypeInfoOf<Box> {
	static const TypeInfo *get() noexcept {
		static const TypeInfo typeInfo = {
			&destroyRefBox<Box>,
			&_e95Trace_Box,
		};
		return &typeInfo;
	}
};
} // namespace core_mem

const core_gpio::Pin TEXT_PIN = core_gpio::Pin::PIN_B9;
const i8 TICK_INTERVAL = 10;
_E95_FLASH_STRING(text, "Embedito95 ");
core_object::Object<Box> box = core_object::Object<Box>(Box{ core_array::Array<core_string::String>(core_string::String(text), core_string::String("x")) });
core_object::Object<Box> literalBox = core_object::Object<Box>(Box{ core_array::Array<core_string::String>(core_string::String("y"), core_string::String("z")) });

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
			task->offset = task->offset + (i32)(1);
			if (task->offset >= (i32)(task->textLength)) {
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

int main() {
	// SETUP
	initializeSystemClock();
	core_gpio::setMode(TEXT_PIN, core_gpio::OUTPUT);
	if ((box->names.length() == 0 || literalBox->names.length() == 0)) {
		core_gpio::setMode(TEXT_PIN, core_gpio::OUTPUT);
	}

	// MAIN
	_animateTextAsyncAdd(false);
	core_object::Object<mod_async_task::_AsyncHandlers> handlers = core_object::Object<mod_async_task::_AsyncHandlers>(mod_async_task::_AsyncHandlers{ _animateTextAsyncHandler });
	mod_async_task::_asyncEventLoop(handlers);
}
