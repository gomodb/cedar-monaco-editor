import type { SchemaInput } from '../types.js';
import {
  annotationsFrom,
  asRecord,
  asStringArray,
  attributesFromShape,
  type CedarActionInfo,
  type CedarCommonTypeInfo,
  type CedarEntityInfo,
  type CedarSchemaModel,
  type CedarTypeInfo,
  type CommonTypeDefinition,
  displayType,
  isRecord,
  qualifyName,
  quoteCedarString,
  resolveEntityTypeName,
  resolveType,
  type SchemaAttributeInfo,
  type TypeResolutionContext,
  type UnknownRecord,
} from './schema-types.js';

export type {
  CedarActionInfo,
  CedarCommonTypeInfo,
  CedarEntityInfo,
  CedarSchemaModel,
  CedarTypeInfo,
  SchemaAttributeInfo,
} from './schema-types.js';
export {
  extensionTypeName,
  findAttributeAtPath,
  findNestedAttributes,
  recordAttributes,
  resolveTypeInfo,
} from './schema-types.js';

interface NamespaceEntry {
  namespace: string;
  raw: UnknownRecord;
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

function collectNamespaces(raw: unknown): NamespaceEntry[] {
  if (!isRecord(raw)) return [];
  // Per the Cedar JSON schema format, the top level is always a map from
  // namespace name to namespace definition. The empty namespace is the key
  // `""`, never an unwrapped namespace definition. Namespaces named
  // `actions` / `entityTypes` / `commonTypes` are therefore ordinary keys.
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

function collectActionIds(namespaces: NamespaceEntry[]): Map<string, Set<string>> {
  const actionIdsByType = new Map<string, Set<string>>();
  for (const { namespace, raw } of namespaces) {
    const actionIds = Object.keys(asRecord(raw.actions));
    if (actionIds.length === 0) continue;
    const actionType = qualifyName(namespace, 'Action');
    const ids = actionIdsByType.get(actionType) ?? new Set<string>();
    for (const id of actionIds) ids.add(id);
    actionIdsByType.set(actionType, ids);
  }
  return actionIdsByType;
}

function collectCommonTypes(namespaces: NamespaceEntry[]): Map<string, CommonTypeDefinition> {
  const commonTypes = new Map<string, CommonTypeDefinition>();
  for (const { namespace, raw } of namespaces) {
    for (const [name, definition] of Object.entries(asRecord(raw.commonTypes))) {
      if (!isRecord(definition)) continue;
      commonTypes.set(qualifyName(namespace, name), {
        namespace,
        raw: definition,
      });
    }
  }
  return commonTypes;
}

function normalizeEntity(
  namespace: string,
  name: string,
  rawEntity: unknown,
  context: TypeResolutionContext,
): CedarEntityInfo {
  const entity = asRecord(rawEntity);
  const enumValues = asStringArray(entity.enum);
  const tagsType = entity.tags === undefined ? undefined : resolveType(entity.tags, context);
  const tags = tagsType === undefined ? undefined : displayType(tagsType);
  return {
    name: qualifyName(namespace, name),
    attributes: enumValues.length > 0 ? [] : attributesFromShape(entity.shape, context),
    memberOfTypes: asStringArray(entity.memberOfTypes).map((type) =>
      resolveEntityTypeName(type, context),
    ),
    tags,
    tagsType,
    enumValues: enumValues.length > 0 ? enumValues : undefined,
    external: entity.external === true || undefined,
    annotations: annotationsFrom(entity.annotations),
  };
}

function normalizeAction(
  namespace: string,
  id: string,
  rawAction: unknown,
  context: TypeResolutionContext,
): CedarActionInfo {
  const action = asRecord(rawAction);
  const appliesTo = asRecord(action.appliesTo);
  const actionType = qualifyName(namespace, 'Action');
  const currentActionIds = context.actionIdsByType.get(actionType);
  const rootActionIds = context.actionIdsByType.get('Action');
  const memberOf = (Array.isArray(action.memberOf) ? action.memberOf : [])
    .map((entry) => {
      const reference = asRecord(entry);
      if (typeof reference.id !== 'string') return null;
      const writtenType =
        typeof reference.type === 'string' && reference.type.length > 0
          ? reference.type
          : undefined;
      let type: string;
      if (writtenType !== undefined && writtenType.includes('::')) {
        // Qualified action types (e.g. `Other::Action`) are used as written.
        type = writtenType;
      } else if (currentActionIds?.has(reference.id)) {
        // Cedar resolves an omitted or unqualified `type` by looking for the
        // target action id in the current namespace first.
        type = actionType;
      } else if (rootActionIds?.has(reference.id)) {
        type = 'Action';
      } else {
        // Unresolved target: fall back to the current namespace's action type.
        type = actionType;
      }
      return `${type}::${quoteCedarString(reference.id)}`;
    })
    .filter((value): value is string => value !== null);

  return {
    id,
    actionType,
    fullName: `${actionType}::${quoteCedarString(id)}`,
    principalTypes: asStringArray(appliesTo.principalTypes).map((type) =>
      resolveEntityTypeName(type, context),
    ),
    resourceTypes: asStringArray(appliesTo.resourceTypes).map((type) =>
      resolveEntityTypeName(type, context),
    ),
    contextAttributes: attributesFromShape(appliesTo.context, context),
    memberOf,
    external: action.external === true || undefined,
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
  const commonTypes = collectCommonTypes(namespaces);
  const actionIdsByType = collectActionIds(namespaces);
  const entityTypes: CedarEntityInfo[] = [];
  const actions: CedarActionInfo[] = [];
  const commonTypeInfos: CedarCommonTypeInfo[] = [];

  for (const { namespace, raw: definition } of namespaces) {
    const context: TypeResolutionContext = {
      namespace,
      commonTypes,
      entityNames,
      actionIdsByType,
    };
    for (const [name, entity] of Object.entries(asRecord(definition.entityTypes))) {
      entityTypes.push(normalizeEntity(namespace, name, entity, context));
    }
    for (const [id, action] of Object.entries(asRecord(definition.actions))) {
      actions.push(normalizeAction(namespace, id, action, context));
    }
    for (const [name, rawCommonType] of Object.entries(asRecord(definition.commonTypes))) {
      if (!isRecord(rawCommonType)) continue;
      const typeInfo = resolveType(rawCommonType, context);
      commonTypeInfos.push({
        name: qualifyName(namespace, name),
        type: displayType(typeInfo),
        typeInfo,
        annotations: annotationsFrom(rawCommonType.annotations),
      });
    }
  }

  entityTypes.sort((left, right) => left.name.localeCompare(right.name));
  actions.sort((left, right) => left.fullName.localeCompare(right.fullName));
  commonTypeInfos.sort((left, right) => left.name.localeCompare(right.name));
  return {
    entityTypes,
    actions,
    commonTypes: commonTypeInfos,
    namespaces: namespaces.map((entry) => entry.namespace),
  };
}

/** Finds a common type by full name, or by unambiguous short name. */
export function findCommonType(
  model: CedarSchemaModel,
  name: string,
): CedarCommonTypeInfo | undefined {
  const exact = model.commonTypes.find((commonType) => commonType.name === name);
  if (exact) return exact;
  if (name.includes('::')) return undefined;
  const shortMatches = model.commonTypes.filter(
    (commonType) => commonType.name === name || commonType.name.endsWith(`::${name}`),
  );
  return shortMatches.length === 1 ? shortMatches[0] : undefined;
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
 * Finds an entity type by exact qualified name only. Policy/JSON consumers that
 * must match Cedar's name-resolution rules should use this instead of the
 * short-name fallback in `findEntityType`.
 */
export function findEntityTypeExact(
  model: CedarSchemaModel,
  name: string,
): CedarEntityInfo | undefined {
  return model.entityTypes.find((entity) => entity.name === name);
}

/**
 * Finds an action by exact action type + id. An empty `actionType` defaults to
 * the root `Action` type; no short-name, suffix or unique-id fallback is
 * applied, matching Cedar's strict action UID resolution.
 */
export function findAction(
  model: CedarSchemaModel,
  actionType: string,
  id: string,
): CedarActionInfo | undefined {
  const normalizedType = actionType || 'Action';
  return model.actions.find((action) => action.id === id && action.actionType === normalizedType);
}

export interface CedarActionScopeReference {
  actionType: string;
  id: string;
  /**
   * `eq` matches only the referenced action; `in` (or omitted, for legacy
   * callers) also includes transitive descendant actions via `memberOf`.
   */
  operator?: 'eq' | 'in';
}

/**
 * Resolves action UIDs referenced by a policy's `action` constraint. `eq`
 * references match only the referenced action; `in` (and references without an
 * operator, for legacy callers) include transitive descendants of action
 * groups. The union across references is returned in model order; empty input
 * or only-unresolvable references return no actions.
 */
export function resolveActionScope(
  model: CedarSchemaModel,
  references: ReadonlyArray<CedarActionScopeReference>,
): CedarActionInfo[] {
  const included = new Set<string>();
  const expanded = new Set<string>();
  for (const reference of references) {
    const action = findAction(model, reference.actionType, reference.id);
    if (!action) continue;
    included.add(action.fullName);
    if (reference.operator !== 'eq') expanded.add(action.fullName);
  }
  if (expanded.size === 0) {
    return model.actions.filter((action) => included.has(action.fullName));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const action of model.actions) {
      if (expanded.has(action.fullName)) continue;
      if (action.memberOf.some((parent) => expanded.has(parent))) {
        expanded.add(action.fullName);
        included.add(action.fullName);
        changed = true;
      }
    }
  }
  return model.actions.filter((action) => included.has(action.fullName));
}

/** Merges attribute declarations from multiple possible record shapes. */
export function mergeSchemaAttributes(attributes: SchemaAttributeInfo[]): SchemaAttributeInfo[] {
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
      typeInfo: existing.type === attribute.type ? existing.typeInfo : undefined,
    });
  }
  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name));
}

