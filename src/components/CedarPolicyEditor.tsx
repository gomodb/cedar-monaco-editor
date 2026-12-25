import type { editor } from 'monaco-editor';
import React, { useCallback, useEffect, useRef } from 'react';

import { useCedarEditorHandle } from '../hooks/useCedarEditorHandle.js';
import { useLatest } from '../hooks/useLatest.js';
import { useStableSchema } from '../hooks/useStableSchema.js';
import { useStableSchemas } from '../hooks/useStableSchemas.js';
import { ensureCedarQuickFixesRegistered } from '../languages/cedar-quick-fixes.js';
import {
  bindFormatterToModel,
  ensureCedarFormatProviderRegistered,
} from '../languages/format-provider.js';
import { bindQuickFixes } from '../languages/quick-fix-shared.js';
import { registerCedarPolicyLanguage } from '../languages/register.js';
import { bindSchemaIntelligence, primeSchemaIntelligence } from '../languages/schema-binding.js';
import { ensureSchemaIntelligenceRegistered } from '../languages/schema-intelligence.js';
import { useOptionalCedarRuntime } from '../provider.js';
import type { CedarEditorDiagnostic, CedarEditorHandle, MonacoApi, SchemaInput } from '../types.js';
import { MonacoEditor } from './MonacoEditor.js';
import { useDebouncedValidation } from './useDebouncedValidation.js';

export interface CedarPolicyEditorProps {
  ref?: React.Ref<CedarEditorHandle>;
  value: string;
  onChange?: (value: string) => void;
  schema?: SchemaInput;
  /** Additional schemas linked with `schema` (e.g. definitions for `external` declarations). */
  linkedSchemas?: SchemaInput[];
  onValidate?: (diagnostics: CedarEditorDiagnostic[]) => void;
  onError?: (error: unknown) => void;
  theme?: string;
  height?: string | number;
  className?: string;
  ariaLabel?: string;
  readOnly?: boolean;
  /** Debounce before validation runs; defaults to 300ms. */
  debounceMs?: number;
  /** Enable schema-aware completions and hover for this policy editor. Defaults to true. */
  schemaIntelligence?: boolean;
  /** Enable verified quick fixes for Cedar diagnostics. Defaults to true. */
  quickFixes?: boolean;
  loadingText?: string;
  errorText?: string;
  options?: editor.IStandaloneEditorConstructionOptions;
}

const SEVERITY_MAP: Record<string, number> = { error: 8, warning: 4, info: 2 };

function preparePolicyMonaco(monaco: MonacoApi): void {
  registerCedarPolicyLanguage(monaco);
  ensureCedarFormatProviderRegistered(monaco);
  ensureSchemaIntelligenceRegistered(monaco);
  ensureCedarQuickFixesRegistered(monaco);
}

export const CedarPolicyEditor: React.FC<CedarPolicyEditorProps> = ({
  ref,
  value,
  onChange,
  schema,
  linkedSchemas,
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
    (
      content: string,
      schema?: SchemaInput,
      linkedSchemas?: SchemaInput[],
    ): Promise<CedarEditorDiagnostic[]> =>
      runtime ? runtime.client.validatePolicy(content, schema, linkedSchemas) : Promise.resolve([]),
    [runtime],
  );
  const validate = useDebouncedValidation(validateImmediate, debounceMs);
  const format = useCallback(
    (content: string): Promise<string | null> =>
      runtime ? runtime.service.formatPolicy(content) : Promise.resolve(null),
    [runtime],
  );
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

  const stableSchema = useStableSchema(schema);
  const stableLinkedSchemas = useStableSchemas(linkedSchemas);
  const schemaIntelligenceRef = useLatest(schemaIntelligence);
  const quickFixesRef = useLatest(quickFixes);
  const readOnlyRef = useLatest(readOnly);
  const runtimeRef = useLatest(runtime);
  const stableSchemaRef = useLatest(stableSchema);
  const stableLinkedSchemasRef = useLatest(stableLinkedSchemas);
  const diagnosticsRef = useRef<CedarEditorDiagnostic[]>([]);
  const validatedContentRef = useRef('');

  const runValidation = useCallback(
    (content: string) => {
      if (!runtime) return;
      validate(content, stableSchema, stableLinkedSchemas).then((diagnostics) => {
        if (!diagnostics) return;
        if (editorRef.current?.getModel()?.getValue() !== content) return;
        validatedContentRef.current = content;
        diagnosticsRef.current = diagnostics;
        setMarkers(diagnostics);
      });
    },
    [runtime, stableSchema, stableLinkedSchemas, validate, setMarkers],
  );

  const unbindFormatterRef = useRef<(() => void) | null>(null);
  const unbindSchemaRef = useRef<(() => void) | null>(null);
  const unbindQuickFixesRef = useRef<(() => void) | null>(null);
  const handleMount = useCallback(
    (ed: editor.IStandaloneCodeEditor, monaco: MonacoApi) => {
      editorRef.current = ed;
      monacoRef.current = monaco;
      unbindFormatterRef.current?.();
      const model = ed.getModel();
      if (model) {
        unbindFormatterRef.current = bindFormatterToModel(model, format);
        unbindSchemaRef.current?.();
        unbindSchemaRef.current = bindSchemaIntelligence(model, {
          getSchema: () => stableSchemaRef.current,
          getLinkedSchemas: () => stableLinkedSchemasRef.current,
          getService: () => runtimeRef.current?.service ?? null,
          getSchemaRegistry: () => runtimeRef.current?.schemas ?? null,
          isEnabled: () => schemaIntelligenceRef.current,
        });
        primeSchemaIntelligence(model);
        unbindQuickFixesRef.current?.();
        unbindQuickFixesRef.current = bindQuickFixes(model, {
          getState: () => ({
            content: validatedContentRef.current,
            diagnostics: diagnosticsRef.current,
          }),
          getService: () => runtimeRef.current?.service ?? null,
          getSchema: () => stableSchemaRef.current,
          getLinkedSchemas: () => stableLinkedSchemasRef.current,
          isEnabled: () => quickFixesRef.current && !readOnlyRef.current,
        });
      }
    },
    [
      format,
      quickFixesRef,
      readOnlyRef,
      runtimeRef,
      schemaIntelligenceRef,
      stableLinkedSchemasRef,
      stableSchemaRef,
    ],
  );

  useEffect(
    () => () => {
      unbindFormatterRef.current?.();
      unbindFormatterRef.current = null;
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

  useEffect(() => {
    if (!schemaIntelligence) return;
    const model = editorRef.current?.getModel();
    if (model) primeSchemaIntelligence(model);
  }, [stableLinkedSchemas, stableSchema, schemaIntelligence]);

  return (
    <MonacoEditor
      monaco={runtime?.monaco ?? null}
      height={height}
      className={className}
      ariaLabel={ariaLabel}
      readOnly={readOnly}
      loadingText={loadingText}
      errorText={errorText}
      language="cedar"
      theme={theme}
      value={value}
      prepare={preparePolicyMonaco}
      onMount={handleMount}
      onChange={handleChange}
      onError={onError}
      options={options as editor.IStandaloneEditorConstructionOptions}
    />
  );
};
