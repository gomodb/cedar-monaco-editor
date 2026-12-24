import './App.css';

import type { CedarEditorDiagnostic } from '@gomodb/cedar-monaco-editor';
import { CedarJsonEditor, CedarPolicyEditor, CedarSchemaEditor } from '@gomodb/cedar-monaco-editor';
import { useState } from 'react';

const DEFAULT_POLICY = `permit(
  principal,
  action == App::Action::"read",
  resource
);`;

const DEFAULT_JSON_SCHEMA = JSON.stringify(
  {
    App: {
      actions: {
        read: {
          memberOf: [],
          appliesTo: {
            context: {
              type: 'Record',
              attributes: {
                attrLong: { type: 'Long' },
                attrString: { type: 'String' },
                meta: {
                  type: 'Record',
                  attributes: {
                    photo: {
                      type: 'Record',
                      attributes: { file_size: { type: 'Long' } },
                    },
                  },
                },
              },
            },
            principalTypes: ['User'],
            resourceTypes: ['T1', 'T2'],
          },
        },
      },
      commonTypes: {
        Profile: {
          type: 'Record',
          attributes: {
            department: { type: 'String' },
            address: {
              type: 'Record',
              attributes: { city: { type: 'String' } },
            },
          },
        },
      },
      entityTypes: {
        T1: { memberOfTypes: [], shape: { type: 'Record', attributes: {} } },
        T2: { memberOfTypes: [], shape: { type: 'Record', attributes: {} } },
        Color: { enum: ['red', 'blue'] },
        User: {
          memberOfTypes: [],
          shape: { type: 'Profile' },
          tags: { type: 'String' },
        },
      },
    },
  },
  null,
  4,
);

const DEFAULT_CEDAR_SCHEMA = `namespace App {
  type Ctx = {
    attrLong: Long,
    attrString: String,
    meta: {
      photo: {
        file_size: Long,
      },
    },
  };
  entity T1 {};
  entity T2 {};
  entity Color enum ["red", "blue"];
  entity User {
    department: String,
    address: {
      city: String,
    },
  } tags String;
  action "read" appliesTo {
    principal: User,
    resource: [T1, T2],
    context: Ctx,
  };
}`;

const DEFAULT_ENTITIES = JSON.stringify(
  [
    {
      uid: { type: 'App::User', id: 'alice' },
      attrs: { department: 'Engineering', address: { city: 'Seattle' } },
      parents: [],
    },
  ],
  null,
  2,
);

const DEFAULT_CONTEXT = JSON.stringify(
  {
    attrLong: 55,
    attrString: 'aadf',
    meta: { photo: { file_size: 1024 } },
  },
  null,
  2,
);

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

