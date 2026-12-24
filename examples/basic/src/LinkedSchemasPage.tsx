import type { CedarEditorDiagnostic } from '@gomodb/cedar-monaco-editor';
import { CedarJsonEditor, CedarPolicyEditor } from '@gomodb/cedar-monaco-editor';
import { useState } from 'react';

import { DiagnosticsPanel } from './DiagnosticsPanel.js';

const LINKED_PRIMARY_SCHEMA = JSON.stringify(
  {
    App: {
      entityTypes: {
        User: { shape: { type: 'Record', attributes: {} } },
        Folder: { external: true },
      },
      actions: {
        read: {
          appliesTo: {
            principalTypes: ['User'],
            resourceTypes: ['Folder'],
          },
        },
      },
    },
  },
  null,
  2,
);

const LINKED_SECONDARY_SCHEMA = JSON.stringify(
  {
    App: {
      entityTypes: {
        Folder: {
          shape: {
            type: 'Record',
            attributes: { name: { type: 'String' } },
          },
        },
      },
      actions: {},
    },
  },
  null,
  2,
);

const LINKED_POLICY = `permit(
  principal is App::User,
  action == App::Action::"read",
  resource is App::Folder
) when { resource.name == "docs" };`;

const LINKED_ENTITIES = JSON.stringify(
  [
    {
      uid: { type: 'App::Folder', id: 'f1' },
      attrs: { name: 'docs' },
      parents: [],
    },
  ],
  null,
  2,
);

export function LinkedSchemasPage() {
  const [tab, setTab] = useState<'policy' | 'entities'>('policy');
  const [policy, setPolicy] = useState(LINKED_POLICY);
  const [entities, setEntities] = useState(LINKED_ENTITIES);
  const [policyDiagnostics, setPolicyDiagnostics] = useState<CedarEditorDiagnostic[]>([]);
  const [entitiesDiagnostics, setEntitiesDiagnostics] = useState<CedarEditorDiagnostic[]>([]);
  const primarySchema = { type: 'cedarJson' as const, value: LINKED_PRIMARY_SCHEMA };
  const linkedSchemas = [{ type: 'cedarJson' as const, value: LINKED_SECONDARY_SCHEMA }];

  return (
    <>
      <div className="tabs">
        <button
          className={tab === 'policy' ? 'tab active' : 'tab'}
          onClick={() => setTab('policy')}
        >
          Policy
        </button>
        <button
          className={tab === 'entities' ? 'tab active' : 'tab'}
          onClick={() => setTab('entities')}
        >
          Entities
        </button>
      </div>
      {tab === 'policy' && (
        <>
          <CedarPolicyEditor
            value={policy}
            onChange={setPolicy}
            schema={primarySchema}
            linkedSchemas={linkedSchemas}
            onValidate={setPolicyDiagnostics}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={policyDiagnostics} />
        </>
      )}
      {tab === 'entities' && (
        <>
          <CedarJsonEditor
            value={entities}
            onChange={setEntities}
            mode={{ type: 'entities' }}
            schema={primarySchema}
            linkedSchemas={linkedSchemas}
            onValidate={setEntitiesDiagnostics}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={entitiesDiagnostics} />
        </>
      )}
    </>
  );
}
