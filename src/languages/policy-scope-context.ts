/**
 * Policy scope/narrowing extraction backed by the Cedar CST: action constraints
 * (`==` / `in`), `is` narrowing (scope clauses and `when` guards) and typed
 * expression operand positions. Completion and hover consumers combine these
 * with the schema model; semantic validation remains with cedar-wasm.
 */

import {
  type CedarDocument,
  type CedarNode,
  type CedarToken,
  nodePathAtOffset,
  parsePolicySet,
} from '../core/cedar/index.js';

export type CedarScopeVariable = 'principal' | 'resource' | 'action';

export interface CedarActionReference {
  actionType: string;
  id: string;
  /** `eq` is an `action == UID` constraint; `in` includes action descendants. */
  operator: 'eq' | 'in';
}

export interface CedarActionClause {
  operator: 'eq' | 'in';
  references: CedarActionReference[];
}

export interface CedarActionScopeDetails {
  /** True when the action clause constrains the action (`==` or `in`). */
  hasConstraint: boolean;
  /** Constrained action clauses; multiple clauses intersect. */
  clauses: CedarActionClause[];
  /** Flat references in source order, each carrying its operator. */
  references: CedarActionReference[];
}

export interface CedarEntityTypeNarrowing {
  /** Exact entity types required by scope `is` clauses and condition guards. */
  principal: string[];
  resource: string[];
}

export type ExpressionCompletionContext =
  { kind: 'entity-type' } | { kind: 'action'; inString: false } | { kind: 'entity-uid' };

function tokensBeforeOffset(document: CedarDocument, offset: number): CedarToken[] {
  return document.tokens.filter(
    (token) => token.kind !== 'comment' && token.span.start < offset && token.span.end <= offset,
  );
}

/** Deepest scope node containing the offset, when the cursor is in the scope. */
export function scopeNodeFor(path: CedarNode[], offset: number): CedarNode | undefined {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind === 'scope' && offset >= node.span.start && offset <= node.span.end) {
      return node;
    }
  }
  return undefined;
}

/** Current scope clause: its zero-based index and non-comment tokens before the cursor. */
export type ScopeClauseState = { clauseIndex: number; clauseTokens: CedarToken[] };

/**
 * Finds the current scope clause with a single filter and scan over the scope
 * tokens before the cursor. Its index and tokens come from the same pass, so
 * they cannot diverge (e.g. after a stray closing delimiter).
 */
export function scopeClauseAt(
  document: CedarDocument,
  scope: CedarNode,
  offset: number,
): ScopeClauseState {
  const tokens = document.tokens.filter(
    (token) =>
      token.kind !== 'comment' && token.span.start >= scope.span.start && token.span.start < offset,
  );
  let depth = 0;
  let clauseIndex = 0;
  let clauseStart = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== 'punct') continue;
    if (token.text === '[' || token.text === '{') depth += 1;
    else if (token.text === ']' || token.text === '}') depth = Math.max(0, depth - 1);
    else if (token.text === '(') {
      if (index === 0) clauseStart = 1;
      else depth += 1;
    } else if (token.text === ')' && depth > 0) depth -= 1;
    else if (token.text === ',' && depth === 0) {
      clauseIndex += 1;
      clauseStart = index + 1;
    }
  }
  return { clauseIndex, clauseTokens: tokens.slice(clauseStart) };
}

/** Non-comment tokens of the scope clause containing the cursor. */
export function scopeClauseTokens(
  document: CedarDocument,
  scope: CedarNode,
  offset: number,
): CedarToken[] {
  return scopeClauseAt(document, scope, offset).clauseTokens;
}

/** Zero-based index of the scope clause containing the cursor. */
export function scopeClauseIndex(
  document: CedarDocument,
  scope: CedarNode,
  offset: number,
): number {
  return scopeClauseAt(document, scope, offset).clauseIndex;
}

/**
 * Scope variable when the expression is exactly one of the scope variables.
 * Attributes, method calls, arithmetic, parentheses, and other wrappers are
 * not scope variables for operand typing: `principal.age == |` compares a
 * Long, so its right-hand side is not an entity UID position.
 */
function directScopeVariable(
  node: CedarNode | undefined,
): CedarScopeVariable | 'context' | undefined {
  if (!node || node.kind !== 'identifier') return undefined;
  const name = node.attrs?.name;
  if (name === 'principal' || name === 'resource' || name === 'action' || name === 'context') {
    return name;
  }
  return undefined;
}

