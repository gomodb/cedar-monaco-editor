/**
 * Policy context, action scope and hover-target extraction backed by the Cedar
 * CST. A tolerant parser supplies exact spans for UIDs, attribute chains, scope
 * clauses and conditions; semantic validation remains with cedar-wasm.
 */

import {
  type CedarDocument,
  type CedarNode,
  type CedarToken,
  nodePathAtOffset,
  parsePolicySet,
  tokenAtOffset,
} from '../core/cedar/index.js';
import type { CedarAttributeBase } from './cedar-attribute-types.js';
import { type AttributeChain, chainFromExpression } from './cedar-attribute-types.js';
import type { CedarHoverTarget } from './cedar-hover-types.js';
import { extensionMethodReturnType } from './policy-language-data.js';
import {
  type CedarScopeVariable,
  expressionCompletionContext,
  scopeClauseAt,
  scopeNodeFor,
} from './policy-scope-context.js';

export type { CedarAttributeBase } from './cedar-attribute-types.js';
export type { CedarHoverTarget } from './cedar-hover-types.js';
export type {
  CedarActionClause,
  CedarActionReference,
  CedarActionScopeDetails,
  CedarEntityTypeNarrowing,
  CedarScopeVariable,
  CedarTagGuard,
} from './policy-scope-context.js';
export {
  getCedarActionScope,
  getCedarActionScopeDetails,
  getCedarEntityTypeNarrowing,
  getCedarTagGuards,
  tagGuardAllows,
} from './policy-scope-context.js';

export type CedarScopeOperator = 'is' | 'in' | '==' | ',';

export type CedarCompletionContext =
  | { kind: 'none' }
  | { kind: 'scope-variable' }
  | { kind: 'template-slot'; variable: CedarScopeVariable }
  | { kind: 'scope-operator'; variable: CedarScopeVariable; operators: CedarScopeOperator[] }
  | { kind: 'entity-type' }
  | { kind: 'entity-uid' }
  | { kind: 'entity-eid'; entityType: string }
  | { kind: 'action'; inString: boolean; actionType?: string }
  | {
      kind: 'attribute';
      base: CedarAttributeBase | null;
      path: string[];
      receiverType?: string;
    }
  | { kind: 'expression' };

const SCOPE_VARIABLES = new Set(['principal', 'resource', 'action']);
function deepestNode<T extends string>(
  path: CedarNode[],
  kinds: readonly T[],
): CedarNode | undefined {
  const kindSet = new Set<string>(kinds);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (kindSet.has(path[index].kind)) return path[index];
  }
  return undefined;
}

function uidHoverNode(path: CedarNode[]): CedarNode | undefined {
  return deepestNode(path, ['actionUid', 'entityUid'] as const);
}

function tokenKindAt(document: CedarDocument, offset: number): CedarToken | undefined {
  return tokenAtOffset(document.tokens, offset);
}

