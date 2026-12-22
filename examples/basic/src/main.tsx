import React from 'react';
import ReactDOM from 'react-dom/client';
import * as monaco from 'monaco-editor';
import { configureCedarEditors } from '@cedar-policy/cedar-monaco-editor';
import { App } from './App';

// Monaco internal workers — load from local node_modules, not CDN
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new jsonWorker();
    return new editorWorker();
  },
};

// Cedar LSP workers — bundled by Vite via ?worker suffix
import CedarPolicyWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-policy.worker?worker';
import CedarSchemaWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-schema.worker?worker';
import CedarJsonWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-json.worker?worker';

configureCedarEditors({
  monaco,
  policyWorkerFactory: () => new CedarPolicyWorker(),
  schemaWorkerFactory: () => new CedarSchemaWorker(),
  jsonWorkerFactory: () => new CedarJsonWorker(),
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
