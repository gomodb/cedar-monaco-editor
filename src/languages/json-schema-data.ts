/** Shared Cedar JSON schema key/type metadata for completion and hover. */

import type { languages } from 'monaco-editor';

import {
  currentActionIdFromPath,
  isActionMemberOfPath,
  type JsonCompletionContext,
  selectedSiblingType,
} from './json-context.js';
import {
  extensionFunctionForType,
  extensionTypeForFunction,
  JSON_SCHEMA_EXTENSION_FUNCTIONS,
  JSON_SCHEMA_EXTENSION_VALUES,
  JSON_SCHEMA_PRIMITIVE_TYPE_VALUES,
  JSON_SCHEMA_TYPE_VALUES,
} from './json-schema-constants.js';
import {
  SCHEMA_ACTION_KEYS,
  SCHEMA_APPLIES_TO_KEYS,
  SCHEMA_ATTRIBUTE_TYPE_KEYS,
  SCHEMA_ENTITY_KEYS,
  SCHEMA_MEMBER_OF_KEYS,
  SCHEMA_NAMESPACE_KEYS,
  SCHEMA_SHAPE_KEYS,
  SCHEMA_TYPE_KEYS,
  SCHEMA_VALUE_TYPE_KEYS,
  schemaActionIdValues,
  schemaActionTypeValues,
  schemaCommonTypeValues,
  schemaEntityTypeValues,
  type SchemaNameIndex,
  schemaNamespaceFromPath,
  schemaRecordCommonTypeValues,
  type SchemaTypeObjectPosition,
  schemaTypeObjectPosition,
  unique,
} from './json-schema-names.js';
import { isUserNamedKeyContainer } from './json-schema-paths.js';
import {
  type CedarEntityInfo,
  type CedarTypeInfo,
  extensionTypeName as schemaExtensionTypeName,
  resolveTypeInfo,
} from './schema-model.js';

export {
  type JsonValueModeSelection,
  resolveJsonModeValueContext,
  resolveSchemaJsonValueContext,
  type SchemaJsonValueContext,
  type SchemaJsonValueRoot,
  type SchemaJsonValueWrapper,
} from './json-schema-value-context.js';

export {
  extensionFunctionForType,
  extensionTypeForFunction,
  JSON_SCHEMA_EXTENSION_FUNCTIONS,
  JSON_SCHEMA_EXTENSION_VALUES,
  JSON_SCHEMA_PRIMITIVE_TYPE_VALUES,
  JSON_SCHEMA_TYPE_VALUES,
};

/**
 * Null-prototype lookup table so user text such as `constructor`, `toString`,
 * or `__proto__` never resolves to `Object.prototype` members.
 */
function lookupTable<T>(entries: Readonly<Record<string, T>>): Readonly<Record<string, T>> {
  const table: Record<string, T> = Object.create(null);
  for (const [key, value] of Object.entries(entries)) table[key] = value;
  return Object.freeze(table);
}

export const JSON_SCHEMA_TYPE_DOCS: Readonly<Record<string, string>> = lookupTable({
  String: 'Cedar string type.',
  Long: 'Cedar 64-bit integer type.',
  Boolean: 'Cedar boolean type.',
  Bool: 'Cedar boolean primitive; alias of `Boolean`.',
  Set: 'Cedar set type; define its element type with `element`.',
  Record: 'Cedar record type; define its attributes with `attributes`.',
  Entity: 'Cedar entity reference type; `name` selects the entity type.',
  EntityOrCommon:
    'Entity reference or common type; `name` selects it. The common type is preferred when both exist; built-in primitives and extension names are also accepted.',
  Extension: 'Cedar extension type; `name` selects ipaddr, decimal, datetime, or duration.',
  ipaddr: 'Cedar IP address extension type.',
  decimal: 'Cedar decimal extension type.',
  datetime: 'Cedar datetime extension type.',
  duration: 'Cedar duration extension type.',
});