function entityTypePosition(
  path: CedarNode[],
  lastToken: CedarToken | undefined,
  offset: number,
): boolean {
  if (lastToken?.kind === 'word' && lastToken.text === 'is') {
    // `when { principal is |`
    if (path.some((node) => node.kind === 'binary' && node.attrs?.operator === 'is')) {
      return true;
    }
  }
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind !== 'entityType') continue;
    const parent = path[index - 1];
    if (parent?.kind !== 'binary' || parent.attrs?.operator !== 'is') return false;
    // Cursor at/inside the partially typed type name (`App::` / `App::Us`).
    return node.span.end >= offset;
  }
  return false;
}

/**
 * True when the first operator token at/after `searchFrom` finishes before the
 * cursor. Binary nodes keep the operator only in their attrs, so the token is
 * located in the document. A cursor exactly at the token end is accepted only
 * when nothing but whitespace follows (editing at end-of-text):
 * `when { principal ==‸` completes a UID, while `when { principal ==‸ }` still
 * has trailing text, so the operator is the token under the cursor and the
 * cursor is not yet in the RHS operand.
 */
function operatorCompleteBeforeCursor(
  document: CedarDocument,
  searchFrom: number,
  operator: string,
  offset: number,
): boolean {
  const token = document.tokens.find(
    (candidate) =>
      candidate.kind !== 'comment' &&
      candidate.text === operator &&
      candidate.span.start >= searchFrom,
  );
  if (!token) return false;
  if (token.span.end !== offset) return token.span.end < offset;
  return document.text.slice(offset).trim().length === 0;
}

/**
 * True when the right operand of a binary operator is missing or still being
 * typed. A complete operand followed by the cursor is not a position for a new
 * operand (`action == App::Action::"read"|` needs `&&`, not another action).
 */
function rhsOperandIncomplete(
  document: CedarDocument,
  rhs: CedarNode | undefined,
  lastToken: CedarToken | undefined,
  offset: number,
): boolean {
  if (!rhs) return true;
  // A closing delimiter at/after the cursor means the parenthesized operand is
  // still being typed (`principal == (‸`, `principal == (User::"a"‸)`). Once
  // the wrapper is closed before the cursor, unwrap it and let the inner
  // operand decide completeness (`principal == (User::"a")‸`). Closed empty
  // parentheses (`()‸`) are not a missing-operand position; an unclosed `(` at
  // end-of-text still accepts a UID.
  if (rhs.kind === 'paren' || rhs.kind === 'expression') {
    if (rhs.span.end > offset) return true;
    return rhs.children.length === 0 && rhs.kind === 'paren'
      ? document.text[rhs.span.end - 1] !== ')'
      : rhsOperandIncomplete(document, rhs.children[0], lastToken, offset);
  }
  if (rhs.kind === 'error') return true;
  if (rhs.kind === 'entityUid' || rhs.kind === 'actionUid') return rhs.attrs?.incomplete === true;
  if (rhs.kind === 'set') {
    // An editor may have auto-inserted `]` after the cursor, so a set whose
    // span ends with `]` is only complete when that bracket is before the
    // cursor (`action in [|]` still accepts list items).
    if (document.text[rhs.span.end - 1] === ']' && rhs.span.end <= offset) return false;
    if (!lastToken) return true;
    // Inside an open list, only element-start positions accept a new UID.
    return (
      lastToken.text === '[' ||
      lastToken.text === ',' ||
      lastToken.text === '::' ||
      lastToken.kind === 'word'
    );
  }
  // A bare/qualified identifier may be a partially typed type or UID name,
  // but reserved scope variables (`principal == resource`) are complete
  // operands: the cursor there needs an operator, not another UID.
  if (rhs.kind === 'identifier') return directScopeVariable(rhs) === undefined;
  return false;
}

/**
 * Recognizes expression positions that expect a specific kind of operand:
 * `principal is |` (entity type), `action == |` / `action in |` (action UID),
 * and `principal == |` / `principal in |` / `principal is X in |` (entity UID).
 */
