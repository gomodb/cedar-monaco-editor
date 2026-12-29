import type { editor, languages } from 'monaco-editor';

import { decodeCedarStringContent, quoteCedarString } from '../core/cedar/strings.js';
import {
  type CedarClient,
  clientForService,
  runVerifiedValidation,
  type VerifiedValidationDiagnostics,
} from '../core/cedar-client.js';
import type {
  CedarEditorDiagnostic,
  CedarJsonEditorMode,
  MonacoApi,
  SchemaInput,
} from '../types.js';
import type { CedarWorkerService } from '../workers/cedar-service.js';
import { isCedarIdentifier, SIMPLE_IDENTIFIER } from './cedar-identifiers.js';

export interface QuickFixTextEdit {
  /** 0-based start offset. */
  start: number;
  /** 0-based end offset (exclusive). */
  end: number;
  text: string;
}

export interface CedarQuickFix {
  title: string;
  edits: QuickFixTextEdit[];
}

export interface CedarQuickFixBinding {
  getState: () => { content: string; diagnostics: CedarEditorDiagnostic[] };
  getService: () => CedarWorkerService | null;
  getSchema: () => SchemaInput | undefined;
  isEnabled: () => boolean;
  /** Additional schemas linked with the primary schema. */
  getLinkedSchemas?: () => SchemaInput[] | undefined;
  /** Shared client used by schema-editor fixes so candidates link like validation. */
  getClient?: () => CedarClient | null;
  /** Present for Cedar JSON editor bindings. */
  getJsonMode?: () => CedarJsonEditorMode | null;
}

const quickFixBindings = new WeakMap<editor.ITextModel, CedarQuickFixBinding>();

export function bindQuickFixes(
  model: editor.ITextModel,
  binding: CedarQuickFixBinding,
): () => void {
  quickFixBindings.set(model, binding);
  return () => {
    if (quickFixBindings.get(model) === binding) quickFixBindings.delete(model);
  };
}

/** Applies text edits to produce the candidate document. */
export function applyQuickFixEdits(text: string, edits: QuickFixTextEdit[]): string {
  let result = text;
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    if (edit.start < 0 || edit.end > result.length || edit.start > edit.end) continue;
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}

/**
 * Builds the shared candidate list for a repeated-token typo: a replace-all
 * candidate (only when more than one occurrence is targetable) followed by one
 * candidate per occurrence, with positional titles when ambiguous. Callers
 * pass `editList` in ascending document order; the replace-all candidate
 * applies those same combined edits.
 */
export function buildOccurrenceFixes(
  name: string,
  suggestion: string,
  editList: QuickFixTextEdit[],
): CedarQuickFix[] {
  const target = `\`${name}\` with \`${suggestion}\``;
  const fixes: CedarQuickFix[] = [];
  if (editList.length > 1) {
    fixes.push({ title: `Replace all ${target}`, edits: editList });
  }
  for (const [position, edit] of editList.entries()) {
    const suffix = editList.length > 1 ? ` (${position + 1} of ${editList.length})` : '';
    fixes.push({ title: `Replace ${target}${suffix}`, edits: [edit] });
  }
  return fixes;
}

const ROOT_VARIABLES = new Set(['principal', 'resource', 'action', 'context']);

interface PathSegment {
  /** Decoded segment name (quotes/escapes removed for bracket access). */
  value: string;
  /** `bracket` is `["..."]`; `identifier` is a bare Cedar identifier. */
  form: 'identifier' | 'bracket';
  /** Span of the token to replace: identifier, or the whole quoted literal. */
  tokenStart: number;
  tokenEnd: number;
  /**
   * Start of the separator (trailing whitespace + dot) that introduces a dotted
   * identifier segment, relative to the parsed text. Undefined for the first
   * segment and bracket segments.
   */
  separatorStart?: number;
}

function skipWhitespace(text: string, index: number): number {
  while (index < text.length && /\s/.test(text[index]!)) index += 1;
  return index;
}

interface SegmentParse {
  segment: PathSegment;
  next: number;
}

function parseIdentifierSegment(text: string, start: number): SegmentParse | null {
  // `SIMPLE_IDENTIFIER` matches a whole identifier (end-of-input lookahead), so
  // grow the candidate prefix until it stops being a complete identifier. This
  // keeps path parsing aligned with the shared leaf pattern instead of
  // duplicating the identifier grammar inline.
  let end = start;
  while (end < text.length && SIMPLE_IDENTIFIER.test(text.slice(start, end + 1))) end += 1;
  if (end === start) return null;
  return {
    segment: {
      value: text.slice(start, end),
      form: 'identifier',
      tokenStart: start,
      tokenEnd: end,
    },
    next: end,
  };
}

