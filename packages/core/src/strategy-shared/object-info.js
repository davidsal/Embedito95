// A named object type's info carries its data `fields` and its `methods`. A
// CALLBACK RECORD (0 data fields, >=1 method) is the one shape whose value is a
// handle whose methods are function-pointer MEMBERS rather than free functions,
// so the "has data fields" distinction is consulted in several renderers and in
// the object-handle fixpoint. Keep the predicate in one place.
export const hasDataFields = (objectInfo) => {
	return Object.keys(objectInfo?.fields ?? {}).length > 0;
};

// A shared closure WITH captured state keeps its methods as free functions over
// `Object<T> &self`. Every other named type - a callback record, or a plain
// type that only declares function signatures - stores its methods as
// function-pointer MEMBERS of the struct, so calls go through the slot
// (`p->sum(args)`) instead of a free function (`sum(p, args)`).
export const usesFreeObjectMethods = (objectInfo) => {
	return Boolean(objectInfo?.isClosureClass && hasDataFields(objectInfo));
};

// True when a named type's declared methods are function-pointer MEMBERS (a
// writable slot) rather than free functions over the handle.
export const hasFunctionPointerMethods = (objectInfo) => {
	return (
		Object.keys(objectInfo?.methods ?? {}).length > 0 &&
		!usesFreeObjectMethods(objectInfo)
	);
};
