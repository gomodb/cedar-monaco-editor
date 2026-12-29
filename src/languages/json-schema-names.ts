/**
 * Tolerant name extraction for Cedar JSON schema completion.
 *
 * The JSON document is often incomplete while the user types, so this scans
 * object members while skipping nested containers/strings instead of requiring
 * valid JSON. It only recovers schema namespace, entity-type, action, and
 * common-type names.
 *
 * Cedar JSON schemas are always a map from namespace names to namespace
 * definitions. The empty namespace is written as `{"": {...}}`; a top-level
 * `{"entityTypes": ...}` object is not a supported schema root.
 */

import { parseJsonDocument } from '../core/json/parser.js';
import type { JsonDocument, JsonNode, JsonObjectNode } from '../core/json/types.js';
import {
  isActionMemberOfPath,
  type JsonCompletionContext,
  selectedSiblingBoolean,
  selectedSiblingType,
} from './json-context.js';
import {
  classifyCommonTypes,
  type CommonTypeDeclaration,
  qualifiedKey,
  type SchemaCommonTypeKind,
} from './json-schema-common-types.js';
import { isAttributeDefinitionObjectPath } from './json-schema-paths.js';
import { splitQualifiedName } from './qualified-name.js';
import { type CedarEntityInfo, type CedarSchemaModel, resolveTypeInfo } from './schema-model.js';

export type { SchemaCommonTypeKind } from './json-schema-common-types.js';

export const SCHEMA_NAMESPACE_KEYS = [
  'entityTypes',
  'actions',
  'commonTypes',
  'annotations',
] as const;
export const SCHEMA_NAMESPACE_KEYS_NO_ANNOTATIONS = [
  'entityTypes',
  'actions',
  'commonTypes',
] as const;
const SCHEMA_NAMESPACE_KEY_SET: ReadonlySet<string> = new Set(SCHEMA_NAMESPACE_KEYS);

export interface SchemaNamespaceNames {
  entityTypes: string[];
  actions: string[];
  commonTypes: string[];
}

export interface SchemaNameIndex {
  namespaces: Map<string, SchemaNamespaceNames>;
  /**
   * Classification of common type definitions keyed by namespace-qualified
   * name (`App::R`; root common types stay unqualified). Used to restrict
   * shape/context types to common types that resolve to `Record`.
   */
  commonTypeKinds: Map<string, SchemaCommonTypeKind>;
}

function objectChild(node: JsonNode | null | undefined, key: string): JsonObjectNode | undefined {
  if (!node || node.kind !== 'object') return undefined;
  let found: JsonObjectNode | undefined;
  for (const property of node.properties) {
    if (property.key.value === key && property.value?.kind === 'object') found = property.value;
  }
  return found;
}

function propertyKeys(node: JsonNode | null | undefined): string[] {
  if (!node || node.kind !== 'object') return [];
  return node.properties.map((property) => property.key.value);
}

/**
 * Extracts namespace/entity/action/common-type names from a possibly incomplete
 * schema. Uses the tolerant JSON AST so comments (including `//` before root
 * braces or `/* } *\/` between members) never truncate the names index.
 */
export function collectSchemaNames(text: string, document?: JsonDocument): SchemaNameIndex {
  const namespaces = new Map<string, SchemaNamespaceNames>();
  const declarations = new Map<string, CommonTypeDeclaration>();
  const parsed = document?.text === text ? document : parseJsonDocument(text);
  const root = parsed.root;
  if (!root || root.kind !== 'object') {
    return { namespaces, commonTypeKinds: new Map() };
  }
  for (const namespaceProperty of root.properties) {
    const definition = namespaceProperty.value;
    if (!definition || definition.kind !== 'object') continue;
    const commonTypesNode = objectChild(definition, 'commonTypes');
    const commonTypes = propertyKeys(commonTypesNode);
    const entityTypes = propertyKeys(objectChild(definition, 'entityTypes'));
    const actions = propertyKeys(objectChild(definition, 'actions'));
    if (entityTypes.length === 0 && actions.length === 0 && commonTypes.length === 0) continue;
    const namespace = namespaceProperty.key.value;
    namespaces.set(namespace, { entityTypes, actions, commonTypes });
    if (commonTypesNode) {
      for (const property of commonTypesNode.properties) {
        if (!property.value) continue;
        declarations.set(qualifiedKey(namespace, property.key.value), {
          namespace,
          node: property.value,
        });
      }
    }
  }
  return { namespaces, commonTypeKinds: classifyCommonTypes(declarations) };
}

/**
 * Maps a JSON schema completion container path to its current namespace.
 *
 * The top-level object is always a namespace map, so `path[0]` is the namespace
 * key (including the empty namespace `""`). Paths that point at schema root
 * keys without a namespace wrapper (for example `{"entityTypes":{"User":{"|` or
 * the contents of an unwrapped root object) have no namespace and return null.
 */
