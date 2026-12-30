import type { CedarEditorDiagnostic } from '@gomodb/cedar-monaco-editor/react';
import {
  CedarJsonEditor,
  CedarPolicyEditor,
  CedarSchemaEditor,
} from '@gomodb/cedar-monaco-editor/react';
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

const LINKED_CEDAR_SCHEMA = `namespace App {
  external entity Folder;
  entity User {};
  action "read" appliesTo {
    principal: User,
    resource: Folder,
  };
}`;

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
  const [tab, setTab] = useState<'policy' | 'entities' | 'schema' | 'json-schema'>('policy');
  const [policy, setPolicy] = useState(LINKED_POLICY);
  const [entities, setEntities] = useState(LINKED_ENTITIES);
  const [cedarSchema, setCedarSchema] = useState(LINKED_CEDAR_SCHEMA);
  const [jsonSchema, setJsonSchema] = useState(LINKED_PRIMARY_SCHEMA);
  const [policyDiagnostics, setPolicyDiagnostics] = useState<CedarEditorDiagnostic[]>([]);
  const [entitiesDiagnostics, setEntitiesDiagnostics] = useState<CedarEditorDiagnostic[]>([]);
  const [schemaDiagnostics, setSchemaDiagnostics] = useState<CedarEditorDiagnostic[]>([]);
  const [jsonSchemaDiagnostics, setJsonSchemaDiagnostics] = useState<CedarEditorDiagnostic[]>([]);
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
        <button
          className={tab === 'schema' ? 'tab active' : 'tab'}
          onClick={() => setTab('schema')}
        >
          Schema
        </button>
        <button
          className={tab === 'json-schema' ? 'tab active' : 'tab'}
          onClick={() => setTab('json-schema')}
        >
          JSON Schema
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
      {tab === 'schema' && (
        <>
          <CedarSchemaEditor
            value={cedarSchema}
            onChange={setCedarSchema}
            linkedSchemas={linkedSchemas}
            onValidate={setSchemaDiagnostics}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={schemaDiagnostics} />
        </>
      )}
      {tab === 'json-schema' && (
        <>
          <CedarJsonEditor
            value={jsonSchema}
            onChange={setJsonSchema}
            mode={{ type: 'schema' }}
            linkedSchemas={linkedSchemas}
            onValidate={setJsonSchemaDiagnostics}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={jsonSchemaDiagnostics} />
        </>
      )}
    </>
  );
}
