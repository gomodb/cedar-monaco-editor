/**
 * JSON completion context backed by the tolerant JSON AST parser.
 *
 * The AST gives exact container/key/value ranges even for incomplete or invalid
 * documents. This adapter keeps the legacy completion-context shape so existing
 * schema-aware JSON intelligence can consume AST-derived positions.
 */

import { contextAtOffset } from '../core/json/cursor.js';
import { parseJsonDocument } from '../core/json/parser.js';
import type { JsonDocument, JsonNode, JsonObjectNode } from '../core/json/types.js';
import { isJsonCommentOffset } from './json-comments.js';
import {
  type CedarEntityInfo,
  type CedarSchemaModel,
  type CedarTypeInfo,
  findAction,
  findEntityTypeExact,
  getAllEntityAttributes,
  getContextAttributes,
  recordAttributes,
  resolveTypeInfo,
  type SchemaAttributeInfo,
} from './schema-model.js';

// JSON-mode callers keep the legacy `findExactEntity` name for exact entity
// lookup; action lookups import `findAction` from schema-model directly.
export { findEntityTypeExact as findExactEntity };

export interface JsonObjectRange {
  path: string[];
  start: number;
  end: number;
}

export interface JsonCompletionContext {
  kind: 'key' | 'value' | 'none';
  /** Container path from the JSON root; array elements are indexed as strings. */
  path: string[];
  /** True when the cursor is inside an unterminated string. */
  inString: boolean;
  /** Decoded string content when the cursor is inside a string literal. */
  stringValue?: string;
  /**
   * Source span of the string literal containing the cursor, when `inString`
   * is true. Completion uses it to replace the whole string content (for
   * terminated strings) or the token from the opening quote through the caret
   * (for unterminated strings), and the entire token for booleans, instead of
   * only the Monaco word under the caret.
   */
  stringSpan?: { start: number; end: number; terminated: boolean };
  /** Current property key for value contexts, otherwise null. */
  key: string | null;
  /** Keys already present in the current object (for filtering suggestions). */
  existingKeys: string[];
  /** Enclosing object ranges, used to recover the current entity's `uid.type`. */
  enclosingObjects: JsonObjectRange[];
  /**
   * Parsed AST for the source text, reused by context helpers so one hover or
   * completion request does not re-parse the document. Absent on empty and
   * comment contexts.
   */
  document?: JsonDocument;
}

const EMPTY_CONTEXT: JsonCompletionContext = {
  kind: 'none',
  path: [],
  inString: false,
  key: null,
  existingKeys: [],
  enclosingObjects: [],
};

const ARRAY_INDEX = /^\d+$/;

/**
 * Determines the completion context at a 0-based offset in a Cedar JSON
 * document (entities, context, or Cedar JSON schema). The AST parser tolerates
 * incomplete strings/containers and trailing commas. Cursors inside JSON
 * comments yield `kind: 'none'` so completion/hover stay silent there.
 */
export function getJsonCompletionContext(text: string, offset: number): JsonCompletionContext {
  if (text.length === 0 || isJsonCommentOffset(text, offset)) return EMPTY_CONTEXT;
  const document = parseJsonDocument(text);
  const context = contextAtOffset(document, offset);
  if (!context.container) return EMPTY_CONTEXT;

  const path = context.path.map((segment) => String(segment));
  const enclosingObjects = context.enclosingObjects.map((object) => ({
    path: object.path.map((segment) => String(segment)),
    start: object.start,
    end: object.end,
  }));

  const stringSpan =
    context.inString && context.node?.kind === 'string'
      ? {
          start: context.node.span.start,
          end: context.node.span.end,
          terminated: context.node.terminated,
        }
      : undefined;
  const string = {
    ...(context.inString && context.stringValue !== undefined
      ? { stringValue: context.stringValue }
      : {}),
    ...(stringSpan ? { stringSpan } : {}),
  };

  if (context.inKey || context.keyPosition) {
    return {
      kind: 'key',
      path,
      inString: context.inString,
      ...string,
      key: context.inKey ? (context.key ?? null) : null,
      existingKeys: context.existingKeys,
      enclosingObjects,
      document,
    };
  }

  if (context.valuePosition) {
    return {
      kind: 'value',
      path,
      inString: context.inString,
      ...string,
      key: context.key,
      existingKeys: context.existingKeys,
      enclosingObjects,
      document,
    };
  }

  return {
    kind: 'none',
    path,
    inString: context.inString,
    ...string,
    key: context.key,
    existingKeys: context.existingKeys,
    enclosingObjects,
    document,
  };
}

