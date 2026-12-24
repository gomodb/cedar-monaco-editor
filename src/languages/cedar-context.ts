/**
 * Best-effort lexical context detection for the Cedar policy editor.
 *
 * This is intentionally not a full Cedar parser: the editor must offer
 * completions while the policy is incomplete. It tokenizes source up to the
 * cursor (skipping comments and strings) and applies lightweight rules for
 * scope clauses, `is`/`has`/`.` positions, and action constraints.
 */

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

interface LexToken {
  type: 'ident' | 'string' | 'number' | 'punct';
  value: string;
  start: number;
  end: number;
}

interface ScanResult {
  tokens: LexToken[];
  inComment: boolean;
  inString: boolean;
  stringStart: number | null;
}

const SCOPE_VARIABLES = new Set(['principal', 'resource', 'action']);
const VARIABLES = new Set(['principal', 'resource', 'context']);

function isIdentStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function isIdentPart(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

function scanCedar(text: string, limit: number): ScanResult {
  const tokens: LexToken[] = [];
  let index = 0;

  while (index < limit) {
    const char = text[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index + 2);
      if (newline === -1 || newline >= limit) {
        return { tokens, inComment: true, inString: false, stringStart: null };
      }
      index = newline + 1;
      continue;
    }

    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      if (close === -1 || close + 1 >= limit) {
        return { tokens, inComment: true, inString: false, stringStart: null };
      }
      index = close + 2;
      continue;
    }

    if (char === '"') {
      const start = index;
      index += 1;
      let closed = false;
      while (index < limit) {
        if (text[index] === '\\') {
          index += 2;
          continue;
        }
        if (text[index] === '"') {
          index += 1;
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) {
        return { tokens, inComment: false, inString: true, stringStart: start };
      }
      tokens.push({
        type: 'string',
        value: text.slice(start + 1, index - 1),
        start,
        end: index,
      });
      continue;
    }

    if (isIdentStart(char)) {
      const start = index;
      index += 1;
      while (index < limit && isIdentPart(text[index])) index += 1;
      tokens.push({
        type: 'ident',
        value: text.slice(start, index),
        start,
        end: index,
      });
      continue;
    }

    if (/[0-9]/.test(char)) {
      const start = index;
      index += 1;
      while (index < limit && /[0-9.]/.test(text[index])) index += 1;
      tokens.push({
        type: 'number',
        value: text.slice(start, index),
        start,
        end: index,
      });
      continue;
    }

    const twoChars = text.slice(index, index + 2);
    if (['::', '==', '!=', '<=', '>=', '&&', '||'].includes(twoChars)) {
      tokens.push({ type: 'punct', value: twoChars, start: index, end: index + 2 });
      index += 2;
      continue;
    }

    tokens.push({ type: 'punct', value: char, start: index, end: index + 1 });
    index += 1;
  }

  return { tokens, inComment: false, inString: false, stringStart: null };
}

/**
 * If the tokens end in an action/entity UID prefix such as `Action::` or
 * `Ns::User::` immediately before an opening string, return the UID type.
 */
function typeBeforeString(tokens: LexToken[]): { typeName: string; isAction: boolean } | undefined {
  const last = tokens[tokens.length - 1];
  if (tokens.length < 2 || last?.type !== 'punct' || last.value !== '::') return undefined;
  const parts: string[] = [];
  let index = tokens.length - 2;
  while (index >= 0 && tokens[index].type === 'ident') {
    parts.unshift(tokens[index].value);
    const separator = tokens[index - 1];
    if (separator?.type !== 'punct' || separator.value !== '::') break;
    index -= 2;
  }
  return { typeName: parts.join('::'), isAction: parts[parts.length - 1] === 'Action' };
}

function lastToken(tokens: LexToken[]): LexToken | undefined {
  return tokens[tokens.length - 1];
}

function isVariableToken(token: LexToken | undefined): token is LexToken {
  return token?.type === 'ident' && VARIABLES.has(token.value);
}

function findVariableBefore(tokens: LexToken[], endIndex: number): CedarAttributeBase | null {
  for (let index = endIndex; index >= 0; index -= 1) {
    const token = tokens[index];
    if (isVariableToken(token)) return token.value as CedarAttributeBase;
  }
  return null;
}

