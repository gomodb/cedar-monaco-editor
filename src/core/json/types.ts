/**
 * Positioned JSON AST and cursor-context types for Cedar JSON editors
 * (entities, context, and Cedar JSON schema text).
 *
 * The parser is dependency-free and framework-neutral. All spans are half-open
 * `[start, end)` ranges of UTF-16 code units, matching JavaScript string
 * indexing and Monaco's `model.getOffsetAt` / `model.getPositionAt` offsets.
 */

export interface TextSpan {
  start: number;
  end: number;
}

export interface JsonParseIssue {
  /** Human-readable description of the recovered problem. */
  message: string;
  span: TextSpan;
}

/** A line comment running to EOF or an unclosed block comment ending at EOF. */
export interface JsonTrailingComment {
  kind: 'line' | 'block';
  /** Offset of the comment opener (`//` or `/*`). */
  start: number;
}

export type JsonNode =
  | JsonObjectNode
  | JsonArrayNode
  | JsonStringNode
  | JsonNumberNode
  | JsonBooleanNode
  | JsonNullNode
  | JsonErrorNode;

export interface JsonObjectNode {
  kind: 'object';
  /** From `{` through `}`; unclosed objects run to end of input or a mismatched closer. */
  span: TextSpan;
  properties: JsonPropertyNode[];
}

export interface JsonPropertyNode {
  kind: 'property';
  /** From the start of the key through the end of the value (or colon/key). */
  span: TextSpan;
  key: JsonStringNode;
  keySpan: TextSpan;
  /** Absent when the colon was missing (tolerated). */
  colon?: TextSpan;
  /** Null when the value was missing or the input ended before it. */
  value: JsonNode | null;
}

export interface JsonArrayNode {
  kind: 'array';
  /** From `[` through `]`; unclosed arrays run to end of input or a mismatched closer. */
  span: TextSpan;
  items: JsonNode[];
}

export interface JsonStringNode {
  kind: 'string';
  /** Opening quote through closing quote (or through end of input if unclosed). */
  span: TextSpan;
  /** Exact source text of the token, including quotes. */
  raw: string;
  /** Decoded content without quotes; best-effort for invalid escapes/unclosed strings. */
  value: string;
  /** False when end of input was reached before the closing quote. */
  terminated: boolean;
}

export interface JsonNumberNode {
  kind: 'number';
  span: TextSpan;
  raw: string;
  /** Null when `raw` is not a valid JSON number or overflows to Infinity. */
  value: number | null;
}

export interface JsonBooleanNode {
  kind: 'boolean';
  span: TextSpan;
  value: boolean;
}

export interface JsonNullNode {
  kind: 'null';
  span: TextSpan;
}

export interface JsonErrorNode {
  kind: 'error';
  span: TextSpan;
  message: string;
}

export interface JsonDocument {
  text: string;
  /** Null for empty/whitespace/comment-only input; error node for unrecoverable garbage. */
  root: JsonNode | null;
  /** Recovered issues sorted by span start (then end). Comments are trivia; unclosed ones are errors. */
  errors: JsonParseIssue[];
  /** Set when the input ends inside a line comment or an unclosed block comment. */
  trailingComment?: JsonTrailingComment;
}

/**
 * One container on the path from the document root to the container enclosing
 * a cursor. The root entry has neither `key` nor `index`.
 */
export interface JsonPathEntry {
  /** Object property key connecting the parent container to `node`. */
  key?: string;
  /** Array item index connecting the parent container to `node`. */
  index?: number;
  node: JsonObjectNode | JsonArrayNode;
  /** Property that owns `node` when the parent is an object. */
  property?: JsonPropertyNode;
}

/**
 * Cursor context at a UTF-16 offset.
 *
 * Offset containment
 * ------------------
 * An offset is a caret position between characters. A node contains the offset
 * when `node.span.start < offset < node.span.end`. Open-ended nodes (unterminated
 * strings and unclosed objects/arrays) also contain `offset === node.span.end`,
 * so a cursor at end of input is inside them. Offsets are clamped to
 * `[0, text.length]`.
 * As a consequence, an offset right after a closed string/number/container is
 * outside that token, while an offset inside a key/value token is inside it.
 *
 * Field semantics
 * ---------------
 * - `ancestors`: root -> deepest node containing the offset. Property key
 *   strings are string nodes, so a cursor inside a key yields `[..., object, key]`.
 * - `node`: deepest entry of `ancestors` (or null). For key contexts this is the
 *   key's `JsonStringNode`; use `property` / `inKey` to recognize that case.
 * - `parent`: node preceding `node` in `ancestors` (or null). For a property key
 *   string this is the enclosing object, because properties are not `JsonNode`s.
 * - `container`: innermost object/array containing the offset. This is the
 *   container that completion paths and `existingKeys` describe. Null outside
 *   containers (for example inside a root primitive string).
 * - `path`: path from the document root to `container`. Object keys are strings;
 *   array indexes are numbers. The root container has path `[]`; an object that
 *   is the first item of a root array has path `[0]`. Existing JSON editor code
 *   uses string indexes, so map numbers to strings when adapting it.
 * - `property`: for an object container, the property whose key string contains
 *   the offset, whose value node contains the offset, or whose value slot contains
 *   the offset (after the colon, including before a value exists). Null for array
 *   containers, between a key and its colon, after a completed value, and at a
 *   key insertion point.
 * - `key`: decoded key of `property`; for an in-key cursor this is the partial
 *   decoded key when the key string is unterminated, otherwise the full key.
 * - `inKey`: cursor is inside a property key string (closed or partial).
 * - `inString`: cursor is inside any string literal (key or value). Together with
 *   `node`, this is the cursor's string token.
 * - `stringValue`: decoded string content when `inString` is true; the key content
 *   for key strings, the full (or partial, if unterminated) content for values.
 * - `existingKeys`: unique decoded keys of every parsed property in `container`
 *   when it is an object (source order, including keys after the cursor and the
 *   current property's key when it is parseable). Empty for arrays/no container.
 *   An empty, unterminated key is not included.
 * - `enclosingObjects`: object ancestors root -> inner with their container paths
 *   and spans (unclosed objects end at end of input).
 * - `keyPosition`: cursor is where a new object key may be inserted: inside a
 *   property key string, or after the enclosing object's `{` or `,` when only
 *   whitespace/comments follow it (a trailing comma counts). False inside value
 *   strings, after a completed value, after a colon, and in arrays.
 * - `valuePosition`: cursor is in a value context of the innermost container:
 *   inside a string/number/boolean/null/error value node (root primitives
 *   included), inside an object property's value slot, or at an array element
 *   insertion slot (after `[` or `,` ignoring whitespace/comments; a trailing
 *   comma counts). False at object key positions, inside key strings, after a
 *   completed value, and inside a nested container whose own cursor position is
 *   a key position. `keyPosition` and `valuePosition` are mutually exclusive.
 */
export interface JsonCursorContext {
  node: JsonNode | null;
  container: JsonObjectNode | JsonArrayNode | null;
  parent: JsonNode | null;
  path: Array<string | number>;
  property: JsonPropertyNode | null;
  key: string | null;
  inKey: boolean;
  inString: boolean;
  stringValue?: string;
  existingKeys: string[];
  enclosingObjects: Array<{ path: Array<string | number>; start: number; end: number }>;
  ancestors: JsonNode[];
  keyPosition: boolean;
  valuePosition: boolean;
}
