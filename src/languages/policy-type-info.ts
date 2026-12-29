import {
  type CedarSchemaModel,
  type CedarTypeInfo,
  findEntityTypeExact,
  mergeSchemaAttributes,
  resolveTypeInfo,
  type SchemaAttributeInfo,
} from './schema-model.js';
import { displayType } from './schema-types.js';

export interface InferredPolicyType {
  typeInfo: CedarTypeInfo;
  /**
   * Safe `getTag` value types: populated only when every possible entity type
   * is tagged. Mixed tag types list every type so callers can stay conservative.
   */
  tagTypes?: CedarTypeInfo[];
  /** True when the expression can be an entity receiver for tag methods. */
  canReceiveTags?: boolean;
  /** Tag types declared on some possible entity members (for documentation). */
  knownTagTypes?: CedarTypeInfo[];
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

export function resolvedInfo(type: InferredPolicyType): CedarTypeInfo {
  return resolveTypeInfo(type.typeInfo) ?? type.typeInfo;
}

export function isUnknownPolicyType(type: InferredPolicyType): boolean {
  return resolvedInfo(type).kind === 'unknown';
}

/** Canonical spelling for builtin types (`Bool`/`Boolean`, `__cedar::String`). */
export function normalizedBuiltinTypeName(name: string): string {
  const unqualified = name.startsWith('__cedar::') ? name.slice('__cedar::'.length) : name;
  return unqualified === 'Bool' ? 'Boolean' : unqualified;
}

/**
 * Alias-insensitive identity of a Cedar type. Shared by attribute-type
 * comparison, tag-type deduplication, and branch-type joins so `Bool`/
 * `Boolean`, `String`/`__cedar::String`, and `ipaddr`/`__cedar::ipaddr`
 * compare equal everywhere.
 */
export function cedarTypeIdentity(typeInfo: CedarTypeInfo | undefined, fallback: string): string {
  if (!typeInfo) return `raw:${normalizedBuiltinTypeName(fallback)}`;
  switch (typeInfo.kind) {
    case 'primitive':
      return `primitive:${normalizedBuiltinTypeName(typeInfo.name)}`;
    case 'entity':
      return `entity:${typeInfo.name}`;
    case 'extension':
      return `extension:${normalizedBuiltinTypeName(typeInfo.name)}`;
    case 'common':
      return typeInfo.resolved
        ? cedarTypeIdentity(typeInfo.resolved, fallback)
        : `common:${typeInfo.name}`;
    case 'set':
      return `set<${cedarTypeIdentity(typeInfo.element, fallback)}>`;
    case 'record':
      return `record{${[...typeInfo.attributes]
        .sort((left, right) => left.name.localeCompare(right.name))
        .map(
          (attribute) =>
            `${attribute.name}${attribute.required ? '!' : '?'}:${cedarTypeIdentity(attribute.typeInfo, attribute.type)}`,
        )
        .join(',')}}`;
    case 'unknown':
      return `unknown:${typeInfo.name ?? ''}`;
  }
}

/** True when two type infos name the same Cedar type after alias normalization. */
export function sameCedarType(left: CedarTypeInfo, right: CedarTypeInfo): boolean {
  return cedarTypeIdentity(left, '') === cedarTypeIdentity(right, '');
}

/**
 * Deduplicates type infos by normalized identity, keeping the first spelling.
 * Tag aliases such as `String` and `__cedar::String` collapse to one entry, so
 * callers see a single common tag type instead of withholding `getTag`.
 */
export function dedupeCedarTypes(types: CedarTypeInfo[]): CedarTypeInfo[] {
  const seen = new Set<string>();
  const result: CedarTypeInfo[] = [];
  for (const type of types) {
    const key = cedarTypeIdentity(type, displayType(type));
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
  if (info.kind === 'entity') return findEntityTypeExact(model, info.name)?.attributes ?? [];
  return [];
}

export function tagTypesForType(
  type: InferredPolicyType,
  model: CedarSchemaModel,
): CedarTypeInfo[] {
  if (type.tagTypes && type.tagTypes.length > 0) return dedupeCedarTypes(type.tagTypes);
  const info = resolvedInfo(type);
  if (info.kind !== 'entity') return [];
  const entity = findEntityTypeExact(model, info.name);
  return entity?.tagsType ? [entity.tagsType] : [];
}

export function knownTagTypesForType(
  type: InferredPolicyType,
  model: CedarSchemaModel,
): CedarTypeInfo[] {
  if (type.knownTagTypes && type.knownTagTypes.length > 0) {
    return dedupeCedarTypes(type.knownTagTypes);
  }
  // Without a documentation-only list, known tags have the same sources as the
  // safe `getTag` types.
  return tagTypesForType(type, model);
}

/** True when the expression can be an entity receiver for `hasTag`/`getTag`. */
export function hasTagReceiver(type: InferredPolicyType): boolean {
  if (type.canReceiveTags !== undefined) return type.canReceiveTags;
  return resolvedInfo(type).kind === 'entity';
}

export function tagTypeNames(type: InferredPolicyType, model: CedarSchemaModel): string[] {
  return dedupeStrings(knownTagTypesForType(type, model).map((tag) => displayType(tag)));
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
    return sameCedarType(leftInfo, rightInfo) ? left : UNKNOWN_POLICY_TYPE;
  }
  if (leftInfo.kind === 'extension' && rightInfo.kind === 'extension') {
    return sameCedarType(leftInfo, rightInfo) ? left : UNKNOWN_POLICY_TYPE;
  }
  if (
    leftInfo.kind === 'entity' &&
    rightInfo.kind === 'entity' &&
    sameCedarType(leftInfo, rightInfo)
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
    // `hasTag` applies to any entity; `getTag` only when every possible entity
    // type is tagged and agrees on the tag type.
    const canReceiveTags = hasTagReceiver(left) && hasTagReceiver(right);
    const leftTags = tagTypesForType(left, model);
    const rightTags = tagTypesForType(right, model);
    const tagTypes =
      leftTags.length > 0 && rightTags.length > 0
        ? dedupeCedarTypes([...leftTags, ...rightTags])
        : [];
    const knownTagTypes = canReceiveTags
      ? dedupeCedarTypes([
          ...knownTagTypesForType(left, model),
          ...knownTagTypesForType(right, model),
        ])
      : [];
    return {
      typeInfo: { kind: 'record', attributes },
      canReceiveTags,
      ...(tagTypes.length > 0 ? { tagTypes } : {}),
      ...(knownTagTypes.length > 0 ? { knownTagTypes } : {}),
    };
  }
  return UNKNOWN_POLICY_TYPE;
}