function attributeSegments(tokens: LexToken[], endIndex = tokens.length): string[] {
  let baseIndex = -1;
  for (let index = endIndex - 1; index >= 0; index -= 1) {
    if (isVariableToken(tokens[index])) {
      baseIndex = index;
      break;
    }
  }
  if (baseIndex === -1) return [];
  const segments: string[] = [];
  for (let index = baseIndex + 1; index < endIndex; index += 1) {
    const token = tokens[index];
    if (token.type === 'ident') segments.push(token.value);
  }
  return segments;
}

function findAttributeBase(tokens: LexToken[]): CedarAttributeBase | null {
  let index = tokens.length - 1;
  while (index >= 0) {
    const token = tokens[index];
    if (token.type === 'ident' || (token.type === 'punct' && token.value === '.')) {
      if (token.type === 'ident' && VARIABLES.has(token.value)) {
        return token.value as CedarAttributeBase;
      }
      index -= 1;
      continue;
    }
    break;
  }
  return null;
}

/** Finds the currently open `permit(...)`/`forbid(...)` scope before the cursor. */
function findOpenScopeIndex(tokens: LexToken[]): number | null {
  let depth = 0;
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.type === 'punct' && token.value === ')') {
      depth += 1;
    } else if (token.type === 'punct' && token.value === '(') {
      if (depth === 0) {
        const previous = tokens[index - 1];
        if (
          previous?.type === 'ident' &&
          (previous.value === 'permit' || previous.value === 'forbid')
        ) {
          return index;
        }
        return null;
      }
      depth -= 1;
    }
  }
  return null;
}

function currentScopeSegment(tokens: LexToken[]): LexToken[] {
  const scopeStart = findOpenScopeIndex(tokens);
  if (scopeStart === null) return [];
  const scopeTokens = tokens.slice(scopeStart + 1);
  let depth = 0;
  let segmentStart = 0;
  for (let index = 0; index < scopeTokens.length; index += 1) {
    const token = scopeTokens[index];
    if (token.type !== 'punct') continue;
    if (['(', '[', '{'].includes(token.value)) depth += 1;
    else if ([')', ']', '}'].includes(token.value)) depth -= 1;
    else if (token.value === ',' && depth === 0) segmentStart = index + 1;
  }
  return scopeTokens.slice(segmentStart);
}

/**
 * Determines the completion context at a 0-based offset in the policy text.
 */
export function getCedarCompletionContext(text: string, offset: number): CedarCompletionContext {
  const scan = scanCedar(text, offset);
  if (scan.inComment) return { kind: 'none' };

  if (scan.inString) {
    const reference = typeBeforeString(scan.tokens);
    if (!reference) return { kind: 'none' };
    return reference.isAction
      ? { kind: 'action', inString: true, actionType: reference.typeName }
      : { kind: 'entity-eid', entityType: reference.typeName };
  }

  const last = lastToken(scan.tokens);
  const hasWordPrefix = last?.type === 'ident' && last.end === offset;
  const contextTokens = hasWordPrefix ? scan.tokens.slice(0, -1) : scan.tokens;
  const previous = lastToken(contextTokens);

  if (previous?.type === 'punct' && previous.value === '.') {
    const beforeDot = contextTokens.slice(0, -1);
    const base = findAttributeBase(beforeDot);
    return { kind: 'attribute', base, path: attributeSegments(beforeDot) };
  }

  if (previous?.type === 'ident' && previous.value === 'has') {
    const beforeHas = contextTokens.slice(0, -1);
    const base = findVariableBefore(contextTokens, contextTokens.length - 2);
    return { kind: 'attribute', base, path: attributeSegments(beforeHas) };
  }

  if (previous?.type === 'ident' && previous.value === 'is') {
    return { kind: 'entity-type' };
  }

  const scopeSegment = currentScopeSegment(contextTokens);
  if (scopeSegment.length > 0 || findOpenScopeIndex(contextTokens) !== null) {
    const variable = scopeSegment.find(
      (token): token is LexToken & { value: CedarScopeVariable } =>
        token.type === 'ident' && SCOPE_VARIABLES.has(token.value),
    ) as (LexToken & { value: CedarScopeVariable }) | undefined;

    if (!variable) {
      // Empty scope or typing the first variable (`pri` → `principal`).
      return { kind: 'scope-variable' };
    }
    if (variable.value === 'action') return { kind: 'action', inString: false };
    return { kind: 'entity-type' };
  }

  return { kind: 'expression' };
}

