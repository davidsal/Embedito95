import { AST_NODE } from "../constants.js";
import { LOCATION_PROPERTY, NARROWING_PATH_SEPARATOR } from "./narrowing.js";
import { getNonNullableType } from "./types.js";

export const locWithin = (location, regionLocation) => {
	if (!location?.start || !regionLocation?.start) {
		return false;
	}
	const start = location.start;
	const end = location.end ?? location.start;
	const regionStart = regionLocation.start;
	const regionEnd = regionLocation.end ?? regionLocation.start;

	if (start.line < regionStart.line || start.line > regionEnd.line) {
		return false;
	}
	if (start.line === regionStart.line && start.column < regionStart.column) {
		return false;
	}
	if (end.line === regionEnd.line && end.column > regionEnd.column) {
		return false;
	}
	return true;
};

export const isNarrowedAt = (name, location, regions) => {
	return regions.some((region) => {
		if (region.name !== name || !locWithin(location, region.loc)) {
			return false;
		}
		if (isInsideShadow(location, region.shadows)) {
			return false;
		}
		return !isInsideBarrier(location, region.barriers);
	});
};

// A member path narrowed in an outer scope must not leak into a nested
// function/callback: the closure may see a different receiver (a shadowing
// parameter) and runs at a different time. Regions therefore record the nested
// function ranges they contain as barriers, and a use inside one stays
// unnarrowed. The narrowing resumes after the callback.
const isInsideBarrier = (location, barriers) => {
	if (!location?.start || !barriers?.length) {
		return false;
	}
	const pointLocation = { start: location.start, end: location.start };
	return barriers.some((barrier) => {
		return locWithin(pointLocation, barrier);
	});
};

const collectFunctionExpressionRanges = (node, ranges) => {
	if (!node || typeof node !== "object") {
		return ranges;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectFunctionExpressionRanges(item, ranges);
		}
		return ranges;
	}
	if (node.type === AST_NODE.functionExpression && node.loc) {
		ranges.push(node.loc);
	}
	for (const [key, value] of Object.entries(node)) {
		if (key === LOCATION_PROPERTY) {
			continue;
		}
		collectFunctionExpressionRanges(value, ranges);
	}
	return ranges;
};

export const attachNestedFunctionBarriers = (regions, ast) => {
	const hasMemberRegions = regions.some((region) => {
		return region.name.includes(NARROWING_PATH_SEPARATOR);
	});
	if (!hasMemberRegions) {
		return regions;
	}
	const functionRanges = collectFunctionExpressionRanges(ast, []);
	for (const region of regions) {
		if (!region.name.includes(NARROWING_PATH_SEPARATOR)) {
			continue;
		}
		const barriers = functionRanges.filter((range) => {
			return locWithin(range, region.loc);
		});
		if (barriers.length > 0) {
			region.barriers = barriers;
		}
	}
	return regions;
};

// Narrows an already-resolved type when the given key is inside a narrowing
// region. Works for identifiers (`variableTypes.resolve`) and member paths
// (the caller resolved the field type from its receiver).
export const resolveNarrowedType = (type, key, location, regions) => {
	if (type && key && regions && isNarrowedAt(key, location, regions)) {
		return getNonNullableType(type);
	}
	return type;
};

export const resolveNarrowedTypeAt = (
	variableTypes,
	narrowingRegions,
	name,
	location,
) => {
	const resolvedType = variableTypes.resolve(name, location);
	return resolveNarrowedType(resolvedType, name, location, narrowingRegions);
};

export const createNarrowedTypeResolver = (variableTypes, narrowingRegions) => {
	const resolveNarrowedTypeAtLocation = (name, location) => {
		return resolveNarrowedTypeAt(
			variableTypes,
			narrowingRegions,
			name,
			location,
		);
	};
	return resolveNarrowedTypeAtLocation;
};

export const isInsideShadow = (location, shadows) => {
	if (!location?.start || !shadows?.length) {
		return false;
	}
	const pointLocation = { start: location.start, end: location.start };
	return shadows.some((shadow) => {
		return locWithin(pointLocation, shadow);
	});
};
