/**
 * Cedar CST/AST foundation: a dependency-free, tolerant lexer and recursive
 * descent CST parser for Cedar policy sets and Cedar textual schemas.
 *
 * Public API:
 * - `lexCedar`, `lexCedarWithIssues`, `tokenAtOffset`, `isInsideStringOrComment`
 * - `parsePolicySet`, `parseSchema`
 * - `nodePathAtOffset`, `nodeAtOffset`, `findAllNodes`, `findFirstNode`,
 *   `walkNodes`, `spanContainsOffset`
 * - types: `CedarToken`, `CedarParseIssue`, `CedarNode`, `CedarDocument`,
 *   `TextSpan`, node-kind unions
 *
 * The tree is a lossless-ish CST: tokens/spans are exact and policies/schemas
 * remain partially structured for malformed input. Semantic validation is not
 * performed here; `cedar-wasm` remains the oracle.
 */
export {
  type CedarLexResult,
  isInsideStringOrComment,
  lexCedar,
  lexCedarWithIssues,
  tokenAtOffset,
} from './lexer.js';
export { parsePolicySet } from './policy.js';
export { parseSchema } from './schema.js';
export {
  type CedarNodeKindFilter,
  findAllNodes,
  findFirstNode,
  nodeAtOffset,
  nodePathAtOffset,
  spanContainsOffset,
  walkNodes,
} from './tree.js';
export type {
  CedarDocument,
  CedarDocumentKind,
  CedarNode,
  CedarNodeAttrs,
  CedarParseIssue,
  CedarToken,
  CedarTokenKind,
  PolicyNodeKind,
  SchemaNodeKind,
  TextSpan,
} from './types.js';
