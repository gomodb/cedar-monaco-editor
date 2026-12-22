import type { editor, languages } from 'monaco-editor';

/**
 * The part of the Monaco API this package actually uses.
 *
 * A full `monaco-editor` namespace, the tree-shakeable `monaco-editor/editor`
 * entry, and a custom subset bundle are all structurally compatible with this
 * type, so consumers can pass whichever instance they configured.
 */
export interface MonacoApi {
  readonly editor: typeof editor;
  readonly languages: typeof languages;
}

export type SchemaInput =
  string | { type: 'cedarJson'; value: string } | { type: 'cedarFormat'; value: string };

export type CedarJsonEditorMode =
  | { type: 'json' }
  | { type: 'schema' }
  | { type: 'entities' }
  | { type: 'context'; action: { actionType: string; id: string } };

export interface CedarEditorDiagnostic {
  message: string;
  severity: 'error' | 'warning' | 'info';
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}
