# @gomodb/cedar-monaco-editor

[![npm version](https://img.shields.io/npm/v/@gomodb/cedar-monaco-editor.svg)](https://www.npmjs.com/package/@gomodb/cedar-monaco-editor)
[![CI](https://github.com/gomodb/cedar-monaco-editor/actions/workflows/ci.yml/badge.svg)](https://github.com/gomodb/cedar-monaco-editor/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@gomodb/cedar-monaco-editor.svg)](https://github.com/gomodb/cedar-monaco-editor/blob/main/LICENSE)

React 19 components for editing [Cedar](https://www.cedarpolicy.com/) policies, Cedar schemas, and Cedar JSON (entities, request context, and JSON schemas) in Monaco Editor. Validation, formatting, schema-aware completion and hover, and quick fixes are backed by [Cedar WASM](https://www.npmjs.com/package/@cedar-policy/cedar-wasm) running in a shared Web Worker.

> **Community fork.** `@gomodb/cedar-monaco-editor` is a community fork of [`cedar-policy/cedar-monaco-editor`](https://github.com/cedar-policy/cedar-monaco-editor), maintained by [gomodb](https://github.com/gomodb). It is not affiliated with or endorsed by the Cedar Policy project, Amazon, or the upstream maintainers. This fork is based on the upstream 0.5.0 line and keeps the upstream `@cedar-policy/cedar-wasm` peer dependency. Current release: **0.7.0** — see [CHANGELOG.md](./CHANGELOG.md). 0.6.0 is the previous release. See [NOTICE](./NOTICE) for attribution.

## Features

- **Cedar policy editor** — validation with diagnostics, document formatting, schema-aware completion and hover, and verified quick fixes.
- **Cedar schema editor** — schema validation, contextual completion, symbol and type hover, linked external schemas, and structural quick fixes.
- **Cedar JSON editor** — validation for entities, request context, and Cedar JSON schemas, with mode-aware completion and hover and structural quick fixes.
- **Schema intelligence** — completion and hover for declarations, types, attributes, action UIDs, enum values, tags, entities, extensions, and JSON structures, driven by your Cedar schema.
- **Linked schemas** — resolve `external` declarations from additional schema inputs for validation, completion, hover, and quick-fix verification.
- **Shared worker** — one `cedar.worker` per provider validates, formats, links, and describes schemas for every editor and hook beneath it.
- **Programmatic API** — `useCedar()` in React, plus framework-neutral `CedarClient` and `SchemaRegistry` for non-React and server-side use.
- **App-owned Monaco** — the package never imports or loads Monaco at runtime; you pass your Monaco instance and workers. Tree-shakeable `./core`, `./react`, and worker entries keep non-React consumers lightweight.
- **React 19** — ref-as-prop imperative handles, accessible labels, and built-in loading/error states.

## Requirements

| Requirement | Version / note |
| --- | --- |
| `react`, `react-dom` | `^19.2.0` (peer dependencies) |
| `monaco-editor` | `^0.58.0` (peer dependency) |
| `@cedar-policy/cedar-wasm` | `^4.16.0` (peer dependency) |
| Module format | ESM only; no CommonJS build |
| Bundler | Must support Web Workers and WebAssembly assets |
| Repository development | Node 24 and pnpm 12.30.1+ |

`@cedar-policy/cedar-wasm` 4.16.0 or newer is required. `@monaco-editor/react` and `@monaco-editor/loader` are not needed and should not be installed for this package.

## Installation

```bash
pnpm add @gomodb/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm
```

With npm:

```bash
npm install @gomodb/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm
```

`monaco-editor` and `@cedar-policy/cedar-wasm` are peer dependencies so your application controls their versions and bundling. Your app bundles Monaco, its workers, and the Cedar worker; the published package does not bundle Monaco or DOM Purify.

## Quick Start

### 1. Set up Monaco and the Cedar worker

Your application owns Monaco configuration. Import the tree-shakeable Monaco entries, bundle Monaco's editor and JSON workers locally, and import the single Cedar worker entry.

```ts
// monaco.ts — shared app-level Monaco and Cedar worker setup
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register';

// Monaco's built-in workers — bundled locally, never loaded from a CDN.
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';

// One shared Cedar worker for policy, schema, and JSON validation/formatting.
import CedarWorker from '@gomodb/cedar-monaco-editor/workers/cedar.worker?worker';

// Keep Monaco's JSON language features for highlighting, completion, and hover,
// but let CedarJsonEditor's worker own validation and diagnostics.
jsonDefaults.setDiagnosticsOptions({ validate: false });

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'json') return new jsonWorker();
    return new editorWorker();
  },
};

export { CedarWorker, monaco };
```

### 2. Wrap the app in `CedarProvider`

```tsx
// main.tsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import { CedarProvider } from '@gomodb/cedar-monaco-editor';
import { App } from './App';
import { CedarWorker, monaco } from './monaco';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <CedarProvider monaco={monaco} workerFactory={() => new CedarWorker()}>
      <App />
    </CedarProvider>
  </React.StrictMode>,
);
```

`workerFactory` must return a fresh `cedar.worker` instance. The provider calls it once, lazily, and shares the worker across every editor and `useCedar` call below it. The `CedarProvider` props are `monaco`, `workerFactory`, `initTimeoutMs`, `requestTimeoutMs`, and `children`; they are read when the provider mounts.

### 3. Render an editor

```tsx
import { useState } from 'react';
import { CedarPolicyEditor } from '@gomodb/cedar-monaco-editor';

function App() {
  const [policy, setPolicy] = useState(`permit(
  principal,
  action == Action::"ReadDocument",
  resource
);`);

  return <CedarPolicyEditor value={policy} onChange={setPolicy} height="400px" />;
}
```

Render `<App />` inside `<CedarProvider>`.

## Usage

### Shared editor props

All three editors accept the following props in addition to their own:

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `ref` | `React.Ref<CedarEditorHandle>` | — | React 19 ref-as-prop exposing `focus()`, `layout()`, `getEditor()`, `getModel()`, and `format()`. |
| `className` | `string` | — | Extra class appended to the wrapper's `cedar-monaco-editor` class. |
| `ariaLabel` | `string` | — | Accessible label applied to the wrapper and Monaco. |
| `readOnly` | `boolean` | — | Makes the editor read-only; also suppresses quick fixes. |
| `debounceMs` | `number` | `300` | Validation debounce window in milliseconds. |
| `loadingText` | `string` | `'Loading editor…'` | Loading placeholder text. |
| `errorText` | `string` | `'Failed to load editor.'` | Error state text. |
| `options` | `editor.IStandaloneEditorConstructionOptions` | — | Typed Monaco editor construction options. |

### `CedarPolicyEditor`

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | Policy source text (required). |
| `onChange` | `(value: string) => void` | — | Called when the content changes. |
| `schema` | `SchemaInput` | — | Cedar schema used for validation and schema-aware editing. |
| `linkedSchemas` | `SchemaInput[]` | — | Additional schemas linked with `schema` for validation, completion, hover, and quick fixes. |
| `schemaIntelligence` | `boolean` | `true` | Enables schema-aware completion and hover. |
| `quickFixes` | `boolean` | `true` | Enables verified quick fixes. |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation. |
| `onError` | `(error: unknown) => void` | — | Called if Monaco fails to initialize. |
| `theme` | `string` | `'vs'` | Monaco theme name. |
| `height` | `string \| number` | `'400px'` | Editor height. |

Policy formatting is available through Monaco's Format Document command (`Shift+Alt+F`) and the `ref.format()` handle.

### `CedarSchemaEditor`

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | Cedar schema source text (required). |
| `onChange` | `(value: string) => void` | — | Called when the content changes. |
| `linkedSchemas` | `SchemaInput[]` | — | Additional schemas used for linked-name completion, symbol hover, and linked validation. |
| `schemaIntelligence` | `boolean` | `true` | Enables schema completion and hover. |
| `quickFixes` | `boolean` | `true` | Enables verified structural quick fixes. |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation. |
| `onError` | `(error: unknown) => void` | — | Called if Monaco fails to initialize. |
| `theme` | `string` | `'vs'` | Monaco theme name. |
| `height` | `string \| number` | `'400px'` | Editor height. |

Without `linkedSchemas`, schema-editor validation, completion, and hover operate on the current document only.

### `CedarJsonEditor`

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | JSON source text (required). |
| `onChange` | `(value: string) => void` | — | Called when the content changes. |
| `mode` | `CedarJsonEditorMode` | — | Validation mode (required). |
| `schema` | `SchemaInput` | — | Cedar schema used for validation and schema-aware editing in entities/context modes; ignored in schema mode. |
| `linkedSchemas` | `SchemaInput[]` | — | Additional schemas linked with `schema` (entities/context) or the edited JSON schema (schema mode) to resolve `external` declarations for validation, hover, and quick fixes. |
| `schemaIntelligence` | `boolean` | `true` | Enables mode-aware completion and hover. |
| `quickFixes` | `boolean` | `true` | Enables verified structural quick fixes. |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation. |
| `onError` | `(error: unknown) => void` | — | Called if Monaco fails to initialize. |
| `theme` | `string` | `'vs'` | Monaco theme name. |
| `height` | `string \| number` | `'400px'` | Editor height. |

`mode` selects what is validated:

| Mode | Validates | Notes |
| --- | --- | --- |
| `{ type: 'entities' }` | Cedar entities JSON | Entity keys, UIDs, attributes, parents, and tags. |
| `{ type: 'context'; action: { actionType: string; id: string } }` | Request context JSON | Context attributes for the selected action. |
| `{ type: 'schema' }` | A Cedar JSON schema | Namespace-map format only (`{"": {...}}` for the empty namespace). Links the edited schema with `linkedSchemas`, resolves linked definitions on hover, and warns about unresolved external declarations. |
| `{ type: 'json' }` | Plain JSON | No Cedar validation or schema-aware suggestions. |

```tsx
<CedarJsonEditor
  value={context}
  onChange={setContext}
  mode={{ type: 'context', action: { actionType: 'App::Action', id: 'read' } }}
  schema={{ type: 'cedarJson', value: schemaJson }}
  onValidate={setDiagnostics}
/>
```

The Cedar worker provides JSON diagnostics. Keep Monaco's built-in JSON diagnostics disabled, as shown in the setup above, so only Cedar diagnostics are shown.

### Editor intelligence

Schema-aware features are enabled by default when a schema is supplied and can be turned off per editor with `schemaIntelligence`. Quick fixes are enabled by default (`quickFixes`) and are suppressed for read-only editors.

- **Policy editing** completes schema-qualified entity and action UIDs, scoped attributes, operators, and methods; documents schema symbols, types, attributes, extensions, and enum values on hover; narrows types through `is` guards and relevant conditions; and offers verified typos and structural fixes.
- **Schema editing** completes declarations, types, actions, annotation names, and `appliesTo`/`context` structures, including namespace-qualified references; documents schema symbols and built-in types; validates linked schemas and incomplete externals; and offers structural quick fixes.
- **JSON editing** completes mode-specific keys, entity types, UIDs, enum and extension values, primitive literal templates, extension argument examples, attributes, parents, tags, and JSON schema structure; documents matching schema and JSON values plus wrapper and record-tag keys on hover; and offers verified structural fixes for truncated JSON and missing commas.
- **Linked schemas** extend validation and hover in JSON schema mode, and validation, completion, hover, and quick-fix verification in policy/entity modes.

### Linked schemas

A schema can declare `external` entity or action types whose definitions live in another schema. Pass those definitions through `linkedSchemas`:

```tsx
<CedarPolicyEditor
  value={policy}
  onChange={setPolicy}
  schema={primarySchema} // declares App::Folder as external
  linkedSchemas={[folderSchema]} // defines App::Folder with name: String
/>
```

With linked schemas, `CedarPolicyEditor` and `CedarJsonEditor` (entities/context) validate against the linked schema and use the linked definitions for completion, hover, and quick-fix verification. `CedarSchemaEditor` uses them for linked-name completion, symbol hover, linked validation, and incomplete-external warnings. Link errors are reported as diagnostics and, where possible, anchored to the relevant reference or declaration.

In `schema` mode, `CedarJsonEditor` links the edited JSON schema with `linkedSchemas`: external definitions are resolved for validation and hover, link errors are reported, and unresolved externals produce incomplete-schema warnings anchored to their declarations. Schema-mode completion remains current-document-only; a linked-only type or action must be declared `external` in the current schema before it can be referenced.

### Schema input

The `schema` prop accepts a raw Cedar schema string or a typed wrapper:

```ts
export type SchemaInput =
  | string
  | { type: 'cedarJson'; value: string }
  | { type: 'cedarFormat'; value: string };
```

- `cedarJson` — a schema in Cedar JSON format, parsed strictly as JSON. It must be a JSON object.
- `cedarFormat` — a schema in the Cedar schema language, always treated as Cedar text.
- A raw string whose trimmed text starts with `{` or `[` is treated as JSON; otherwise it is treated as Cedar schema language. `null`/`undefined` mean no schema; an empty string is a valid empty schema.

Schema errors are reported before content errors, at line 1, column 1, with a `Schema:` prefix.

### `useCedar`

`useCedar` exposes worker-backed operations to components inside `CedarProvider`:

```tsx
import { useCedar } from '@gomodb/cedar-monaco-editor';

function CheckPolicy({ policy }: { policy: string }) {
  const { validate, format, parse, linkSchemas, schemaCompleteness, isReady, error, retry } =
    useCedar();

  async function check() {
    const result = await validate(policy, schema, [linkedSchema]);
    if (!result.success) console.log(result.errors);
  }

  return <button onClick={check}>Check</button>;
}
```

| Return | Description |
| --- | --- |
| `validate(policy, schema?, linkedSchemas?)` | Validates a policy; resolves to `{ success, errors }`. |
| `format(policy)` | Formats a policy; resolves to `{ success, formatted }`. |
| `parse(policy)` | Parses a policy and reports syntax errors; resolves to `{ success, errors }`. |
| `linkSchemas(schemas)` | Links schemas; resolves to a result with `success`, the linked `schema`, `complete`, external lists, `errors`, and optional `issues`. |
| `schemaCompleteness(schema)` | Reports completeness and external entity/action lists. |
| `isReady` / `error` | Worker readiness and the current worker error. |
| `cedarVersion` | Version of the loaded Cedar WASM. |
| `retry()` | Recovers from a failed or timed-out worker without remounting the provider. |

All operations are asynchronous. If the worker cannot initialize, operations fail open with error results and `useCedar().error` is set. Call `retry()` or remount `CedarProvider` to recover. `useCedar` must be used inside a provider.

### `CedarClient` and `SchemaRegistry` (non-React)

For server-side validation, schema linking, or any non-React consumer, use the framework-neutral entry:

```ts
import { CedarClient } from '@gomodb/cedar-monaco-editor/core';

const client = new CedarClient({ workerFactory });
await client.connect();

const diagnostics = await client.validatePolicy(policy, primarySchema, [linkedSchema]);
const linked = await client.linkSchemas([primarySchema, linkedSchema]);
const completeness = await client.schemaCompleteness(primarySchema);

client.dispose();
```

`CedarClient` owns one Cedar worker and a `SchemaRegistry` for content-addressed schema resolution and caching. `CedarProvider` creates one internally and shares it with its editors and `useCedar`. The standalone `linkSchemas` and `schemaCompleteness` helpers from `./core` also accept `{ client }` so multiple calls can share a client.

### Diagnostics

`onValidate` receives `CedarEditorDiagnostic[]`:

```ts
interface CedarEditorDiagnostic {
  message: string;
  severity: 'error' | 'warning' | 'info';
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}
```

### Package entries

The package is ESM-only:

```ts
import { CedarProvider, CedarPolicyEditor } from '@gomodb/cedar-monaco-editor';
import { CedarProvider, useCedar } from '@gomodb/cedar-monaco-editor/react';
import { CedarClient, linkSchemas } from '@gomodb/cedar-monaco-editor/core';
import CedarWorker from '@gomodb/cedar-monaco-editor/workers/cedar.worker?worker';
```

| Import | Contents |
| --- | --- |
| `@gomodb/cedar-monaco-editor` | Full backward-compatible API. |
| `@gomodb/cedar-monaco-editor/react` | `CedarProvider`, the three editors, `useCedar`, `registerCedarLanguages`, editor types, and shared types. |
| `@gomodb/cedar-monaco-editor/core` | `CedarClient`, `SchemaRegistry`, `linkSchemas`, `schemaCompleteness`, schema types, and `VERSION`; no React or Monaco runtime. |
| `@gomodb/cedar-monaco-editor/workers/*` | The prebuilt `cedar.worker` entry. |

`CedarProvider` registers the Cedar languages and providers it needs. Calling `registerCedarLanguages(monaco)` manually is optional if you use the provider.

## Configuration

### Bundlers

The setup above uses Vite's `?worker` imports. The complete working setup is in [`examples/basic/src/monaco.ts`](./examples/basic/src/monaco.ts). With other bundlers, build Monaco's editor and JSON workers plus `@gomodb/cedar-monaco-editor/workers/cedar.worker` using your bundler's worker syntax, and supply a `workerFactory` that creates the Cedar worker.

- **Vite** — the example configuration works as shown; deduplicate `monaco-editor`, `react`, and `react-dom` when the package is consumed from a workspace.
- **Next.js App Router** — keep Monaco and the worker setup in a client component loaded with `next/dynamic` (`ssr: false`). See [`examples/frameworks/nextjs`](./examples/frameworks/nextjs).
- **Webpack 5** — use Webpack's worker support for the Monaco and Cedar workers. See [`examples/frameworks/webpack`](./examples/frameworks/webpack).

`CedarJsonEditor` requires Monaco's JSON language feature (`monaco-editor/languages/features/json/register`) and JSON worker; the package never imports them for you. Its diagnostics come from the Cedar worker, so disable Monaco's built-in JSON validation.

### SSR and Next.js

Editors render loading placeholders during server rendering, and `CedarProvider` creates no worker, editor, or language registration on the server. Keep Monaco and `CedarWorker` imports in client-only code. For Next.js App Router, load the component that imports Monaco with `next/dynamic` and `ssr: false`.

### Worker failures and recovery

Worker initialization and individual requests are bounded by `initTimeoutMs` and `requestTimeoutMs` (both default to 10 seconds; `0` disables the request timeout). If initialization fails, operations fail open: validation reports no diagnostics, formatting returns the input unchanged, and `useCedar().error` is set. Call `retry()` or remount the provider to recover. A timed-out request fails open while other requests continue; repeated request timeouts restart the worker automatically.

## Compatibility and Limitations

### Known limitations

- **JSON editing** — primitive literal templates (`""`, `0`, `true`/`false`) are offered outside string literals; arbitrary string content is not enumerated. JSON action/`memberOf` hover and plain JSON hover are not provided. Schema-mode completion stays current-document-only, so linked-only declarations are not suggested unless declared `external` in the current document. Schema enum-value completion and annotation suggestions are not available. JSON and schema quick fixes are structural only.
- **Policy editing** — UID equality/membership tests do not narrow types, and action clauses are not narrowed in expressions. `getTag` completion requires a matching `hasTag` guard and a single common tag type; `hasTag` is available for any entity. Unknown actions and empty action groups produce no attribute suggestions.
- **Schema editing** — without `linkedSchemas`, validation, completion, and hover are current-document-only. Symbol hover requires a parseable schema. External declarations with no matching definition remain incomplete-schema errors. The schema editor does not provide `namespace` name completion or annotation-value suggestions.
- **API** — `useCedar` does not expose schema validation or `describeSchema`; use `CedarClient` for `validateSchema`. Cedar WASM warnings are not surfaced, request/action validation is unavailable in cedar-wasm 4.16, and there is no schema formatter or JSON-to-Cedar-text conversion.
- **Compatibility** — React 19.2+, Monaco 0.58, and cedar-wasm 4.16 are the supported minimums. React Compiler is not enabled for this package. The package is ESM-only and requires a bundler that supports Web Workers and WebAssembly.

### Upgrading to 0.7.0

- **JSON schema mode is namespace-map-only.** Wrap the root namespace in `{"": {...}}`; unwrapped root schemas are no longer supported.
- **`additionalAttributes` is no longer offered** in completion, hover, or docs; cedar-wasm accepts only `false`.
- **Entity ID completion and hover apply only at valid entity-UID positions** (`==`, `in`, UID lists, and expressions), not after `is`.
- **Policy validation matches Cedar's scope semantics.** `action ==` matches exactly; `action in` and unconstrained scopes use request-applicable actions; unknown actions yield no attribute suggestions; tags follow the guard rules described above.
- **Linked schemas use validation-safe linking.** Validation receives the linked schema; merged display common types are used only for hover and completion. In 0.7.0, JSON schema mode ignored `linkedSchemas`; current `main` links the edited JSON schema with `linkedSchemas` and emits incomplete-external warnings.

For changes from earlier releases, see [CHANGELOG.md](./CHANGELOG.md).

### Migrating from the upstream package

This fork is API-compatible with the upstream 0.5.0 line and is published under the `@gomodb` scope.

```bash
pnpm remove @cedar-policy/cedar-monaco-editor
pnpm add @gomodb/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm
```

Update imports and the worker subpath from `@cedar-policy/cedar-monaco-editor` to `@gomodb/cedar-monaco-editor`, and keep `@cedar-policy/cedar-wasm` unchanged. Remove the upstream editor package rather than installing both, so your bundler does not include duplicate components or workers.

## Example

A complete working example is in [`examples/basic`](./examples/basic). It includes the main Policy, Schema, Entities, and Context tabs, a Linked Schemas page with Policy, Entities, Schema, and JSON Schema views, a React 19 `<Activity>` demo at `/activity.html`, and the full Monaco and worker setup.

```bash
pnpm install
pnpm build
pnpm --dir examples/basic dev
```

The example consumes the local package build, so run `pnpm build` first. Framework smoke fixtures live in [`examples/frameworks`](./examples/frameworks) for Next.js App Router/Turbopack and Webpack 5.

## Development

The repository uses Node 24 and pnpm 12.30.1+. Run `pnpm install` once at the repository root; the workspace includes the example and framework fixtures.

```bash
pnpm test               # unit tests
pnpm typecheck          # TypeScript check
pnpm lint               # ESLint (zero warnings)
pnpm format:check       # Prettier check
pnpm build              # build library entries, worker, and declarations
pnpm check:size         # library size budgets
pnpm check:package      # built package exports and SSR rendering
pnpm check:publint      # package metadata and exports
pnpm check:types        # published types
pnpm test:e2e           # Chromium browser tests
```

Browser tests use Playwright. See `package.json` for the full set of verification, framework, production, and cross-browser scripts.

Contributions are welcome. Please run the checks above before opening a pull request, and keep new behavior covered by tests.

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
