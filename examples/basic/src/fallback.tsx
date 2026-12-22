import React, { StrictMode, useState } from 'react';
import ReactDOM from 'react-dom/client';
import {
  CedarPolicyEditor,
  configureCedarEditors,
} from '@cedar-policy/cedar-monaco-editor';
import type { CedarEditorDiagnostic } from '@cedar-policy/cedar-monaco-editor';
import './App.css';

// Monaco internal workers — load from local node_modules, not CDN.
// This page deliberately does NOT import Monaco or pass a Monaco instance to
// `configureCedarEditors`. The library's fallback loader dynamically imports
// `monaco-editor/editor`, the editor features, and the JSON feature, so only
// the worker classes need to be supplied through MonacoEnvironment.
// monaco-editor@0.58 exposes ESM entries through its package `exports` map, so
// worker paths are relative to `esm/vs/` (no `esm/vs/` prefix).
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new jsonWorker();
    return new editorWorker();
  },
};

// Cedar workers — bundled by Vite via the ?worker suffix.
import CedarPolicyWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-policy.worker?worker';
import CedarSchemaWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-schema.worker?worker';
import CedarJsonWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-json.worker?worker';

// No `monaco` key: the fallback loader in the package discovers and registers
// the tree-shaken Monaco entries itself.
configureCedarEditors({
  policyWorkerFactory: () => new CedarPolicyWorker(),
  schemaWorkerFactory: () => new CedarSchemaWorker(),
  jsonWorkerFactory: () => new CedarJsonWorker(),
});

const DEFAULT_POLICY = `permit(
  principal,
  action == App::Action::"read",
  resource
);`;

function DiagnosticsPanel({ diagnostics }: { diagnostics: CedarEditorDiagnostic[] }) {
  if (diagnostics.length === 0) {
    return <div className="diagnostics">No issues found.</div>;
  }
  return (
    <div className="diagnostics">
      {diagnostics.map((d, i) => (
        <div key={i} className={d.severity}>
          [{d.startLineNumber}:{d.startColumn}] {d.severity}: {d.message}
        </div>
      ))}
    </div>
  );
}

function FallbackDemo() {
  const [policy, setPolicy] = useState(DEFAULT_POLICY);
  const [diagnostics, setDiagnostics] = useState<CedarEditorDiagnostic[]>([]);

  return (
    <div className="container">
      <h1>Cedar Monaco Editor — Fallback Demo</h1>
      <p data-testid="fallback-mode" data-monaco-configured="false">
        This page never imports Monaco or passes a Monaco instance to{' '}
        <code>configureCedarEditors</code>. The editor relies on the package&apos;s
        tree-shaken fallback loader, which dynamically imports only the Monaco editor
        core, editor features, and JSON feature. Workers are still configured above.
      </p>
      <CedarPolicyEditor
        value={policy}
        onChange={setPolicy}
        onValidate={setDiagnostics}
        height="400px"
      />
      <DiagnosticsPanel diagnostics={diagnostics} />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FallbackDemo />
  </StrictMode>,
);