export function expressionCompletionContext(
  document: CedarDocument,
  path: CedarNode[],
  offset: number,
): ExpressionCompletionContext | null {
  const before = tokensBeforeOffset(document, offset);
  const lastToken = before.length > 0 ? before[before.length - 1] : undefined;
  if (entityTypePosition(path, lastToken, offset)) return { kind: 'entity-type' };

  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind !== 'binary') continue;
    const operator = node.attrs?.operator;
    if (typeof operator !== 'string') continue;
    const variable = directScopeVariable(node.children[0]);
    if (operator === 'is') {
      if (node.attrs?.membership !== 'in') continue;
      const typeNode = node.children[1];
      if (typeNode && offset <= typeNode.span.end) continue;
      if (node.span.end < offset) continue;
      // The `in` of `principal is Type in …` must be complete before the
      // cursor; otherwise `principal is User ‸in }` / `... in‸ }` is still
      // editing the operator, not entering the RHS UID.
      const inSearchFrom = typeNode?.span.end ?? node.children[0]?.span.end ?? node.span.start;
      if (!operatorCompleteBeforeCursor(document, inSearchFrom, 'in', offset)) continue;
      if (!rhsOperandIncomplete(document, node.children[2], lastToken, offset)) continue;
      if (variable === 'principal' || variable === 'resource') return { kind: 'entity-uid' };
      if (variable === 'action') return { kind: 'action', inString: false };
      return null;
    }
    if (operator !== '==' && operator !== '!=' && operator !== 'in') continue;
    if (node.span.end < offset) continue;
    // Cursor before/on the comparison operator (`principal‸ ==`,
    // `principal ‸==`, `principal ==‸ }`) is still operator position; only a
    // completed operator before the cursor makes the RHS a UID position.
    const operatorSearchFrom = node.children[0]?.span.end ?? node.span.start;
    if (!operatorCompleteBeforeCursor(document, operatorSearchFrom, operator, offset)) continue;
    const rhs = node.children[1];
    // A missing operand parses as a zero-width `error` node at the next
    // token's start, which is past the cursor when text follows it (e.g.
    // `when { principal == ‸ }`); error nodes are never "complete" operands.
    if (rhs && rhs.kind !== 'error' && (offset < rhs.span.start || offset > rhs.span.end)) continue;
    if (!rhsOperandIncomplete(document, rhs, lastToken, offset)) continue;
    if (variable === 'action') return { kind: 'action', inString: false };
    if (variable === 'principal' || variable === 'resource') return { kind: 'entity-uid' };
    return null;
  }
  return null;
}

function collectActionUids(
  node: CedarNode,
  operator: 'eq' | 'in',
  references: CedarActionReference[],
): void {
  if (node.kind === 'actionUid') {
    const { actionType, id } = node.attrs ?? {};
    if (typeof actionType === 'string' && typeof id === 'string') {
      references.push({ actionType, id, operator });
    }
    return;
  }
  for (const child of node.children) collectActionUids(child, operator, references);
}

function policyForOffset(document: CedarDocument, offset: number): CedarNode | undefined {
  for (const child of document.root.children) {
    if (child.kind !== 'policy') continue;
    if (child.span.start > offset) break;
    // Inclusive end: a cursor at the closing `;` still belongs to the policy.
    // Offsets past the end (blank lines, trailing comments, EOF, top-level
    // errors) belong to no policy, so narrowing cannot leak into them.
    if (offset <= child.span.end) return child;
  }
  return undefined;
}

/**
 * Extracts action UIDs referenced by `action == ...` or `action in ...` clauses
 * in the policy containing the cursor, together with each clause's operator.
 * Callers can pass a pre-parsed document to share one parse across helpers.
 */
export function getCedarActionScopeDetails(
  text: string,
  offset: number,
  document: CedarDocument = parsePolicySet(text),
): CedarActionScopeDetails {
  const policy = policyForOffset(document, offset);
  const empty: CedarActionScopeDetails = { hasConstraint: false, clauses: [], references: [] };
  if (!policy) return empty;
  const scope = policy.children.find((child) => child.kind === 'scope');
  if (!scope) return empty;
  let hasConstraint = false;
  const clauses: CedarActionClause[] = [];
  for (const clause of scope.children) {
    if (clause.kind !== 'scopeClause' || clause.attrs?.variable !== 'action') continue;
    const operator = clause.attrs?.operator;
    // A bare `action` clause imposes no constraint.
    if (operator === 'bare') continue;
    hasConstraint = true;
    const clauseOperator: 'eq' | 'in' = operator === 'in' ? 'in' : 'eq';
    const references: CedarActionReference[] = [];
    collectActionUids(clause, clauseOperator, references);
    clauses.push({ operator: clauseOperator, references });
  }
  return {
    hasConstraint,
    clauses,
    references: clauses.flatMap((clause) => clause.references),
  };
}

