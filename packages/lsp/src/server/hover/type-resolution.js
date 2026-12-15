import {
	AST_NODE,
	DATA_TYPE,
	formatFloat32Value,
	formatFloat64Value,
	inferLiteralType,
	resolveConstIntegerType,
	resolveLiteralDataType,
	resolveReceiverType,
} from "embedito95-core";
import {
	resolveLibraryCallSignature,
	resolveLibraryReturnType,
} from "../shared/type-inference.js";

export const formatHoverValue = (value, type) => {
	if (type === DATA_TYPE.f32 && typeof value === "number") {
		return formatFloat32Value(value);
	}
	if (type === DATA_TYPE.f64 && typeof value === "number") {
		return formatFloat64Value(value);
	}
	if (type === "Pin" && typeof value === "string") {
		return value;
	}
	return JSON.stringify(value);
};

export const buildParameterTypesByName = (syntaxTree, allExports) => {
	const parameterTypesByName = {};

	for (const exportItem of allExports) {
		if (exportItem.kind === "function" && exportItem.params) {
			parameterTypesByName[exportItem.name] = exportItem.params.map(
				(parameter) => parameter.type,
			);
		}
	}
	for (const statement of syntaxTree.body) {
		if (statement.type === AST_NODE.variableDeclaration) {
			const declaration = statement.declarations?.[0];
			if (declaration?.init?.type === AST_NODE.functionExpression) {
				parameterTypesByName[declaration.id.name] = declaration.init.params.map(
					(parameter) => parameter.typeAnnotation?.type ?? null,
				);
			}
		}
	}

	return parameterTypesByName;
};

// Resolves the parameter types of a call from the argument types, so the hover
// warnings use the same overload `check`/codegen picked instead of the first
// declared signature. Library calls go through the shared overload inference;
// local functions keep their single declared parameter list.
export const buildParameterTypeResolver = (
	syntaxTree,
	allExports,
	importAliases,
	wordSize,
	importOrigins = null,
) => {
	const declaredParameterTypes = buildParameterTypesByName(
		syntaxTree,
		allExports,
	);

	return (calleeName, argumentTypes = []) => {
		const signature = resolveLibraryCallSignature(
			calleeName,
			allExports,
			importAliases,
			argumentTypes,
			wordSize,
			importOrigins,
		);

		if (signature) {
			return signature.params.map((parameter) => parameter.type);
		}
		return declaredParameterTypes[calleeName] ?? null;
	};
};

// Resolves the return type of a library call from the argument types, so hover
// shows the same overload `check`/codegen picked instead of the first declared
// signature. Argument types come from the shared `resolveReceiverType`
// inference, not from a local reimplementation.
export const resolveCallExpressionType = (init, context) => {
	if (init?.type !== AST_NODE.callExpression) {
		return null;
	}

	const callee = init.callee?.name;

	if (!callee) {
		return null;
	}

	const argumentTypes = (init.arguments ?? []).map((argument) => {
		return resolveReceiverType(
			argument,
			context.resolveNameType,
			context.resolveCallType,
			context.hoverWordSize,
			context.objectTypes,
		);
	});

	return resolveLibraryReturnType(
		callee,
		context.allExports,
		context.importAliases,
		argumentTypes,
		context.hoverWordSize,
		context.importOrigins,
	);
};

export const resolvePinMemberValue = (init, hoverPlatform, allExports) => {
	if (init?.type !== AST_NODE.memberExpression) {
		return null;
	}

	const property = init.property?.name;

	if (!property) {
		return null;
	}

	const enumMembersData = allExports.enumMembers ?? {};
	const isPin =
		Object.values(enumMembersData).some((memberList) =>
			memberList.includes(property),
		) || hoverPlatform?.pins?.[property];

	if (!isPin) {
		return null;
	}

	const enumType = Object.entries(enumMembersData).find(([, memberList]) =>
		memberList.includes(property),
	)?.[0];

	if (enumType) {
		return `${enumType}.${property}`;
	}

	const resolvedPin = hoverPlatform?.pins?.[property];
	const numericValue = Number(property);
	return Number.isNaN(numericValue)
		? (resolvedPin?.name ?? property)
		: numericValue;
};

export const resolveConstType = (declaration, value) => {
	const annotation = declaration?.id?.typeAnnotation?.type;

	if (annotation) {
		return annotation;
	}

	const initializer = declaration?.init;
	const literalType =
		initializer?.type === AST_NODE.literal
			? resolveLiteralDataType(initializer)
			: null;

	if (literalType === DATA_TYPE.f32 || literalType === DATA_TYPE.f64) {
		return literalType;
	}

	if (typeof value === "number" && Number.isInteger(value)) {
		return resolveConstIntegerType(value) ?? "unknown";
	}

	return literalType ?? inferLiteralType(value) ?? "unknown";
};