export const JSON_SCHEMA_KEY_DOCS: Readonly<Record<string, string>> = lookupTable({
  uid: 'Entity UID object (`type` and `id`).',
  attrs: 'Entity attributes, keyed by attribute name.',
  parents: 'Array of parent entity UIDs.',
  tags: 'Entity tags: tag values keyed by tag name in entities, or a tag type specification in schemas.',
  type: 'Cedar type kind or name; in entity UIDs it names the entity type, and inside `memberOf` it names the action entity type.',
  id: 'Entity id string; inside `memberOf` it names the parent action id.',
  entityTypes: 'Entity type definitions in this namespace.',
  actions: 'Action definitions in this namespace.',
  commonTypes: 'Common type definitions in this namespace.',
  annotations: 'Schema annotations: string key/value pairs. Not allowed on the empty namespace.',
  shape: 'Entity attribute shape (`type: "Record"`, `attributes`).',
  memberOfTypes: 'Parent entity types for entities of this type.',
  appliesTo: 'Principal/resource types and context for this action.',
  memberOf: 'Parent action group UIDs (`type` and `id` objects).',
  principalTypes: 'Entity types allowed as principal.',
  resourceTypes: 'Entity types allowed as resource.',
  context: 'Context type for this action (a Cedar type specification).',
  attributes: 'Record attribute definitions, keyed by attribute name.',
  element: 'Element type for a Set.',
  name: 'Entity, common type, extension, or built-in name selected by `type`.',
  enum: 'Enumerated entity values: entities of this type may only use one of these ids.',
  required: 'Whether the attribute is required; defaults to true.',
  external: 'Declare this entity or action as external (resolved by schema linking).',
  __entity: 'Entity value wrapper (`type` and `id`).',
  __extn: 'Extension value wrapper (`fn` and `arg`).',
});

function schemaTypeValues(names: SchemaNameIndex, namespace: string | null): string[] {
  if (namespace === null) return [];
  const commonValues = schemaCommonTypeValues(names, namespace);
  // Entity names are never valid directly in `type`; they are referenced via
  // `Entity`/`EntityOrCommon` and `name`.
  return unique([...JSON_SCHEMA_TYPE_VALUES, ...JSON_SCHEMA_EXTENSION_VALUES, ...commonValues]);
}

/**
 * Primitive spellings accepted as an `EntityOrCommon` `name`: Cedar accepts
 * `Bool` but rejects `Boolean` there, unlike top-level `type`.
 */
export const JSON_SCHEMA_PRIMITIVE_NAME_VALUES: readonly string[] =
  JSON_SCHEMA_PRIMITIVE_TYPE_VALUES.filter((value) => value !== 'Boolean');

/** Kinds of value a schema type-object `name` key can select. */
export type SchemaNameKind = 'entity' | 'common' | 'recordCommon' | 'extension' | 'primitive';

/**
 * Allowed `name` value kinds for a schema type object, given its position and
 * the selected sibling `type`.
 *
 * - Shape and action-context type objects (`shape`/`context`) must resolve to
 *   `Record`, so `name` only selects a record-typed common type after
 *   `EntityOrCommon`.
 * - `type: "Entity"` accepts entity names only; `type: "Extension"` accepts
 *   extension names only.
 * - `type: "EntityOrCommon"` additionally accepts primitives (except
 *   `Boolean`) and extensions; other or omitted types accept entity, common,
 *   and extension names.
 *
 * Completion candidates and hover documentation both derive their allowed
 * kinds from this classifier so the two cannot drift apart.
 */
export function schemaNameKinds(
  objectPosition: SchemaTypeObjectPosition,
  siblingType: string | undefined,
): readonly SchemaNameKind[] {
  if (objectPosition !== 'general') {
    return siblingType === 'EntityOrCommon' ? ['recordCommon'] : [];
  }
  switch (siblingType) {
    case 'Entity':
      return ['entity'];
    case 'Extension':
      return ['extension'];
    case 'EntityOrCommon':
      return ['entity', 'common', 'extension', 'primitive'];
    default:
      return ['entity', 'common', 'extension'];
  }
}