/**
 * Extracts action UIDs referenced by `action == ...` or `action in ...` clauses
 * in the policy containing the cursor. Used to scope attribute/context completions.
 */
export function getCedarActionScope(
  text: string,
  offset: number,
  document?: CedarDocument,
): CedarActionReference[] {
  return getCedarActionScopeDetails(text, offset, document).references;
}

/** Flattens parentheses and `&&` into the positive conjunct leaf expressions. */
function collectConjunctLeaves(node: CedarNode | undefined, leaves: CedarNode[]): void {
  if (!node) return;
  if (node.kind === 'paren' || node.kind === 'expression') {
    collectConjunctLeaves(node.children[0], leaves);
    return;
  }
  if (node.kind === 'binary' && node.attrs?.operator === '&&') {
    for (const child of node.children) collectConjunctLeaves(child, leaves);
    return;
  }
  leaves.push(node);
}

/**
 * Positive conjunct expressions that are required for the cursor to be
 * reached: earlier `when` clauses (multiple `when`s are conjunctive), left
 * operands of enclosing `&&`, and `if` conditions for their `then` branch.
 * Operands of `||`, negations, `else` branches, and `unless` clauses are not
 * included, so missed guards can only under-approximate narrowing/tag safety.
 */
function positiveConjunctsAt(path: CedarNode[]): CedarNode[] {
  const conditionIndex = path.findIndex((node) => node.kind === 'condition');
  if (conditionIndex < 0) return [];
  const currentCondition = path[conditionIndex];
  const leaves: CedarNode[] = [];
  const policyIndex = path.findIndex((node) => node.kind === 'policy');
  if (policyIndex >= 0) {
    for (const child of path[policyIndex].children) {
      if (child === currentCondition) break;
      if (child.kind !== 'condition' || child.attrs?.keyword !== 'when') continue;
      collectConjunctLeaves(child.children[0], leaves);
    }
  }
  for (let index = conditionIndex + 1; index < path.length - 1; index += 1) {
    const node = path[index];
    const child = path[index + 1];
    if (node.kind === 'binary' && node.attrs?.operator === '&&') {
      // Only the right operand is guarded by the left-hand conjuncts.
      if (node.children.indexOf(child) !== 1) continue;
      collectConjunctLeaves(node.children[0], leaves);
    } else if (node.kind === 'if') {
      // Only the `then` branch is guarded by the condition.
      if (node.children.indexOf(child) !== 1) continue;
      collectConjunctLeaves(node.children[0], leaves);
    }
  }
  return leaves;
}

/**
 * Exact entity types that narrow `principal` / `resource` at a cursor: scope
 * `is` clauses, earlier `when` clauses, `if` conditions for their `then`
 * branch, and `&&` guards whose right operand contains the cursor. Guards in
 * `||` operands, `else` branches, and `unless` clauses never narrow.
 */
export function getCedarEntityTypeNarrowing(
  text: string,
  offset: number,
  document: CedarDocument = parsePolicySet(text),
): CedarEntityTypeNarrowing {
  const principal: string[] = [];
  const resource: string[] = [];
  const policy = policyForOffset(document, offset);
  if (!policy) return { principal, resource };

  const scope = policy.children.find((child) => child.kind === 'scope');
  if (scope) {
    for (const clause of scope.children) {
      if (clause.kind !== 'scopeClause') continue;
      const variable = clause.attrs?.variable;
      const entityType = clause.attrs?.entityType;
      // `principal == UID` also records entityType but does not narrow the
      // attribute set the way an `is` type test does.
      if (clause.attrs?.operator !== 'is') continue;
      if (typeof entityType !== 'string' || entityType.length === 0) continue;
      if (variable === 'principal') principal.push(entityType);
      else if (variable === 'resource') resource.push(entityType);
    }
  }

  const path = nodePathAtOffset(document.root, offset);
  for (const node of positiveConjunctsAt(path)) {
    if (node.kind !== 'binary' || node.attrs?.operator !== 'is') continue;
    const entityType = node.attrs?.entityType;
    const left = node.children[0];
    if (typeof entityType !== 'string' || entityType.length === 0) continue;
    if (left?.kind !== 'identifier') continue;
    const name = left.attrs?.name;
    if (name === 'principal') principal.push(entityType);
    else if (name === 'resource') resource.push(entityType);
  }
  return { principal: [...new Set(principal)], resource: [...new Set(resource)] };
}

