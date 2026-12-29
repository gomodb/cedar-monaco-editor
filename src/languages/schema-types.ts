import { quoteCedarString } from '../core/cedar/strings.js';

export { quoteCedarString };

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
  /** Action ids keyed by action entity type, e.g. `Action`, `App::Action`. */
  actionIdsByType: Map<string, Set<string>>;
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

/**
 * Deep-clones plain JSON schema data for the ES2020 publish baseline.
 *
 * `value` must be a JSON-serializable object (or array): `JSON.stringify`
 * returns `undefined` for `undefined`, functions, and symbols, which makes
 * `JSON.parse` throw. Constraining the input to `object` keeps that
 * non-round-trippable case out of the API; callers still must pass plain JSON
 * data (no functions, symbols, bigints, or cycles).
 */
export function cloneSchemaJson<T extends object>(value: T): T {
  // The structured-clone global is outside the ES2020 baseline and publish
  // target; schema data is plain JSON, so re-serializing is safe here.
  // eslint-disable-next-line react-doctor/no-json-parse-stringify-clone
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Deterministic JSON stringification used to sort source descriptions so that
 * linked-schema results do not depend on input order. Only own enumerable keys
 * are visited, so inherited properties (including `__proto__`) are ignored.
 */
export function canonicalSchemaJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalSchemaJson).join(',')}]`;
  if (!isRecord(value)) return JSON.stringify(value) ?? 'null';
  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalSchemaJson(value[key])}`);
  return `{${entries.join(',')}}`;
}

/** Sorts described source schemas by canonical JSON for order independence. */
export function sortSchemaSources(sources: Record<string, unknown>[]): Record<string, unknown>[] {
  return sources
    .map((source) => ({ source, canonical: canonicalSchemaJson(source) }))
    .sort((left, right) => {
      if (left.canonical < right.canonical) return -1;
      if (left.canonical > right.canonical) return 1;
      return 0;
    })
    .map((entry) => entry.source);
}

export function resolveTypeInfo(typeInfo: CedarTypeInfo | undefined): CedarTypeInfo | undefined {
  if (!typeInfo) return undefined;
  if (typeInfo.kind === 'common' && typeInfo.resolved) return resolveTypeInfo(typeInfo.resolved);
  return typeInfo;
}

export type AnnotationMap = Record<string, string>;
/**
 * Target kinds used to key annotation maps. Producers
 * (`SchemaRegistry.collectSourceAnnotations`/`collectNamedAttributeAnnotationTargets`)
 * and consumers (`restoreAnnotationsFromSources`) share this union so a typo
 * or renamed kind cannot silently stop annotations from being restored.
 */
export type AnnotationTargetKind =
  'ns' | 'entity' | 'entityAttr' | 'entityTagsAttr' | 'contextAttr' | 'action';
/**
 * Annotation maps keyed by target kind + qualified name (and, for attributes,
 * the `\0`-joined attribute path), e.g. `entity\0App::User`,
 * `entityAttr\0App::User\0name`.
 */
export type AnnotationTargets = Map<string, AnnotationMap>;

const ANNOTATION_TARGET_SEPARATOR = '\u0000';

export function annotationTarget(kind: AnnotationTargetKind, name: string): string {
  return `${kind}${ANNOTATION_TARGET_SEPARATOR}${name}`;
}

export function attributeTargetPath(target: string, path: string[]): string {
  return `${target}${ANNOTATION_TARGET_SEPARATOR}${path.join(ANNOTATION_TARGET_SEPARATOR)}`;
}

/**
 * Collects attribute annotations (including nested record and set-of-record
 * attributes) from a resolved type tree into an annotation target index.
 * `target` is a target prefix such as `entityAttr\0App::User`.
 */
export function collectAttributeAnnotationTargets(
  typeInfo: CedarTypeInfo | undefined,
  path: string[],
  target: string,
  into: AnnotationTargets,
): void {
  const resolved = resolveTypeInfo(typeInfo);
  if (!resolved) return;
  if (resolved.kind === 'set') {
    collectAttributeAnnotationTargets(resolved.element, path, target, into);
    return;
  }
  if (resolved.kind !== 'record') return;
  for (const attribute of resolved.attributes) {
    const childPath = [...path, attribute.name];
    if (attribute.annotations) {
      into.set(attributeTargetPath(target, childPath), { ...attribute.annotations });
    }
    collectAttributeAnnotationTargets(attribute.typeInfo, childPath, target, into);
  }
}

/** Collects attribute annotations for one target kind/name (no nested prefix). */
export function collectNamedAttributeAnnotationTargets(
  kind: AnnotationTargetKind,
  name: string,
  typeInfo: CedarTypeInfo | undefined,
  into: AnnotationTargets,
): void {
  collectAttributeAnnotationTargets(typeInfo, [], annotationTarget(kind, name), into);
}

