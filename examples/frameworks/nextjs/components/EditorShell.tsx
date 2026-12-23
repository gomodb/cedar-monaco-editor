'use client';

import 'monaco-editor/features/register.all';

import type { CedarEditorDiagnostic, SchemaInput } from '@gomodb/cedar-monaco-editor';
import { CedarPolicyEditor, CedarProvider } from '@gomodb/cedar-monaco-editor';
import * as monaco from 'monaco-editor/editor';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register';
import { useState } from 'react';

jsonDefaults.setDiagnosticsOptions({ validate: false });

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'json') {
      return new Worker(
        new URL('monaco-editor/languages/features/json/json.worker.js', import.meta.url),
      );
    }
    return new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url));
  },
};

function createCedarWorker(): Worker {
  return new Worker(new URL('@gomodb/cedar-monaco-editor/workers/cedar.worker', import.meta.url));
}

const schema: SchemaInput = {
  type: 'cedarJson',
  value: JSON.stringify({
    App: {
      entityTypes: {
        User: {
          shape: {
            type: 'Record',
            attributes: { department: { type: 'String' } },
          },
        },
        Photo: { shape: { type: 'Record', attributes: {} } },
      },
      actions: {
        read: {
          appliesTo: {
            principalTypes: ['User'],
            resourceTypes: ['Photo'],
          },
        },
      },
    },
  }),
};

const initialPolicy =
  'permit(principal is App::User, action == App::Action::"read", resource is App::Photo);';

export default function EditorShell() {
  const [policy, setPolicy] = useState(initialPolicy);
  const [diagnostics, setDiagnostics] = useState<CedarEditorDiagnostic[]>([]);

  return (
    <>
      <CedarProvider monaco={monaco} workerFactory={createCedarWorker}>
        <CedarPolicyEditor
          value={policy}
          onChange={setPolicy}
          schema={schema}
          onValidate={setDiagnostics}
          height="320px"
        />
      </CedarProvider>
      <div className="diagnostics">
        {diagnostics.length === 0
          ? 'No issues found.'
          : diagnostics.map((diagnostic) => (
              <div
                key={`${diagnostic.startLineNumber}:${diagnostic.startColumn}:${diagnostic.message}`}
              >
                [{diagnostic.startLineNumber}:{diagnostic.startColumn}] error: {diagnostic.message}
              </div>
            ))}
      </div>
    </>
  );
}
