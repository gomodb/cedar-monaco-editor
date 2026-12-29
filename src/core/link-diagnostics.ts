import type { CedarEditorDiagnostic, CedarSchemaLinkIssue } from '../types.js';
import type { CedarToken } from './cedar/index.js';
import { referenceTokens } from './cedar/token-cache.js';
import { skipJsonTrivia } from './json/trivia.js';
import {
  findJsonStringSpan,
  firstLineDiagnostic,
  parseActionUid,
  positionAt,
  type TextMatch,
} from './schema-diagnostics.js';

function matchCedarWordChain(
  tokens: readonly CedarToken[],
  startIndex: number,
  parts: readonly string[],
): { end: number; nextIndex: number } | null {
  let cursor = startIndex;
  let end = -1;
  for (let part = 0; part < parts.length; part += 1) {
    const token = tokens[cursor];
    if (!token || token.kind !== 'word' || token.text !== parts[part]) return null;
    end = token.span.end;
    if (part === parts.length - 1) {
      cursor += 1;
      break;
    }
    const separator = tokens[cursor + 1];
    if (!separator || separator.kind !== 'punct' || separator.text !== '::') return null;
    cursor += 2;
  }
  return { end, nextIndex: cursor };
}

function matchCedarActionUid(
  tokens: readonly CedarToken[],
  startIndex: number,
  target: { namespace: string; id: string },
): { end: number } | null {
  const namespaceParts = target.namespace ? target.namespace.split('::') : [];
  const chain = [...namespaceParts, 'Action'];
  let cursor = startIndex;
  for (let part = 0; part < chain.length; part += 1) {
    const token = tokens[cursor];
    if (!token || token.kind !== 'word' || token.text !== chain[part]) return null;
    const separator = tokens[cursor + 1];
    if (!separator || separator.kind !== 'punct' || separator.text !== '::') return null;
    cursor += 2;
  }
  const idToken = tokens[cursor];
  if (!idToken || idToken.kind !== 'string' || idToken.value !== target.id) return null;
  return { end: idToken.span.end };
}

/**
 * Locates a schema target reference in Cedar policy/schema text using the
 * shared tolerant Cedar lexer, so target matching and the declaration walker
 * in `schema-targets` share tokenization and string decoding. Entity-type
 * targets match a qualified identifier chain, so comments, strings, longer
 * identifiers (`App::UserGroup`) and longer namespace chains do not match
 * `App::User`; a trailing UID id (`App::User::"alice"`) does. Action UIDs are
 * matched token-by-token with decoded ids, so the same action written with
 * different escapes still matches.
 */
function findCedarTargetSpan(text: string, target: string): TextMatch | null {
  const tokens = referenceTokens(text);
  const action = parseActionUid(target);
  const parts = action ? [] : target.split('::');
  if (parts.some((part) => part.length === 0)) return null;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token || token.kind !== 'word') continue;
    const previous = tokens[index - 1];
    if (previous?.kind === 'punct' && previous.text === '::') continue;
    if (action) {
      const match = matchCedarActionUid(tokens, index, action);
      if (match) return { offset: token.span.start, length: match.end - token.span.start };
      continue;
    }
    const match = matchCedarWordChain(tokens, index, parts);
    if (!match) continue;
    const next = tokens[match.nextIndex];
    if (next?.kind === 'punct' && next.text === '::') {
      // Entity UIDs continue the chain with a quoted id (`App::User::"alice"`),
      // which still references the entity type. Any other `::` continuation is
      // a longer qualified name (`App::User::Other`) and must not match.
      if (tokens[match.nextIndex + 1]?.kind !== 'string') continue;
    }
    return { offset: token.span.start, length: match.end - token.span.start };
  }
  return null;
}

/**
 * Applies the shared JSON-vs-Cedar rule after skipping leading JSONC trivia
 * (comments and the same tolerant whitespace as schema reference scanning).
 */
