import type { CedarEditorDiagnostic } from '../types.js';
import { lexCedarWithIssues } from './cedar/lexer.js';
import {
  encodeActionUid,
  parseActionUid,
  rangeFromOffsets,
  type TargetRange,
  type TextMatch,
} from './schema-diagnostics.js';
import { walkCedarDeclarations } from './schema-targets.js';

interface ExternalDeclarationIndex {
  entities: Map<string, TextMatch>;
  actions: Map<string, TextMatch>;
}

/**
 * Normalizes an action UID reported by cedar-wasm (Cedar escaping, e.g.
 * `Action::"don\'t"` / `Action::"a\0b"`) to the canonical form used by the
 * declaration index (the shared `encodeActionUid` helper: Cedar-quoted with
 * braced unicode escapes, e.g. `Action::"don't"` / `Action::"a\u{0}b"`).
 * Matching on the decoded namespace and id keeps the wire escaping out of the
 * lookup key. Unparseable inputs keep their raw text.
 */
export function canonicalActionUid(uid: string): string {
  const action = parseActionUid(uid);
  return action ? encodeActionUid(action.namespace, action.id) : uid;
}

/**
 * Indexes declaration-level `external entity` / `external action` names by
 * namespace-qualified name through the shared declaration walker, so external
 * indexing and target matching follow one declaration grammar. Comments and
 * strings cannot contribute fake declarations; malformed input simply yields
 * fewer entries, and unresolved externals are reported at 1:1 instead. Action
 * keys are canonicalized from the decoded id (see `canonicalActionUid`).
 */
export function findExternalDeclarationSpans(schemaText: string): ExternalDeclarationIndex {
  const { tokens } = lexCedarWithIssues(schemaText);
  const entities = new Map<string, TextMatch>();
  const actions = new Map<string, TextMatch>();
  walkCedarDeclarations(tokens, (declaration) => {
    if (!declaration.external) return;
    if (declaration.kind === 'entity') {
      const name = declaration.namespace
        ? `${declaration.namespace}::${declaration.name}`
        : declaration.name;
      entities.set(name, declaration.span);
      return;
    }
    if (declaration.kind !== 'action') return;
    actions.set(encodeActionUid(declaration.namespace, declaration.name), declaration.span);
  });
  return { entities, actions };
}

/** 1:1 range used when an unresolved external cannot be anchored. */
export const EMPTY_WARNING_RANGE: TargetRange = {
  startLineNumber: 1,
  startColumn: 1,
  endLineNumber: 1,
  endColumn: 1,
};

/**
 * Formats one incomplete-external warning. Shared by the Cedar-text and JSON
 * schema editors so both report the same neutral wording; `noMatchingDeclaration`
 * appends the note used when no current-schema declaration can be anchored.
 */
export function incompleteExternalWarningMessage(
  noun: 'entity type' | 'action',
  name: string,
  noMatchingDeclaration: boolean,
): string {
  return `Schema is incomplete: external ${noun} \`${name}\`${noMatchingDeclaration ? ' (no matching declaration found in this schema)' : ''} is not defined by a linked schema.`;
}

/**
 * Builds schema-editor incomplete-external warnings, anchored to the matching
 * namespace-qualified `external entity` / `external action` declaration.
 *
 * Declarations are matched by namespace-qualified name (including escaped action
 * ids, compared by decoded id rather than wire escaping) through the tolerant
 * Cedar lexer, so an unresolved `Alpha::Missing` never highlights a
 * `Beta::Missing` declaration. Unresolved externals whose matching declaration
 * is not found in the current schema text are reported at 1:1 with a neutral
 * note: the name may be declared only by linked schemas, the current text may
 * be malformed, or the walker may bind the symbol differently, so no current
 * declaration is guessed or claimed as the declaration site.
 */
export function mapIncompleteExternalWarnings(
  schemaText: string,
  externalEntityTypes: string[],
  externalActions: string[],
): CedarEditorDiagnostic[] {
  const declarations = findExternalDeclarationSpans(schemaText);
  const warnings: CedarEditorDiagnostic[] = [];
  const push = (message: string, range: TargetRange | null) => {
    const resolved = range ?? EMPTY_WARNING_RANGE;
    warnings.push({
      message,
      severity: 'warning',
      startLineNumber: resolved.startLineNumber,
      startColumn: resolved.startColumn,
      endLineNumber: resolved.endLineNumber,
      endColumn: resolved.endColumn,
    });
  };
  // The walker can only report what it observed, not prove absence: malformed
  // text or a different walker binding can hide a declaration. Word the
  // unmatched case as an observation rather than asserting "not declared".
  for (const entity of externalEntityTypes) {
    const span = declarations.entities.get(entity);
    if (span) {
      push(
        incompleteExternalWarningMessage('entity type', entity, false),
        rangeFromOffsets(schemaText, span.offset, span.length),
      );
    } else push(incompleteExternalWarningMessage('entity type', entity, true), null);
  }
  for (const action of externalActions) {
    const span = declarations.actions.get(canonicalActionUid(action));
    if (span) {
      push(
        incompleteExternalWarningMessage('action', action, false),
        rangeFromOffsets(schemaText, span.offset, span.length),
      );
    } else push(incompleteExternalWarningMessage('action', action, true), null);
  }
  return warnings;
}
