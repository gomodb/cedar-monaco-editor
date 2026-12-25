import {
  type CedarSchemaModel,
  type CedarTypeInfo,
  findEntityType,
  mergeSchemaAttributes,
  resolveTypeInfo,
  type SchemaAttributeInfo,
} from './schema-model.js';
import { displayType } from './schema-types.js';

export interface InferredPolicyType {
  typeInfo: CedarTypeInfo;
  /** Structured tag value types when the expression is an entity/entity union. */
  tagTypes?: CedarTypeInfo[];
}

export const UNKNOWN_POLICY_TYPE: InferredPolicyType = { typeInfo: { kind: 'unknown' } };
export const BOOLEAN_POLICY_TYPE: InferredPolicyType = {
  typeInfo: { kind: 'primitive', name: 'Boolean' },
};
export const LONG_POLICY_TYPE: InferredPolicyType = {
  typeInfo: { kind: 'primitive', name: 'Long' },
};
export const STRING_POLICY_TYPE: InferredPolicyType = {
  typeInfo: { kind: 'primitive', name: 'String' },
};

const EXTENSION_TYPE_NAMES = new Set(['ipaddr', 'decimal', 'datetime', 'duration']);

export function extensionPolicyType(name: string): InferredPolicyType {
  return { typeInfo: { kind: 'extension', name } };
}

export function typeFromReturnName(name: string): InferredPolicyType {
  const lower = name.toLowerCase();
  if (lower === 'boolean' || lower === 'bool') return BOOLEAN_POLICY_TYPE;
  if (lower === 'long') return LONG_POLICY_TYPE;
  if (lower === 'string') return STRING_POLICY_TYPE;
  if (EXTENSION_TYPE_NAMES.has(name)) return extensionPolicyType(name);
  return UNKNOWN_POLICY_TYPE;
}

export function typeFromAttribute(attribute: SchemaAttributeInfo): InferredPolicyType {
  if (attribute.typeInfo) return { typeInfo: attribute.typeInfo };
  if (attribute.type === 'String') return STRING_POLICY_TYPE;
  if (attribute.type === 'Long') return LONG_POLICY_TYPE;
  if (attribute.type === 'Bool' || attribute.type === 'Boolean') return BOOLEAN_POLICY_TYPE;
  if (EXTENSION_TYPE_NAMES.has(attribute.type)) return extensionPolicyType(attribute.type);
  return UNKNOWN_POLICY_TYPE;
}

function normalizedPrimitiveName(name: string): string {
  return name === 'Bool' ? 'Boolean' : name;
}

export function resolvedInfo(type: InferredPolicyType): CedarTypeInfo {
  return resolveTypeInfo(type.typeInfo) ?? type.typeInfo;
}

export function isUnknownPolicyType(type: InferredPolicyType): boolean {
  return resolvedInfo(type).kind === 'unknown';
}

function dedupeTypes(types: CedarTypeInfo[]): CedarTypeInfo[] {
  const seen = new Set<string>();
  const result: CedarTypeInfo[] = [];
  for (const type of types) {
    const key = displayType(type);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(type);
  }
  return result;
}

function dedupeStrings(values: string[]): string[] {
  return [...new Set(values)];
}

/** Attributes available by member access on an inferred expression type. */
export function attributesForType(
  type: InferredPolicyType,
  model: CedarSchemaModel,
): SchemaAttributeInfo[] {
  const info = resolvedInfo(type);
  if (info.kind === 'record') return info.attributes;
  if (info.kind === 'entity') return findEntityType(model, info.name)?.attributes ?? [];
  return [];
}

export function tagTypesForType(
  type: InferredPolicyType,
  model: CedarSchemaModel,
): CedarTypeInfo[] {
  if (type.tagTypes && type.tagTypes.length > 0) return dedupeTypes(type.tagTypes);
  const info = resolvedInfo(type);
  if (info.kind !== 'entity') return [];
  const entity = findEntityType(model, info.name);
  return entity?.tagsType ? [entity.tagsType] : [];
}

export function tagTypeNames(type: InferredPolicyType, model: CedarSchemaModel): string[] {
  return dedupeStrings(tagTypesForType(type, model).map((tag) => displayType(tag)));
}

export function findAttributeOnType(
  type: InferredPolicyType,
  name: string,
  model: CedarSchemaModel,
): SchemaAttributeInfo | undefined {
  return attributesForType(type, model).find((attribute) => attribute.name === name);
}

/** Joins two branch types (e.g. `if` branches or set elements). */
export function joinPolicyTypes(
  left: InferredPolicyType,
  right: InferredPolicyType,
  model: CedarSchemaModel,
): InferredPolicyType {
  const leftInfo = resolvedInfo(left);
  const rightInfo = resolvedInfo(right);
  if (leftInfo.kind === 'unknown' || rightInfo.kind === 'unknown') {
    return UNKNOWN_POLICY_TYPE;
  }
  if (leftInfo.kind === 'primitive' && rightInfo.kind === 'primitive') {
    return normalizedPrimitiveName(leftInfo.name) === normalizedPrimitiveName(rightInfo.name)
      ? left
      : UNKNOWN_POLICY_TYPE;
  }
  if (leftInfo.kind === 'extension' && rightInfo.kind === 'extension') {
    return leftInfo.name === rightInfo.name ? left : UNKNOWN_POLICY_TYPE;
  }
  if (
    leftInfo.kind === 'entity' &&
    rightInfo.kind === 'entity' &&
    leftInfo.name === rightInfo.name
  ) {
    return left;
  }
  if (leftInfo.kind === 'set' && rightInfo.kind === 'set') {
    const element = joinPolicyTypes(
      { typeInfo: leftInfo.element },
      { typeInfo: rightInfo.element },
      model,
    );
    return { typeInfo: { kind: 'set', element: element.typeInfo } };
  }
  const leftRecordLike = leftInfo.kind === 'record' || leftInfo.kind === 'entity';
  const rightRecordLike = rightInfo.kind === 'record' || rightInfo.kind === 'entity';
  if (leftRecordLike && rightRecordLike) {
    const attributes = mergeSchemaAttributes([
      ...attributesForType(left, model),
      ...attributesForType(right, model),
    ]);
    const tagTypes = dedupeTypes([
      ...tagTypesForType(left, model),
      ...tagTypesForType(right, model),
    ]);
    return {
      typeInfo: { kind: 'record', attributes },
      ...(tagTypes.length > 0 ? { tagTypes } : {}),
    };
  }
  return UNKNOWN_POLICY_TYPE;
}
