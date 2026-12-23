import type { editor } from 'monaco-editor';
import type { Ref } from 'react';
import { useImperativeHandle } from 'react';

import type { CedarEditorHandle } from '../types.js';

/** Binds a stable imperative handle to the mutable Monaco editor ref. */
export function useCedarEditorHandle(
  ref: Ref<CedarEditorHandle> | undefined,
  editorRef: { current: editor.IStandaloneCodeEditor | null },
): void {
  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        editorRef.current?.focus();
      },
      layout: () => {
        editorRef.current?.layout();
      },
      getEditor: () => editorRef.current,
      getModel: () => editorRef.current?.getModel() ?? null,
      format: async () => {
        await editorRef.current?.getAction('editor.action.formatDocument')?.run();
      },
    }),
    [editorRef],
  );
}