function schemaNameValues(
  context: JsonCompletionContext,
  text: string,
  names: SchemaNameIndex,
  namespace: string | null,
): string[] {
  if (namespace === null) return [];
  const kinds = schemaNameKinds(
    schemaTypeObjectPosition(context.path),
    selectedSiblingType(text, context),
  );
  if (kinds.length === 0) return [];
  const values: string[] = [];
  if (kinds.includes('entity')) values.push(...schemaEntityTypeValues(names, namespace));
  if (kinds.includes('recordCommon')) {
    values.push(...schemaRecordCommonTypeValues(names, namespace));
  } else if (kinds.includes('common')) {
    values.push(...schemaCommonTypeValues(names, namespace));
  }
  // `EntityOrCommon` names accept non-`Boolean` primitive spellings and
  // extension names; keep the established entity/common/primitive/extension
  // candidate order.
  if (kinds.includes('primitive')) values.push(...JSON_SCHEMA_PRIMITIVE_NAME_VALUES);
  if (kinds.includes('extension')) values.push(...JSON_SCHEMA_EXTENSION_VALUES);
  return unique(values);
}

/** True for values of `principalTypes`/`resourceTypes`/`memberOfTypes`. */
export function isEntityListValueContext(context: JsonCompletionContext): boolean {
  const { path, key } = context;
  if (schemaNamespaceFromPath(path) === null) return false;
  const last = path[path.length - 1];
  if (last === 'memberOfTypes') {
    return path.length === 4 && path[1] === 'entityTypes' && path[3] === 'memberOfTypes';
  }
  if (last === 'principalTypes' || last === 'resourceTypes') {
    return path.length === 5 && path[1] === 'actions' && path[3] === 'appliesTo';
  }
  if (key === 'memberOfTypes') return path.length === 3 && path[1] === 'entityTypes';
  if (key === 'principalTypes' || key === 'resourceTypes') {
    return path.length === 4 && path[1] === 'actions' && path[3] === 'appliesTo';
  }
  return false;
}

/** True for values of boolean schema keys (`required`, `external`). */
export function isBooleanSchemaValueContext(context: JsonCompletionContext): boolean {
  const { key, path } = context;
  if (key !== 'required' && key !== 'external') return false;
  // Attribute names may themselves be `required`, and declarations may be
  // named `external`; only structural positions are boolean values.
  if (isUserNamedKeyContainer(path)) return false;
  if (key === 'required') return path.length >= 5 && path[path.length - 2] === 'attributes';
  return path.length === 3 && (path[1] === 'entityTypes' || path[1] === 'actions');
}

export function schemaValueCandidates(
  context: JsonCompletionContext,
  text: string,
  names: SchemaNameIndex,
): string[] {
  const { path, key } = context;
  // Values of user-named keys (entities/actions/common types/attributes named
  // like schema keywords, namespaces, annotations) are never schema type values.
  if (isUserNamedKeyContainer(path)) return [];
  const namespace = schemaNamespaceFromPath(path);

  if (isActionMemberOfPath(path)) {
    if (key === 'type') return schemaActionTypeValues(names, namespace);
    if (key === 'id') {
      return schemaActionIdValues(
        names,
        namespace,
        selectedSiblingType(text, context),
        currentActionIdFromPath(path),
      );
    }
    return [];
  }

  if (isEntityListValueContext(context)) {
    // Callers always pass names merged with the schema model, so every model
    // entity type is already representable here.
    return schemaEntityTypeValues(names, namespace);
  }

  const objectPosition = schemaTypeObjectPosition(path);
  if (key === 'type') {
    if (objectPosition !== 'general') {
      if (namespace === null) return [];
      // Shapes and contexts accept `Record`, `EntityOrCommon` (with `name`
      // selecting a record-typed common type), and record-typed common names.
      return unique([
        'Record',
        'EntityOrCommon',
        ...schemaRecordCommonTypeValues(names, namespace),
      ]);
    }
    return schemaTypeValues(names, namespace);
  }
  if (key === 'name') {
    if (objectPosition !== 'general') {
      if (selectedSiblingType(text, context) !== 'EntityOrCommon') return [];
      return schemaRecordCommonTypeValues(names, namespace);
    }
    return schemaNameValues(context, text, names, namespace);
  }
  return [];
}

export const ENTITY_OBJECT_KEYS = ['uid', 'attrs', 'parents', 'tags'] as const;
export const UID_KEYS = ['type', 'id'] as const;
export const EXTENSION_KEYS = ['fn', 'arg'] as const;