function applyAttributeAnnotations(
  rawType: unknown,
  targets: AnnotationTargets,
  target: string,
  prefix: string[],
): void {
  if (!isRecord(rawType)) return;
  if (rawType.type === 'Set') {
    applyAttributeAnnotations(rawType.element, targets, target, prefix);
    return;
  }
  if (rawType.type !== 'Record' || !isRecord(rawType.attributes)) return;
  for (const [name, rawAttribute] of Object.entries(rawType.attributes)) {
    if (!isRecord(rawAttribute)) continue;
    const path = [...prefix, name];
    const annotations = targets.get(attributeTargetPath(target, path));
    if (annotations) rawAttribute.annotations = { ...annotations };
    applyAttributeAnnotations(rawAttribute, targets, target, path);
  }
}

/**
 * Applies collected attribute annotations to a raw (inlined) schema type;
 * follows set/record nesting and ignores attributes absent from the raw type.
 */
export function applyAttributeAnnotationsToRawType(
  rawType: unknown,
  targets: AnnotationTargets,
  target: string,
): void {
  applyAttributeAnnotations(rawType, targets, target, []);
}

export function extensionTypeName(typeInfo: CedarTypeInfo | undefined): string | null {
  if (!typeInfo) return null;
  if (typeInfo.kind === 'extension') {
    // Extension method tables are keyed by the unqualified extension name.
    return typeInfo.name.startsWith('__cedar::')
      ? typeInfo.name.slice('__cedar::'.length)
      : typeInfo.name;
  }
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

/**
 * Resolves primitive and extension type names, including their fully-qualified
 * `__cedar::` forms. Entity and common-type names are handled by callers so
 * each reference form can apply Cedar's disambiguation rules.
 */
function resolveBuiltinTypeName(name: string): CedarTypeInfo {
  if (PRIMITIVE_TYPES.has(name)) return { kind: 'primitive', name };
  if (name.startsWith('__cedar::')) {
    const suffix = name.slice('__cedar::'.length);
    return PRIMITIVE_TYPES.has(suffix) ? { kind: 'primitive', name } : { kind: 'extension', name };
  }
  if (EXTENSION_TYPES.has(name)) return { kind: 'extension', name };
  return { kind: 'unknown', name };
}

/**
 * Resolves a direct type name (`{"type": "..."}`). Cedar only allows common
 * types and builtin/extension types as direct type names here; entity types
 * must be written as `{"type":"Entity",...}` or `{"type":"EntityOrCommon",...}`.
 */
function resolveTypeName(
  name: string,
  context: TypeResolutionContext,
  seen: Set<string>,
): CedarTypeInfo {
  const common = resolveCommonType(name, context, seen);
  if (common) return common;
  return resolveBuiltinTypeName(name);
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
      // Cedar's disambiguation priority for EntityOrCommon is
      // common type > entity type > primitive/extension. `schemaToJson` emits
      // `{"type":"EntityOrCommon","name":"String"|"Long"|"ipaddr"|...}` for
      // primitive and extension types written in Cedar text.
      return resolveBuiltinTypeName(rawType.name);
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
 * Returns the attributes of a record type, following common-type references
 * and unwrapping `Set<...>` element types. Schema hover paths into
 * `Set<{ ... }>` records include the set attribute as a chain segment.
 */
export function recordAttributesThroughSets(
  typeInfo: CedarTypeInfo | undefined,
): SchemaAttributeInfo[] | null {
  let current = typeInfo;
  const seen = new Set<CedarTypeInfo>();
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current.kind === 'record') return current.attributes;
    if (current.kind === 'set') current = current.element;
    else if (current.kind === 'common') current = current.resolved;
    else return null;
  }
  return null;
}

/**
 * Resolves a nested attribute path (e.g. `['flags', 'organizations']`) from a
 * list of top-level attributes. Returns null when the path is not a record.
 * Pass `followSetElements` to descend through `Set<Record>` element types.
 */
export function findNestedAttributes(
  attributes: SchemaAttributeInfo[],
  path: string[],
  followSetElements = false,
): SchemaAttributeInfo[] | null {
  const readRecord = followSetElements ? recordAttributesThroughSets : recordAttributes;
  let current = attributes;
  for (const segment of path) {
    const attribute = current.find((candidate) => candidate.name === segment);
    const nested = readRecord(attribute?.typeInfo);
    if (!nested) return null;
    current = nested;
  }
  return current;
}

/**
 * Resolves the attribute at a non-empty path, or undefined when absent.
 * `followSetElements` defaults to false so policy attribute paths retain
 * Cedar's non-descending set semantics.
 */
export function findAttributeAtPath(
  attributes: SchemaAttributeInfo[],
  path: string[],
  followSetElements = false,
): SchemaAttributeInfo | undefined {
  if (path.length === 0) return undefined;
  const parent = findNestedAttributes(attributes, path.slice(0, -1), followSetElements);
  return parent?.find((attribute) => attribute.name === path[path.length - 1]);
}