function parseBracketSegment(text: string, openIndex: number): SegmentParse | null {
  let index = skipWhitespace(text, openIndex + 1);
  if (text[index] !== '"') return null;
  const literalStart = index;
  let cursor = index + 1;
  while (cursor < text.length && text[cursor] !== '"') {
    cursor += text[cursor] === '\\' ? 2 : 1;
  }
  if (cursor >= text.length) return null;
  const literalEnd = cursor + 1;
  // Decode with Cedar's escape rules (`\u{...}`, `\xHH`, `\'`, `\0`, ...), not
  // JSON's, so bracket names match what the lexer/diagnostics report.
  const value = decodeCedarStringContent(text.slice(literalStart + 1, literalEnd - 1));
  index = skipWhitespace(text, literalEnd);
  if (text[index] !== ']') return null;
  return {
    segment: { value, form: 'bracket', tokenStart: literalStart, tokenEnd: literalEnd },
    next: index + 1,
  };
}

/**
 * Parses a Cedar access path as rendered in source (`context.meta["x.y"].leaff`,
 * `context["meta"] . phoo`, …) or in cedar-wasm diagnostics (`meta["x.y"].leaff`,
 * `meta.phoo`, `["foo barr"]`). Bracket string values are decoded so rendered
 * and source forms compare by name. Token spans and the separator preceding each
 * dotted segment are recorded so a replacement touches only the failing segment
 * and, when rewriting it as bracket access, its preceding separator.
 *
 * Grammar: one identifier or bracket segment, followed by any number of `.` +
 * identifier or `[` … `]` continuations. Anything else fails the parse, so a
 * leading, bare, or trailing separator is never a valid path.
 */
function parseAccessPath(text: string): PathSegment[] | null {
  let index = skipWhitespace(text, 0);
  const segments: PathSegment[] = [];
  // First segment: a bare identifier (`context`, `meta`) or a bracket segment
  // (`["foo barr"]`). A leading `.` is not a path.
  if (text[index] === '[') {
    const parsed = parseBracketSegment(text, index);
    if (!parsed) return null;
    segments.push(parsed.segment);
    index = parsed.next;
  } else {
    const parsed = parseIdentifierSegment(text, index);
    if (!parsed) return null;
    segments.push(parsed.segment);
    index = parsed.next;
  }
  while (index < text.length) {
    // Start of the separator (trailing whitespace + dot) before the next segment.
    const separatorStart = index;
    index = skipWhitespace(text, index);
    if (index >= text.length) break;
    const char = text[index];
    if (char === '[') {
      const parsed = parseBracketSegment(text, index);
      if (!parsed) return null;
      segments.push(parsed.segment);
      index = parsed.next;
    } else if (char === '.') {
      index = skipWhitespace(text, index + 1);
      const parsed = parseIdentifierSegment(text, index);
      if (!parsed) return null;
      // Include whitespace before and after the dot so a bracket rewrite replaces
      // the whole separator (`meta . foo` -> `meta["foo"]`).
      segments.push({ ...parsed.segment, separatorStart });
      index = parsed.next;
    } else {
      // A continuation must start with a `.` or bracket separator; two adjacent
      // segments without one are not a single path.
      return null;
    }
  }
  return segments;
}

/**
 * Finds the `.` introducing a segment that starts a diagnostic range (leaf-only
 * ranges exclude the preceding separator). Returns undefined when the token is
 * not preceded by a dotted access separator.
 */
function precedingSeparatorStart(document: string, tokenStart: number): number | undefined {
  let cursor = tokenStart - 1;
  while (cursor >= 0 && /\s/.test(document[cursor]!)) cursor -= 1;
  return cursor >= 0 && document[cursor] === '.' ? cursor : undefined;
}

function segmentReplacement(
  segment: PathSegment,
  suggestion: string,
  baseStart: number,
  document: string,
): QuickFixTextEdit | null {
  if (segment.form === 'bracket' || isCedarIdentifier(suggestion)) {
    // Bracket form replaces only the quoted literal, preserving brackets and
    // inner spacing; an identifier suggestion replaces only the token.
    return {
      start: baseStart + segment.tokenStart,
      end: baseStart + segment.tokenEnd,
      text: segment.form === 'bracket' ? quoteCedarString(suggestion) : suggestion,
    };
  }
  // A dotted segment cannot hold a name needing brackets; rewrite just this
  // segment as bracket access (`meta.foo` -> `meta["foo barr"]`). The edit must
  // cover the preceding separator, also when a leaf-only range starts at the
  // segment itself; bail out when no separator can be covered.
  const separatorStart =
    segment.separatorStart !== undefined
      ? baseStart + segment.separatorStart
      : precedingSeparatorStart(document, baseStart + segment.tokenStart);
  if (separatorStart === undefined) return null;
  return {
    start: separatorStart,
    end: baseStart + segment.tokenEnd,
    text: `[${quoteCedarString(suggestion)}]`,
  };
}

