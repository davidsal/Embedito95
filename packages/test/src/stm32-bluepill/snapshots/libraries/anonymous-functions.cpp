// CORE
#include "core/time/core_time.h"
#include "core/system/core_system.h"
#include "core/type/core_type.h"

struct _buildReferenceReturn {
	i16 (*apply)(i16);
};

struct _mainReturn {
	core_string::String (*describe)(core_string::String, boolean);
};

struct _mainReturn1 {
	u32 (*read)();
};

struct _mainReturn2 {
	_mainReturn1 inner;
};

struct _shadowedReturn {
	i16 (*read)(i16);
};

struct _AnonymousObject {
	i8 x;
	i8 y;
};

struct _AnonymousObject1 {
	void (*apply)(i16);
};

i16 addOne(i16 value);
i16 addOneInferred(i16 value);
void notify(i16 value);

static i16 _e95AnonymousFunction1(i16 value);
static core_string::String _e95AnonymousFunction2(core_string::String name, boolean active);
static i16 _e95AnonymousFunction3(i16 value);
static i16 _e95AnonymousFunction4(i16 value);
static i16 _e95AnonymousFunction5(i16 value);
static void _e95AnonymousFunction6(i16 value);

core_object::Object<_AnonymousObject> origin = core_object::Object<_AnonymousObject>(_AnonymousObject{ 0, 0 });
_buildReferenceReturn moduleReference = { addOne };
_buildReferenceReturn moduleInline = { _e95AnonymousFunction4 };
_buildReferenceReturn inferredReference = { addOneInferred };
_buildReferenceReturn inferredInline = { _e95AnonymousFunction5 };
u32 (*alias)() = core_time::getMillis;
_mainReturn1 importedReader = { core_time::getMillis };
_mainReturn1 aliasReader = { alias };
i16 (*localFunctionAlias)(i16) = addOne;
_buildReferenceReturn localAliasHolder = { localFunctionAlias };
_AnonymousObject1 voidReference = { notify };
_AnonymousObject1 voidInline = { _e95AnonymousFunction6 };
_mainReturn1 shadowReader = { core_time::getMillis };

i16 addOne(i16 value) {
	return (i32)(value) + (i32)(1);
}

core_string::String describe(core_string::String name, boolean active) {
	if (active) {
		return name;
	}
	return name;
}

_buildReferenceReturn buildReference() {
	return { addOne };
}

_buildReferenceReturn buildInline() {
	return { _e95AnonymousFunction3 };
}

i16 addOneInferred(i16 value) {
	return (i32)(value) + (i32)(1);
}

void notify(i16 value) {
	if (value > (i16)(0)) {
		addOne(value);
	}
}

i16 shadowed(i16 (*millis)(i16)) {
	_shadowedReturn shadowInner = { millis };
	return shadowInner.read(millis(1));
}

void blockShadow() {
	if ((i64)(core_time::getMillis()) > (i64)(0)) {
		i16 (*getMillis)(i16) = addOne;
		_buildReferenceReturn blockReader = { getMillis };
		blockReader.apply(1);
	}
	core_time::getMillis();
}

void shadowCall(void (*getMillis)(i16)) {
	getMillis(1);
	return;
}

static i16 _e95AnonymousFunction1(i16 value) {
	return (i32)(value) * (i32)(2);
}
static core_string::String _e95AnonymousFunction2(core_string::String name, boolean active) {
	if (active) {
	return name;
}
	return name;
}
static i16 _e95AnonymousFunction3(i16 value) {
	return (i32)(value) * (i32)(2);
}
static i16 _e95AnonymousFunction4(i16 value) {
	return (i32)(value) + (i32)(2);
}
static i16 _e95AnonymousFunction5(i16 value) {
	return (i32)(value) * (i32)(3);
}
static void _e95AnonymousFunction6(i16 value) {
	if (value > (i16)(0)) {
	addOne(value);
}
}

int main() {
	// SETUP
	initializeSystemClock();

	// MAIN
	_buildReferenceReturn inlineAdder = { _e95AnonymousFunction1 };
	_buildReferenceReturn referenceAdder = { addOne };
	inlineAdder.apply(3);
	referenceAdder.apply(4);
	_mainReturn inlineDescriber = { _e95AnonymousFunction2 };
	_mainReturn referenceDescriber = { describe };
	inlineDescriber.describe("inline", true);
	referenceDescriber.describe("reference", false);

	moduleReference.apply(5);
	moduleInline.apply(6);
	buildReference().apply(7);
	buildInline().apply(8);

	addOne(((i32)(origin->x) + (i32)(origin->y)));
	inferredReference.apply(9);
	inferredInline.apply(10);
	importedReader.read();
	aliasReader.read();
	localAliasHolder.apply(13);
	_mainReturn1 localReader = { core_time::getMillis };
	localReader.read();
	u32 (*localAlias)() = core_time::getMillis;
	_mainReturn1 localAliasReader = { localAlias };
	localAliasReader.read();
	_mainReturn2 nestedReader = { { core_time::getMillis } };
	nestedReader.inner.read();
	shadowReader.read();
	blockShadow();
	shadowed(addOne);
	shadowCall(notify);
	core_time::getMillis();
	voidReference.apply(11);
	voidInline.apply(12);
}
