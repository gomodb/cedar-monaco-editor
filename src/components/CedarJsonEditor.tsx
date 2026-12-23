import type { editor } from 'monaco-editor';
import React, { useCallback, useEffect, useMemo, useRef } from 'react';

import { useCedarEditorHandle } from '../hooks/useCedarEditorHandle.js';
import { useLatest } from '../hooks/useLatest.js';
import { useStableSchema } from '../hooks/useStableSchema.js';
import { useOptionalCedarRuntime } from '../provider.js';
import type {
  CedarEditorDiagnostic,
  CedarEditorHandle,
  CedarJsonEditorMode,
  MonacoApi,
  SchemaInput,
} from '../types.js';
import { MonacoEditor } from './MonacoEditor.js';
import { useDebouncedValidation } from './useDebouncedValidation.js';

export type { CedarJsonEditorMode } from '../types.js';

export interface CedarJsonEditorProps {
  ref?: React.Ref<CedarEditorHandle>;
  value: string;
  onChange?: (value: string) => void;
  mode: CedarJsonEditorMode;
  schema?: SchemaInput;
  onValidate?: (diagnostics: CedarEditorDiagnostic[]) => void;
  onError?: (error: unknown) => void;
  theme?: string;
  height?: string | number;
  className?: string;
  ariaLabel?: string;
  readOnly?: boolean;
  /** Debounce before validation runs; defaults to 300ms. */
  debounceMs?: number;
  loadingText?: string;
  errorText?: string;
  options?: editor.IStandaloneEditorConstructionOptions;
}

const SEVERITY_MAP: Record<string, number> = { error: 8, warning: 4, info: 2 };

export const CedarJsonEditor: React.FC<CedarJsonEditorProps> = ({
  ref,
  value,
  onChange,
  mode,
  schema,
  onValidate,
  onError,
  theme = 'vs',
  height = '400px',
  className,
  ariaLabel,
  readOnly,
  debounceMs,
  loadingText,
  errorText,
  options,
}) => {
  const runtime = useOptionalCedarRuntime();
  const validateImmediate = useCallback(
    (
      validateMode: CedarJsonEditorMode,
      content: string,
      schema?: SchemaInput,
    ): Promise<CedarEditorDiagnostic[]> =>
      runtime ? runtime.service.validateJson(validateMode, content, schema) : Promise.resolve([]),
    [runtime],
  );
  const validate = useDebouncedValidation(validateImmediate, debounceMs);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
  useCedarEditorHandle(ref, editorRef);
  const valueRef = useLatest(value);
  const onValidateRef = useLatest(onValidate);
  const onChangeRef = useLatest(onChange);

  const setMarkers = useCallback(
    (diagnostics: CedarEditorDiagnostic[]) => {
      onValidateRef.current?.(diagnostics);
      const model = editorRef.current?.getModel();
      const monaco = monacoRef.current;
      if (model && monaco) {
        monaco.editor.setModelMarkers(
          model,
          'cedar-json',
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

  const actionType = mode.type === 'context' ? mode.action.actionType : undefined;
  const actionId = mode.type === 'context' ? mode.action.id : undefined;

  const validateMode = useMemo(() => {
    if (mode.type === 'context') {
      return {
        type: 'context' as const,
        action: { actionType: actionType!, id: actionId! },
      };
    }
    return { type: mode.type } as const;
  }, [mode.type, actionType, actionId]);

  const stableSchema = useStableSchema(schema);

  const runValidation = useCallback(
    (content: string) => {
      if (!runtime) return;
      validate(validateMode, content, stableSchema).then(setMarkers);
    },
    [runtime, stableSchema, validateMode, validate, setMarkers],
  );

  const handleMount = useCallback((ed: editor.IStandaloneCodeEditor, monaco: MonacoApi) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
  }, []);

  useEffect(
    () => () => {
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
      language="json"
      theme={theme}
      value={value}
      onMount={handleMount}
      onChange={handleChange}
      onError={onError}
      options={options as editor.IStandaloneEditorConstructionOptions}
    />
  );
};