function scopeCompletionContext(
  document: CedarDocument,
  scope: CedarNode,
  offset: number,
): CedarCompletionContext | null {
  // `scopeNodeFor` treats the closing `)` as part of the scope; a cursor at or
  // after it is outside the scope and must not be offered scope operators.
  if (document.text[scope.span.end - 1] === ')' && offset >= scope.span.end) return null;

  const clauseCount =
    typeof scope.attrs?.clauseCount === 'number' ? scope.attrs.clauseCount : scope.children.length;
  const { clauseIndex, clauseTokens: current } = scopeClauseAt(document, scope, offset);
  // Cedar scopes have exactly three clauses; nothing can follow the third.
  if (clauseCount >= 3 && clauseIndex >= 3) return { kind: 'none' };
  // `resource` is always the third (last) clause; a comma after it would add an
  // invalid fourth clause.
  const isLastClause = clauseIndex >= 2;

  const words = current.filter((token) => token.kind === 'word');
  const variableToken = words.find((token) => SCOPE_VARIABLES.has(token.text));
  if (!variableToken) return { kind: 'scope-variable' };
  const variable = variableToken.text as CedarScopeVariable;
  const last = current[current.length - 1];
  const typingVariable =
    words.length === 1 && last !== undefined && last.kind === 'word' && last.span.end >= offset;
  if (typingVariable) return { kind: 'scope-variable' };

  const variableIndex = current.indexOf(variableToken);
  const rest = current.slice(variableIndex + 1);
  let hasIs = false;
  let hasIn = false;
  let hasEq = false;
  let listDepth = 0;
  for (const token of rest) {
    // A token the cursor is still inside is not a completed keyword or
    // delimiter yet (`i|s`, `A|pp::`).
    const complete = token.span.end <= offset;
    if (token.kind === 'punct') {
      if (complete && token.text === '[') listDepth += 1;
      else if (complete && token.text === ']') listDepth = Math.max(0, listDepth - 1);
      else if (complete && token.text === '==') hasEq = true;
      continue;
    }
    if (token.kind !== 'word') continue;
    if (complete && token.text === 'is') hasIs = true;
    else if (complete && token.text === 'in') hasIn = true;
  }

  const targetContext = (): CedarCompletionContext =>
    variable === 'action' ? { kind: 'action', inString: false } : { kind: 'entity-uid' };

  // `is` is not a valid action-clause operator; Cedar rejects `action is ...`.
  // Do not treat the operand as an entity type (or template slot) there.
  if (variable === 'action' && hasIs) return { kind: 'none' };

  // Cedar only allows scope lists for `action in [ ... ]`; a principal or
  // resource list is a parse error, so do not offer UID list items there. This
  // must run before template-slot handling so a `?` inside such a list is not
  // treated as a slot position.
  const insideList = listDepth > 0 && hasIn;
  if (insideList && variable !== 'action') return { kind: 'none' };

  // A template slot (`?principal` / `?resource`) is a scope target, never an
  // entity UID position: complete the slot name for the current clause instead
  // of inserting a UID. A slot is only legal after `==` or `in`, and a slot is
  // never a list element: a `?` inside an action list (which accepts UIDs but
  // never slots) is not a slot position either. After `is` the operand is an
  // entity type, and a lone `?` without an operator is not a slot position.
  const slotIndex = rest.findIndex((token) => token.kind === 'punct' && token.text === '?');
  if (insideList && slotIndex >= 0) return { kind: 'none' };
  const typingTemplateSlot =
    slotIndex >= 0 &&
    (rest[slotIndex] === last ||
      (rest[slotIndex + 1] === last &&
        last.kind === 'word' &&
        last.span.end >= offset &&
        last.span.start >= rest[slotIndex].span.end));
  if (typingTemplateSlot) {
    if (hasEq || hasIn) return { kind: 'template-slot', variable };
    if (hasIs) return { kind: 'entity-type' };
    return { kind: 'none' };
  }

  if (insideList) return targetContext();

  // Right after `is`: only entity types are valid.
  if (last?.kind === 'word' && last.text === 'is' && last.span.end <= offset) {
    return { kind: 'entity-type' };
  }

  // Right after `in` / `==`: entity UIDs for principal/resource, action UIDs
  // for action. Bare entity type names are a parse error in these positions.
  if (
    last !== undefined &&
    last.span.end <= offset &&
    ((last.kind === 'punct' && last.text === '==') || (last.kind === 'word' && last.text === 'in'))
  ) {
    return targetContext();
  }

  // After `::` (or a single `:` while a namespace is being typed) the name is
  // still missing, even when the cursor sits after the separator (`App:: |`,
  // `App: |`).
  if (last?.kind === 'punct' && (last.text === '::' || last.text === ':')) {
    if (hasIs && !hasIn && !hasEq) return { kind: 'entity-type' };
    return targetContext();
  }

  // Cursor inside/at the end of the last word: still typing the entity type or
  // the UID/action name (`App::Us|er`, `App::User|`).
  if (last !== undefined && last.kind === 'word' && last.span.end >= offset) {
    if (hasIs && !hasIn && !hasEq) return { kind: 'entity-type' };
    if (hasIn || hasEq) return targetContext();
  }

  // The target is complete; only scope operators that can legally follow are
  // offered (e.g. `principal is User |` -> `in` or `,`). The last (`resource`)
  // clause never gets `,`.
  const comma: CedarScopeOperator[] = isLastClause ? [] : [','];
  if (variable === 'action') {
    return {
      kind: 'scope-operator',
      variable,
      operators: hasIn || hasEq ? comma : ['in', '==', ...comma],
    };
  }
  if (hasIn || hasEq) {
    return { kind: 'scope-operator', variable, operators: comma };
  }
  if (hasIs) {
    return { kind: 'scope-operator', variable, operators: ['in', ...comma] };
  }
  return { kind: 'scope-operator', variable, operators: ['is', 'in', '==', ...comma] };
}

function attributeCompletionContext(
  path: CedarNode[],
  offset: number,
): CedarCompletionContext | null {
  const chainNode = deepestNode(path, ['attribute', 'methodCall'] as const);
  if (chainNode) {
    const chain = chainFromExpression(chainNode);
    if (chain) {
      return {
        kind: 'attribute',
        base: chain.base,
        path: chain.segments.map((segment) => segment.name),
        receiverType: chain.receiverType,
      };
    }
  }
  const hasNode = deepestNode(path, ['binary'] as const);
  if (hasNode && hasNode.attrs?.operator === 'has') {
    const left = hasNode.children[0];
    const chain = chainFromExpression(left);
    if (chain) {
      return {
        kind: 'attribute',
        base: chain.base,
        path: chain.segments.map((segment) => segment.name),
        receiverType: chain.receiverType,
      };
    }
  }
  void offset;
  return null;
}

