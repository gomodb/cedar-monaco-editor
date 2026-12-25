import type { CedarEditorDiagnostic } from '../types.js';
import type { CedarToken } from './cedar/index.js';
import { lexCedarWithIssues } from './cedar/index.js';
import { positionAt, type TargetRange, targetRange } from './link-issues.js';

interface TextSpan {
  start: number;
  end: number;
}

interface ExternalDeclaration {
  kind: 'entity' | 'action';
  name: string;
  span: TextSpan;
}

interface ExternalDeclarationIndex {
  entities: Map<string, TextSpan>;
  actions: Map<string, TextSpan>;
}

interface Scope {
  namespace: string | null;
  block: boolean;
}

function nextSignificantToken(tokens: CedarToken[], index: number): number {
  let current = index;
  while (tokens[current]?.kind === 'comment') current += 1;
  return current;
}

function parseNamespaceHeader(
  tokens: CedarToken[],
  start: number,
  parentNamespace: string,
): { name: string; braceIndex: number } | null {
  const parts: string[] = [];
  let index = start;
  for (;;) {
    index = nextSignificantToken(tokens, index);
    const token = tokens[index];
    if (!token) return null;
    if (token.kind === 'punct' && token.text === '{') {
      if (parts.length === 0) return null;
      const path = parts.join('::');
      return {
        name: parentNamespace ? `${parentNamespace}::${path}` : path,
        braceIndex: index,
      };
    }
    if (token.kind === 'word') {
      parts.push(token.text);
      index += 1;
      continue;
    }
    if (token.kind === 'punct' && token.text === '::') {
      index += 1;
      continue;
    }
    return null;
  }
}

function parseExternalDeclarations(
  tokens: CedarToken[],
  externalIndex: number,
  namespace: string,
): ExternalDeclaration[] {
  let index = nextSignificantToken(tokens, externalIndex + 1);
  const keyword = tokens[index];
  if (!keyword || keyword.kind !== 'word') return [];
  if (keyword.text !== 'entity' && keyword.text !== 'action') return [];
  const kind = keyword.text;
  index = nextSignificantToken(tokens, index + 1);
  const declarations: ExternalDeclaration[] = [];
  const actionPrefix = namespace ? `${namespace}::Action` : 'Action';

  if (kind === 'entity') {
    for (;;) {
      const token = tokens[index];
      if (!token || token.kind !== 'word' || token.text === 'in') break;
      declarations.push({
        kind,
        name: namespace ? `${namespace}::${token.text}` : token.text,
        span: { start: token.span.start, end: token.span.end },
      });
      index = nextSignificantToken(tokens, index + 1);
      const separator = tokens[index];
      if (separator?.kind === 'punct' && separator.text === ',') {
        index = nextSignificantToken(tokens, index + 1);
        continue;
      }
      break;
    }
    return declarations;
  }

  for (;;) {
    const token = tokens[index];
    if (!token) break;
    if (token.kind === 'string') {
      const closed = token.text.length >= 2 && token.text.endsWith('"');
      const id = token.value ?? token.text.slice(1, closed ? -1 : undefined);
      declarations.push({
        kind,
        name: `${actionPrefix}::"${id}"`,
        span: {
          start: token.span.start + 1,
          end: closed ? token.span.end - 1 : token.span.end,
        },
      });
    } else if (token.kind === 'word' && token.text !== 'in') {
      declarations.push({
        kind,
        name: `${actionPrefix}::"${token.text}"`,
        span: { start: token.span.start, end: token.span.end },
      });
    } else {
      break;
    }
    index = nextSignificantToken(tokens, index + 1);
    const separator = tokens[index];
    if (separator?.kind === 'punct' && separator.text === ',') {
      index = nextSignificantToken(tokens, index + 1);
      continue;
    }
    break;
  }
  return declarations;
}

/**
 * Indexes declaration-level `external entity` / `external action` names by
 * namespace-qualified name. Uses the tolerant Cedar lexer, so comments and
 * strings cannot contribute fake declarations; malformed input simply yields
 * fewer entries (callers keep the regex fallback).
 */
export function findExternalDeclarationSpans(schemaText: string): ExternalDeclarationIndex {
  const { tokens } = lexCedarWithIssues(schemaText);
  const entities = new Map<string, TextSpan>();
  const actions = new Map<string, TextSpan>();
  const scopes: Scope[] = [];
  let pendingNamespace: string | undefined;
  let index = 0;

  const currentNamespace = (): string => {
    for (let cursor = scopes.length - 1; cursor >= 0; cursor -= 1) {
      const namespace = scopes[cursor]?.namespace;
      if (namespace) return namespace;
    }
    return '';
  };
  const atDeclarationLevel = (): boolean => scopes.every((scope) => !scope.block);

  while (index < tokens.length) {
    const token = tokens[index];
    if (!token || token.kind === 'comment') {
      index += 1;
      continue;
    }
    if (token.kind === 'punct' && token.text === '{') {
      if (pendingNamespace !== undefined) {
        scopes.push({ namespace: pendingNamespace, block: false });
        pendingNamespace = undefined;
      } else {
        scopes.push({ namespace: null, block: true });
      }
      index += 1;
      continue;
    }
    if (token.kind === 'punct' && token.text === '}') {
      scopes.pop();
      pendingNamespace = undefined;
      index += 1;
      continue;
    }
    if (atDeclarationLevel() && token.kind === 'word' && token.text === 'namespace') {
      const header = parseNamespaceHeader(tokens, index + 1, currentNamespace());
      if (header) {
        pendingNamespace = header.name;
        index = header.braceIndex;
        continue;
      }
    }
    if (atDeclarationLevel() && token.kind === 'word' && token.text === 'external') {
      for (const declaration of parseExternalDeclarations(tokens, index, currentNamespace())) {
        const table = declaration.kind === 'entity' ? entities : actions;
        table.set(declaration.name, declaration.span);
      }
    }
    index += 1;
  }

  return { entities, actions };
}

function rangeFromSpan(schemaText: string, span: TextSpan): TargetRange {
  const start = positionAt(schemaText, span.start);
  const end = positionAt(schemaText, span.end);
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

/**
 * Builds schema-editor incomplete-external warnings, anchored to the matching
 * namespace-qualified `external entity` / `external action` declaration.
 * Falls back to the legacy regex locator and then line 1 for malformed input.
 */
export function mapIncompleteExternalWarnings(
  schemaText: string,
  externalEntityTypes: string[],
  externalActions: string[],
): CedarEditorDiagnostic[] {
  const declarations = findExternalDeclarationSpans(schemaText);
  const warnings: CedarEditorDiagnostic[] = [];
  const push = (message: string, target: string, span: TextSpan | undefined) => {
    const range = span ? rangeFromSpan(schemaText, span) : targetRange(schemaText, target);
    warnings.push({
      message,
      severity: 'warning',
      startLineNumber: range?.startLineNumber ?? 1,
      startColumn: range?.startColumn ?? 1,
      endLineNumber: range?.endLineNumber ?? 1,
      endColumn: range?.endColumn ?? 1,
    });
  };
  for (const entity of externalEntityTypes) {
    push(
      `Schema is incomplete: external entity type \`${entity}\` is not defined by a linked schema.`,
      entity,
      declarations.entities.get(entity),
    );
  }
  for (const action of externalActions) {
    push(
      `Schema is incomplete: external action \`${action}\` is not defined by a linked schema.`,
      action,
      declarations.actions.get(action),
    );
  }
  return warnings;
}