export function schemaNamespaceFromPath(path: string[]): string | null {
  if (path.length === 0) return null;
  if (path[0] === '') return '';
  if (path.length >= 2 && !SCHEMA_NAMESPACE_KEY_SET.has(path[1])) return null;
  return path[0];
}

/** Deduplicates candidate values while preserving their first-seen order. */
export function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function namespacedValues(
  namespaces: Map<string, SchemaNamespaceNames>,
  namespace: string | null,
  select: (definitions: SchemaNamespaceNames, namespace: string) => string[],
): string[] {
  if (namespace === null) return [];
  const values: string[] = [];
  for (const [name, definitions] of namespaces) {
    const selected = select(definitions, name);
    if (name === namespace || name === '') {
      values.push(...selected);
    } else {
      values.push(...selected.map((value) => `${name}::${value}`));
    }
  }
  return unique(values);
}

/**
 * Entity types usable in the current namespace: local names stay unqualified,
 * root names stay unqualified, and other namespaces are qualified.
 */
export function schemaEntityTypeValues(index: SchemaNameIndex, namespace: string | null): string[] {
  return namespacedValues(index.namespaces, namespace, (definitions) => definitions.entityTypes);
}

/**
 * Common type names usable in the current namespace, with the same
 * current/root-unqualified, other-namespace-qualified convention as entities.
 */
export function schemaCommonTypeValues(index: SchemaNameIndex, namespace: string | null): string[] {
  return namespacedValues(index.namespaces, namespace, (definitions) => definitions.commonTypes);
}

/**
 * Common types usable as an entity shape or action context type: only
 * definitions that resolve to `Record` (directly, through an alias, or through
 * `EntityOrCommon` pointing at a record common type).
 */
export function schemaRecordCommonTypeValues(
  index: SchemaNameIndex,
  namespace: string | null,
): string[] {
  if (namespace === null) return [];
  // A root-namespace common type with the same name is shadowed by the current
  // namespace's declaration, so do not offer it as an unqualified candidate.
  const currentNames = new Set(index.namespaces.get(namespace)?.commonTypes ?? []);
  return namespacedValues(index.namespaces, namespace, (definitions, ownerNamespace) =>
    definitions.commonTypes.filter((name) => {
      if (ownerNamespace === '' && namespace !== '' && currentNames.has(name)) return false;
      return index.commonTypeKinds.get(qualifiedKey(ownerNamespace, name)) === 'record';
    }),
  );
}

/**
 * Shape (`entityTypes.*.shape`) and action context (`actions.*.appliesTo.context`)
 * are the two schema objects whose `type` must resolve to a record.
 */
export type SchemaTypeObjectPosition = 'shape' | 'context' | 'general';

export function schemaTypeObjectPosition(path: string[]): SchemaTypeObjectPosition {
  if (path.length === 4 && path[1] === 'entityTypes' && path[3] === 'shape') return 'shape';
  if (
    path.length === 5 &&
    path[1] === 'actions' &&
    path[3] === 'appliesTo' &&
    path[4] === 'context'
  ) {
    return 'context';
  }
  return 'general';
}

/**
 * Action entity types usable for `memberOf` objects: the current namespace's
 * action type first (when it has actions), then root, then other namespaces
 * that define actions. Namespaces without actions are never suggested.
 */
export function schemaActionTypeValues(index: SchemaNameIndex, namespace: string | null): string[] {
  if (namespace === null) return [];
  const values: string[] = [];
  const addNamespace = (name: string): void => {
    const definitions = index.namespaces.get(name);
    if (!definitions?.actions.length) return;
    const type = name === '' ? 'Action' : `${name}::Action`;
    if (!values.includes(type)) values.push(type);
  };
  addNamespace(namespace);
  if (namespace !== '') addNamespace('');
  for (const name of index.namespaces.keys()) {
    if (name !== namespace && name !== '') addNamespace(name);
  }
  return values;
}

/** Namespace portion of an action entity type such as `App::Action` or `Action`. */
function actionTypeNamespace(actionType: string): string | null {
  if (actionType === 'Action') return '';
  if (actionType.endsWith('::Action')) return actionType.slice(0, -'::Action'.length);
  return null;
}

/**
 * Action ids usable in `memberOf` objects, filtered by the explicit `type` when
 * one is selected and excluding the action currently being defined so a group
 * cannot become its own parent.
 *
 * Cedar resolves an omitted or unqualified `type: "Action"` by looking for the
 * target id in the current namespace first and then the root namespace. Only
 * qualified types refer to other namespaces.
 */
