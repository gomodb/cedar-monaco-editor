import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import type { editor } from 'monaco-editor';
import { MonacoEditor } from './MonacoEditor';
import { useDebouncedValidation } from './useDebouncedValidation';
import { useOptionalCedarRuntime } from '../provider';
import type { CedarEditorDiagnostic, CedarJsonEditorMode, MonacoApi, SchemaInput } from '../types';

export type { CedarJsonEditorMode } from '../types';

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
  const runtime = useOptionalCedarRuntime();
  const validateImmediate = useCallback(
    (validateMode: CedarJsonEditorMode, content: string, schema?: SchemaInput): Promise<CedarEditorDiagnostic[]> =>
      runtime ? runtime.service.validateJson(validateMode, content, schema) : Promise.resolve([]),
    [runtime],
  );
  const validate = useDebouncedValidation(validateImmediate);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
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
      return {
        type: 'context' as const,
        action: { actionType: actionType!, id: actionId! },
      };
    }
    return { type: mode.type } as const;
  }, [mode.type, actionType, actionId]);

  const schemaKey = typeof schema === 'string' ? 'legacy' : (schema?.type || '');
  const schemaValue = typeof schema === 'string' ? schema : (schema?.value || '');

  const runValidation = useCallback((content: string) => {
    if (!runtime) return;
    validate(validateMode, content, schema).then(setMarkers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, validateMode, schemaKey, schemaValue, validate, setMarkers]);

  const handleMount = useCallback((ed: editor.IStandaloneCodeEditor, monaco: MonacoApi) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
  }, []);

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
      monaco={runtime?.monaco ?? null}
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