function hasNodeFor(path: CedarNode[]): CedarNode | undefined {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind === 'binary' && node.attrs?.operator === 'has') return node;
  }
  return undefined;
}

function uidTargetFromString(
  tokens: readonly CedarToken[],
  token: CedarToken,
  offset: number,
): CedarHoverTarget | null {
  const index = tokens.indexOf(token);
  if (index < 1) return null;
  let cursor = index - 1;
  const words: CedarToken[] = [];
  while (cursor >= 0) {
    const separator = tokens[cursor];
    if (separator.kind !== 'punct' || separator.text !== '::') break;
    const word = tokens[cursor - 1];
    if (!word || word.kind !== 'word') break;
    words.push(word);
    cursor -= 2;
  }
  if (words.length === 0) return null;
  const typeWords = [...words].reverse();
  const typeName = typeWords.map((word) => word.text).join('::');
  const start = typeWords[0].span.start;
  const end = token.span.end;
  if (offset < start || offset > end) return null;
  if (typeName === 'Action' || typeName.endsWith('::Action')) {
    return { kind: 'action', actionType: typeName, id: token.value ?? '', start, end };
  }
  return { kind: 'entity-eid', entityType: typeName, id: token.value ?? '', start, end };
}

function stringUidTarget(
  document: CedarDocument,
  token: CedarToken | undefined,
  offset: number,
): CedarHoverTarget | null {
  if (!token || token.kind !== 'string') return null;
  return uidTargetFromString(document.tokens, token, offset);
}

function uidCompletionContext(
  document: CedarDocument,
  path: CedarNode[],
  offset: number,
): CedarCompletionContext | null {
  // Only complete UIDs when the CST actually parsed a UID here. In particular
  // `principal is App::Group::"` is invalid syntax (the right-hand side of `is`
  // is an entity type, not an entity UID) and its string must not trigger enum
  // EID completion or hover.
  const uidNode = uidHoverNode(path);
  if (!uidNode) return null;
  const token = tokenKindAt(document, offset);
  // Without a string token at the cursor we are still typing the type prefix
  // (`App::` / `App::Action::`); the surrounding scope/expression context
  // classifies that position (entity UID vs action UID).
  if (token?.kind !== 'string') return null;
  const tokenTarget = stringUidTarget(document, token, offset);
  if (tokenTarget?.kind === 'action') {
    return { kind: 'action', inString: true, actionType: tokenTarget.actionType };
  }
  if (tokenTarget?.kind === 'entity-eid') {
    return { kind: 'entity-eid', entityType: tokenTarget.entityType };
  }
  const attrs = uidNode.attrs ?? {};
  if (uidNode.kind === 'actionUid') {
    const actionType = typeof attrs.actionType === 'string' ? attrs.actionType : undefined;
    return { kind: 'action', inString: true, ...(actionType ? { actionType } : {}) };
  }
  const entityType = typeof attrs.entityType === 'string' ? attrs.entityType : '';
  return { kind: 'entity-eid', entityType };
}

/**
 * Determines the completion context at a 0-based offset in the policy text.
 */
export function getCedarCompletionContext(text: string, offset: number): CedarCompletionContext {
  const document = parsePolicySet(text);
  const token = tokenKindAt(document, offset);
  if (token?.kind === 'comment') return { kind: 'none' };

  const path = nodePathAtOffset(document.root, offset);
  // Invalid scope lists for principal/resource must suppress UID/EID
  // completion (including in-string enum values) before UID context runs.
  const scope = scopeNodeFor(path, offset);
  const scopeContext = scope ? scopeCompletionContext(document, scope, offset) : null;
  if (scopeContext?.kind === 'none') return { kind: 'none' };

  const uidContext = uidCompletionContext(document, path, offset);
  if (uidContext) return uidContext;
  if (token?.kind === 'string') return { kind: 'none' };

  const attributeContext = attributeCompletionContext(path, offset);
  if (attributeContext) return attributeContext;

  if (scopeContext) return scopeContext;

  const expressionContext = expressionCompletionContext(document, path, offset);
  if (expressionContext) return expressionContext;

  return { kind: 'expression' };
}

function baseIdentifierTarget(chain: AttributeChain): CedarHoverTarget | null {
  if (!chain.base || !chain.baseSpan) return null;
  return {
    kind: 'identifier',
    name: chain.base,
    start: chain.baseSpan.start,
    end: chain.baseSpan.end,
  };
}