export function schemaActionIdValues(
  index: SchemaNameIndex,
  namespace: string | null,
  selectedType?: string,
  currentActionId?: string,
): string[] {
  if (namespace === null) return [];
  const selected = selectedType ?? '';
  const qualified = selected !== '' && selected !== 'Action' && selected.includes('::');
  let targetNamespaces: string[];
  if (selected === '' || selected === 'Action') {
    targetNamespaces = namespace === '' ? [''] : [namespace, ''];
  } else if (qualified) {
    const target = actionTypeNamespace(selected);
    if (target === null) return [];
    targetNamespaces = [target];
  } else {
    return [];
  }

  const values: string[] = [];
  const seen = new Set<string>();
  for (const target of targetNamespaces) {
    const actions = index.namespaces.get(target)?.actions ?? [];
    for (const id of actions) {
      // For unqualified references the id resolves in the current namespace
      // first, so the in-progress action id must be excluded from every target
      // (a root action with the same id would be shadowed by the current one).
      const resolvesToSelf =
        currentActionId !== undefined &&
        id === currentActionId &&
        (!qualified || target === namespace);
      if (resolvesToSelf || seen.has(id)) continue;
      seen.add(id);
      values.push(id);
    }
  }
  return values;
}

/**
 * Merges entity and common type names from an available schema model into a
 * name index extracted from JSON text. Names from the current document stay
 * first; model names fill in declarations that are missing or incomplete.
 * Action names are always taken from the current JSON document.
 */
export function mergeSchemaNamesWithModel(
  index: SchemaNameIndex,
  model: CedarSchemaModel | null,
): SchemaNameIndex {
  if (!model) return index;
  const namespaces = new Map<string, SchemaNamespaceNames>();
  const commonTypeKinds = new Map(index.commonTypeKinds);
  for (const [name, definitions] of index.namespaces) {
    namespaces.set(name, {
      entityTypes: [...definitions.entityTypes],
      actions: [...definitions.actions],
      commonTypes: [...definitions.commonTypes],
    });
  }
  const ensure = (namespace: string): SchemaNamespaceNames => {
    let entry = namespaces.get(namespace);
    if (!entry) {
      entry = { entityTypes: [], actions: [], commonTypes: [] };
      namespaces.set(namespace, entry);
    }
    return entry;
  };
  for (const entity of model.entityTypes) {
    const { namespace, name } = splitQualifiedName(entity.name);
    const entry = ensure(namespace);
    if (!entry.entityTypes.includes(name)) entry.entityTypes.push(name);
  }
  for (const commonType of model.commonTypes) {
    const { namespace, name } = splitQualifiedName(commonType.name);
    const entry = ensure(namespace);
    if (!entry.commonTypes.includes(name)) entry.commonTypes.push(name);
    const key = qualifiedKey(namespace, name);
    const currentKind = index.commonTypeKinds.get(key);
    // A determinate definition in the document being edited wins; otherwise
    // fill in the missing/incomplete definition from the model.
    if (currentKind === undefined || currentKind === 'unknown') {
      commonTypeKinds.set(
        key,
        resolveTypeInfo(commonType.typeInfo)?.kind === 'record' ? 'record' : 'non-record',
      );
    }
  }
  return { namespaces, commonTypeKinds };
}

export const SCHEMA_ENTITY_KEYS = [
  'shape',
  'enum',
  'memberOfTypes',
  'tags',
  'annotations',
  'external',
] as const;
export const SCHEMA_ACTION_KEYS = ['appliesTo', 'memberOf', 'annotations', 'external'] as const;
export const SCHEMA_APPLIES_TO_KEYS = ['principalTypes', 'resourceTypes', 'context'] as const;
export const SCHEMA_SHAPE_KEYS = ['type', 'attributes'] as const;
/** Type-object keys that accept annotations (common type definitions). */
export const SCHEMA_TYPE_KEYS = ['type', 'attributes', 'element', 'name', 'annotations'] as const;
/** Type-object keys for tags and set elements, where annotations are not accepted. */
export const SCHEMA_VALUE_TYPE_KEYS = ['type', 'attributes', 'element', 'name'] as const;
export const SCHEMA_ATTRIBUTE_TYPE_KEYS = [
  'type',
  'attributes',
  'element',
  'name',
  'annotations',
  'required',
] as const;
export const SCHEMA_MEMBER_OF_KEYS = ['type', 'id'] as const;

