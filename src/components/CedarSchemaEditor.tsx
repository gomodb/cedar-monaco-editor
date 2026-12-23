import type { editor } from 'monaco-editor';
import React, { useCallback, useEffect, useRef } from 'react';

import { useCedarEditorHandle } from '../hooks/useCedarEditorHandle.js';
import { useLatest } from '../hooks/useLatest.js';
import { bindSchemaIntelligence } from '../languages/schema-intelligence.js';
import { useOptionalCedarRuntime } from '../provider.js';
import type { CedarEditorDiagnostic, CedarEditorHandle, MonacoApi } from '../types.js';
import { MonacoEditor } from './MonacoEditor.js';
import { useDebouncedValidation } from './useDebouncedValidation.js';

export interface CedarSchemaEditorProps {
  ref?: React.Ref<CedarEditorHandle>;
  value: string;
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
  loadingText?: string;
  errorText?: string;
  options?: editor.IStandaloneEditorConstructionOptions;
}

const SEVERITY_MAP: Record<string, number> = { error: 8, warning: 4, info: 2 };

export const CedarSchemaEditor: React.FC<CedarSchemaEditorProps> = ({
  ref,
  value,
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
  loadingText,
  errorText,
  options,
}) => {
  const runtime = useOptionalCedarRuntime();
  const validateImmediate = useCallback(
    (content: string): Promise<CedarEditorDiagnostic[]> =>
      runtime ? runtime.service.validateSchema(content) : Promise.resolve([]),
    [runtime],
  );
  const validate = useDebouncedValidation(validateImmediate, debounceMs);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
  useCedarEditorHandle(ref, editorRef);
  const valueRef = useLatest(value);
  const onValidateRef = useLatest(onValidate);
  const onChangeRef = useLatest(onChange);
  const schemaIntelligenceRef = useLatest(schemaIntelligence);
  const runtimeRef = useLatest(runtime);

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
      validate(content).then(setMarkers);
    },
    [runtime, validate, setMarkers],
  );

  const unbindSchemaRef = useRef<(() => void) | null>(null);
  const handleMount = useCallback(
    (ed: editor.IStandaloneCodeEditor, monaco: MonacoApi) => {
      editorRef.current = ed;
      monacoRef.current = monaco;
      const model = ed.getModel();
      if (model) {
        unbindSchemaRef.current?.();
        unbindSchemaRef.current = bindSchemaIntelligence(model, {
          getSchema: () => undefined,
          getService: () => runtimeRef.current?.service ?? null,
          isEnabled: () => schemaIntelligenceRef.current,
        });
      }
    },
    [runtimeRef, schemaIntelligenceRef],
  );

  useEffect(
    () => () => {
      unbindSchemaRef.current?.();
      unbindSchemaRef.current = null;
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
      onMount={handleMount}
      onChange={handleChange}
      onError={onError}
      options={options as editor.IStandaloneEditorConstructionOptions}
    />
  );
};