function parseActionUid(
  tokens: LexToken[],
  startIndex: number,
): { reference: CedarActionReference; nextIndex: number } | null {
  const parts: string[] = [];
  let index = startIndex;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.type !== 'ident') return null;
    parts.push(token.value);
    index += 1;
    const separator = tokens[index];
    if (separator?.type !== 'punct' || separator.value !== '::') return null;
    index += 1;
    const next = tokens[index];
    if (next?.type === 'string') {
      return {
        reference: { actionType: parts.join('::'), id: next.value },
        nextIndex: index + 1,
      };
    }
    if (next?.type !== 'ident') return null;
  }
  return null;
}

/**
 * Extracts action UIDs referenced by `action == ...` or `action in ...` clauses
 * before the cursor. Used to scope attribute/context completions.
 */
export function getCedarActionScope(text: string, offset: number): CedarActionReference[] {
  const { tokens, inString } = scanCedar(text, offset);
  if (inString) return [];
  const references: CedarActionReference[] = [];

  // Scope to the policy containing the cursor: a policy set can contain many
  // permits/forbids, and an action constraint in an earlier policy must not
  // leak suggestions into a later one.
  let policyStart = 0;
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.type === 'ident' && (token.value === 'permit' || token.value === 'forbid')) {
      policyStart = index;
      break;
    }
  }

  for (let index = policyStart; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== 'ident' || token.value !== 'action') continue;
    const operator = tokens[index + 1];
    const isEquality = operator?.type === 'punct' && operator.value === '==';
    const isMembership = operator?.type === 'ident' && operator.value === 'in';
    if (!isEquality && !isMembership) continue;

    let cursor = index + 2;
    if (operator.value === 'in' && tokens[cursor]?.value === '[') {
      cursor += 1;
      while (cursor < tokens.length && tokens[cursor]?.value !== ']') {
        const parsed = parseActionUid(tokens, cursor);
        if (!parsed) {
          cursor += 1;
          continue;
        }
        references.push(parsed.reference);
        cursor = parsed.nextIndex;
        if (tokens[cursor]?.value === ',') cursor += 1;
      }
      index = cursor;
      continue;
    }

    const parsed = parseActionUid(tokens, cursor);
    if (parsed) {
      references.push(parsed.reference);
      index = parsed.nextIndex - 1;
    }
  }

  return references;
}

/**
 * Finds the schema-relevant symbol at a 1-based column on a line for hover.
 */
export function getCedarHoverTarget(lineText: string, column: number): CedarHoverTarget | null {
  const offset = Math.max(0, Math.min(lineText.length, column - 1));
  const state = scanCedar(lineText, Math.min(lineText.length, offset + 1));
  if (state.inComment) return null;

  for (const match of lineText.matchAll(/((?:[A-Za-z_]\w*::)*Action::"[^"]*")/g)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (offset < start || offset > end) continue;
    const actionMatch = /^((?:[A-Za-z_]\w*::)*Action)::"([^"]*)"$/.exec(match[0]);
    if (actionMatch) {
      return {
        kind: 'action',
        actionType: actionMatch[1],
        id: actionMatch[2],
        start,
        end,
      };
    }
  }

  for (const match of lineText.matchAll(/((?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)::"([^"]*)"/g)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (offset < start || offset > end) continue;
    return {
      kind: 'entity-eid',
      entityType: match[1],
      id: match[2],
      start,
      end,
    };
  }

  if (state.inString) return null;

  for (const match of lineText.matchAll(/\b(principal|resource|context)((?:\.\w+)+)/g)) {
    const fullStart = match.index ?? 0;
    const fullEnd = fullStart + match[0].length;
    if (offset < fullStart || offset > fullEnd) continue;
    const chainStart = fullStart + match[1].length;
    if (offset <= chainStart) continue;
    const path: string[] = [];
    for (const segment of match[2].matchAll(/\.(\w+)/g)) {
      const segmentStart = chainStart + (segment.index ?? 0) + 1;
      const segmentEnd = segmentStart + segment[1].length;
      path.push(segment[1]);
      if (offset >= segmentStart && offset <= segmentEnd) {
        return {
          kind: 'attribute',
          base: match[1] as CedarAttributeBase,
          path: [...path],
          name: segment[1],
          start: segmentStart,
          end: segmentEnd,
        };
      }
    }
  }

  for (const match of lineText.matchAll(/(?:[A-Za-z_]\w*::)*[A-Za-z_]\w*/g)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (offset < start || offset > end) continue;
    return { kind: 'identifier', name: match[0], start, end };
  }

  return null;
}
