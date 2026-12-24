/**
 * JSON completion context backed by the tolerant JSON AST parser.
 *
 * The AST gives exact container/key/value ranges even for incomplete or invalid
 * documents. This adapter keeps the legacy completion-context shape so existing
 * schema-aware JSON intelligence can consume AST-derived positions.
 */

import { contextAtOffset } from '../core/json/cursor.js';
import { parseJsonDocument } from '../core/json/parser.js';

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
  /** Current property key for value contexts, otherwise null. */
  key: string | null;
  /** Keys already present in the current object (for filtering suggestions). */
  existingKeys: string[];
  /** Enclosing object ranges, used to recover the current entity's `uid.type`. */
  enclosingObjects: JsonObjectRange[];
}

const EMPTY_CONTEXT: JsonCompletionContext = {
  kind: 'none',
  path: [],
  inString: false,
  key: null,
  existingKeys: [],
  enclosingObjects: [],
};

/**
 * Determines the completion context at a 0-based offset in a Cedar JSON
 * document (entities, context, or Cedar JSON schema). The AST parser tolerates
 * incomplete strings/containers and trailing commas.
 */
export function getJsonCompletionContext(text: string, offset: number): JsonCompletionContext {
  if (text.length === 0) return EMPTY_CONTEXT;
  const document = parseJsonDocument(text);
  const context = contextAtOffset(document, offset);
  if (!context.container) return EMPTY_CONTEXT;

  const path = context.path.map((segment) => String(segment));
  const enclosingObjects = context.enclosingObjects.map((object) => ({
    path: object.path.map((segment) => String(segment)),
    start: object.start,
    end: object.end,
  }));

  const string =
    context.inString && context.stringValue !== undefined
      ? { stringValue: context.stringValue }
      : {};

  if (context.inKey || context.keyPosition) {
    return {
      kind: 'key',
      path,
      inString: context.inString,
      ...string,
      key: context.inKey ? (context.key ?? null) : null,
      existingKeys: context.existingKeys,
      enclosingObjects,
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
  };
}

/** Recovers the `uid.type` (object or string form) from the enclosing entity. */
export function currentEntityType(text: string, context: JsonCompletionContext): string | null {
  const entityObject = context.enclosingObjects.find((object) => object.path.length === 1);
  if (!entityObject) return null;
  const objectText = text.slice(entityObject.start, entityObject.end);
  const match =
    /"uid"\s*:\s*\{[^{}]*?"type"\s*:\s*"([^"]+)"/.exec(objectText) ??
    /"uid"\s*:\s*"([^"]+)"/.exec(objectText);
  return match?.[1] ?? null;
}
