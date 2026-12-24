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

/** Creates a fresh Cedar worker; shared by the provider and headless client. */
export type WorkerFactory = () => Worker;

export type CedarJsonEditorMode =
  | { type: 'json' }
  | { type: 'schema' }
  | { type: 'entities' }
  | { type: 'context'; action: { actionType: string; id: string } };

export interface CedarSchemaLinkIssue {
  message: string;
  help?: string;
  /** Zero-based index into the supplied schemas, when the source is known. */
  schemaIndex?: number;
  startLineNumber?: number;
  startColumn?: number;
  endLineNumber?: number;
  endColumn?: number;
  /** Schema symbol referenced by the error, useful for editor range mapping. */
  target?: string;
}

export interface CedarSchemaLinkResult {
  success: boolean;
  /** Linked Cedar JSON schema when linking succeeds. */
  schema?: Record<string, unknown>;
  complete?: boolean;
  externalEntityTypes?: string[];
  externalActions?: string[];
  errors: string[];
  /** Structured link errors with source positions when Cedar reports them. */
  issues?: CedarSchemaLinkIssue[];
}

export interface CedarSchemaCompletenessResult {
  success: boolean;
  complete?: boolean;
  externalEntityTypes?: string[];
  externalActions?: string[];
  errors: string[];
  issues?: CedarSchemaLinkIssue[];
}

export interface CedarEditorDiagnostic {
  message: string;
  severity: 'error' | 'warning' | 'info';
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

/** Imperative editor controls exposed through each editor's `ref` prop. */
export interface CedarEditorHandle {
  /** Focus the underlying Monaco editor. */
  focus(): void;
  /** Re-run Monaco layout (useful after a container size transition). */
  layout(): void;
  /** Return the underlying Monaco editor instance, if mounted. */
  getEditor(): editor.IStandaloneCodeEditor | null;
  /** Return the underlying Monaco text model, if mounted. */
  getModel(): editor.ITextModel | null;
  /** Trigger Monaco's Format Document command (when the language provides one). */
  format(): Promise<void>;
}
