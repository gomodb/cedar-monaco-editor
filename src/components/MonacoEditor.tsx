import type { editor, IDisposable } from 'monaco-editor';
import React, { useEffect, useRef, useState } from 'react';

import { useLatest } from '../hooks/useLatest.js';
import { ensureCedarQuickFixesRegistered } from '../languages/cedar-quick-fixes.js';
import { ensureCedarSchemaIntelligenceRegistered } from '../languages/cedar-schema-intelligence.js';
import { ensureCedarFormatProviderRegistered } from '../languages/format-provider.js';
import { ensureJsonIntelligenceRegistered } from '../languages/json-intelligence.js';
import { registerCedarLanguages } from '../languages/register.js';
import { ensureSchemaIntelligenceRegistered } from '../languages/schema-intelligence.js';
import type { MonacoApi } from '../types.js';

export interface MonacoEditorProps {
  /** Monaco instance from the active CedarProvider; null means no provider. */
  monaco: MonacoApi | null;
  value: string;
  language: string;
  theme?: string;
  height?: string | number;
  className?: string;
  ariaLabel?: string;
  readOnly?: boolean;
  loadingText?: string;
  errorText?: string;
  options?: editor.IStandaloneEditorConstructionOptions;
  onMount?: (editor: editor.IStandaloneCodeEditor, monaco: MonacoApi) => void;
  onChange?: (value: string) => void;
  onError?: (error: unknown) => void;
}

type Status = 'loading' | 'ready' | 'error';

const DEFAULT_ARIA_LABEL = 'Editor content';

/**
 * Merges controlled readOnly/ariaLabel props over caller options and restores
 * Monaco defaults when a prop is removed, so updateOptions never keeps stale
 * values from a previous render.
 */
function mergeEditorOptions(
  base: editor.IStandaloneEditorConstructionOptions | undefined,
  overrides: { readOnly?: boolean; ariaLabel?: string },
): editor.IStandaloneEditorConstructionOptions {
  const { model: _model, ...editorOptions } = base ?? {};
  return {
    ...editorOptions,
    readOnly: overrides.readOnly ?? editorOptions.readOnly ?? false,
    ariaLabel: overrides.ariaLabel ?? editorOptions.ariaLabel ?? DEFAULT_ARIA_LABEL,
  };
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
  monaco: monacoProp,
  value,
  language,
  theme = 'vs',
  height = '400px',
  className,
  ariaLabel,
  readOnly,
  loadingText = 'Loading editor…',
  errorText = 'Failed to load editor.',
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

  const valueRef = useLatest(value);
  const languageRef = useLatest(language);
  const themeRef = useLatest(theme);
  const readOnlyRef = useLatest(readOnly);
  const ariaLabelRef = useLatest(ariaLabel);
  const optionsRef = useLatest(options);
  const onMountRef = useLatest(onMount);
  const onChangeRef = useLatest(onChange);
  const onErrorRef = useLatest(onError);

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
          ...mergeEditorOptions(optionsRef.current, {
            readOnly: readOnlyRef.current,
            ariaLabel: ariaLabelRef.current,
          }),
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

    if (!monacoProp) {
      fail(
        new Error(
          'CedarProvider is required: wrap your app in <CedarProvider monaco={...} workerFactory={...}> before rendering Cedar editors.',
        ),
      );
      return;
    }

    // Register Cedar languages and the formatting provider in an effect before
    // creating the model. Idempotent across editors and safe for SSR (effects
    // do not run on the server).
    try {
      registerCedarLanguages(monacoProp);
      ensureCedarFormatProviderRegistered(monacoProp);
      ensureSchemaIntelligenceRegistered(monacoProp);
      ensureJsonIntelligenceRegistered(monacoProp);
      ensureCedarSchemaIntelligenceRegistered(monacoProp);
      ensureCedarQuickFixesRegistered(monacoProp);
      createEditor(monacoProp);
    } catch (error) {
      fail(error);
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
  }, [
    monacoProp,
    valueRef,
    languageRef,
    themeRef,
    readOnlyRef,
    ariaLabelRef,
    optionsRef,
    onMountRef,
    onChangeRef,
    onErrorRef,
  ]);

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
    } catch (error) {
      applyingExternalValueRef.current = false;
      throw error;
    }
    applyingExternalValueRef.current = false;
  }, [value]);

  useEffect(() => {
    editorRef.current?.updateOptions(mergeEditorOptions(options, { readOnly, ariaLabel }));
  }, [options, readOnly, ariaLabel]);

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

  const wrapperClassName = className ? `cedar-monaco-editor ${className}` : 'cedar-monaco-editor';
  const role = ariaLabel ? 'group' : undefined;

  return (
    <div
      style={style}
      className={wrapperClassName}
      role={role}
      aria-label={ariaLabel}
      aria-busy={status === 'loading'}
    >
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
          {status === 'error' ? errorText : loadingText}
        </div>
      )}
    </div>
  );
};