/**
 * Builds candidate edits that replace only the failing attribute segment.
 *
 * Cedar renders bracket names either dotted (`meta.phoo` for `meta["phoo"]`) or
 * bracketed (`meta["foo barr"]`), and reports either the full path up to the
 * failing segment or just the leaf. The source range may also cover a tail of
 * the access. Prefixes are never edited: a source path such as
 * `context.meta["foo barr"]` becomes `context.meta["foo"]`, never `context.foo`.
 * A suggestion that is not a Cedar identifier rewrites the failing segment as
 * bracket access and includes the preceding separator (`meta.foo` ->
 * `meta["foo barr"]`), including for leaf-only ranges preceded by a dot;
 * candidates are declined when that separator cannot be covered.
 *
 * Repeated leaf segments (`principal.address.cty.cty`) produce one candidate
 * per occurrence plus a multi-edit candidate replacing every occurrence, so
 * verification can accept whichever actually validates. Per-occurrence titles
 * include their position (`(1 of 2)`) so otherwise identical actions stay
 * distinguishable.
 */
export function buildAttributePathFixes(
  document: string,
  rangeStart: number,
  rangeEnd: number,
  oldAttribute: string,
  suggestion: string,
): CedarQuickFix[] {
  if (suggestion.length === 0) return [];
  const source = parseAccessPath(document.slice(rangeStart, rangeEnd));
  const rendered = parseAccessPath(oldAttribute);
  if (!source || !rendered) return [];
  const oldValues = rendered.map((segment) => segment.value);
  const targets: number[] = [];

  if (oldValues.length === 1) {
    const oldValue = oldValues[0]!;
    for (let index = 0; index < source.length; index += 1) {
      if (source[index]!.value !== oldValue) continue;
      // Never edit a root variable (`principal`/`context`/...) when a path
      // follows it. A leaf-only range such as `principal` names an attribute,
      // so it is only skipped when the range actually starts at a root.
      if (index === 0 && source.length > 1 && ROOT_VARIABLES.has(oldValue)) continue;
      targets.push(index);
    }
  } else {
    const matches: number[] = [];
    for (let start = 0; start + oldValues.length <= source.length; start += 1) {
      const matchesAll = oldValues.every(
        (value, offset) => source[start + offset]!.value === value,
      );
      if (matchesAll) matches.push(start + oldValues.length - 1);
    }
    if (matches.length > 1) return []; // ambiguous failing segment: stay safe
    if (matches.length === 1) {
      targets.push(matches[0]!);
    } else if (source.length < oldValues.length) {
      // The range covers only a suffix of the reported path.
      const offset = oldValues.length - source.length;
      if (source.every((segment, index) => segment.value === oldValues[offset + index])) {
        targets.push(source.length - 1);
      }
    }
  }
  if (targets.length === 0) return [];

  const leaf = oldValues[oldValues.length - 1]!;
  if (leaf === suggestion) return [];

  const edits = new Map<number, QuickFixTextEdit>();
  for (const target of targets) {
    const edit = segmentReplacement(source[target]!, suggestion, rangeStart, document);
    if (!edit) return [];
    edits.set(target, edit);
  }
  // Targets follow source order, so the generated per-occurrence edits are
  // already in ascending document order.
  return buildOccurrenceFixes(
    leaf,
    suggestion,
    targets.map((target) => edits.get(target)!),
  );
}

/**
 * Diagnostics that describe an incomplete/`external` schema rather than a
 * defect in the edited document. Cedar emits "Schema is incomplete" notices for
 * policies/schemas and `... is declared 'external' in the schema` for JSON
 * entities; both must be ignored when judging whether a candidate fix removed
 * the real errors.
 */
const NON_BLOCKING_SCHEMA_ERROR_PATTERN =
  /schema is incomplete|declared\s+(?:as\s+)?[`'"]?external[`'"]?\s+in\s+the\s+schema/i;

/**
 * Counts diagnostics that a quick fix must actually remove. Warnings are
 * advisory, and incomplete/external-schema notices describe declarations missing
 * from the linked set; neither should block a candidate whose real errors went
 * away.
 */
export function countBlockingQuickFixErrors(diagnostics: CedarEditorDiagnostic[]): number {
  return diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity === 'error' &&
      !NON_BLOCKING_SCHEMA_ERROR_PATTERN.test(diagnostic.message),
  ).length;
}

/**
 * A candidate is offered only when it strictly reduces the number of blocking
 * errors (warnings and incomplete-schema notices are ignored on both sides).
 */
export function quickFixImprovesDiagnostics(
  current: CedarEditorDiagnostic[],
  candidate: CedarEditorDiagnostic[],
): boolean {
  return countBlockingQuickFixErrors(candidate) < countBlockingQuickFixErrors(current);
}

