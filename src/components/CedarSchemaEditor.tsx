import type { editor } from 'monaco-editor';
import React, { useCallback, useEffect, useRef } from 'react';

import { useCedarEditorHandle } from '../hooks/useCedarEditorHandle.js';
import { useLatest } from '../hooks/useLatest.js';
import { useStableSchemas } from '../hooks/useStableSchemas.js';
import { ensureCedarQuickFixesRegistered } from '../languages/cedar-quick-fixes.js';
import { ensureCedarSchemaIntelligenceRegistered } from '../languages/cedar-schema-intelligence.js';
import { bindQuickFixes } from '../languages/quick-fix-shared.js';
import { registerCedarSchemaLanguage } from '../languages/register.js';
import { bindSchemaIntelligence } from '../languages/schema-binding.js';
import { useOptionalCedarRuntime } from '../provider.js';
import type { CedarEditorDiagnostic, CedarEditorHandle, MonacoApi, SchemaInput } from '../types.js';
import { MonacoEditor } from './MonacoEditor.js';
import { useDebouncedValidation } from './useDebouncedValidation.js';

export interface CedarSchemaEditorProps {
  ref?: React.Ref<CedarEditorHandle>;
  value: string;
  /** Additional schemas linked with this schema for symbol hover resolution. */
  linkedSchemas?: SchemaInput[];
  onChange?: (value: string) => void;
  onValidate?: (diagnostics: CedarEditorDiagnostic[]) => void;
  onError?: (error: unknown) => void;
  theme?: string;
  height?: string | number;
  className?: string;
  ariaLabel?: string;
  readOnly?: boolean;
  /** Debounce before validation runs; defaults to 300ms. */
  debounceMs?: number;
  /** Enable Cedar schema language completion and keyword hover. Defaults to true. */
  schemaIntelligence?: boolean;
  /** Enable verified structural quick fixes for Cedar schema diagnostics. Defaults to true. */
  quickFixes?: boolean;
  loadingText?: string;
  errorText?: string;
  options?: editor.IStandaloneEditorConstructionOptions;
}

const SEVERITY_MAP: Record<string, number> = { error: 8, warning: 4, info: 2 };

function prepareSchemaMonaco(monaco: MonacoApi): void {
  registerCedarSchemaLanguage(monaco);
  ensureCedarSchemaIntelligenceRegistered(monaco);
  ensureCedarQuickFixesRegistered(monaco);
}

export const CedarSchemaEditor: React.FC<CedarSchemaEditorProps> = ({
  ref,
  value,
  linkedSchemas,
  onChange,
  onValidate,
  onError,
  theme = 'vs',
  height = '400px',
  className,
  ariaLabel,
  readOnly,
  debounceMs,
  schemaIntelligence = true,
  quickFixes = true,
  loadingText,
  errorText,
  options,
}) => {
  const runtime = useOptionalCedarRuntime();
  const validateImmediate = useCallback(
    (content: string, linked: SchemaInput[]): Promise<CedarEditorDiagnostic[]> =>
      runtime ? runtime.client.validateSchema(content, linked) : Promise.resolve([]),
    [runtime],
  );
  const validate = useDebouncedValidation(validateImmediate, debounceMs);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
  useCedarEditorHandle(ref, editorRef);
  const valueRef = useLatest(value);
  const onValidateRef = useLatest(onValidate);
  const onChangeRef = useLatest(onChange);
  const stableLinkedSchemas = useStableSchemas(linkedSchemas);
  const schemaIntelligenceRef = useLatest(schemaIntelligence);
  const stableLinkedSchemasRef = useLatest(stableLinkedSchemas);
  const quickFixesRef = useLatest(quickFixes);
  const readOnlyRef = useLatest(readOnly);
  const runtimeRef = useLatest(runtime);
  const diagnosticsRef = useRef<CedarEditorDiagnostic[]>([]);
  const validatedContentRef = useRef('');

  const setMarkers = useCallback(
    (diagnostics: CedarEditorDiagnostic[]) => {
      onValidateRef.current?.(diagnostics);
      const model = editorRef.current?.getModel();
      const monaco = monacoRef.current;
      if (model && monaco) {
        monaco.editor.setModelMarkers(
          model,
          'cedar',
          diagnostics.map((d) => ({
            startLineNumber: d.startLineNumber,
            startColumn: d.startColumn,
            endLineNumber: d.endLineNumber,
            endColumn: d.endColumn,
            message: d.message,
            severity: SEVERITY_MAP[d.severity] ?? 8,
          })),
        );
      }
    },
    [onValidateRef],
  );

  const runValidation = useCallback(
    (content: string) => {
      if (!runtime) return;
      validate(content, stableLinkedSchemas ?? []).then((diagnostics) => {
        if (!diagnostics) return;
        const currentContent = editorRef.current?.getModel()?.getValue();
        if (currentContent === undefined || currentContent !== content) return;
        validatedContentRef.current = content;
        diagnosticsRef.current = diagnostics;
        setMarkers(diagnostics);
      });
    },
    [runtime, validate, setMarkers, stableLinkedSchemas],
  );

  const unbindSchemaRef = useRef<(() => void) | null>(null);
  const unbindQuickFixesRef = useRef<(() => void) | null>(null);
  const handleMount = useCallback(
    (ed: editor.IStandaloneCodeEditor, monaco: MonacoApi) => {
      editorRef.current = ed;
      monacoRef.current = monaco;
      const model = ed.getModel();
      if (model) {
        unbindSchemaRef.current?.();
        unbindSchemaRef.current = bindSchemaIntelligence(model, {
          getSchema: () => undefined,
          getLinkedSchemas: () => stableLinkedSchemasRef.current,
          getService: () => runtimeRef.current?.service ?? null,
          getSchemaRegistry: () => runtimeRef.current?.schemas ?? null,
          isEnabled: () => schemaIntelligenceRef.current,
        });
        unbindQuickFixesRef.current?.();
        unbindQuickFixesRef.current = bindQuickFixes(model, {
          getState: () => ({
            content: validatedContentRef.current,
            diagnostics: diagnosticsRef.current,
          }),
          getService: () => runtimeRef.current?.service ?? null,
          getSchema: () => undefined,
          getLinkedSchemas: () => stableLinkedSchemasRef.current,
          getClient: () => runtimeRef.current?.client ?? null,
          isEnabled: () => quickFixesRef.current && !readOnlyRef.current,
        });
      }
    },
    [quickFixesRef, readOnlyRef, runtimeRef, schemaIntelligenceRef, stableLinkedSchemasRef],
  );

  useEffect(
    () => () => {
      unbindSchemaRef.current?.();
      unbindSchemaRef.current = null;
      unbindQuickFixesRef.current?.();
      unbindQuickFixesRef.current = null;
      editorRef.current = null;
      monacoRef.current = null;
    },
    [],
  );

  const handleChange = useCallback(
    (v: string | undefined) => {
      const text = v ?? '';
      onChangeRef.current?.(text);
      runValidation(text);
    },
    [onChangeRef, runValidation],
  );

  useEffect(() => {
    runValidation(valueRef.current);
  }, [runValidation, valueRef]);

  return (
    <MonacoEditor
      monaco={runtime?.monaco ?? null}
      height={height}
      className={className}
      ariaLabel={ariaLabel}
      readOnly={readOnly}
      loadingText={loadingText}
      errorText={errorText}
      language="cedarschema"
      theme={theme}
      value={value}
      prepare={prepareSchemaMonaco}
      onMount={handleMount}
      onChange={handleChange}
      onError={onError}
      options={options as editor.IStandaloneEditorConstructionOptions}
    />
  );
};
