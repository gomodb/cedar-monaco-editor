export type CedarTypeInfo =
  | { kind: 'primitive'; name: string }
  | { kind: 'entity'; name: string }
  | { kind: 'extension'; name: string }
  | { kind: 'common'; name: string; resolved?: CedarTypeInfo }
  | { kind: 'set'; element: CedarTypeInfo }
  | {
      kind: 'record';
      attributes: SchemaAttributeInfo[];
      additionalAttributes?: boolean;
    }
  | { kind: 'unknown'; name?: string };

export interface SchemaAttributeInfo {
  name: string;
  type: string;
  required: boolean;
  annotations?: Record<string, string>;
  /** Structured type used for nested record completion and hover. */
  typeInfo?: CedarTypeInfo;
}

export interface CedarEntityInfo {
  /** Fully qualified entity type name, e.g. `App::User` or `User`. */
  name: string;
  attributes: SchemaAttributeInfo[];
  memberOfTypes: string[];
  tags?: string;
  /** Structured tags value type for completion/hover. */
  tagsType?: CedarTypeInfo;
  enumValues?: string[];
  external?: boolean;
  annotations?: Record<string, string>;
}

export interface CedarCommonTypeInfo {
  /** Fully qualified common type name, e.g. `App::Ctx` or `Ctx`. */
  name: string;
  /** Display form of the resolved type. */
  type: string;
  typeInfo?: CedarTypeInfo;
  annotations?: Record<string, string>;
}

export interface CedarActionInfo {
  /** Action id, e.g. `read`. */
  id: string;
  /** Action entity type, e.g. `Action` or `App::Action`. */
  actionType: string;
  /** Full Cedar UID, e.g. `Action::"read"` or `App::Action::"read"`. */
  fullName: string;
  principalTypes: string[];
  resourceTypes: string[];
  contextAttributes: SchemaAttributeInfo[];
  memberOf: string[];
  external?: boolean;
  annotations?: Record<string, string>;
}

export interface CedarSchemaModel {
  entityTypes: CedarEntityInfo[];
  actions: CedarActionInfo[];
  commonTypes: CedarCommonTypeInfo[];
  namespaces: string[];
}

export type UnknownRecord = Record<string, unknown>;

export interface CommonTypeDefinition {
  namespace: string;
  raw: UnknownRecord;
}

export interface TypeResolutionContext {
  namespace: string;
  commonTypes: Map<string, CommonTypeDefinition>;
  entityNames: Set<string>;
  actionTypes: Set<string>;
}

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

