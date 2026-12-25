import type { editor, languages } from 'monaco-editor';

import type { CedarClient } from '../core/cedar-client.js';
import type {
  CedarEditorDiagnostic,
  CedarJsonEditorMode,
  MonacoApi,
  SchemaInput,
} from '../types.js';
import type { CedarWorkerService } from '../workers/cedar-service.js';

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
  const sorted = [...edits].sort((left, right) => right.start - left.start);
  let result = text;
  for (const edit of sorted) {
    if (edit.start < 0 || edit.end > result.length || edit.start > edit.end) continue;
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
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
        if (language === 'json' && !binding.getJsonMode?.()) return actionList([]);

        const candidates = options.buildCandidates(text, state.diagnostics);
        if (candidates.length === 0) return actionList([]);
        const schema = binding.getSchema();
        const linkedSchemas = binding.getLinkedSchemas?.();
        const currentCount = state.diagnostics.length;

        const verified = await Promise.all(
          candidates.map(async (candidate) => {
            const candidateText = applyQuickFixEdits(text, candidate.edits);
            if (candidateText === text) return null;
            const diagnostics = await options.validateCandidate({
              binding,
              service,
              candidateText,
              schema,
              linkedSchemas,
            });
            // A failed/disposed worker fails open with zero diagnostics; never
            // treat that as proof that the candidate fixed the document.
            if (!service.getSnapshot().isReady) return null;
            return diagnostics.length < currentCount ? candidate : null;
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