export interface QuickFixValidationContext {
  binding: CedarQuickFixBinding;
  service: CedarWorkerService;
  candidateText: string;
  schema: SchemaInput | undefined;
  linkedSchemas: SchemaInput[] | undefined;
}

export interface QuickFixProviderOptions {
  buildCandidates: (text: string, diagnostics: CedarEditorDiagnostic[]) => CedarQuickFix[];
  validateCandidate: (context: QuickFixValidationContext) => Promise<CedarEditorDiagnostic[]>;
}

type QuickFixLanguage = 'cedar' | 'cedarschema' | 'json';

function toCodeAction(
  model: editor.ITextModel,
  fix: CedarQuickFix,
  isPreferred: boolean,
): languages.CodeAction {
  return {
    title: fix.title,
    kind: 'quickfix',
    isPreferred,
    edit: {
      edits: fix.edits.map((edit) => {
        const start = model.getPositionAt(edit.start);
        const end = model.getPositionAt(edit.end);
        return {
          resource: model.uri,
          versionId: model.getVersionId(),
          textEdit: {
            range: {
              startLineNumber: start.lineNumber,
              startColumn: start.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            },
            text: edit.text,
          },
        };
      }),
    },
  };
}

function actionList(actions: languages.CodeAction[]): languages.CodeActionList {
  return { actions, dispose: () => {} };
}

/** Registers a worker-verified quick-fix provider for one language. */
export function registerVerifiedQuickFixProvider(
  monaco: MonacoApi,
  language: QuickFixLanguage,
  options: QuickFixProviderOptions,
): void {
  monaco.languages.registerCodeActionProvider(
    language,
    {
      async provideCodeActions(model) {
        const binding = quickFixBindings.get(model);
        if (!binding || !binding.isEnabled()) return actionList([]);
        const state = binding.getState();
        if (state.diagnostics.length === 0) return actionList([]);
        const text = model.getValue();
        if (state.content !== text) return actionList([]);
        const versionId = model.getVersionId();
        const service = binding.getService();
        if (!service) return actionList([]);
        // Resolve the JSON editor mode once; the provider only offers JSON
        // quick fixes for a model with a known mode.
        const jsonMode = binding.getJsonMode?.();
        if (language === 'json' && !jsonMode) return actionList([]);

        const candidates = options.buildCandidates(text, state.diagnostics);
        if (candidates.length === 0) return actionList([]);
        const schema = binding.getSchema();
        const linkedSchemas = binding.getLinkedSchemas?.();
        // Candidate verification is fail-closed: use the shared client's
        // verified path (transport/link failures reject the candidate) when
        // available. Standalone services without a client use the shared
        // fail-closed helper, which only trusts a result when the request ran
        // without a transport failure or fail-open timeout and the worker
        // stayed ready.
        const validateCandidate = async (
          context: QuickFixValidationContext,
        ): Promise<VerifiedValidationDiagnostics> => {
          const client = context.binding.getClient?.() ?? clientForService(context.service);
          if (client) {
            if (language === 'cedar') {
              return client.validatePolicyVerified(
                context.candidateText,
                context.schema,
                context.linkedSchemas,
              );
            }
            if (language === 'cedarschema') {
              return client.validateSchemaVerified(context.candidateText, context.linkedSchemas);
            }
            // `language` is 'json' here, and the guard above already required a
            // JSON mode for JSON code-action requests.
            return client.validateJsonVerified(
              jsonMode!,
              context.candidateText,
              context.schema,
              context.linkedSchemas,
            );
          }
          return runVerifiedValidation(context.service, () => options.validateCandidate(context));
        };

        const verified = await Promise.all(
          candidates.map(async (candidate) => {
            const candidateText = applyQuickFixEdits(text, candidate.edits);
            if (candidateText === text) return null;
            let result: VerifiedValidationDiagnostics;
            try {
              result = await validateCandidate({
                binding,
                service,
                candidateText,
                schema,
                linkedSchemas,
              });
            } catch {
              return null;
            }
            // A failed/disposed worker or a linked resolve that failed open is
            // never proof that the candidate fixed the document.
            if (!result.verified) return null;
            return quickFixImprovesDiagnostics(state.diagnostics, result.diagnostics)
              ? candidate
              : null;
          }),
        );
        // The document may have changed while candidate validation was in flight;
        // stale offsets must never become workspace edits.
        if (
          !binding.isEnabled() ||
          model.getValue() !== text ||
          model.getVersionId() !== versionId
        ) {
          return actionList([]);
        }

        const actions: languages.CodeAction[] = [];
        for (const fix of verified) {
          if (!fix) continue;
          actions.push(toCodeAction(model, fix, actions.length === 0));
        }
        return actionList(actions);
      },
    },
    { providedCodeActionKinds: ['quickfix'] },
  );
}