function samePath(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

function directPropertyValue(node: JsonNode | null, key: string): JsonNode | null {
  if (!node || node.kind !== 'object') return null;
  let found: JsonNode | null = null;
  for (const property of node.properties) {
    if (property.key.value === key && property.value) found = property.value;
  }
  return found;
}

function directStringProperty(node: JsonNode | null, key: string): string | undefined {
  const value = directPropertyValue(node, key);
  return value?.kind === 'string' ? value.value : undefined;
}

function directBooleanProperty(node: JsonNode | null, key: string): boolean | undefined {
  const value = directPropertyValue(node, key);
  return value?.kind === 'boolean' ? value.value : undefined;
}

/**
 * Parsed document for a context, reusing the AST that `getJsonCompletionContext`
 * already built. Falls back to parsing when a caller constructs a context
 * manually or passes a different text.
 */
function contextDocument(text: string, context: JsonCompletionContext): JsonDocument {
  return context.document?.text === text ? context.document : parseJsonDocument(text);
}

const objectNodeIndexByDocument = new WeakMap<JsonDocument, ReadonlyMap<string, JsonObjectNode>>();

function objectSpanKey(start: number, end: number): string {
  return `${start}:${end}`;
}

function indexObjectNodes(root: JsonNode | null): Map<string, JsonObjectNode> {
  const objects = new Map<string, JsonObjectNode>();
  const visit = (node: JsonNode | null): void => {
    if (!node) return;
    if (node.kind === 'object') {
      objects.set(objectSpanKey(node.span.start, node.span.end), node);
      for (const property of node.properties) visit(property.value);
    } else if (node.kind === 'array') {
      for (const item of node.items) visit(item);
    }
  };
  visit(root);
  return objects;
}

/**
 * Finds the AST object node for an enclosing-object range. The document's
 * objects are indexed once and cached in a WeakMap, so repeated sibling/entity
 * lookups during one hover or completion share a single traversal. Matching by
 * span (not path) keeps duplicate keys unambiguous: the node is the exact
 * object that contained the cursor.
 */
function objectNodeAtRange(
  document: JsonDocument,
  start: number,
  end: number,
): JsonObjectNode | null {
  let objects = objectNodeIndexByDocument.get(document);
  if (!objects) {
    objects = indexObjectNodes(document.root);
    objectNodeIndexByDocument.set(document, objects);
  }
  return objects.get(objectSpanKey(start, end)) ?? null;
}

/** Resolves an enclosing-object range against the context's cached AST. */
function enclosingObjectNode(
  text: string,
  context: JsonCompletionContext,
  range: JsonObjectRange,
): JsonObjectNode | null {
  return objectNodeAtRange(contextDocument(text, context), range.start, range.end);
}

/** Enclosing object whose container path matches the completion context. */
function enclosingObject(context: JsonCompletionContext): JsonObjectRange | undefined {
  return [...context.enclosingObjects]
    .reverse()
    .find((candidate) => samePath(candidate.path, context.path));
}

/**
 * Recovers the `uid.type` (object or string form) from the enclosing entity.
 * Only the entity object's direct `uid` property is inspected, so a nested
 * `"uid": {"type": ...}` attribute cannot hijack entity type resolution.
 */
export function currentEntityType(text: string, context: JsonCompletionContext): string | null {
  const entityObject = [...context.enclosingObjects]
    .reverse()
    .find((object) => object.path.length === 1);
  if (!entityObject) return null;
  const entity = enclosingObjectNode(text, context, entityObject);
  if (!entity) return null;
  const uid = directPropertyValue(entity, 'uid');
  if (!uid) return null;
  if (uid.kind === 'string') {
    // String-form UIDs are `Type::"id"` (or a plain `Type`); callers match on
    // the exact entity type name, so drop the `::"id"` suffix.
    const separator = uid.value.indexOf('::"');
    return separator === -1 ? uid.value : uid.value.slice(0, separator);
  }
  if (uid.kind !== 'object') return null;
  return directStringProperty(uid, 'type') ?? null;
}

/**
 * Reads a direct string member (for example `type`, `fn`, or `id`) of the
 * current enclosing object. Nested properties are ignored.
 */
export function selectedSiblingValue(
  text: string,
  context: JsonCompletionContext,
  key: string,
): string | undefined {
  const object = enclosingObject(context);
  if (!object) return undefined;
  const node = enclosingObjectNode(text, context, object);
  return directStringProperty(node, key);
}

/**
 * Reads the direct `type` string of the current type/attribute object. Used to
 * narrow `name` completion and type-specific keys; nested `type` properties are
 * ignored.
 */
export function selectedSiblingType(
  text: string,
  context: JsonCompletionContext,
): string | undefined {
  return selectedSiblingValue(text, context, 'type');
}

/**
 * Reads a direct boolean member (for example `external: false`) of the current
 * enclosing object. Returns undefined when the member is absent or is not a
 * boolean literal, so callers can fall back to conservative behavior.
 */
export function selectedSiblingBoolean(
  text: string,
  context: JsonCompletionContext,
  key: string,
): boolean | undefined {
  const object = enclosingObject(context);
  if (!object) return undefined;
  const node = enclosingObjectNode(text, context, object);
  return directBooleanProperty(node, key);
}

/**
 * Recovers the id of the action whose definition contains the cursor. Wrapped
 * JSON schema paths look like `[namespace, "actions", actionId, ...]`.
 */
export function currentActionIdFromPath(path: string[]): string | undefined {
  return path.length >= 3 && path[1] === 'actions' ? path[2] : undefined;
}

/** True for paths inside an action `memberOf` object (`type`/`id` fields). */
export function isActionMemberOfPath(path: string[]): boolean {
  return path.length >= 4 && path[1] === 'actions' && path[3] === 'memberOf';
}

/** True for the entity's top-level `uid` object. */
export function isTopLevelUidPath(path: string[]): boolean {
  return path.length === 2 && path[1] === 'uid';
}

/** True for a parent UID object inside a top-level entity's `parents` array. */
export function isParentUidPath(path: string[]): boolean {
  return path.length === 3 && path[1] === 'parents';
}

function isArrayIndexSegment(segment: string): boolean {
  return ARRAY_INDEX.test(segment);
}

export interface SchemaPathResolution {
  /** Record attributes at the path, or null when the value is not a record. */
  attributes: SchemaAttributeInfo[] | null;
  /** Resolved type at the path. */
  typeInfo: CedarTypeInfo | undefined;
}

/**
 * Walks record attributes along a JSON path. Array-index segments under a
 * `Set` type descend into the set element, so paths such as
 * `["records", "0", "nested"]` resolve attributes of `Set<Record>` elements.
 */
function walkSchemaPath(
  initialAttributes: SchemaAttributeInfo[] | null,
  initialType: CedarTypeInfo | undefined,
  path: string[],
): SchemaPathResolution | null {
  let currentAttributes = initialAttributes;
  let currentType = resolveTypeInfo(initialType);
  let cursor = 0;
  while (cursor < path.length) {
    const segment = path[cursor];
    if (currentAttributes) {
      // Record segments are attribute names, so numeric-looking and empty
      // names such as `"0"` or `""` are looked up literally.
      const attribute = currentAttributes.find((candidate) => candidate.name === segment);
      if (!attribute) return null;
      currentType = resolveTypeInfo(attribute.typeInfo);
      currentAttributes = recordAttributes(currentType);
      cursor += 1;
      continue;
    }
    if (currentType?.kind === 'set') {
      if (isArrayIndexSegment(segment)) {
        currentType = resolveTypeInfo(currentType.element);
        currentAttributes = recordAttributes(currentType);
        cursor += 1;
        continue;
      }
      // Tolerate a path that omits the array index segment.
      currentType = resolveTypeInfo(currentType.element);
      currentAttributes = recordAttributes(currentType);
      continue;
    }
    return null;
  }
  return { attributes: currentAttributes, typeInfo: currentType };
}

/** Resolves attributes and type at a path starting from a record's attributes. */
export function resolveSchemaPath(
  attributes: SchemaAttributeInfo[],
  path: string[],
): SchemaPathResolution | null {
  return walkSchemaPath(attributes, undefined, path);
}

/** Resolves attributes and type at a path relative to a typed value. */
export function resolveSchemaPathInType(
  typeInfo: CedarTypeInfo | undefined,
  path: string[],
): SchemaPathResolution | null {
  const resolved = resolveTypeInfo(typeInfo);
  if (!resolved) return null;
  return walkSchemaPath(recordAttributes(resolved), resolved, path);
}

/** Resolves the attribute at a non-empty path (array indices allowed). */
export function findSchemaAttributeAtPath(
  attributes: SchemaAttributeInfo[],
  path: string[],
): SchemaAttributeInfo | undefined {
  if (path.length === 0) return undefined;
  const parent = resolveSchemaPath(attributes, path.slice(0, -1))?.attributes;
  return parent?.find((attribute) => attribute.name === path[path.length - 1]);
}

/** Action selection used by JSON context mode intelligence. */
export interface JsonActionSelection {
  actionType: string;
  id: string;
}

/** Direct and transitive `memberOfTypes` ancestor names for an entity type. */
function collectAncestorTypes(model: CedarSchemaModel, entity: CedarEntityInfo): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const queue = [...entity.memberOfTypes];
  while (queue.length > 0) {
    const name = queue.shift()!;
    if (seen.has(name)) continue;
    seen.add(name);
    ordered.push(name);
    const parent = findEntityTypeExact(model, name);
    if (parent) {
      for (const grandParent of parent.memberOfTypes) {
        if (!seen.has(grandParent)) queue.push(grandParent);
      }
    }
  }
  return ordered;
}

