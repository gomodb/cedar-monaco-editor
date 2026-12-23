import type { CedarEditorDiagnostic, SchemaInput } from '@gomodb/cedar-monaco-editor';
import { CedarPolicyEditor, CedarProvider } from '@gomodb/cedar-monaco-editor';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';

import { createCedarWorker, monaco } from './monaco';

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

function App() {
  const [policy, setPolicy] = useState(initialPolicy);
  const [diagnostics, setDiagnostics] = useState<CedarEditorDiagnostic[]>([]);

  return (
    <main>
      <h1>Cedar Monaco Editor — Webpack 5 smoke</h1>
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
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