function entitiesForVariable(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
  variable: 'principal' | 'resource',
): CedarEntityInfo[] {
  const typeNames = actions.flatMap((action) =>
    variable === 'principal' ? action.principalTypes : action.resourceTypes,
  );
  return actions.length > 0
    ? typeNames
        .map((name) => findEntityType(model, name))
        .filter((entity): entity is CedarEntityInfo => entity !== undefined)
    : model.entityTypes;
}

/** Attributes available on `principal` or `resource` for the scoped actions. */
export function getEntityAttributes(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
  variable: 'principal' | 'resource',
): SchemaAttributeInfo[] {
  return mergeSchemaAttributes(
    entitiesForVariable(model, actions, variable).flatMap((entity) => entity.attributes),
  );
}

/** Tag value types available on `principal` or `resource` for scoped actions. */
export function getEntityTags(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
  variable: 'principal' | 'resource',
): string[] {
  const tags = entitiesForVariable(model, actions, variable)
    .map((entity) => entity.tags)
    .filter((tag): tag is string => tag !== undefined);
  return [...new Set(tags)];
}

/** Structured tag value types available on `principal` or `resource`. */
export function getEntityTagTypes(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
  variable: 'principal' | 'resource',
): CedarTypeInfo[] {
  return entitiesForVariable(model, actions, variable)
    .map((entity) => entity.tagsType)
    .filter((tag): tag is CedarTypeInfo => tag !== undefined);
}

/** Context attributes for the scoped actions (or all actions without a scope). */
export function getContextAttributes(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
): SchemaAttributeInfo[] {
  const candidates = actions.length > 0 ? actions : model.actions;
  return mergeSchemaAttributes(candidates.flatMap((action) => action.contextAttributes));
}

export function getAllAttributes(model: CedarSchemaModel): SchemaAttributeInfo[] {
  return mergeSchemaAttributes([
    ...model.entityTypes.flatMap((entity) => entity.attributes),
    ...model.actions.flatMap((action) => action.contextAttributes),
  ]);
}

export function getAllEntityAttributes(model: CedarSchemaModel): SchemaAttributeInfo[] {
  return mergeSchemaAttributes(model.entityTypes.flatMap((entity) => entity.attributes));
}
