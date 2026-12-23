import type { SchemaInput } from '../types.js';

export interface SchemaAttributeInfo {
  name: string;
  type: string;
  required: boolean;
  annotations?: Record<string, string>;
}

export interface CedarEntityInfo {
  /** Fully qualified entity type name, e.g. `App::User` or `User`. */
  name: string;
  attributes: SchemaAttributeInfo[];
  memberOfTypes: string[];
  tags?: string;
  enumValues?: string[];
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
  annotations?: Record<string, string>;
}

export interface CedarSchemaModel {
  entityTypes: CedarEntityInfo[];
  actions: CedarActionInfo[];
  namespaces: string[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function annotationsFrom(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function qualifyName(namespace: string, rawName: string): string {
  if (!namespace || rawName.includes('::')) return rawName;
  return `${namespace}::${rawName}`;
}

/** SchemaInput identity used by the worker/service schema cache. */
export function schemaInputKey(schema: SchemaInput): string {
  return typeof schema === 'string' ? `string:${schema}` : `${schema.type}:${schema.value}`;
}

/** Parse a JSON schema value locally; returns null for Cedar-format schemas. */
export function parseJsonSchemaInput(schema: SchemaInput): CedarSchemaModel | null {
  if (typeof schema === 'string') {
    try {
      return normalizeCedarSchema(JSON.parse(schema));
    } catch {
      return null;
    }
  }
  if (schema.type !== 'cedarJson') return null;
  try {
    return normalizeCedarSchema(JSON.parse(schema.value));
  } catch {
    return null;
  }
}

function describeType(
  rawType: unknown,
  namespace: string,
  commonTypes: UnknownRecord,
  entityNames: Set<string>,
  seen = new Set<string>(),
): string {
  if (!isRecord(rawType)) return 'Unknown';
  const type = typeof rawType.type === 'string' ? rawType.type : 'Unknown';

  switch (type) {
    case 'String':
    case 'Long':
    case 'Boolean':
      return type;
    case 'Entity':
      return typeof rawType.name === 'string' ? qualifyName(namespace, rawType.name) : 'Entity';
    case 'EntityOrCommon': {
      if (typeof rawType.name !== 'string') return 'EntityOrCommon';
      const common = commonTypes[rawType.name];
      if (isRecord(common) && !seen.has(rawType.name)) {
        const nextSeen = new Set(seen).add(rawType.name);
        const resolved = describeType(common, namespace, commonTypes, entityNames, nextSeen);
        return `${rawType.name} (${resolved})`;
      }
      return entityNames.has(qualifyName(namespace, rawType.name))
        ? qualifyName(namespace, rawType.name)
        : rawType.name;
    }
    case 'Set':
      return `Set<${describeType(rawType.element, namespace, commonTypes, entityNames, seen)}>`;
    case 'Record': {
      const attributes = asRecord(rawType.attributes);
      const fields = Object.entries(attributes).map(([name, field]) => {
        const fieldRecord = asRecord(field);
        const optional = fieldRecord.required === false ? '?' : '';
        return `${name}${optional}: ${describeType(fieldRecord, namespace, commonTypes, entityNames, seen)}`;
      });
      return fields.length > 0 ? `Record { ${fields.join('; ')} }` : 'Record {}';
    }
    case 'Extension':
      return typeof rawType.name === 'string' ? rawType.name : 'Extension';
    default:
      return type;
  }
}

function attributesFromShape(
  rawShape: unknown,
  namespace: string,
  commonTypes: UnknownRecord,
  entityNames: Set<string>,
): SchemaAttributeInfo[] {
  if (!isRecord(rawShape)) return [];
  let shape = rawShape;
  if (shape.type === 'EntityOrCommon' && typeof shape.name === 'string') {
    const common = commonTypes[shape.name];
    if (isRecord(common)) shape = common;
  }
  if (shape.type !== 'Record') return [];
  const attributes = asRecord(shape.attributes);
  return Object.entries(attributes)
    .map(([name, rawAttribute]) => {
      const attribute = asRecord(rawAttribute);
      return {
        name,
        type: describeType(attribute, namespace, commonTypes, entityNames),
        required: attribute.required !== false,
        annotations: annotationsFrom(attribute.annotations),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

interface NamespaceEntry {
  namespace: string;
  raw: UnknownRecord;
}

function collectNamespaces(raw: unknown): NamespaceEntry[] {
  if (!isRecord(raw)) return [];
  if (isRecord(raw.entityTypes) || isRecord(raw.actions) || isRecord(raw.commonTypes)) {
    return [{ namespace: '', raw }];
  }
  return Object.entries(raw)
    .filter((entry): entry is [string, UnknownRecord] => isRecord(entry[1]))
    .map(([namespace, definition]) => ({ namespace, raw: definition }));
}

function collectEntityNames(namespaces: NamespaceEntry[]): Set<string> {
  const names = new Set<string>();
  for (const { namespace, raw } of namespaces) {
    for (const entityName of Object.keys(asRecord(raw.entityTypes))) {
      names.add(qualifyName(namespace, entityName));
    }
  }
  return names;
}

function normalizeEntity(
  namespace: string,
  name: string,
  rawEntity: unknown,
  commonTypes: UnknownRecord,
  entityNames: Set<string>,
): CedarEntityInfo {
  const entity = asRecord(rawEntity);
  const enumValues = asStringArray(entity.enum);
  const shape = entity.shape;
  return {
    name: qualifyName(namespace, name),
    attributes:
      enumValues.length > 0 ? [] : attributesFromShape(shape, namespace, commonTypes, entityNames),
    memberOfTypes: asStringArray(entity.memberOfTypes).map((type) => qualifyName(namespace, type)),
    tags:
      entity.tags === undefined
        ? undefined
        : describeType(entity.tags, namespace, commonTypes, entityNames),
    enumValues: enumValues.length > 0 ? enumValues : undefined,
    annotations: annotationsFrom(entity.annotations),
  };
}

function normalizeAction(
  namespace: string,
  id: string,
  rawAction: unknown,
  commonTypes: UnknownRecord,
  entityNames: Set<string>,
): CedarActionInfo {
  const action = asRecord(rawAction);
  const appliesTo = asRecord(action.appliesTo);
  const actionType = qualifyName(namespace, 'Action');
  const memberOf = (Array.isArray(action.memberOf) ? action.memberOf : [])
    .map((entry) => {
      const reference = asRecord(entry);
      if (typeof reference.id !== 'string') return null;
      const type =
        typeof reference.type === 'string'
          ? qualifyName(namespace, reference.type)
          : qualifyName(namespace, 'Action');
      return `${type}::"${reference.id}"`;
    })
    .filter((value): value is string => value !== null);

  return {
    id,
    actionType,
    fullName: `${actionType}::"${id}"`,
    principalTypes: asStringArray(appliesTo.principalTypes).map((type) =>
      qualifyName(namespace, type),
    ),
    resourceTypes: asStringArray(appliesTo.resourceTypes).map((type) =>
      qualifyName(namespace, type),
    ),
    contextAttributes: attributesFromShape(appliesTo.context, namespace, commonTypes, entityNames),
    memberOf,
    annotations: annotationsFrom(action.annotations),
  };
}

/**
 * Normalizes Cedar's JSON schema representation (as returned by
 * `schemaToJson`) into flattened, namespace-qualified lookup data.
 */
export function normalizeCedarSchema(raw: unknown): CedarSchemaModel {
  const namespaces = collectNamespaces(raw);
  const entityNames = collectEntityNames(namespaces);
  const entityTypes: CedarEntityInfo[] = [];
  const actions: CedarActionInfo[] = [];

  for (const { namespace, raw: definition } of namespaces) {
    const commonTypes = asRecord(definition.commonTypes);
    for (const [name, entity] of Object.entries(asRecord(definition.entityTypes))) {
      entityTypes.push(normalizeEntity(namespace, name, entity, commonTypes, entityNames));
    }
    for (const [id, action] of Object.entries(asRecord(definition.actions))) {
      actions.push(normalizeAction(namespace, id, action, commonTypes, entityNames));
    }
  }

  entityTypes.sort((left, right) => left.name.localeCompare(right.name));
  actions.sort((left, right) => left.fullName.localeCompare(right.fullName));
  return { entityTypes, actions, namespaces: namespaces.map((entry) => entry.namespace) };
}

/** Finds an entity type by full name, or by unambiguous short name. */
export function findEntityType(model: CedarSchemaModel, name: string): CedarEntityInfo | undefined {
  const exact = model.entityTypes.find((entity) => entity.name === name);
  if (exact) return exact;
  if (name.includes('::')) return undefined;
  const shortMatches = model.entityTypes.filter(
    (entity) => entity.name === name || entity.name.endsWith(`::${name}`),
  );
  return shortMatches.length === 1 ? shortMatches[0] : undefined;
}

/**
 * Finds an action by full UID, or by action type + id / unambiguous id.
 */
export function findAction(
  model: CedarSchemaModel,
  actionType: string,
  id: string,
): CedarActionInfo | undefined {
  const normalizedType = actionType || 'Action';
  const exact = model.actions.find(
    (action) =>
      action.id === id &&
      (action.actionType === normalizedType || action.actionType.endsWith(`::${normalizedType}`)),
  );
  if (exact) return exact;
  const idMatches = model.actions.filter((action) => action.id === id);
  return idMatches.length === 1 ? idMatches[0] : undefined;
}

/**
 * Resolves action UIDs referenced by a policy's `action` constraint, including
 * descendant actions of an action group. Empty input returns no actions.
 */
export function resolveActionScope(
  model: CedarSchemaModel,
  references: Array<{ actionType: string; id: string }>,
): CedarActionInfo[] {
  const matched = references
    .map((reference) => findAction(model, reference.actionType, reference.id))
    .filter((action): action is CedarActionInfo => action !== undefined);
  if (matched.length === 0) return [];

  const fullNames = new Set(matched.map((action) => action.fullName));
  let changed = true;
  while (changed) {
    changed = false;
    for (const action of model.actions) {
      if (fullNames.has(action.fullName)) continue;
      if (action.memberOf.some((parent) => fullNames.has(parent))) {
        fullNames.add(action.fullName);
        changed = true;
      }
    }
  }
  return model.actions.filter((action) => fullNames.has(action.fullName));
}

function mergeAttributes(attributes: SchemaAttributeInfo[]): SchemaAttributeInfo[] {
  const merged = new Map<string, SchemaAttributeInfo>();
  for (const attribute of attributes) {
    const existing = merged.get(attribute.name);
    if (!existing) {
      merged.set(attribute.name, { ...attribute });
      continue;
    }
    const types = new Set(existing.type.split(' | '));
    for (const type of attribute.type.split(' | ')) types.add(type);
    merged.set(attribute.name, {
      ...existing,
      type: [...types].join(' | '),
      required: existing.required && attribute.required,
    });
  }
  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** Attributes available on `principal` or `resource` for the scoped actions. */
export function getEntityAttributes(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
  variable: 'principal' | 'resource',
): SchemaAttributeInfo[] {
  const typeNames = actions.flatMap((action) =>
    variable === 'principal' ? action.principalTypes : action.resourceTypes,
  );
  const entities =
    actions.length > 0
      ? typeNames
          .map((name) => findEntityType(model, name))
          .filter((entity): entity is CedarEntityInfo => entity !== undefined)
      : model.entityTypes;
  return mergeAttributes(entities.flatMap((entity) => entity.attributes));
}

/** Context attributes for the scoped actions (or all actions without a scope). */
export function getContextAttributes(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
): SchemaAttributeInfo[] {
  const candidates = actions.length > 0 ? actions : model.actions;
  return mergeAttributes(candidates.flatMap((action) => action.contextAttributes));
}

export function getAllAttributes(model: CedarSchemaModel): SchemaAttributeInfo[] {
  return mergeAttributes([
    ...model.entityTypes.flatMap((entity) => entity.attributes),
    ...model.actions.flatMap((action) => action.contextAttributes),
  ]);
}

export function getAllEntityAttributes(model: CedarSchemaModel): SchemaAttributeInfo[] {
  return mergeAttributes(model.entityTypes.flatMap((entity) => entity.attributes));
}