function typeObjectKeys(
  kind: 'attribute' | 'common' | 'value',
  selectedType: string | undefined,
): string[] {
  let all: readonly string[];
  if (kind === 'attribute') all = SCHEMA_ATTRIBUTE_TYPE_KEYS;
  else if (kind === 'common') all = SCHEMA_TYPE_KEYS;
  else all = SCHEMA_VALUE_TYPE_KEYS;
  if (!selectedType) return [...all];
  let allowed: Set<string>;
  switch (selectedType) {
    case 'Record':
      allowed = new Set(['type', 'attributes']);
      break;
    case 'Set':
      allowed = new Set(['type', 'element']);
      break;
    case 'Entity':
    case 'EntityOrCommon':
    case 'Extension':
      allowed = new Set(['type', 'name']);
      break;
    default:
      allowed = new Set(['type']);
      break;
  }
  if (kind !== 'value') allowed.add('annotations');
  if (kind === 'attribute') allowed.add('required');
  return all.filter((key) => allowed.has(key));
}

function shapeObjectKeys(selectedType: string | undefined): string[] {
  if (!selectedType) return [...SCHEMA_SHAPE_KEYS];
  if (selectedType === 'Record') return ['type', 'attributes'];
  // Cedar accepts EntityOrCommon for shapes and action contexts when `name`
  // points at a record-typed common type.
  if (selectedType === 'EntityOrCommon') return ['type', 'name'];
  return ['type'];
}

/**
 * Structural keys allowed at a Cedar JSON schema key position. The schema root
 * is always a namespace map: `path[0]` is the namespace key (`""` for the empty
 * namespace) and unwrapped root objects have no namespace, so they get none.
 */
export function schemaKeyCandidates(context: JsonCompletionContext, text: string): string[] {
  const { path } = context;
  if (path.length === 0) return [];
  if (path.length === 1) {
    return path[0] === '' ? [...SCHEMA_NAMESPACE_KEYS_NO_ANNOTATIONS] : [...SCHEMA_NAMESPACE_KEYS];
  }
  if (schemaNamespaceFromPath(path) === null) return [];
  const container = path[1];
  const existing = new Set(context.existingKeys);
  const selectedType = selectedSiblingType(text, context);
  // `external: false` does not make an entity/action external; only an exact
  // boolean `true` does. Unknown/incomplete values keep the conservative
  // behavior of treating the declaration as external.
  const external = selectedSiblingBoolean(text, context, 'external');
  const externalActive = external === true || (external === undefined && existing.has('external'));
  if (path.length === 2) return [];

  if (path.length === 3) {
    if (container === 'entityTypes') {
      if (existing.has('enum')) return ['annotations'];
      if (externalActive) return ['memberOfTypes', 'annotations'];
      const hasShapeOrTags = existing.has('shape') || existing.has('tags');
      return SCHEMA_ENTITY_KEYS.filter((key) => {
        if (hasShapeOrTags && (key === 'enum' || key === 'external')) return false;
        // Cedar rejects enum entities that also declare memberOfTypes.
        if (key === 'enum' && existing.has('memberOfTypes')) return false;
        return true;
      });
    }
    if (container === 'actions') {
      if (externalActive) return ['memberOf', 'annotations'];
      return SCHEMA_ACTION_KEYS.filter((key) => !(existing.has('appliesTo') && key === 'external'));
    }
    if (container === 'commonTypes') return typeObjectKeys('common', selectedType);
    return [];
  }

  const last = path[path.length - 1];
  if (container === 'actions' && path.length === 4 && last === 'appliesTo') {
    return [...SCHEMA_APPLIES_TO_KEYS];
  }
  if (isActionMemberOfPath(path)) return [...SCHEMA_MEMBER_OF_KEYS];
  // Attribute names can themselves be `shape`, `context`, `element`, `tags`,
  // `annotations`, or `attributes`, so an attribute definition object must win
  // over keyword-name checks.
  if (isAttributeDefinitionObjectPath(path)) return typeObjectKeys('attribute', selectedType);
  if (last === 'annotations') return [];
  if (last === 'attributes') return [];
  if (last === 'shape' || last === 'context') return shapeObjectKeys(selectedType);
  if (last === 'element' || last === 'tags') return typeObjectKeys('value', selectedType);
  return [];
}

/**
 * Finds a model declaration by name. Unqualified names resolve in the current
 * namespace first and then fall back to the root namespace, so a
 * current-namespace declaration wins when both exist; qualified names are used
 * as written.
 */
export function findScopedModelDeclaration<T extends { name: string }>(
  items: readonly T[],
  namespace: string | null,
  value: string,
): T | undefined {
  if (namespace && !value.includes('::')) {
    const scoped = items.find((item) => item.name === `${namespace}::${value}`);
    if (scoped) return scoped;
  }
  return items.find((item) => item.name === value);
}

/**
 * Resolves an entity name written in a schema value (unqualified for the
 * current/root namespace, qualified for other namespaces) against the model.
 */
export function modelEntityFor(
  model: CedarSchemaModel,
  namespace: string | null,
  value: string,
): CedarEntityInfo | undefined {
  return findScopedModelDeclaration(model.entityTypes, namespace, value);
}
