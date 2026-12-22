import React, { useEffect, useRef, useState } from 'react';
import type { IDisposable, editor } from 'monaco-editor';
import { getConfig } from '../config';
import { registerCedarLanguages } from '../languages/register';
import { ensureCedarFormatProviderRegistered } from '../languages/format-provider';
import type { MonacoApi } from '../types';

export interface MonacoEditorProps {
  value: string;
  language: string;
  theme?: string;
  height?: string | number;
  options?: editor.IStandaloneEditorConstructionOptions;
  onMount?: (editor: editor.IStandaloneCodeEditor, monaco: MonacoApi) => void;
  onChange?: (value: string) => void;
  onError?: (error: unknown) => void;
}

type Status = 'loading' | 'ready' | 'error';

let monacoPromise: Promise<MonacoApi> | null = null;

function prepareMonaco(monaco: MonacoApi): MonacoApi {
  registerCedarLanguages(monaco);
  ensureCedarFormatProviderRegistered(monaco);
  return monaco;
}

function loadMonaco(): Promise<MonacoApi> {
  if (!monacoPromise) {
    // Load only the editor core, editor features, and the JSON language
    // feature used by CedarJsonEditor. Importing the `monaco-editor` root
    // entry pulls in every language definition plus the CSS/HTML/TypeScript
    // language services and workers.
    monacoPromise = Promise.all([
      import('monaco-editor/editor'),
      import('monaco-editor/features/register.all'),
      import('monaco-editor/languages/features/json/register'),
    ])
      .then(([mod]) => prepareMonaco(((mod as { default?: MonacoApi }).default ?? mod) as MonacoApi))
      .catch((error) => {
        monacoPromise = null;
        throw error;
      });
  }
  return monacoPromise;
}

/**
 * Internal thin adapter around monaco-editor.
 *
 * Unlike the previous third-party wrapper, this owns the complete lifecycle:
 * one effect creates and disposes the model, editor, and content subscription
 * as a single unit. That makes React StrictMode double effects and React 19
 * <Activity> hide/show reconnects safe, and avoids leaking models.
 */
export const MonacoEditor: React.FC<MonacoEditorProps> = ({
  value,
  language,
  theme = 'vs',
  height = '400px',
  options,
  onMount,
  onChange,
  onError,
}) => {
  const [status, setStatus] = useState<Status>('loading');
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<editor.ITextModel | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
  const contentSubRef = useRef<IDisposable | null>(null);
  const applyingExternalValueRef = useRef(false);

  const valueRef = useRef(value);
  const languageRef = useRef(language);
  const themeRef = useRef(theme);
  const optionsRef = useRef(options);
  const onMountRef = useRef(onMount);
  const onChangeRef = useRef(onChange);
  const onErrorRef = useRef(onError);
  valueRef.current = value;
  languageRef.current = language;
  themeRef.current = theme;
  optionsRef.current = options;
  onMountRef.current = onMount;
  onChangeRef.current = onChange;
  onErrorRef.current = onError;

  // Create and dispose the editor/model as one symmetric unit.
  useEffect(() => {
    let disposed = false;
    const container = containerRef.current;

    const fail = (error: unknown) => {
      if (disposed) return;
      console.error('Failed to initialize Monaco editor:', error);
      onErrorRef.current?.(error);
      setStatus('error');
    };

    const createEditor = (monaco: MonacoApi) => {
      if (disposed || !container) return;

      const model = monaco.editor.createModel(valueRef.current, languageRef.current);
      let editorInstance: editor.IStandaloneCodeEditor;
      try {
        editorInstance = monaco.editor.create(container, {
          automaticLayout: true,
          ...optionsRef.current,
          model,
        });
      } catch (error) {
        model.dispose();
        throw error;
      }
      monaco.editor.setTheme(themeRef.current);

      const subscription = editorInstance.onDidChangeModelContent(() => {
        if (applyingExternalValueRef.current) return;
        onChangeRef.current?.(editorInstance.getValue());
      });

      editorRef.current = editorInstance;
      modelRef.current = model;
      monacoRef.current = monaco;
      contentSubRef.current = subscription;

      onMountRef.current?.(editorInstance, monaco);
      setStatus('ready');
    };

    const configured = getConfig().monaco;
    if (configured) {
      // Avoid an unnecessary microtask and make initial mount timing predictable.
      try {
        createEditor(prepareMonaco(configured));
      } catch (error) {
        fail(error);
      }
    } else {
      setStatus('loading');
      loadMonaco()
        .then(createEditor)
        .catch(fail);
    }

    return () => {
      disposed = true;
      contentSubRef.current?.dispose();
      contentSubRef.current = null;
      editorRef.current?.dispose();
      modelRef.current?.dispose();
      editorRef.current = null;
      modelRef.current = null;
      monacoRef.current = null;
      applyingExternalValueRef.current = false;
    };
  }, []);

  // Controlled value -> editor, without echoing onChange for prop writes.
  useEffect(() => {
    const editorInstance = editorRef.current;
    const monaco = monacoRef.current;
    if (!editorInstance || !monaco) return;
    if (editorInstance.getValue() === value) return;

    const model = editorInstance.getModel();
    if (!model) return;

    applyingExternalValueRef.current = true;
    try {
      if (editorInstance.getOption(monaco.editor.EditorOption.readOnly)) {
        editorInstance.setValue(value);
      } else {
        editorInstance.pushUndoStop();
        editorInstance.executeEdits('', [
          {
            range: model.getFullModelRange(),
            text: value,
            forceMoveMarkers: true,
          },
        ]);
        editorInstance.pushUndoStop();
      }
    } finally {
      applyingExternalValueRef.current = false;
    }
  }, [value]);

  useEffect(() => {
    const { model: _model, ...editorOptions } = options ?? {};
    editorRef.current?.updateOptions(editorOptions);
  }, [options]);

  useEffect(() => {
    monacoRef.current?.editor.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    const editorInstance = editorRef.current;
    const model = modelRef.current;
    const monaco = monacoRef.current;
    if (editorInstance && model && monaco) {
      monaco.editor.setModelLanguage(model, language);
    }
  }, [language]);

  useEffect(() => {
    editorRef.current?.layout();
  }, [height]);

  const style: React.CSSProperties = {
    position: 'relative',
    width: '100%',
    height: typeof height === 'number' ? `${height}px` : height,
  };

  return (
    <div style={style} className="cedar-monaco-editor">
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      {status !== 'ready' && (
        <div
          className="cedar-monaco-editor__status"
          role={status === 'error' ? 'alert' : 'status'}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: status === 'error' ? 'auto' : 'none',
            color: '#6b7280',
            fontFamily: 'system-ui, sans-serif',
            fontSize: 13,
          }}
        >
          {status === 'error' ? 'Failed to load editor.' : 'Loading editor…'}
        </div>
      )}
    </div>
  );
};
