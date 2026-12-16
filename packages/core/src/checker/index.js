export { UNRESOLVED_TYPE } from "../constants.js";
export { ARRAY_METHODS, resolveArrayMethod } from "./array-methods.js";
export {
	inferArrayElementType,
	parseArrayType,
} from "./arrays.js";
export {
	ASYNC_TASK_TYPE_NAME,
	createAsyncTaskType,
	isAsyncTaskType,
	parseAsyncTaskType,
	stripTypeArguments,
	unwrapAsyncTaskType,
} from "./async-task-type.js";
export { check } from "./checker.js";
export {
	analyzeClosureFactory,
	collectClosureCapturedFields,
	collectClosureCapturedFieldTypes,
	collectClosureFactories,
} from "./closure-analysis.js";
export { collectFunctionDeclarations } from "./declaration-accessors.js";
export { resolveAssignmentTruncation } from "./expression-assignment.js";
export {
	collectObjectLiteralTypes,
	hasVisibleLocalBinding,
	resolveVisibleReferenceBinding,
} from "./expression-objects.js";
export {
	resolveExpressionType,
	resolveMemberCallType,
	resolveMethodCallReturnType,
	resolveReceiverType,
} from "./expressions.js";
export {
	collectImportAliases,
	collectImportOrigins,
	getImportEffectiveName,
	makeResolveImportedName,
} from "./imports.js";
export {
	BINDING_NAMESPACE,
	collectVisibleBindings,
	resolveVisibleBinding,
} from "./lexical-scope.js";
export {
	buildImportedFunctionDefinitions,
	buildImportedValueTypes,
	buildLibraryFunctionDefinitions,
	buildLibraryFunctionReturnTypeResolver,
	buildLibraryFunctionReturnTypes,
	flattenLibraryObjectTypes,
} from "./library-types.js";
export {
	flattenLogicalChain,
	resolveLogicalResultType,
} from "./logical.js";
export { getNarrowingKey } from "./narrowing.js";
export { collectNullNarrowing } from "./narrowing-collect.js";
export {
	createNarrowedTypeResolver,
	isNarrowedAt,
	resolveNarrowedType,
	resolveNarrowedTypeAt,
} from "./narrowing-regions.js";
export {
	fitsCxxIntegerLiteral,
	isIntegerLiteralRaw,
	isNumericLiteralExactlyRepresentableInFloat,
	isNumericLiteralInCxxFloatRange,
	isNumericLiteralValueExactlyRepresentableInFloat,
	resolveNumericLiteralRaw,
} from "./numeric-conversions.js";
export {
	decodeFunctionType,
	decodeObjectShape,
	isObjectShapeType,
} from "./object-shapes.js";
export {
	isAssignableTo,
	normalizeOperandTypes,
	resolveBinaryOperationType,
} from "./operators.js";
export {
	getFunctionSignatures,
	resolveDefinitionReturnType,
	resolveFloatTypeForIntegerType,
	resolveOverloadSignature,
	resolveSignatureReturnType,
	sameParameterTypeList,
} from "./overloads.js";
export {
	collectBoundNames,
	collectReferencedNames,
} from "./references-checks.js";
export { inferFunctionReturnType } from "./return-inference.js";
export {
	collectUserFunctionReturnTypes,
	resolveProjectTypes,
} from "./return-projects.js";
export {
	FLASH_STRING_METHODS,
	resolveStringMethod,
	STRING_METHODS,
} from "./string-methods.js";
export {
	inferLiteralType,
	resolveConstIntegerType,
	resolveFloatType,
	resolveIntegerType,
	resolveLiteralDataType,
	resolveNegationType,
	resolveWordDataType,
} from "./type-resolution.js";
export {
	CHARACTER_TYPES,
	COMPARISON_OPERATORS,
	getNonNullableType,
	isFlashStringType,
	isNullableType,
	isNullLiteralNode,
	isNumericType,
	isStringType,
	LOGICAL_OPERATORS,
	NULL_TYPE,
	rangeFitsWithin,
	TYPE_RANGES,
} from "./types.js";
export {
	collectVariableTypes,
	resolveVariableType,
} from "./variables.js";
export { walk } from "./walk.js";
export {
	collectArgumentCastWarnings,
	collectAssignmentCastWarnings,
	collectObjectCastWarnings,
} from "./warnings.js";
