import React, { useCallback, useEffect, useRef } from 'react';
import type { editor } from 'monaco-editor';
import { MonacoEditor } from './MonacoEditor';
import { bindFormatterToModel } from '../languages/format-provider';
import { usePolicyWorker } from './usePolicyWorker';
import { getConfig } from '../config';
import type { CedarEditorDiagnostic } from '../types';
import type { SchemaInput } from '../types';

type Monaco = typeof import('monaco-editor');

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
  const { validate, format } = usePolicyWorker(() => getConfig().policyWorkerFactory!());
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const onValidateRef = useRef(onValidate);
  onValidateRef.current = onValidate;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const setMarkers = useCallback((diagnostics: CedarEditorDiagnostic[]) => {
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
  }, []);

  const schemaKey = typeof schema === 'string' ? 'legacy' : (schema?.type || '');
  const schemaValue = typeof schema === 'string' ? schema : (schema?.value || '');

  const runValidation = useCallback((content: string) => {
    validate(content, schema).then(setMarkers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaKey, schemaValue, validate, setMarkers]);

  const unbindFormatterRef = useRef<(() => void) | null>(null);
  const handleMount = useCallback((ed: editor.IStandaloneCodeEditor, monaco: Monaco) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
    unbindFormatterRef.current?.();
    const model = ed.getModel();
    if (model) unbindFormatterRef.current = bindFormatterToModel(model, format);
    runValidation(ed.getValue());
  }, [format, runValidation]);

  useEffect(() => () => {
    unbindFormatterRef.current?.();
    unbindFormatterRef.current = null;
    editorRef.current = null;
    monacoRef.current = null;
  }, []);

  const handleChange = useCallback((v: string | undefined) => {
    const text = v ?? '';
    onChangeRef.current?.(text);
    runValidation(text);
  }, [runValidation]);

  useEffect(() => {
    runValidation(valueRef.current);
  }, [runValidation]);

  return (
    <MonacoEditor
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
