import type { editor } from 'monaco-editor';
import React, { useCallback, useEffect, useRef } from 'react';

import { useLatest } from '../hooks/useLatest';
import { bindFormatterToModel } from '../languages/format-provider';
import { useOptionalCedarRuntime } from '../provider';
import type { CedarEditorDiagnostic, MonacoApi, SchemaInput } from '../types';
import { MonacoEditor } from './MonacoEditor';
import { useDebouncedValidation } from './useDebouncedValidation';

export interface CedarPolicyEditorProps {
  value: string;
  onChange?: (value: string) => void;
  schema?: SchemaInput;
  onValidate?: (diagnostics: CedarEditorDiagnostic[]) => void;
  onError?: (error: unknown) => void;
  theme?: string;
  height?: string | number;
  options?: Record<string, unknown>;
}

const SEVERITY_MAP: Record<string, number> = { error: 8, warning: 4, info: 2 };

export const CedarPolicyEditor: React.FC<CedarPolicyEditorProps> = ({
  value,
  onChange,
  schema,
  onValidate,
  onError,
  theme = 'vs',
  height = '400px',
  options,
}) => {
  const runtime = useOptionalCedarRuntime();
  const validateImmediate = useCallback(
    (content: string, schema?: SchemaInput): Promise<CedarEditorDiagnostic[]> =>
      runtime ? runtime.service.validatePolicy(content, schema) : Promise.resolve([]),
    [runtime],
  );
  const validate = useDebouncedValidation(validateImmediate);
  const format = useCallback(
    (content: string): Promise<string | null> =>
      runtime ? runtime.service.formatPolicy(content) : Promise.resolve(null),
    [runtime],
  );
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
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

  const schemaKey = typeof schema === 'string' ? 'legacy' : schema?.type || '';
  const schemaValue = typeof schema === 'string' ? schema : schema?.value || '';

  const runValidation = useCallback(
    (content: string) => {
      if (!runtime) return;
      validate(content, schema).then(setMarkers);
    },
    // schema identity is represented by schemaKey/schemaValue so inline object
    // literals do not retrigger validation on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime, schemaKey, schemaValue, validate, setMarkers],
  );

  const unbindFormatterRef = useRef<(() => void) | null>(null);
  const handleMount = useCallback(
    (ed: editor.IStandaloneCodeEditor, monaco: MonacoApi) => {
      editorRef.current = ed;
      monacoRef.current = monaco;
      unbindFormatterRef.current?.();
      const model = ed.getModel();
      if (model) unbindFormatterRef.current = bindFormatterToModel(model, format);
    },
    [format],
  );

  useEffect(
    () => () => {
      unbindFormatterRef.current?.();
      unbindFormatterRef.current = null;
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
      language="cedar"
      theme={theme}
      value={value}
      onMount={handleMount}
      onChange={handleChange}
      onError={onError}
      options={options as editor.IStandaloneEditorConstructionOptions}
    />
  );
};