/**
 * Allowed ancestor types for the entity being edited, or null when the current
 * entity type is unknown (in which case callers keep offering all entity types).
 */
export function currentAncestorTypes(
  model: CedarSchemaModel | null,
  text: string,
  context: JsonCompletionContext,
): string[] | null {
  if (!model) return null;
  const currentType = currentEntityType(text, context);
  if (!currentType) return null;
  const current = findEntityTypeExact(model, currentType);
  return current ? collectAncestorTypes(model, current) : null;
}

/** Ancestor types for parent completion (all entity types when unknown). */
export function parentEntityTypeValues(
  model: CedarSchemaModel | null,
  text: string,
  context: JsonCompletionContext,
): string[] {
  if (!model) return [];
  const allowed = currentAncestorTypes(model, text, context);
  return allowed ?? model.entityTypes.map((entity) => entity.name);
}

/** Context attributes for the selected action, or none when it is unknown. */
export function contextModeAttributes(
  model: CedarSchemaModel | null,
  action: JsonActionSelection | undefined,
): SchemaAttributeInfo[] {
  if (!model || !action) return [];
  const found = findAction(model, action.actionType, action.id);
  return found ? getContextAttributes(model, [found]) : [];
}

/** True for the tag value object(s) of an entity in `entities` JSON. */
export function isTagValueObjectPath(path: string[]): boolean {
  if (path[1] !== 'tags') return false;
  if (path.length === 3) return true;
  return path.length === 4 && path[3] === '__entity';
}

/** Declared `tags` value type for the current entity, when resolvable. */
export function tagValueType(
  context: JsonCompletionContext,
  model: CedarSchemaModel | null,
  text: string,
): CedarTypeInfo | undefined {
  if (!model || context.path[1] !== 'tags') return undefined;
  const entityType = currentEntityType(text, context);
  const entity = entityType ? findEntityTypeExact(model, entityType) : undefined;
  return resolveTypeInfo(entity?.tagsType);
}

/**
 * Root attributes for entity `attrs` completion: the exact current entity's
 * attributes, all entity attributes when no `uid.type` is known, or null when
 * the declared entity type is unknown (so no misleading suggestions appear).
 */
export function entityAttributeContext(
  model: CedarSchemaModel | null,
  text: string,
  context: JsonCompletionContext,
): SchemaAttributeInfo[] | null {
  if (!model) return null;
  const entityType = currentEntityType(text, context);
  if (!entityType) return getAllEntityAttributes(model);
  const entity = findEntityTypeExact(model, entityType);
  return entity ? entity.attributes : null;
}
