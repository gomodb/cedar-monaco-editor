import type { JsonArrayNode, JsonObjectNode } from './types.js';

/**
 * Internal parser metadata: containers that were not closed by their own
 * delimiter (end of input or a mismatched closer was reached). Cursor helpers
 * treat such containers as open-ended so a cursor at their span end is inside.
 */
export const openContainers = new WeakSet<JsonObjectNode | JsonArrayNode>();
