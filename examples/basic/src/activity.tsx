import React, { StrictMode, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import ReactDOM from 'react-dom/client';
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/features/json/register';
import {
  CedarPolicyEditor,
  configureCedarEditors,
} from '@cedar-policy/cedar-monaco-editor';
import type { CedarEditorDiagnostic } from '@cedar-policy/cedar-monaco-editor';
import './App.css';

// Monaco internal workers — load from local node_modules, not CDN.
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

configureCedarEditors({
  monaco,
  policyWorkerFactory: () => new CedarPolicyWorker(),
  schemaWorkerFactory: () => new CedarSchemaWorker(),
  jsonWorkerFactory: () => new CedarJsonWorker(),
});

// React 19 exposes <Activity>. React 18 does not, so look it up defensively
// instead of importing a named export that would break the React 18 typecheck.
type ActivityProps = {
  mode: 'visible' | 'hidden';
  children?: ReactNode;
};
type ActivityComponent = ComponentType<ActivityProps>;
const Activity = (React as unknown as { Activity?: ActivityComponent }).Activity;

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
      {diagnostics.map((d, i) => (
        <div key={i} className={d.severity}>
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
  const activityAvailable = Activity !== undefined;

  return (
    <div className="container">
      <h1>Cedar Monaco Editor — Activity Demo</h1>
      <p>
        This page wraps the policy editor in React 19&apos;s <code>&lt;Activity&gt;</code>. Hiding
        the editor runs effect cleanups (disposing the Monaco instance and terminating the Cedar
        worker); showing it reconnects them. The invalid policy and its diagnostics should survive
        the round trip.
      </p>
      <p data-testid="activity-support" data-activity-supported={activityAvailable ? 'true' : 'false'}>
        {activityAvailable
          ? 'React 19 Activity is active: the editor is wrapped in <Activity mode="hidden | visible">.'
          : 'React Activity is unavailable in this React version: the editor is rendered directly and unmounted while hidden.'}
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
      {Activity ? (
        <Activity mode={hidden ? 'hidden' : 'visible'}>
          <ActivityEditor />
        </Activity>
      ) : hidden ? null : (
        <ActivityEditor />
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ActivityDemo />
  </StrictMode>,
);