/** A positive `hasTag` guard proven in the current conjunctive context. */
export interface CedarTagGuard {
  /** Receiver expression signature, e.g. `principal` or `principal.manager`. */
  receiver: string;
  /** Decoded key when the guard uses a string literal. */
  key?: string;
}

/** Receiver chain signature for tag guards (`principal`, `principal.manager`, ...). */
export function receiverSignature(node: CedarNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.kind === 'paren' || node.kind === 'expression') {
    return receiverSignature(node.children[0]);
  }
  if (node.kind === 'identifier') {
    const name = node.attrs?.name;
    return typeof name === 'string' && name.length > 0 ? name : undefined;
  }
  if (node.kind === 'attribute') {
    const parent = receiverSignature(node.children[0]);
    const name = node.attrs?.name;
    if (parent === undefined || typeof name !== 'string' || name.length === 0) return undefined;
    return `${parent}.${name}`;
  }
  return undefined;
}

/**
 * Positive `hasTag` guards that hold at a cursor. A `getTag` call is only
 * validator-safe when a matching guard exists for the same receiver and, when
 * the tag key must be verified, the same literal key. Guards whose key is not
 * a string literal are recorded without a key and cannot prove a keyed call.
 * Callers that already computed the cursor's CST path can pass it to avoid
 * walking the tree again.
 */
export function getCedarTagGuards(
  text: string,
  offset: number,
  document: CedarDocument = parsePolicySet(text),
  path: CedarNode[] = nodePathAtOffset(document.root, offset),
): CedarTagGuard[] {
  const guards: CedarTagGuard[] = [];
  for (const node of positiveConjunctsAt(path)) {
    if (node.kind !== 'methodCall' || node.attrs?.name !== 'hasTag') continue;
    const receiver = receiverSignature(node.children[0]);
    if (receiver === undefined) continue;
    const key = node.children[1]?.kind === 'string' ? node.children[1]?.attrs?.value : undefined;
    guards.push({ receiver, ...(typeof key === 'string' ? { key } : {}) });
  }
  return guards;
}

/**
 * Key argument of a `getTag` method call node. Returns `undefined` when the
 * node is not a `getTag` call, `null` when the key is not a string literal
 * (unknown/unverifiable), and the decoded literal otherwise.
 */
export function getTagCallKeyFromNode(node: CedarNode | undefined): string | null | undefined {
  if (!node || node.kind !== 'methodCall' || node.attrs?.name !== 'getTag') return undefined;
  const argument = node.children[1];
  return argument?.kind === 'string' && typeof argument.attrs?.value === 'string'
    ? argument.attrs.value
    : null;
}

/**
 * Key argument of the enclosing `getTag` call at the cursor: `undefined` when
 * the cursor is not inside a `getTag` call, `null` when the key is not a
 * string literal (unknown/unverifiable), and the decoded literal otherwise.
 */
export function getTagCallKeyAtOffset(
  text: string,
  offset: number,
  document: CedarDocument = parsePolicySet(text),
): string | null | undefined {
  const path = nodePathAtOffset(document.root, offset);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind === 'methodCall' && node.attrs?.name === 'getTag') {
      return getTagCallKeyFromNode(node);
    }
  }
  return undefined;
}

/**
 * True when a guard for the same receiver proves the check. `key` `undefined`
 * means "do not verify the key" (completion offers the method without knowing
 * its key), `null` means the key is unknown/unverifiable and therefore cannot
 * be proven, and a string requires a matching literal guard key.
 */
export function tagGuardAllows(
  guards: readonly CedarTagGuard[],
  receiver: string,
  key?: string | null,
): boolean {
  if (key === null) return false;
  return guards.some(
    (guard) => guard.receiver === receiver && (key === undefined || guard.key === key),
  );
}