function looksLikeJsonContent(content: string): boolean {
  const first = content[skipJsonTrivia(content, 0)];
  return first === '{' || first === '[';
}

/**
 * Token-aware target lookup for policy/JSON/schema content. JSON content is
 * searched by decoded string value (semantic reference positions preferred);
 * Cedar content is searched for identifier/action-UID references.
 */
export function findTargetReferenceSpan(content: string, target: string): TextMatch | null {
  if (looksLikeJsonContent(content)) return findJsonStringSpan(content, target);
  return findCedarTargetSpan(content, target);
}

/**
 * Moves link-failure diagnostics (normally reported at 1:1) onto the matching
 * symbol reference in the edited policy/JSON text when one is known.
 *
 * `issues` and `diagnostics` are parallel arrays: the worker emits
 * `linkIssuesToDiagnostics` from the same error list in the same order, and
 * `mapLinkIssues` preserves error order. When they cannot be paired (missing
 * issues or a length mismatch) the diagnostics are returned unchanged.
 */
export function mapLinkDiagnostics(
  diagnostics: CedarEditorDiagnostic[],
  issues: CedarSchemaLinkIssue[] | undefined,
  content: string,
): CedarEditorDiagnostic[] {
  if (!issues || issues.length !== diagnostics.length) return diagnostics;
  return diagnostics.map((diagnostic, index) => {
    const target = issues[index]?.target;
    if (!target) return diagnostic;
    const match = findTargetReferenceSpan(content, target);
    if (!match) return diagnostic;
    const start = positionAt(content, match.offset);
    const end = positionAt(content, match.offset + match.length);
    return {
      ...diagnostic,
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    };
  });
}

/** Builds editor diagnostics for a failed schema-link resolution. */
export function linkIssuesToDiagnostics(
  issues: CedarSchemaLinkIssue[],
  errors: string[],
  content: string,
): CedarEditorDiagnostic[] {
  const base: CedarEditorDiagnostic[] =
    issues.length > 0
      ? issues.map((issue) =>
          firstLineDiagnostic(issue.help ? `${issue.message}, ${issue.help}` : issue.message),
        )
      : errors.map((message) => firstLineDiagnostic(message));
  return mapLinkDiagnostics(base, issues, content);
}

/**
 * Maps schema-editor link issues to the current schema text. Issues belonging to
 * the current schema use their reported positions/targets; issues from linked
 * schemas are surfaced with a linked-schema prefix at 1:1.
 */
export function mapSchemaLinkDiagnostics(
  issues: CedarSchemaLinkIssue[],
  errors: string[],
  schemaText: string,
): CedarEditorDiagnostic[] {
  if (issues.length === 0) {
    return errors.map((message) => firstLineDiagnostic(message));
  }
  return issues.map((issue) => {
    const message = issue.help ? `${issue.message}, ${issue.help}` : issue.message;
    if (issue.schemaIndex !== undefined && issue.schemaIndex > 0) {
      const linkedIndex = issue.schemaIndex - 1;
      return firstLineDiagnostic(
        `Linked schema #${issue.schemaIndex} (linkedSchemas[${linkedIndex}]): ${message}`,
      );
    }
    if (
      issue.schemaIndex === 0 &&
      issue.startLineNumber !== undefined &&
      issue.startColumn !== undefined &&
      issue.endLineNumber !== undefined &&
      issue.endColumn !== undefined
    ) {
      return {
        message,
        severity: 'error',
        startLineNumber: issue.startLineNumber,
        startColumn: issue.startColumn,
        endLineNumber: issue.endLineNumber,
        endColumn: issue.endColumn,
      };
    }
    const target = issue.target;
    if (target) {
      const match = findTargetReferenceSpan(schemaText, target);
      if (match) {
        const start = positionAt(schemaText, match.offset);
        const end = positionAt(schemaText, match.offset + match.length);
        return {
          message,
          severity: 'error',
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        };
      }
    }
    return firstLineDiagnostic(message);
  });
}
