/**
 * Foundational types for the dependency-free Cedar CST.
 *
 * The CST is intentionally tolerant: parsing malformed or incomplete text never
 * throws and always returns a partial tree plus `CedarParseIssue` entries.
 * Semantic validation stays with `cedar-wasm`.
 */

/** Half-open source span `[start, end)` in UTF-16 code units (Monaco offsets). */
export interface TextSpan {
  start: number;
  end: number;
}

export type CedarTokenKind = 'word' | 'string' | 'number' | 'punct' | 'comment' | 'unknown';

export interface CedarToken {
  kind: CedarTokenKind;
  /** Exact source text (a string token includes its quotes). */
  text: string;
  /** Decoded string contents for `string` tokens; raw numeric text for `number` tokens. */
  value?: string;
  span: TextSpan;
  /**
   * True for a string or block comment that reached end of input (or, for
   * strings, end of line) without its closing delimiter. Used by
   * `tokenAtOffset` so a cursor at the end of an unterminated literal still
   * counts as inside it.
   */
  unterminated?: boolean;
}

export interface CedarParseIssue {
  message: string;
  span: TextSpan;
  /** Stable machine-readable code, e.g. `unexpected-token` or `unclosed-delimiter`. */
  code?: string;
}

export type CedarNodeAttrs = Record<string, string | number | boolean | undefined>;

/**
 * Generic CST node.
 *
 * `span` is the node's exact source range; `text` is `source.slice(start, end)`.
 * Complete nodes are trimmed to their first/last token. Incomplete nodes may
 * extend to the current token boundary (or EOF) so a cursor at the end of the
 * partial construct is still inside the node. `attrs` only exists when at
 * least one defined attribute is present.
 */
export interface CedarNode {
  kind: string;
  span: TextSpan;
  text: string;
  children: CedarNode[];
  attrs?: CedarNodeAttrs;
}

export type CedarDocumentKind = 'policySet' | 'schema';

export interface CedarDocument {
  kind: CedarDocumentKind;
  text: string;
  root: CedarNode;
  /** All tokens in source order, including comments. */
  tokens: CedarToken[];
  /** Lexer + parser issues in source order. */
  errors: CedarParseIssue[];
}

/** Node kinds produced for policies and policy expressions. */
export type PolicyNodeKind =
  | 'policySet'
  | 'policy'
  | 'annotation'
  | 'scope'
  | 'scopeClause'
  | 'condition'
  | 'expression'
  | 'binary'
  | 'unary'
  | 'if'
  | 'paren'
  | 'attribute'
  | 'methodCall'
  | 'call'
  | 'entityUid'
  | 'actionUid'
  | 'templateSlot'
  | 'entityType'
  | 'string'
  | 'number'
  | 'boolean'
  | 'identifier'
  | 'set'
  | 'record'
  | 'recordEntry'
  | 'error';

/** Node kinds produced for Cedar textual schemas. */
export type SchemaNodeKind =
  | 'schema'
  | 'namespace'
  | 'entityDecl'
  | 'entityName'
  | 'actionDecl'
  | 'actionId'
  | 'commonTypeDecl'
  | 'annotation'
  | 'recordType'
  | 'attribute'
  | 'setType'
  | 'typeRef'
  | 'enumList'
  | 'tagsType'
  | 'memberOf'
  | 'appliesTo'
  | 'principalTypes'
  | 'resourceTypes'
  | 'contextType'
  | 'actionRef'
  | 'entityRef'
  | 'string'
  | 'identifier'
  | 'error';
