import { isJsonWhitespace } from './lexer.js';
import { openContainers } from './meta.js';
import type {
  JsonArrayNode,
  JsonCursorContext,
  JsonDocument,
  JsonNode,
  JsonObjectNode,
  JsonPathEntry,
  JsonPropertyNode,
} from './types.js';

/**
 * Cursor helpers over the tolerant JSON AST. See `JsonCursorContext` in
 * `types.ts` for the full offset/containment semantics.
 */

interface ContainerInfo {
  node: JsonObjectNode | JsonArrayNode;
  path: Array<string | number>;
  entry: JsonPathEntry;
}

function clampOffset(doc: JsonDocument, offset: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.max(0, Math.min(Math.trunc(offset), doc.text.length));
}

function isOpenNode(node: JsonNode): boolean {
  if (node.kind === 'string') return !node.terminated;
  if (node.kind === 'object' || node.kind === 'array') return openContainers.has(node);
  return false;
}

function nodeContainsOffset(node: JsonNode, offset: number): boolean {
  if (offset <= node.span.start) return false;
  if (offset < node.span.end) return true;
  return offset === node.span.end && isOpenNode(node);
}

/** Container path root -> innermost container containing `offset`. */
function collectContainers(root: JsonNode, offset: number): ContainerInfo[] {
  const containers: ContainerInfo[] = [];
  if (!nodeContainsOffset(root, offset)) return containers;
  let current: JsonNode = root;
  let path: Array<string | number> = [];
  let pendingEntry: JsonPathEntry | null = null;

  while (current.kind === 'object' || current.kind === 'array') {
    const container = current;
    containers.push({
      node: container,
      path: [...path],
      entry: pendingEntry ?? { node: container },
    });

    if (container.kind === 'object') {
      let child: { node: JsonNode; property: JsonPropertyNode } | null = null;
      let keyHit = false;
      for (const property of container.properties) {
        if (nodeContainsOffset(property.key, offset)) {
          keyHit = true;
          break;
        }
        if (property.value && nodeContainsOffset(property.value, offset)) {
          child = { node: property.value, property };
          break;
        }
      }
      if (keyHit || !child) break;
      if (child.node.kind !== 'object' && child.node.kind !== 'array') break;
      path = [...path, child.property.key.value];
      pendingEntry = {
        key: child.property.key.value,
        node: child.node,
        property: child.property,
      };
      current = child.node;
      continue;
    }

    let child: { node: JsonNode; index: number } | null = null;
    for (let itemIndex = 0; itemIndex < container.items.length; itemIndex += 1) {
      const item = container.items[itemIndex];
      if (nodeContainsOffset(item, offset)) {
        child = { node: item, index: itemIndex };
        break;
      }
    }
    if (!child) break;
    if (child.node.kind !== 'object' && child.node.kind !== 'array') break;
    path = [...path, child.index];
    pendingEntry = { index: child.index, node: child.node };
    current = child.node;
  }

  return containers;
}

/** All nodes containing `offset`, root -> deepest (property keys included). */
function collectAncestors(root: JsonNode, offset: number): JsonNode[] {
  const ancestors: JsonNode[] = [];
  const visit = (node: JsonNode): boolean => {
    if (!nodeContainsOffset(node, offset)) return false;
    ancestors.push(node);
    if (node.kind === 'object') {
      for (const property of node.properties) {
        if (nodeContainsOffset(property.key, offset)) {
          ancestors.push(property.key);
          return true;
        }
        if (property.value && visit(property.value)) return true;
      }
    } else if (node.kind === 'array') {
      for (const item of node.items) {
        if (visit(item)) return true;
      }
    }
    return true;
  };
  visit(root);
  return ancestors;
}

function nextSignificantIndex(text: string, from: number): number {
  const length = text.length;
  let index = from;
  while (index < length) {
    const char = text[index];
    if (isJsonWhitespace(char)) {
      index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      index += 2;
      while (index < length && text[index] !== '\n' && text[index] !== '\r') index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      if (close === -1) return length;
      index = close + 2;
      continue;
    }
    return index;
  }
  return length;
}

/**
 * Last significant code character before `offset` within the container starting
 * at `start`, skipping whitespace, comments, and complete strings. Used to tell
 * whether a new object key (`{`/`,`) or array value (`[`/`,`) is expected.
 * A cursor inside a comment keeps the last code character before the comment.
 */