function attributeHoverTarget(path: CedarNode[], offset: number): CedarHoverTarget | null {
  const chainNode = deepestNode(path, ['attribute', 'methodCall'] as const);
  const fromChain = chainNode ? chainFromExpression(chainNode) : null;
  if (fromChain) {
    if (
      fromChain.base &&
      fromChain.baseSpan &&
      offset >= fromChain.baseSpan.start &&
      offset <= fromChain.baseSpan.end
    ) {
      return baseIdentifierTarget(fromChain);
    }
    let prefix: string[] = [];
    let receiverType = fromChain.baseType;
    for (const segment of fromChain.segments) {
      prefix = [...prefix, segment.name];
      if (offset >= segment.start && offset <= segment.end) {
        return {
          kind: 'attribute',
          base: fromChain.base,
          path: prefix,
          name: segment.name,
          start: segment.start,
          end: segment.end,
          receiverType,
        };
      }
      if (receiverType && segment.kind === 'method') {
        receiverType = extensionMethodReturnType(receiverType, segment.name);
      } else {
        receiverType = undefined;
      }
    }
  }
  return null;
}

function identifierTargetFor(node: CedarNode | undefined): CedarHoverTarget | null {
  if (!node) return null;
  const name = node.attrs?.name;
  if (typeof name !== 'string' || name.length === 0) return null;
  if (node.kind === 'call') {
    return { kind: 'identifier', name, start: node.span.start, end: node.span.start + name.length };
  }
  return { kind: 'identifier', name, start: node.span.start, end: node.span.end };
}

function hoverTargetInDocument(document: CedarDocument, offset: number): CedarHoverTarget | null {
  const token = tokenKindAt(document, offset);
  if (token?.kind === 'comment') return null;
  const path = nodePathAtOffset(document.root, offset);

  const uidNode = uidHoverNode(path);
  if (uidNode) {
    // Only interpret the string as a UID when the CST parsed a UID node here;
    // `principal is App::Group::"G1"` is not a UID position.
    const tokenUid = stringUidTarget(document, token, offset);
    if (tokenUid) return tokenUid;
    const attrs = uidNode.attrs ?? {};
    if (uidNode.kind === 'actionUid') {
      const actionType = attrs.actionType;
      const id = attrs.id;
      if (typeof actionType === 'string' && typeof id === 'string') {
        return { kind: 'action', actionType, id, start: uidNode.span.start, end: uidNode.span.end };
      }
    } else {
      const entityType = attrs.entityType;
      const id = attrs.id;
      if (typeof entityType === 'string' && typeof id === 'string') {
        return {
          kind: 'entity-eid',
          entityType,
          id,
          start: uidNode.span.start,
          end: uidNode.span.end,
        };
      }
    }
  }

  if (token?.kind === 'string') return null;

  const attributeTarget = attributeHoverTarget(path, offset);
  if (attributeTarget) return attributeTarget;

  const entityTypeNode = deepestNode(path, ['entityType'] as const);
  if (entityTypeNode) {
    const target = identifierTargetFor(entityTypeNode);
    if (target) return target;
  }

  const hasNode = hasNodeFor(path);
  if (hasNode) {
    const chain = chainFromExpression(hasNode.children[0]);
    if (chain?.base && chain.segments.length > 0) {
      const last = chain.segments[chain.segments.length - 1];
      return {
        kind: 'attribute',
        base: chain.base,
        path: chain.segments.map((segment) => segment.name),
        name: last.name,
        start: last.start,
        end: last.end,
      };
    }
    const baseTarget = chain ? baseIdentifierTarget(chain) : null;
    if (baseTarget) return baseTarget;
  }

  const identifierNode = deepestNode(path, ['identifier', 'call'] as const);
  return identifierTargetFor(identifierNode);
}

/**
 * Finds the schema-relevant symbol at a 1-based column on a line for hover.
 * The line is parsed inside a synthetic policy wrapper so fragment lines such
 * as `principal is App::User` or `context.photo.file_size > 0` get real CST
 * spans without requiring the rest of the document.
 */
export function getCedarHoverTarget(lineText: string, column: number): CedarHoverTarget | null {
  const lineOffset = Math.max(0, Math.min(lineText.length, column - 1));
  const prefix = 'permit(principal, action, resource) when { ';
  const source = `${prefix}${lineText}\n};`;
  const document = parsePolicySet(source);
  const target = hoverTargetInDocument(document, prefix.length + lineOffset);
  if (!target) return null;
  const start = Math.max(0, Math.min(lineText.length, target.start - prefix.length));
  const end = Math.max(start, Math.min(lineText.length, target.end - prefix.length));
  return { ...target, start, end };
}