/**
 * Full structural key lists in canonical within-list order. Keys are shared
 * across lists (`annotations`, `tags`, `type`, ...), so a single canonical rank
 * is a topological merge of the full lists; filtering for `existingKeys` must
 * never change the order in which keys are ranked.
 */
const CANONICAL_KEY_LISTS: readonly (readonly string[])[] = [
  ENTITY_OBJECT_KEYS,
  UID_KEYS,
  EXTENSION_KEYS,
  ['__entity'],
  ['__extn'],
  SCHEMA_NAMESPACE_KEYS,
  SCHEMA_ENTITY_KEYS,
  SCHEMA_ACTION_KEYS,
  SCHEMA_APPLIES_TO_KEYS,
  SCHEMA_SHAPE_KEYS,
  SCHEMA_TYPE_KEYS,
  SCHEMA_VALUE_TYPE_KEYS,
  SCHEMA_ATTRIBUTE_TYPE_KEYS,
  SCHEMA_MEMBER_OF_KEYS,
];

function canonicalKeyOrder(lists: readonly (readonly string[])[]): Map<string, number> {
  const insertion = new Map<string, number>();
  const successors = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const list of lists) {
    for (const key of list) {
      if (!insertion.has(key)) insertion.set(key, insertion.size);
      if (!successors.has(key)) successors.set(key, new Set());
      if (!indegree.has(key)) indegree.set(key, 0);
    }
    for (const [index, from] of list.entries()) {
      const to = list[index + 1];
      if (to === undefined) continue;
      const outgoing = successors.get(from);
      if (!outgoing || outgoing.has(to)) continue;
      outgoing.add(to);
      indegree.set(to, (indegree.get(to) ?? 0) + 1);
    }
  }
  const ready = [...indegree.entries()].filter(([, degree]) => degree === 0).map(([key]) => key);
  const order = new Map<string, number>();
  while (ready.length > 0) {
    ready.sort((left, right) => (insertion.get(left) ?? 0) - (insertion.get(right) ?? 0));
    const key = ready.shift()!;
    order.set(key, order.size);
    for (const next of successors.get(key) ?? []) {
      const degree = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, degree);
      if (degree === 0) ready.push(next);
    }
  }
  for (const key of insertion.keys()) {
    if (!order.has(key)) order.set(key, order.size);
  }
  return order;
}

/**
 * Canonical structural key rank, recorded once from the full key lists so
 * `sortText` is deterministic across documents and editors.
 */
export const KEY_INSERT_ORDER: ReadonlyMap<string, number> = canonicalKeyOrder(CANONICAL_KEY_LISTS);

export function orderedKeys(keys: readonly string[]): string[] {
  return [...keys].sort(
    (left, right) => (KEY_INSERT_ORDER.get(left) ?? 99) - (KEY_INSERT_ORDER.get(right) ?? 99),
  );
}

export function escapeStringContent(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

export function valueItems(
  values: string[],
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
  detail: string,
): languages.CompletionItem[] {
  return values.map((value, index) => ({
    label: value,
    kind: kinds.Value,
    insertText: context.inString ? escapeStringContent(value) : JSON.stringify(value),
    filterText: value,
    detail,
    range,
    sortText: `3_${index.toString().padStart(3, '0')}`,
  }));
}

export function enumValueItems(
  entity: CedarEntityInfo | undefined,
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  return entity?.enumValues
    ? valueItems(entity.enumValues, context, range, kinds, `enum value for ${entity.name}`)
    : [];
}

export function entityTypeName(typeInfo: CedarTypeInfo | undefined): string | undefined {
  const resolved = resolveTypeInfo(typeInfo);
  return resolved?.kind === 'entity' ? resolved.name : undefined;
}

export function extensionTypeName(typeInfo: CedarTypeInfo | undefined): string | undefined {
  // Delegate to the shared schema helper so `__cedar::`-qualified extension
  // names (for example `{"type":"__cedar::ipaddr"}`) resolve against the
  // unqualified extension function and documentation tables.
  return schemaExtensionTypeName(typeInfo) ?? undefined;
}