function DiagnosticsPanel({ diagnostics }: { diagnostics: CedarEditorDiagnostic[] }) {
  if (diagnostics.length === 0) {
    return <div className="diagnostics">No issues found.</div>;
  }
  return (
    <div className="diagnostics">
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

type Tab = 'policy' | 'schema' | 'entities' | 'context';

function EditorTabs({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  const tabs: { key: Tab; label: string }[] = [
    { key: 'policy', label: 'Policy' },
    { key: 'schema', label: 'Schema' },
    { key: 'entities', label: 'Entities' },
    { key: 'context', label: 'Context' },
  ];
  return (
    <div className="tabs">
      {tabs.map((t) => (
        <button
          key={t.key}
          className={tab === t.key ? 'tab active' : 'tab'}
          onClick={() => setTab(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

function JsonSchemaPage() {
  const [tab, setTab] = useState<Tab>('policy');
  const [policy, setPolicy] = useState(DEFAULT_POLICY);
  const [schema, setSchema] = useState(DEFAULT_JSON_SCHEMA);
  const [entities, setEntities] = useState(DEFAULT_ENTITIES);
  const [context, setContext] = useState(DEFAULT_CONTEXT);
  const [policyDiags, setPolicyDiags] = useState<CedarEditorDiagnostic[]>([]);
  const [schemaDiags, setSchemaDiags] = useState<CedarEditorDiagnostic[]>([]);
  const [entitiesDiags, setEntitiesDiags] = useState<CedarEditorDiagnostic[]>([]);
  const [contextDiags, setContextDiags] = useState<CedarEditorDiagnostic[]>([]);

  return (
    <>
      <EditorTabs tab={tab} setTab={setTab} />
      {tab === 'policy' && (
        <>
          <CedarPolicyEditor
            value={policy}
            onChange={setPolicy}
            schema={{ type: 'cedarJson', value: schema }}
            onValidate={setPolicyDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={policyDiags} />
        </>
      )}
      {tab === 'schema' && (
        <>
          <CedarJsonEditor
            value={schema}
            onChange={setSchema}
            mode={{ type: 'schema' }}
            onValidate={setSchemaDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={schemaDiags} />
        </>
      )}
      {tab === 'entities' && (
        <>
          <CedarJsonEditor
            value={entities}
            onChange={setEntities}
            mode={{ type: 'entities' }}
            schema={{ type: 'cedarJson', value: schema }}
            onValidate={setEntitiesDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={entitiesDiags} />
        </>
      )}
      {tab === 'context' && (
        <>
          <CedarJsonEditor
            value={context}
            onChange={setContext}
            mode={{ type: 'context', action: { actionType: 'App::Action', id: 'read' } }}
            schema={{ type: 'cedarJson', value: schema }}
            onValidate={setContextDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={contextDiags} />
        </>
      )}
    </>
  );
}

function CedarSchemaPage() {
  const [tab, setTab] = useState<Tab>('policy');
  const [policy, setPolicy] = useState(DEFAULT_POLICY);
  const [schema, setSchema] = useState(DEFAULT_CEDAR_SCHEMA);
  const [entities, setEntities] = useState(DEFAULT_ENTITIES);
  const [context, setContext] = useState(DEFAULT_CONTEXT);
  const [policyDiags, setPolicyDiags] = useState<CedarEditorDiagnostic[]>([]);
  const [schemaDiags, setSchemaDiags] = useState<CedarEditorDiagnostic[]>([]);
  const [entitiesDiags, setEntitiesDiags] = useState<CedarEditorDiagnostic[]>([]);
  const [contextDiags, setContextDiags] = useState<CedarEditorDiagnostic[]>([]);

  return (
    <>
      <EditorTabs tab={tab} setTab={setTab} />
      {tab === 'policy' && (
        <>
          <CedarPolicyEditor
            value={policy}
            onChange={setPolicy}
            schema={{ type: 'cedarFormat', value: schema }}
            onValidate={setPolicyDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={policyDiags} />
        </>
      )}
      {tab === 'schema' && (
        <>
          <CedarSchemaEditor
            value={schema}
            onChange={setSchema}
            onValidate={setSchemaDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={schemaDiags} />
        </>
      )}
      {tab === 'entities' && (
        <>
          <CedarJsonEditor
            value={entities}
            onChange={setEntities}
            mode={{ type: 'entities' }}
            schema={{ type: 'cedarFormat', value: schema }}
            onValidate={setEntitiesDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={entitiesDiags} />
        </>
      )}
      {tab === 'context' && (
        <>
          <CedarJsonEditor
            value={context}
            onChange={setContext}
            mode={{ type: 'context', action: { actionType: 'App::Action', id: 'read' } }}
            schema={{ type: 'cedarFormat', value: schema }}
            onValidate={setContextDiags}
            height="400px"
          />
          <DiagnosticsPanel diagnostics={contextDiags} />
        </>
      )}
    </>
  );
}

type Page = 'json-schema' | 'cedar-schema' | 'linked';

function LinkedSchemasPage() {
  const [policy, setPolicy] = useState(LINKED_POLICY);
  const [diagnostics, setDiagnostics] = useState<CedarEditorDiagnostic[]>([]);

  return (
    <>
      <CedarPolicyEditor
        value={policy}
        onChange={setPolicy}
        schema={{ type: 'cedarJson', value: LINKED_PRIMARY_SCHEMA }}
        linkedSchemas={[{ type: 'cedarJson', value: LINKED_SECONDARY_SCHEMA }]}
        onValidate={setDiagnostics}
        height="400px"
      />
      <DiagnosticsPanel diagnostics={diagnostics} />
    </>
  );
}

export function App() {
  const [page, setPage] = useState<Page>('json-schema');

  return (
    <div className="container">
      <h1>Cedar Monaco Editor</h1>
      <div className="tabs" style={{ marginBottom: 16 }}>
        <button
          className={page === 'json-schema' ? 'tab active' : 'tab'}
          onClick={() => setPage('json-schema')}
        >
          Full Sample with JSON Schema
        </button>
        <button
          className={page === 'cedar-schema' ? 'tab active' : 'tab'}
          onClick={() => setPage('cedar-schema')}
        >
          Full Sample with Cedar Schema
        </button>
        <button
          className={page === 'linked' ? 'tab active' : 'tab'}
          onClick={() => setPage('linked')}
        >
          Linked Schemas
        </button>
      </div>
      {page === 'json-schema' && <JsonSchemaPage />}
      {page === 'cedar-schema' && <CedarSchemaPage />}
      {page === 'linked' && <LinkedSchemasPage />}
    </div>
  );
}
