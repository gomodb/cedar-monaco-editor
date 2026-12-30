import type { editor } from 'monaco-editor';
import React, { useCallback, useEffect, useMemo, useRef } from 'react';

import { useCedarEditorHandle } from '../hooks/useCedarEditorHandle.js';
import { useLatest } from '../hooks/useLatest.js';
import { useStableSchema } from '../hooks/useStableSchema.js';
import { useStableSchemas } from '../hooks/useStableSchemas.js';
import { ensureJsonIntelligenceRegistered } from '../languages/json-intelligence.js';
import { ensureJsonQuickFixesRegistered } from '../languages/json-quick-fixes-provider.js';
import { mapJsonSchemaIncompleteExternalWarnings } from '../languages/json-schema-external-warnings.js';
import { bindQuickFixes } from '../languages/quick-fix-shared.js';
import { bindSchemaIntelligence, primeSchemaIntelligence } from '../languages/schema-binding.js';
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
  /**
   * Additional schemas linked with `schema` (entities/context) or with the
   * edited document (schema mode) to resolve `external` declarations.
   */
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
  /** Enable schema-aware completions for this JSON editor. Defaults to true. */
  schemaIntelligence?: boolean;
  /** Enable verified structural quick fixes for this JSON editor. Defaults to true. */
  quickFixes?: boolean;
  loadingText?: string;
  errorText?: string;
  options?: editor.IStandaloneEditorConstructionOptions;
}

const SEVERITY_MAP: Record<string, number> = { error: 8, warning: 4, info: 2 };

function prepareJsonMonaco(monaco: MonacoApi): void {
  ensureJsonIntelligenceRegistered(monaco);
  ensureJsonQuickFixesRegistered(monaco);
}

export const CedarJsonEditor: React.FC<CedarJsonEditorProps> = ({
  ref,
  value,
  onChange,
  mode,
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
    async (
      validateMode: CedarJsonEditorMode,
      content: string,
      schema?: SchemaInput,
      linkedSchemas?: SchemaInput[],
    ): Promise<CedarEditorDiagnostic[]> => {
      if (!runtime) return [];
      if (validateMode.type === 'schema' && linkedSchemas && linkedSchemas.length > 0) {
        const result = await runtime.client.validateJsonVerified(
          validateMode,
          content,
          schema,
          linkedSchemas,
        );
        if (!result.verified) return result.diagnostics;
        // Incomplete-external warnings are anchored through the tolerant JSON
        // AST in the language layer, so `./core` stays parser-free.
        const resolved = runtime.schemas.peek({ type: 'cedarJson', value: content }, linkedSchemas);
        if (!resolved?.schema || resolved.complete !== false) return result.diagnostics;
        return [
          ...result.diagnostics,
          ...mapJsonSchemaIncompleteExternalWarnings(
            content,
            resolved.externalEntityTypes,
            resolved.externalActions,
          ),
        ];
      }
      const diagnostics = await runtime.client.validateJson(
        validateMode,
        content,
        schema,
        linkedSchemas,
      );
      return diagnostics;
    },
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
  const stableLinkedSchemas = useStableSchemas(linkedSchemas);
  const schemaIntelligenceRef = useLatest(schemaIntelligence);
  const quickFixesRef = useLatest(quickFixes);
  const readOnlyRef = useLatest(readOnly);
  const runtimeRef = useLatest(runtime);
  const stableSchemaRef = useLatest(stableSchema);
  const stableLinkedSchemasRef = useLatest(stableLinkedSchemas);
  const modeRef = useLatest(mode);
  const diagnosticsRef = useRef<CedarEditorDiagnostic[]>([]);
  const validatedContentRef = useRef('');

  const runValidation = useCallback(
    (content: string) => {
      if (!runtime) return;
      validate(validateMode, content, stableSchema, stableLinkedSchemas).then((diagnostics) => {
        if (!diagnostics) return;
        if (editorRef.current?.getModel()?.getValue() !== content) return;
        validatedContentRef.current = content;
        diagnosticsRef.current = diagnostics;
        setMarkers(diagnostics);
      });
    },
    [runtime, stableSchema, stableLinkedSchemas, validateMode, validate, setMarkers],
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
          getSchema: () => stableSchemaRef.current,
          getLinkedSchemas: () => stableLinkedSchemasRef.current,
          getService: () => runtimeRef.current?.service ?? null,
          getSchemaRegistry: () => runtimeRef.current?.schemas ?? null,
          isEnabled: () => schemaIntelligenceRef.current,
          getMode: () => modeRef.current,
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
          getJsonMode: () => modeRef.current,
        });
      }
    },
    [
      modeRef,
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
      language="json"
      theme={theme}
      value={value}
      prepare={prepareJsonMonaco}
      onMount={handleMount}
      onChange={handleChange}
      onError={onError}
      options={options as editor.IStandaloneEditorConstructionOptions}
    />
  );
};
