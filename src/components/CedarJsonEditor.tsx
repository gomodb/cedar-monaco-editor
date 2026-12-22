import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import type { editor } from 'monaco-editor';
import { MonacoEditor } from './MonacoEditor';
import { useJsonWorker } from './useJsonWorker';
import { getConfig } from '../config';
import type { CedarEditorDiagnostic } from '../types';
import type { SchemaInput } from '../types';

type Monaco = typeof import('monaco-editor');

export type CedarJsonEditorMode =
  | { type: 'json' }
  | { type: 'schema' }
  | { type: 'entities' }
  | { type: 'context'; action: { actionType: string; id: string } };

export interface CedarJsonEditorProps {
  value: string;
  onChange?: (value: string) => void;
  mode: CedarJsonEditorMode;
  schema?: SchemaInput;
  onValidate?: (diagnostics: CedarEditorDiagnostic[]) => void;
  onError?: (error: unknown) => void;
  theme?: string;
  height?: string | number;
  options?: Record<string, unknown>;
}

const SEVERITY_MAP: Record<string, number> = { error: 8, warning: 4, info: 2 };

export const CedarJsonEditor: React.FC<CedarJsonEditorProps> = ({
  value,
  onChange,
  mode,
  schema,
  onValidate,
  onError,
  theme = 'vs',
  height = '400px',
  options,
}) => {
  const { validate } = useJsonWorker(() => getConfig().jsonWorkerFactory!());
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
  }, []);

  const actionType = mode.type === 'context' ? mode.action.actionType : undefined;
  const actionId = mode.type === 'context' ? mode.action.id : undefined;

  const validateMode = useMemo(() => {
    if (mode.type === 'context') {
      return { type: 'context' as const, action: { type: actionType!, id: actionId! } };
    }
    return { type: mode.type } as const;
  }, [mode.type, actionType, actionId]);

  const schemaKey = typeof schema === 'string' ? 'legacy' : (schema?.type || '');
  const schemaValue = typeof schema === 'string' ? schema : (schema?.value || '');

  const runValidation = useCallback((content: string) => {
    validate(validateMode, content, schema).then(setMarkers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validateMode, schemaKey, schemaValue, validate, setMarkers]);

  const handleMount = useCallback((ed: editor.IStandaloneCodeEditor, monaco: Monaco) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
    runValidation(ed.getValue());
  }, [runValidation]);

  useEffect(() => () => {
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