export function annotationsFrom(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function qualifyName(namespace: string, rawName: string): string {
  if (!namespace || rawName.includes('::')) return rawName;
  return `${namespace}::${rawName}`;
}

export function resolveTypeInfo(typeInfo: CedarTypeInfo | undefined): CedarTypeInfo | undefined {
  if (!typeInfo) return undefined;
  if (typeInfo.kind === 'common' && typeInfo.resolved) return resolveTypeInfo(typeInfo.resolved);
  return typeInfo;
}

export function extensionTypeName(typeInfo: CedarTypeInfo | undefined): string | null {
  if (!typeInfo) return null;
  if (typeInfo.kind === 'extension') return typeInfo.name;
  if (typeInfo.kind === 'common' && typeInfo.resolved) {
    return extensionTypeName(typeInfo.resolved);
  }
  return null;
}

export function displayType(typeInfo: CedarTypeInfo): string {
  switch (typeInfo.kind) {
    case 'primitive':
    case 'entity':
    case 'extension':
    case 'unknown':
      return typeInfo.name ?? 'Unknown';
    case 'common':
      return typeInfo.resolved
        ? `${typeInfo.name} (${displayType(typeInfo.resolved)})`
        : typeInfo.name;
    case 'set':
      return `Set<${displayType(typeInfo.element)}>`;
    case 'record': {
      const fields = typeInfo.attributes.map(
        (attribute) => `${attribute.name}${attribute.required ? '' : '?'}: ${attribute.type}`,
      );
      return fields.length > 0 ? `Record { ${fields.join('; ')} }` : 'Record {}';
    }
  }
}

function findCommonType(
  name: string,
  context: TypeResolutionContext,
): { key: string; definition: CommonTypeDefinition } | undefined {
  const candidates = name.includes('::') ? [name] : [qualifyName(context.namespace, name), name];
  for (const candidate of new Set(candidates)) {
    const definition = context.commonTypes.get(candidate);
    if (definition) return { key: candidate, definition };
  }
  return undefined;
}

function resolveCommonType(
  name: string,
  context: TypeResolutionContext,
  seen: Set<string>,
): CedarTypeInfo | undefined {
  const found = findCommonType(name, context);
  if (!found) return undefined;
  if (seen.has(found.key)) return { kind: 'common', name };
  const nextSeen = new Set(seen).add(found.key);
  const resolved = resolveType(
    found.definition.raw,
    { ...context, namespace: found.definition.namespace },
    nextSeen,
  );
  return { kind: 'common', name, resolved };
}

const PRIMITIVE_TYPES = new Set(['Bool', 'Boolean', 'Long', 'String']);
const EXTENSION_TYPES = new Set(['decimal', 'datetime', 'duration', 'ipaddr']);

function resolveTypeName(
  name: string,
  context: TypeResolutionContext,
  seen: Set<string>,
): CedarTypeInfo {
  // Cedar's disambiguation priority: common type > entity type > primitive/extension.
  const common = resolveCommonType(name, context, seen);
  if (common) return common;

  const entityName = resolveEntityTypeName(name, context);
  if (context.entityNames.has(entityName)) {
    return { kind: 'entity', name: entityName };
  }
  if (PRIMITIVE_TYPES.has(name)) return { kind: 'primitive', name };
  if (name.startsWith('__cedar::')) {
    const suffix = name.slice('__cedar::'.length);
    return PRIMITIVE_TYPES.has(suffix) ? { kind: 'primitive', name } : { kind: 'extension', name };
  }
  if (EXTENSION_TYPES.has(name)) return { kind: 'extension', name };
  return { kind: 'unknown', name };
}

function resolveAttributes(
  rawShape: unknown,
  context: TypeResolutionContext,
  seen: Set<string>,
): SchemaAttributeInfo[] {
  if (!isRecord(rawShape)) return [];

  if (rawShape.type === 'Record') {
    return resolveAttributeEntries(rawShape, context, seen);
  }

  const resolved = resolveType(rawShape, context, seen);
  if (resolved.kind === 'record') return resolved.attributes;
  if (resolved.kind === 'common') return recordAttributes(resolved) ?? [];
  return [];
}

function resolveAttributeEntries(
  rawRecord: UnknownRecord,
  context: TypeResolutionContext,
  seen: Set<string>,
): SchemaAttributeInfo[] {
  const attributes = asRecord(rawRecord.attributes);
  return Object.entries(attributes)
    .map(([name, rawAttribute]) => {
      const attribute = asRecord(rawAttribute);
      const typeInfo = resolveType(attribute, context, seen);
      return {
        name,
        type: displayType(typeInfo),
        required: attribute.required !== false,
        annotations: annotationsFrom(attribute.annotations),
        typeInfo,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Resolves an entity type reference: unqualified names prefer the current
 * namespace, then the root namespace; qualified names are used as written.
 */
export function resolveEntityTypeName(name: string, context: TypeResolutionContext): string {
  if (name.includes('::')) return name;
  const qualified = qualifyName(context.namespace, name);
  if (context.entityNames.has(qualified)) return qualified;
  if (context.entityNames.has(name)) return name;
  return qualified;
}

/** Resolves an action entity type reference with the same namespace fallback. */
export function resolveActionTypeName(name: string, context: TypeResolutionContext): string {
  if (name.includes('::')) return name;
  const qualified = qualifyName(context.namespace, name);
  if (context.actionTypes.has(qualified)) return qualified;
  if (context.actionTypes.has(name)) return name;
  return qualified;
}

export function resolveType(
  rawType: unknown,
  context: TypeResolutionContext,
  seen: Set<string> = new Set(),
): CedarTypeInfo {
  if (!isRecord(rawType)) return { kind: 'unknown' };
  const type = typeof rawType.type === 'string' ? rawType.type : '';

  switch (type) {
    case 'Record':
      return {
        kind: 'record',
        attributes: resolveAttributeEntries(rawType, context, seen),
        additionalAttributes:
          typeof rawType.additionalAttributes === 'boolean'
            ? rawType.additionalAttributes
            : undefined,
      };
    case 'Set':
      return { kind: 'set', element: resolveType(rawType.element, context, seen) };
    case 'Entity': {
      const name = typeof rawType.name === 'string' ? rawType.name : '';
      return { kind: 'entity', name: resolveEntityTypeName(name, context) };
    }
    case 'Extension': {
      const name = typeof rawType.name === 'string' ? rawType.name : '';
      return { kind: 'extension', name };
    }
    case 'EntityOrCommon': {
      if (typeof rawType.name !== 'string') return { kind: 'unknown', name: type };
      const common = resolveCommonType(rawType.name, context, seen);
      if (common) return common;
      const entityName = resolveEntityTypeName(rawType.name, context);
      if (context.entityNames.has(entityName)) return { kind: 'entity', name: entityName };
      return { kind: 'unknown', name: rawType.name };
    }
    default:
      if (!type) return { kind: 'unknown' };
      return resolveTypeName(type, context, seen);
  }
}

export function attributesFromShape(
  rawShape: unknown,
  context: TypeResolutionContext,
): SchemaAttributeInfo[] {
  return resolveAttributes(rawShape, context, new Set());
}

/** Returns the attributes of a record type, following common-type references. */
export function recordAttributes(
  typeInfo: CedarTypeInfo | undefined,
): SchemaAttributeInfo[] | null {
  if (!typeInfo) return null;
  if (typeInfo.kind === 'record') return typeInfo.attributes;
  if (typeInfo.kind === 'common' && typeInfo.resolved) {
    return recordAttributes(typeInfo.resolved);
  }
  return null;
}

/**
 * Resolves a nested attribute path (e.g. `['flags', 'organizations']`) from a
 * list of top-level attributes. Returns null when the path is not a record.
 */
export function findNestedAttributes(
  attributes: SchemaAttributeInfo[],
  path: string[],
): SchemaAttributeInfo[] | null {
  let current = attributes;
  for (const segment of path) {
    const attribute = current.find((candidate) => candidate.name === segment);
    const nested = recordAttributes(attribute?.typeInfo);
    if (!nested) return null;
    current = nested;
  }
  return current;
}

/** Resolves the attribute at a non-empty path, or undefined when absent. */
export function findAttributeAtPath(
  attributes: SchemaAttributeInfo[],
  path: string[],
): SchemaAttributeInfo | undefined {
  if (path.length === 0) return undefined;
  const parent = findNestedAttributes(attributes, path.slice(0, -1));
  return parent?.find((attribute) => attribute.name === path[path.length - 1]);
}
