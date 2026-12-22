import './App.css';

import type { CedarEditorDiagnostic } from '@cedar-policy/cedar-monaco-editor';
import { CedarPolicyEditor, CedarProvider } from '@cedar-policy/cedar-monaco-editor';
import { Activity, StrictMode, useState } from 'react';
import ReactDOM from 'react-dom/client';

import { CedarWorker, monaco } from './monaco';

const DEFAULT_JSON_SCHEMA = JSON.stringify(
  {
    App: {
      actions: {
        read: {
          memberOf: [],
          appliesTo: {
            context: {
              type: 'Record',
              attributes: {},
            },
            principalTypes: ['User'],
            resourceTypes: ['Photo'],
          },
        },
      },
      entityTypes: {
        User: {
          memberOfTypes: [],
          shape: { type: 'Record', attributes: {} },
        },
        Photo: {
          memberOfTypes: [],
          shape: { type: 'Record', attributes: {} },
        },
      },
    },
  },
  null,
  2,
);

// `write` is not declared in the schema above, so the Cedar worker reports
// validation errors (unrecognized action) as soon as the editor connects.
const INVALID_POLICY = `permit(
  principal,
  action == App::Action::"write",
  resource
);`;

function DiagnosticsPanel({ diagnostics }: { diagnostics: CedarEditorDiagnostic[] }) {
  if (diagnostics.length === 0) {
    return <div className="diagnostics">No issues found.</div>;
  }
  return (
    <div className="diagnostics" data-testid="activity-diagnostics">
      {diagnostics.map((d) => (
        <div
          key={`${d.startLineNumber}:${d.startColumn}:${d.endLineNumber}:${d.endColumn}:${d.message}`}
          className={d.severity}
        >
          [{d.startLineNumber}:{d.startColumn}] {d.severity}: {d.message}
        </div>
      ))}
    </div>
  );
}

/**
 * Owns the policy/diagnostic state inside the Activity boundary so React 19
 * can preserve it while hidden and reconnect the Monaco editor on show.
 */
function ActivityEditor() {
  const [policy, setPolicy] = useState(INVALID_POLICY);
  const [diagnostics, setDiagnostics] = useState<CedarEditorDiagnostic[]>([]);

  return (
    <>
      <CedarPolicyEditor
        value={policy}
        onChange={setPolicy}
        schema={{ type: 'cedarJson', value: DEFAULT_JSON_SCHEMA }}
        onValidate={setDiagnostics}
        height="400px"
      />
      <DiagnosticsPanel diagnostics={diagnostics} />
    </>
  );
}

export function ActivityDemo() {
  const [hidden, setHidden] = useState(false);

  return (
    <div className="container">
      <h1>Cedar Monaco Editor — Activity Demo</h1>
      <p>
        This page wraps the policy editor in React 19.2&apos;s <code>&lt;Activity&gt;</code>. Hiding
        the editor runs effect cleanups (disposing the Monaco editor and model while keeping the
        provider-owned shared Cedar worker available); showing it recreates the editor and
        recomputes diagnostics from the same worker. The invalid policy and its diagnostics should
        survive the round trip.
      </p>
      <div className="tabs" style={{ marginBottom: 16 }}>
        <button
          type="button"
          className="tab"
          data-testid="activity-toggle"
          aria-pressed={hidden}
          onClick={() => setHidden((value) => !value)}
        >
          {hidden ? 'Show editor' : 'Hide editor'}
        </button>
      </div>
      <p data-testid="activity-state">Editor is {hidden ? 'hidden' : 'visible'}.</p>
      <Activity mode={hidden ? 'hidden' : 'visible'}>
        <ActivityEditor />
      </Activity>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CedarProvider monaco={monaco} workerFactory={() => new CedarWorker()}>
      <ActivityDemo />
    </CedarProvider>
  </StrictMode>,
);
