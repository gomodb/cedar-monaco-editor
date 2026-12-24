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
import type { CedarHoverTarget } from './cedar-hover-types.js';

export type { CedarAttributeBase } from './cedar-attribute-types.js';
export type { CedarHoverTarget } from './cedar-hover-types.js';

export type CedarScopeVariable = 'principal' | 'resource' | 'action';

export interface CedarActionReference {
  actionType: string;
  id: string;
}

export type CedarCompletionContext =
  | { kind: 'none' }
  | { kind: 'scope-variable' }
  | { kind: 'entity-type' }
  | { kind: 'entity-eid'; entityType: string }
  | { kind: 'action'; inString: boolean; actionType?: string }
  | { kind: 'attribute'; base: CedarAttributeBase | null; path: string[] }
  | { kind: 'expression' };

const SCOPE_VARIABLES = new Set(['principal', 'resource', 'action']);
const VARIABLES = new Set(['principal', 'resource', 'context']);

interface ChainSegment {
  name: string;
  start: number;
  end: number;
}

interface AttributeChain {
  base: CedarAttributeBase | null;
  baseSpan?: { start: number; end: number };
  segments: ChainSegment[];
}

function segmentStart(node: CedarNode, name: string): number | null {
  const index = node.text.lastIndexOf(`.${name}`);
  if (index === -1) return null;
  return node.span.start + index + 1;
}

function chainFromExpression(node: CedarNode | undefined): AttributeChain | null {
  if (!node) return null;
  const segments: ChainSegment[] = [];
  let current: CedarNode | undefined = node;
  while (current && (current.kind === 'attribute' || current.kind === 'methodCall')) {
    const name = current.attrs?.name;
    if (typeof name === 'string' && name.length > 0) {
      const start = segmentStart(current, name);
      if (start !== null) {
        segments.unshift({ name, start, end: start + name.length });
      }
    }
    current = current.children[0];
  }
  if (!current) return null;
  let base: CedarAttributeBase | null = null;
  if (current.kind === 'identifier') {
    const name = current.attrs?.name;
    if (typeof name === 'string' && VARIABLES.has(name)) {
      base = name as CedarAttributeBase;
    }
  }
  return { base, baseSpan: current.span, segments };
}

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

function scopeNodeFor(path: CedarNode[], offset: number): CedarNode | undefined {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind === 'scope' && offset >= node.span.start && offset <= node.span.end) {
      return node;
    }
  }
  return undefined;
}

function scopeClauseTokens(
  document: CedarDocument,
  scope: CedarNode,
  offset: number,
): CedarToken[] {
  const tokens = document.tokens.filter(
    (token) =>
      token.kind !== 'comment' && token.span.start >= scope.span.start && token.span.start < offset,
  );
  let depth = 0;
  let startIndex = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== 'punct') continue;
    if (token.text === '[' || token.text === '{') depth += 1;
    else if (token.text === ']' || token.text === '}') depth -= 1;
    else if (token.text === '(') {
      if (index === 0) startIndex = 1;
      else depth += 1;
    } else if (token.text === ')' && depth > 0) depth -= 1;
    else if (token.text === ',' && depth === 0) startIndex = index + 1;
  }
  return tokens.slice(startIndex);
}

function scopeCompletionContext(
  document: CedarDocument,
  scope: CedarNode,
  offset: number,
): CedarCompletionContext {
  const current = scopeClauseTokens(document, scope, offset);
  const words = current.filter((token) => token.kind === 'word');
  const variableToken = words.find((token) => SCOPE_VARIABLES.has(token.text));
  if (!variableToken) return { kind: 'scope-variable' };
  const variable = variableToken.text as CedarScopeVariable;
  const last = current[current.length - 1];
  const typingVariable =
    words.length === 1 && last !== undefined && last.kind === 'word' && last.span.end === offset;
  if (typingVariable) return { kind: 'scope-variable' };
  if (last?.kind === 'word' && last.text === 'is') return { kind: 'entity-type' };
  if (variable === 'action') return { kind: 'action', inString: false };
  return { kind: 'entity-type' };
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
  const token = tokenKindAt(document, offset);
  if (!token || token.kind !== 'string') return null;
  const tokenTarget = stringUidTarget(document, token, offset);
  if (tokenTarget?.kind === 'action') {
    return { kind: 'action', inString: true, actionType: tokenTarget.actionType };
  }
  if (tokenTarget?.kind === 'entity-eid') {
    return { kind: 'entity-eid', entityType: tokenTarget.entityType };
  }
  const uidNode = uidHoverNode(path);
  if (!uidNode) return null;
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
  const uidContext = uidCompletionContext(document, path, offset);
  if (uidContext) return uidContext;
  if (token?.kind === 'string') return { kind: 'none' };

  const attributeContext = attributeCompletionContext(path, offset);
  if (attributeContext) return attributeContext;

  const scope = scopeNodeFor(path, offset);
  if (scope) return scopeCompletionContext(document, scope, offset);

  return { kind: 'expression' };
}

function collectActionUids(node: CedarNode, references: CedarActionReference[]): void {
  if (node.kind === 'actionUid') {
    const actionType = node.attrs?.actionType;
    const id = node.attrs?.id;
    if (typeof actionType === 'string' && typeof id === 'string') {
      references.push({ actionType, id });
    }
    return;
  }
  for (const child of node.children) collectActionUids(child, references);
}

function policyForOffset(document: CedarDocument, offset: number): CedarNode | undefined {
  let policy: CedarNode | undefined;
  for (const child of document.root.children) {
    if (child.kind !== 'policy') continue;
    if (child.span.start > offset) break;
    policy = child;
  }
  return policy;
}

/**
 * Extracts action UIDs referenced by `action == ...` or `action in ...` clauses
 * in the policy containing the cursor. Used to scope attribute/context completions.
 */
export function getCedarActionScope(text: string, offset: number): CedarActionReference[] {
  const document = parsePolicySet(text);
  const policy = policyForOffset(document, offset);
  if (!policy) return [];
  const scope = policy.children.find((child) => child.kind === 'scope');
  if (!scope) return [];
  const references: CedarActionReference[] = [];
  for (const clause of scope.children) {
    if (clause.kind !== 'scopeClause' || clause.attrs?.variable !== 'action') continue;
    collectActionUids(clause, references);
  }
  return references;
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
  if (fromChain && fromChain.base) {
    if (
      fromChain.baseSpan &&
      offset >= fromChain.baseSpan.start &&
      offset <= fromChain.baseSpan.end
    ) {
      return baseIdentifierTarget(fromChain);
    }
    let prefix: string[] = [];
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
        };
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
  const tokenUid = stringUidTarget(document, token, offset);
  if (tokenUid) return tokenUid;
  const path = nodePathAtOffset(document.root, offset);

  const uidNode = uidHoverNode(path);
  if (uidNode) {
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