function lastCodeCharBefore(text: string, start: number, offset: number): string {
  const length = text.length;
  let index = start + 1;
  let last = text[start] ?? '{';
  while (index < offset) {
    const char = text[index];
    if (isJsonWhitespace(char)) {
      index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      let cursor = index + 2;
      while (cursor < offset && text[cursor] !== '\n' && text[cursor] !== '\r') cursor += 1;
      index = cursor;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      if (close === -1 || close + 2 > offset) {
        index = offset;
        continue;
      }
      index = close + 2;
      continue;
    }
    if (char === '"') {
      let cursor = index + 1;
      let terminated = false;
      while (cursor < length) {
        if (text[cursor] === '\\') {
          cursor += 2;
          continue;
        }
        if (text[cursor] === '"') {
          cursor += 1;
          terminated = true;
          break;
        }
        cursor += 1;
      }
      last = '"';
      index = !terminated || cursor > offset ? offset : cursor;
      continue;
    }
    last = char;
    index += 1;
  }
  return last;
}

function existingObjectKeys(container: JsonObjectNode): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const property of container.properties) {
    const keyNode = property.key;
    if (keyNode.value === '' && !keyNode.terminated) continue;
    if (seen.has(keyNode.value)) continue;
    seen.add(keyNode.value);
    keys.push(keyNode.value);
  }
  return keys;
}

function keyPropertyFor(container: JsonObjectNode, node: JsonNode | null): JsonPropertyNode | null {
  if (!node || node.kind !== 'string') return null;
  for (const property of container.properties) {
    if (property.key === node) return property;
  }
  return null;
}

/**
 * Finds the property whose value slot contains the cursor when the cursor is
 * between the colon and its value (including before a missing value).
 */
function valueSlotProperty(
  container: JsonObjectNode,
  text: string,
  offset: number,
): JsonPropertyNode | null {
  for (const property of container.properties) {
    if (!property.colon || offset < property.colon.end) continue;
    if (property.value) {
      if (offset <= property.value.span.start) return property;
      continue;
    }
    if (offset <= nextSignificantIndex(text, property.colon.end)) return property;
  }
  return null;
}

/**
 * Returns the container path (root -> innermost) at a UTF-16 offset.
 * The root container entry has neither `key` nor `index`; child object entries
 * carry `key` + `property`, child array entries carry a numeric `index`.
 */
export function pathAtOffset(doc: JsonDocument, offset: number): JsonPathEntry[] {
  const root = doc.root;
  if (!root) return [];
  return collectContainers(root, clampOffset(doc, offset)).map((info) => info.entry);
}

/**
 * Computes completion/hover cursor context at a UTF-16 offset. See
 * `JsonCursorContext` for the exact field and offset semantics.
 */
export function contextAtOffset(doc: JsonDocument, offset: number): JsonCursorContext {
  const safeOffset = clampOffset(doc, offset);
  const root = doc.root;
  const containers = root ? collectContainers(root, safeOffset) : [];
  const ancestors = root ? collectAncestors(root, safeOffset) : [];
  const deepest = containers.length > 0 ? containers[containers.length - 1] : null;
  const container = deepest ? deepest.node : null;
  const node = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
  const parent = ancestors.length > 1 ? ancestors[ancestors.length - 2] : null;
  const path = deepest ? [...deepest.path] : [];

  const inString = node?.kind === 'string';
  let keyProperty: JsonPropertyNode | null = null;
  let property: JsonPropertyNode | null = null;
  if (container?.kind === 'object') {
    keyProperty = keyPropertyFor(container, node);
    if (keyProperty) {
      property = keyProperty;
    } else if (node && node !== container) {
      for (const candidate of container.properties) {
        if (candidate.value === node) {
          property = candidate;
          break;
        }
      }
    } else if (node === container) {
      property = valueSlotProperty(container, doc.text, safeOffset);
    }
  }

  const inKey = keyProperty !== null;
  let keyPosition = false;
  let valuePosition = false;
  if (inKey) {
    keyPosition = true;
  } else if (inString) {
    valuePosition = true;
  } else if (node && node !== container) {
    // A primitive/error value (or a root primitive) contains the cursor.
    valuePosition = true;
  } else if (container?.kind === 'object') {
    if (property) {
      valuePosition = true;
    } else {
      const last = lastCodeCharBefore(doc.text, container.span.start, safeOffset);
      keyPosition = last === '{' || last === ',';
    }
  } else if (container?.kind === 'array') {
    const last = lastCodeCharBefore(doc.text, container.span.start, safeOffset);
    valuePosition = last === '[' || last === ',';
  }

  const enclosingObjects = containers
    .filter((info) => info.node.kind === 'object')
    .map((info) => ({
      path: [...info.path],
      start: info.node.span.start,
      end: info.node.span.end,
    }));

  const context: JsonCursorContext = {
    node,
    container,
    parent,
    path,
    property,
    key: property ? property.key.value : null,
    inKey,
    inString,
    existingKeys: container?.kind === 'object' ? existingObjectKeys(container) : [],
    enclosingObjects,
    ancestors,
    keyPosition,
    valuePosition,
  };
  if (inString && node?.kind === 'string') context.stringValue = node.value;
  return context;
}
