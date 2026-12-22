# @cedar-policy/cedar-monaco-editor

[![npm version](https://img.shields.io/npm/v/@cedar-policy/cedar-monaco-editor.svg)](https://www.npmjs.com/package/@cedar-policy/cedar-monaco-editor)
[![license](https://img.shields.io/npm/l/@cedar-policy/cedar-monaco-editor.svg)](https://github.com/cedar-policy/cedar-monaco-editor/blob/main/LICENSE)

React components for editing [Cedar](https://www.cedarpolicy.com/) policies, schemas, and context using [Monaco Editor](https://microsoft.github.io/monaco-editor/). The package includes its own thin adapter around `monaco-editor`; no third-party React Monaco wrapper is required.

## Features

- **CedarPolicyEditor** — Edit Cedar policies with syntax highlighting, schema-aware validation, diagnostics, and formatting
- **CedarSchemaEditor** — Edit Cedar schemas with syntax highlighting and validation
- **CedarJsonEditor** — Edit Cedar entities and authorization context as JSON with Cedar-aware validation
- **useCedar hook** — Programmatic access to Cedar WASM for validation, formatting, and parsing
- **Language registration** — Cedar and Cedar schema monarch tokenizers for Monaco
- **Web Worker architecture** — Validation, formatting, and JSON diagnostics run off the main thread in dedicated workers over a small request/response message protocol
- **Production-safe WASM** — workers and `useCedar` load `@cedar-policy/cedar-wasm/web` and await its initializer explicitly, so Vite 8/Rolldown production tree-shaking cannot drop Cedar WASM initialization
- **Tree-shakeable Monaco 0.58** — imports only the Monaco editor core, editor features, and JSON language feature, so production bundles omit the unused TypeScript/CSS/HTML language services and workers
- **React 18 & 19** — Supports React 18.2+ and 19.x; the owned Monaco adapter handles StrictMode double-mounts and React 19 `<Activity>` hide/show reconnects without leaking editors or models
- **SSR-safe** — Components render a sized placeholder on the server and initialize Monaco only in the browser
- **Loading and error feedback** — Shows a loading placeholder while Monaco initializes and an error state plus optional `onError` callback if initialization fails

## Installation

```bash
npm install @cedar-policy/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm
```

The following peer dependencies are required. `react` and `react-dom` are normally already installed in your app.

| Peer dependency | Version range |
| --- | --- |
| `react` | `^18.2.0 \|\| ^19.0.0` |
| `react-dom` | `^18.2.0 \|\| ^19.0.0` |
| `monaco-editor` | `^0.58.0` |
| `@cedar-policy/cedar-wasm` | `^4.16.0` |

`@cedar-policy/cedar-wasm` ^4.16.0 is the minimum supported version: 4.16.0 fixes GHSA-c33x-vcv4-vg3g. With this range, `npm audit --omit=dev` reports 0 vulnerabilities.

`@monaco-editor/react` and `@monaco-editor/loader` are **not** dependencies or peer dependencies of this package — do not install them for this package. See [Migrating from `@monaco-editor/react`](#migrating-from-monaco-editorreact) if you are upgrading.

`monaco-editor` and `@cedar-policy/cedar-wasm` are peer dependencies so your bundler can deduplicate them and so you control their versions. The Cedar WASM module is not bundled into this package; see [Bundler Configuration](#bundler-configuration) for Vite/Webpack and WASM loading notes.

## Requirements

- **Runtime**: React 18.2+ or 19.x, `monaco-editor` ^0.58.0, and `@cedar-policy/cedar-wasm` ^4.16.0 (peer dependencies); the package is ESM-only (see [Module Formats](#module-formats)); plus a bundler that supports Web Workers and WebAssembly assets. The example and E2E suite use Vite 8.4.5; see [Bundler Configuration](#bundler-configuration) for Vite 5 compatibility.
- **Repository toolchain**: Vite 8.4.5 (root + example), Vitest 5.1.2, TypeScript 7.1.2 (root + example), and `@vitejs/plugin-react` 6.3.1 (example). Node `^22.12.0 || ^24.0.0 || >=26.0.0` is required by Vitest 5.1.2; Vite 8.4.5 alone supports `^20.19.0 || >=22.12.0`. CI and the current development environment use Node 24. The package itself declares no Node `engines` constraint, so consumers only need a Node version supported by their own build tooling.

## Setup

Monaco is not loaded from a CDN, and neither Monaco's built-in workers nor the Cedar workers are wired up automatically. Before mounting any editor:

1. Point `self.MonacoEnvironment` at your locally bundled Monaco editor and JSON workers.
2. Bundle the Cedar workers with your bundler and pass factory functions to `configureCedarEditors`.
3. Optionally pass your local `monaco` instance so your app and the package share one Monaco instance.

```tsx
// main.tsx — run once before rendering any editor
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/features/json/register';
import { configureCedarEditors } from '@cedar-policy/cedar-monaco-editor';

// Monaco's built-in workers — bundled locally, never loaded from a CDN.
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'json') return new jsonWorker();
    return new editorWorker();
  },
};

// Cedar workers — Vite's `?worker` suffix bundles each worker entry.
import CedarPolicyWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-policy.worker?worker';
import CedarSchemaWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-schema.worker?worker';
import CedarJsonWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar-json.worker?worker';

configureCedarEditors({
  monaco, // optional — omit to let the package load its tree-shaken Monaco entries
  policyWorkerFactory: () => new CedarPolicyWorker(),
  schemaWorkerFactory: () => new CedarSchemaWorker(),
  jsonWorkerFactory: () => new CedarJsonWorker(),
});
```

- Call `configureCedarEditors` once at startup, before rendering editors. Passing `monaco` is optional: when omitted, the internal adapter dynamically imports the tree-shakeable `monaco-editor/editor`, `monaco-editor/features/register.all`, and `monaco-editor/languages/features/json/register` entries (not the root `monaco-editor` entry) and registers the Cedar languages and formatter lazily. When provided, Cedar languages and the formatting provider are registered immediately. The committed fallback demo at [`examples/basic/fallback.html`](./examples/basic/fallback.html) exercises this path without importing or passing Monaco.
- Import Monaco through those subpaths rather than the root `monaco-editor` entry. The root entry includes every language definition plus the TypeScript, CSS, and HTML language services and workers; the tree-shaken imports keep the production bundle small (see [Monaco 0.58 bundle profile](#monaco-058-bundle-profile)). Importing the root entry still works, but the bundle is much larger.
- `monaco-editor` 0.58 exposes these entries (including the worker files) through its package `exports` map; the old `monaco-editor/esm/vs/...` worker paths no longer apply (see [Upgrading to 0.5.0](#upgrading-to-050)).
- The Cedar worker factories are required for validation, diagnostics, and (for the policy editor) formatting. Configure a factory for every editor you mount; omitting one causes the corresponding editor to fail when it tries to create its worker.
- Each factory must return a fresh `Worker` on every call (as `() => new CedarPolicyWorker()` does). Workers are torn down and recreated on unmount, React StrictMode double-mounts, and React 19 `<Activity>` hide/show cycles; returning a shared or already-terminated worker will break validation and formatting after a remount.
- Worker initialization is bounded: if a worker does not acknowledge initialization within 10 seconds, or reports an error or `ready: false`, the editor fails open. Pending and later validation calls resolve with no diagnostics and formatting resolves to `null` instead of hanging. On the 10-second timeout, the worker is terminated and a warning is logged.
- `self.MonacoEnvironment` must be configured for Monaco's editor and JSON workers even if you omit `monaco` from `configureCedarEditors`.
- The `?worker` import syntax above is Vite-specific. With other bundlers, build the worker entries with your bundler's worker support and pass factories that construct them (for example, `new Worker(new URL(...), { type: 'module' })`).

The Cedar workers are plain Web Workers that communicate over a small custom request/response protocol (`init` → `init-response`, `validate` → `validate-response`, and for policy `format` → `format-response` with request ids). No LSP client or `monaco-languageclient` layer is involved.

A complete working setup lives in [`examples/basic/src/main.tsx`](./examples/basic/src/main.tsx).

## Quick Start

With [Setup](#setup) complete:

```tsx
import { useState } from 'react';
import { CedarPolicyEditor } from '@cedar-policy/cedar-monaco-editor';

function App() {
  const [policy, setPolicy] = useState(`permit(
  principal,
  action == Action::"ReadDocument",
  resource
);`);

  return (
    <CedarPolicyEditor
      value={policy}
      onChange={setPolicy}
      height="400px"
    />
  );
}
```

## Module Formats

This package is **ESM-only**. It ships a single ESM library build (`dist/cedar-monaco-editor.js`) plus prebuilt ESM worker entries (`dist/workers/*.js`), sets `"type": "module"`, and its root export exposes only `types` and `import` (no `require`):

```ts
import { CedarPolicyEditor } from '@cedar-policy/cedar-monaco-editor';
```

CommonJS consumption is **not supported**: there is no `require` export or `.cjs` artifact, so `require('@cedar-policy/cedar-monaco-editor')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` (a 0.5.0 breaking change; see [Upgrading to 0.5.0](#upgrading-to-050)). Use ESM `import` from native Node ESM or an ESM-aware bundler such as Vite.

Note: `@cedar-policy/cedar-wasm` is ESM-only and ships multiple entry points. The `useCedar` hook and the Cedar workers dynamically import `@cedar-policy/cedar-wasm/web` and await its default initializer (`await mod.default()`) before using any Cedar API. That dynamic import runs in ESM consumer code, and the package does not rely on top-level await; your bundler must support WebAssembly assets (see [Bundler Configuration](#bundler-configuration)).

## API Reference

### configureCedarEditors

Configures the Monaco instance and Cedar worker factories used by the editor components. Call it once at startup, before mounting editors.

```ts
import { configureCedarEditors } from '@cedar-policy/cedar-monaco-editor';

configureCedarEditors({
  monaco,
  policyWorkerFactory: () => new CedarPolicyWorker(),
  schemaWorkerFactory: () => new CedarSchemaWorker(),
  jsonWorkerFactory: () => new CedarJsonWorker(),
});
```

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `monaco` | `MonacoApi` | No | Local Monaco instance to use (see [`MonacoApi`](#monacoapi)). When omitted, the package's internal adapter dynamically imports the tree-shakeable `monaco-editor/editor`, `monaco-editor/features/register.all`, and `monaco-editor/languages/features/json/register` entries. When provided, Cedar languages and the formatting provider are registered immediately. |
| `policyWorkerFactory` | `() => Worker` | For policy validation and formatting | Creates a fresh Cedar policy worker for `CedarPolicyEditor` on each mount. |
| `schemaWorkerFactory` | `() => Worker` | For schema validation | Creates a fresh Cedar schema worker for `CedarSchemaEditor` on each mount. |
| `jsonWorkerFactory` | `() => Worker` | For JSON validation | Creates a fresh Cedar JSON validation worker for `CedarJsonEditor` on each mount. |

Each factory must return a new `Worker` every time it is called. The components tear down and recreate their workers on unmount, StrictMode remounts, and React 19 `<Activity>` hide/show cycles, so a shared or terminated worker cannot be reused. The `CedarMonacoConfig`, `WorkerFactory`, and `MonacoApi` types are exported for TypeScript consumers.

### MonacoApi

`monaco` accepts `MonacoApi`, the subset of the Monaco API this package uses:

```ts
import type { editor, languages } from 'monaco-editor';

export interface MonacoApi {
  readonly editor: typeof editor;
  readonly languages: typeof languages;
}
```

The tree-shakeable `monaco-editor/editor` namespace, the full `monaco-editor` namespace, and a custom subset bundle are all structurally compatible with `MonacoApi`. Consumers who annotate their Monaco instance or wrap `configureCedarEditors` can import the type from the package:

```ts
import type { MonacoApi } from '@cedar-policy/cedar-monaco-editor';
```

### CedarPolicyEditor

Editor for the Cedar policy language with worker-based validation and diagnostics. Also registers a Monaco document formatting provider backed by the policy worker (for example, `Shift+Alt+F`).

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | Policy source text (required) |
| `onChange` | `(value: string) => void` | — | Called when the editor content changes |
| `schema` | `SchemaInput` | — | Cedar schema for schema-aware validation (see [`SchemaInput`](#schemainput)) |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation |
| `onError` | `(error: unknown) => void` | — | Called with the error if Monaco fails to load or initialize |
| `theme` | `string` | `'vs'` | Monaco theme name |
| `height` | `string \| number` | `'400px'` | Editor height |
| `options` | `Record<string, unknown>` | — | Additional Monaco editor options |

### CedarSchemaEditor

Editor for the Cedar schema language with worker-based validation and diagnostics.

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | Schema source text (required) |
| `onChange` | `(value: string) => void` | — | Called when the editor content changes |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation |
| `onError` | `(error: unknown) => void` | — | Called with the error if Monaco fails to load or initialize |
| `theme` | `string` | `'vs'` | Monaco theme name |
| `height` | `string \| number` | `'400px'` | Editor height |
| `options` | `Record<string, unknown>` | — | Additional Monaco editor options |

### CedarJsonEditor

JSON editor with Cedar-aware validation for entities and context.

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | JSON source text (required) |
| `onChange` | `(value: string) => void` | — | Called when the editor content changes |
| `mode` | `CedarJsonEditorMode` | — | Validation mode (required) |
| `schema` | `SchemaInput` | — | Cedar schema for schema-aware validation (see [`SchemaInput`](#schemainput)) |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation |
| `onError` | `(error: unknown) => void` | — | Called with the error if Monaco fails to load or initialize |
| `theme` | `string` | `'vs'` | Monaco theme name |
| `height` | `string \| number` | `'400px'` | Editor height |
| `options` | `Record<string, unknown>` | — | Additional Monaco editor options |

`mode` is an object, and the action for context validation is part of the mode:

```ts
export type CedarJsonEditorMode =
  | { type: 'json' }
  | { type: 'schema' }
  | { type: 'entities' }
  | { type: 'context'; action: { actionType: string; id: string } };
```

```tsx
<CedarJsonEditor
  value={context}
  onChange={setContext}
  mode={{ type: 'context', action: { actionType: 'App::Action', id: 'read' } }}
  schema={{ type: 'cedarJson', value: schemaJson }}
  onValidate={setDiagnostics}
/>
```

### Loading and error states

All three editors share the same loading and error behavior:

- While Monaco loads and until the editor is ready, a status overlay (`role="status"`) displays `Loading editor…`. Server-side rendering emits the same sized container and status placeholder without loading Monaco or creating workers.
- If Monaco fails to load or initialize, the editor shows `Failed to load editor.` (`role="alert"`), logs the error, disposes any partially created model, and calls `onError` with the error.
- Worker failures — worker error events, an init response with `ready: false`, or no init response within 10 seconds — fail open instead of surfacing through `onError`: validation resolves with no diagnostics and formatting resolves to `null`. On timeout, a warning is logged and the worker is terminated.

### SchemaInput

The `schema` prop on `CedarPolicyEditor` and `CedarJsonEditor` accepts a raw Cedar schema string or a typed wrapper:

```ts
export type SchemaInput =
  | string
  | { type: 'cedarJson'; value: string }
  | { type: 'cedarFormat'; value: string };
```

- `cedarJson` — a Cedar schema written in JSON format
- `cedarFormat` — a Cedar schema written in the Cedar schema language format

### useCedar

Hook providing direct access to Cedar WASM operations.

```tsx
const { validate, format, parse, cedarVersion, isReady, error } = useCedar();
```

`useCedar` dynamically imports `@cedar-policy/cedar-wasm/web` and awaits its default initializer; `isReady` becomes `true` only after WASM initialization completes. Initialization failures are caught: `error` is set to an `Error` (and `isReady` stays `false`) instead of producing an unhandled rejection, and `error` is reset to `null` once initialization succeeds.

| Return | Type | Description |
| --- | --- | --- |
| `isReady` | `boolean` | `true` once the WASM module has loaded |
| `error` | `Error \| null` | WASM initialization error, or `null` while loading/after success |
| `cedarVersion` | `string` | Version string of the loaded Cedar WASM |
| `validate` | `(policy: string, schema?: string) => { success: boolean; errors: string[] }` | Validate a policy, optionally against a schema |
| `format` | `(policy: string) => { success: boolean; formatted: string }` | Format a Cedar policy |
| `parse` | `(policy: string) => { success: boolean; errors: string[] }` | Parse a policy and check for syntax errors |

### CedarEditorDiagnostic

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

### registerCedarLanguages

Registers the `cedar` and `cedarschema` Monaco languages and tokenizers. `configureCedarEditors` does this automatically for the Monaco instance it receives, so calling this directly is optional. It accepts the same [`MonacoApi`](#monacoapi) subset.

```ts
import { registerCedarLanguages } from '@cedar-policy/cedar-monaco-editor';

registerCedarLanguages(monaco);
```

## Bundler Configuration

The example app and browser E2E suite are built and tested with Vite 8.4.5 (Rolldown) and `monaco-editor` 0.58's tree-shakeable entry points. Vite 8 resolves the explicit `@cedar-policy/cedar-wasm/web` entry used by this package and handles the `.wasm` asset natively, so `vite-plugin-wasm`, `vite-plugin-top-level-await`, and `worker.plugins` are no longer needed.

### Vite

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Deduplicate when consuming the package through a local file: link
    // (for example the repo's examples/basic app); harmless otherwise.
    dedupe: ['monaco-editor', 'react', 'react-dom'],
  },
  optimizeDeps: {
    // Pre-bundle only the tree-shaken Monaco entries (not the root entry).
    include: [
      'monaco-editor/editor',
      'monaco-editor/features/register.all',
      'monaco-editor/languages/features/json/register',
    ],
  },
  worker: {
    format: 'es',
  },
});
```

Notes:

- The repository's Vite 8 configs use `rolldownOptions` (Vite 8's replacement for `rollupOptions`) and `import.meta.dirname` (replacing `__dirname`).
- The library build externalizes `monaco-editor` and its tree-shakeable subpaths; both the library and worker builds externalize `@cedar-policy/cedar-wasm` and `@cedar-policy/cedar-wasm/web`, so your app's Vite build resolves and bundles one copy of each.
- Keep `optimizeDeps.include` in sync with the tree-shakeable Monaco imports. Listing the root `monaco-editor` entry there (or omitting the subpaths on a cold dev start) pre-bundles every language definition or triggers a runtime re-optimization; the three subpaths above pre-bundle only what the example uses.
- The `resolve.dedupe` entry matters when the package is linked locally with `file:` in a monorepo or workspace (as `examples/basic` is with `file:../../`): the app and the repository root can each provide `monaco-editor` and React, and Vite would otherwise bundle two copies. Deduplicating `monaco-editor`, `react`, and `react-dom` makes the app and the package share one instance.

### Monaco 0.58 bundle profile

`monaco-editor` 0.58 exposes subpath exports. The example (and the library's fallback when `monaco` is omitted) imports only `monaco-editor/editor`, `monaco-editor/features/register.all`, and `monaco-editor/languages/features/json/register` (see [Setup](#setup)). Importing the root `monaco-editor` entry pulls in every language definition plus the TypeScript, CSS, and HTML language services and workers.

Measured on the example production build (`examples/basic/dist`):

| Setup | Files | Raw | Gzip |
| --- | --- | --- | --- |
| `monaco-editor` 0.52.2 baseline (two-page example) | 99 | 8.69 MiB | 2.61 MiB |
| `monaco-editor` 0.58, root entry (two-page example) | 104 | 18.17 MiB | 4.74 MiB |
| `monaco-editor` 0.58, tree-shaken (current three-page example) | 27 | 9.46 MiB | 2.81 MiB |

Initial editor assets on the main example page are about 1.07 MiB gzip versus about 0.89 MiB with 0.52.2 (roughly +190 KiB / +21%): the three-page fallback entry preload plus Monaco 0.58's editor core, CSS, and codicon font growth. Tree-shaking removes unused language services and workers from the deployed output; it does not make the first editor load smaller than 0.52.2.

The 0.52.2 and 0.58 root-entry rows were measured on the earlier two-page example (`index.html` + `activity.html`); the current tree-shaken build adds the fallback demo page. `npm run check:bundle` inspects `examples/basic/dist` after the example build: it reports the total file count, raw size, and gzip size; requires the `editor`, `json`, `cedar-policy`, `cedar-schema`, and `cedar-json` worker bundles; rejects unexpected `ts`, `css`, or `html` workers (or any other unexpected worker); and enforces a budget of 12 MiB raw / 3.2 MiB gzip. CI runs it on both React matrix legs after the example build.

Importing individual editor features instead of `monaco-editor/features/register.all` did not reduce total bundle size while the JSON language feature is installed (the JSON mode pulls in many editor contributions anyway) and makes command palette/format behavior fragile. The all-features entry is the intended setup; the large savings come from omitting the other language definitions and their workers.

Deferring `monaco-editor/languages/features/json/register` was evaluated and not adopted: Monaco 0.58 already lazy-loads `jsonMode` and `json.worker` when the JSON tab opens, and additionally lazy-registering the JSON feature saved only ~0.3–0.7 KiB initially (and nothing in the deployed total) while requiring blocking editor creation because late registration does not work. The static JSON register plus `monaco-editor/features/register.all` setup is retained.

Because the example imports the three Monaco entries statically, Vite may print `INEFFECTIVE_DYNAMIC_IMPORT` warnings for the library's fallback `import()` calls to those same entries. This is expected: the fallback is only used when `monaco` is omitted from `configureCedarEditors`, and the committed fallback demo page exercises it. The emitted bundle is the same tree-shaken build.

### Cedar WASM loading

The package loads `@cedar-policy/cedar-wasm/web` and awaits its default initializer (`await mod.default()`) in each worker and in `useCedar`; you do not need to import the `/web` entry yourself. The `/web` entry is required for Vite 8/Rolldown production builds: the default `@cedar-policy/cedar-wasm` ESM entry initializes WASM through import side effects, but its `sideEffects` field only lists `./snippets/*`, so Rolldown can tree-shake the default entry out of a production bundle. Importing `/web` and awaiting initialization explicitly keeps Cedar WASM reachable and initialized. The production E2E suite (`npm run test:e2e:prod`) asserts that diagnostics come from real Cedar WASM (not a "Cedar wasm not initialized" fallback).

### Vite 5 compatibility

Vite 8 is the tested toolchain, including `monaco-editor` 0.58 and the tree-shakeable imports above.

Before the `monaco-editor` 0.58 upgrade, the explicit `/web` WASM loading had been verified with Vite 5 when both Cedar WASM entry points were excluded from dependency pre-bundling (dev E2E 5/5):

```ts
// vite.config.ts (Vite 5)
export default defineConfig({
  // ...
  optimizeDeps: {
    exclude: ['@cedar-policy/cedar-wasm', '@cedar-policy/cedar-wasm/web'],
  },
});
```

`monaco-editor` 0.58 and its subpath imports have not been retested with Vite 5. If you are still on Vite 5, verify the current package in your setup before relying on it; Vite 8 needs no `optimizeDeps.exclude` entries.

### Webpack 5

Webpack 5 is not exercised by the repository's example or E2E suite; Vite 8 is the tested bundler. The package imports `@cedar-policy/cedar-wasm/web` at runtime and resolves its `.wasm` asset through `new URL(..., import.meta.url)`, so it no longer relies on top-level await or Vite's WASM plugins. It also imports `monaco-editor` through the 0.58 subpath exports, so Webpack must respect the `monaco-editor` `exports` map. If you use Webpack 5, make sure it emits the `.wasm` asset, bundles the Monaco and Cedar worker entries with Webpack's worker support, and passes those workers to `configureCedarEditors`. Verify the production bundle in your app, especially WASM initialization and worker creation.

## Upgrading to 0.5.0

Version 0.5.0 is ESM-only and moves to `monaco-editor` ^0.58.0 and `@cedar-policy/cedar-wasm` ^4.16.0, adopting Monaco's tree-shakeable entry points.

1. **Migrate CommonJS consumers to ESM (breaking).** 0.5.0 no longer ships a CommonJS build or a `require` export. `require('@cedar-policy/cedar-monaco-editor')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`; switch to ESM `import` (native Node ESM or an ESM-aware bundler such as Vite). See [Module Formats](#module-formats).
2. **Upgrade Cedar WASM.** Update `@cedar-policy/cedar-wasm` to `^4.16.0` in your app. The peer range is now `^4.16.0`; 4.16.0 fixes GHSA-c33x-vcv4-vg3g.
3. **Upgrade Monaco.** Update `monaco-editor` to `^0.58.0` in your app. The peer range is now `^0.58.0`; older Monaco versions are no longer supported.
4. **Update Monaco worker imports.** `monaco-editor` 0.58 exposes worker files through package subpath exports:
   - `monaco-editor/esm/vs/editor/editor.worker?worker` → `monaco-editor/editor/editor.worker?worker`
   - `monaco-editor/esm/vs/language/json/json.worker?worker` → `monaco-editor/languages/features/json/json.worker?worker`
5. **Switch to tree-shakeable Monaco imports.** Replace `import * as monaco from 'monaco-editor'` with the imports shown in [Setup](#setup):

   ```ts
   import * as monaco from 'monaco-editor/editor';
   import 'monaco-editor/features/register.all';
   import 'monaco-editor/languages/features/json/register';
   ```

   Importing the root `monaco-editor` entry still works, but it bundles every language definition plus the TypeScript/CSS/HTML services and workers.
6. **Review `configureCedarEditors` typings if you annotate them.** `monaco` is now typed as the exported [`MonacoApi`](#monacoapi) interface (`editor` + `languages`). The tree-shaken `monaco-editor/editor` namespace, the full namespace, and custom subsets are structurally compatible, so no runtime changes are needed.
7. **Fallback when `monaco` is omitted.** The internal adapter now dynamically imports the tree-shaken editor, features, and JSON entries instead of the root `monaco-editor` entry. Passing `monaco` remains optional.

## Migrating from `@monaco-editor/react`

Version 0.4.0 replaces the `@monaco-editor/react` wrapper with a self-owned thin adapter around `monaco-editor` and adds React 19 support.

1. **Remove the wrapper.** Run `npm uninstall @monaco-editor/react` (and remove `@monaco-editor/loader` too if you installed it directly). Neither package is a dependency or peer dependency anymore. Keep `monaco-editor` and `@cedar-policy/cedar-wasm` installed.
2. **Delete `loader.config(...)` calls.** The package no longer uses `@monaco-editor/loader`. Passing your local Monaco instance is now optional via `configureCedarEditors({ monaco })`; if you omit it, the adapter dynamically imports the tree-shakeable `monaco-editor` entries instead of the root entry.
3. **Configure local Monaco workers.** `@monaco-editor/react` could load Monaco from a CDN automatically. That no longer happens: Monaco is always your local `monaco-editor` dependency. Configure `self.MonacoEnvironment` for Monaco's editor and JSON workers as shown in [Setup](#setup).
4. **Register your Cedar worker factories.** Call `configureCedarEditors` with `policyWorkerFactory`, `schemaWorkerFactory`, and `jsonWorkerFactory`; validation and formatting rely on them.
5. **Update React versions if needed.** `react` and `react-dom` peer ranges are now `^18.2.0 || ^19.0.0`. Existing React 18 apps only need the wrapper removal and worker setup; React 19 apps are supported, including StrictMode and `<Activity>`.

## Example

A full working example is in [`examples/basic`](./examples/basic). It uses the tree-shakeable `monaco-editor/editor` entry plus editor and JSON features, local Monaco workers, and the package's worker subpath imports, and runs with React 19 and StrictMode. It also includes:

- a React 19 `<Activity>` demo at `examples/basic/activity.html` (served at `/activity.html`), and
- a fallback demo at `examples/basic/fallback.html` (served at `/fallback.html`) that never imports or passes a Monaco instance, so it exercises the package's tree-shaken fallback loader.

Both pages are included in the example's multi-page production build alongside `index.html`. Because the example consumes the package through a local `file:../../` link, its `vite.config.ts` sets `resolve.dedupe: ['monaco-editor', 'react', 'react-dom']` so the app and the package share one copy of Monaco and React (see [Bundler Configuration](#bundler-configuration)).

The example consumes the local package build, so build the library first:

```bash
# From the repository root
npm ci
npm run build

# Then run the example
cd examples/basic
npm ci
npm run typecheck
npm run dev
```

The example also has a multi-page production build (`index.html`, `activity.html`, and `fallback.html`) and a preview script; the production E2E suite runs against this output:

```bash
npm run build
npm run preview
```

After building, run `npm run check:bundle` from the repository root to validate the emitted worker set and bundle-size budget (see [Testing](#testing)).

## Testing

The repository is developed and tested on Node 24 (CI). Vitest 5.1.2 requires Node `^22.12.0 || ^24.0.0 || >=26.0.0`; Vite 8.4.5 alone supports `^20.19.0 || >=22.12.0`. Use a Node version supported by Vitest when running this repo's tests (see [Requirements](#requirements)).

```bash
npm test            # Vitest unit/component tests (35 tests)
npm run typecheck   # TypeScript 7 check
npm run build       # Vite 8 library/worker builds + declarations
npm run check:package  # built ESM exports + SSR render
```

`npm run build` emits the ESM library bundle and the Cedar workers with Vite 8, and generates TypeScript declarations using `tsconfig.build.json`. That config extends `tsconfig.json` (which sets `rootDir: "src"`) and excludes `src/__tests__`, so test declarations are not published in `dist`.

`npm run check:package` imports the built ESM entry, asserts the package is ESM-only (no `dist/cedar-monaco-editor.cjs` and no `require` export), checks the public exports and `VERSION`, and server-renders each editor placeholder. CI runs the `Check built package ESM SSR` step after the package build on both React matrix legs.

After building the example, `npm run check:bundle` validates the tree-shaken Monaco output: it inspects `examples/basic/dist`, reports total file count/raw/gzip size, requires the `editor`, `json`, `cedar-policy`, `cedar-schema`, and `cedar-json` workers, rejects unexpected `ts`, `css`, `html`, or other workers, and enforces a 12 MiB raw / 3.2 MiB gzip budget. CI runs it on both React matrix legs after the example build.

### Browser E2E

Playwright tests live in [`e2e/`](./e2e) and run in Chromium. Both suites start their own server through Playwright:

- **Dev suite (`npm run test:e2e`, 8 tests)** — `playwright.config.ts` runs the example's Vite dev server on `127.0.0.1:5199` (serving `/`, `/activity.html`, and `/fallback.html`) and ignores `e2e/production/`. It covers real Monaco rendering, Cedar worker diagnostics, editing invalid policy content, tab switching and both sample schema modes, policy formatting via Format Document (`Shift+Alt+F`), JSON-editor diagnostics with the Monaco JSON/editor/Cedar JSON workers, the React 19 `<Activity>` demo, and the fallback demo page.
- **Production suite (`npm run test:e2e:prod`, 3 tests)** — `playwright.prod.config.ts` runs `e2e/production/` against `vite preview` of `examples/basic/dist` on `127.0.0.1:5200`. It requires the example production build. It covers the key production example, Activity hide/show, and fallback-demo flows; asserts that diagnostics come from real Cedar WASM (not a "Cedar wasm not initialized" fallback); and verifies the fallback page loads bundled `editor.worker`/`cedar-policy.worker` with no TS/CSS/HTML workers.

The Activity demo at `examples/basic/activity.html` hides and shows the policy editor inside React 19 `<Activity>`; hiding runs effect cleanups (disposing the Monaco editor and terminating the Cedar worker), showing recreates the editor and reconnects the worker, and the invalid policy and its validation errors survive the round trip. On React 18, where `<Activity>` is not available, the demo falls back to unmounting the editor while hidden.

The fallback demo at `examples/basic/fallback.html` never imports or passes a Monaco instance; it configures only `self.MonacoEnvironment` and the Cedar worker factories. Its dev and production E2E tests assert that the package's tree-shaken fallback loader starts `editor.worker` and `cedar-policy.worker`, reports Cedar diagnostics, and never loads TS/CSS/HTML workers.

Make sure the library is built and the example dependencies are installed (see [Example](#example)), and install Chromium for Playwright if you have not already. The production suite additionally needs the example production build:

```bash
npm ci
npm run build
(cd examples/basic && npm ci)
npx playwright install chromium   # or run with PLAYWRIGHT_CHANNEL=chrome to use system Chrome

npm run test:e2e                  # dev suite (no example production build needed)

(cd examples/basic && npm run build)
npm run check:bundle              # validate emitted workers + bundle budget
npm run test:e2e:prod             # production suite (preview build)
```

See `playwright.config.ts` and `playwright.prod.config.ts` for the browser and server setup. CI runs unit tests, the package build, `npm run check:package`, the example `typecheck`/`build`, and `npm run check:bundle` on React 18.3.1 and React 19.x. On the React 19.x leg only, CI installs bundled Chromium and runs both `npm run test:e2e` and `npm run test:e2e:prod` after the package and example builds.

## Contributing

Contributions are welcome! Node `^22.12.0 || ^24.0.0 || >=26.0.0` is required for the Vitest 5 test suite; CI uses Node 24 (see [Requirements](#requirements)). Please:

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Run `npm run typecheck`, `npm test`, `npm run build`, and `npm run check:package` to verify
5. If you touched the example, run `npm run typecheck` and `npm run build` in `examples/basic`, then `npm run check:bundle` from the repository root
6. Run `npm run test:e2e` if you touched the example, workers, WASM loading, Monaco imports, the fallback loader, or React 19 `<Activity>` behavior; also build the example and run `npm run test:e2e:prod` if you touched WASM loading, build configuration, Monaco imports, the fallback loader, or bundling (see [Testing](#testing))
7. Submit a pull request

CI runs the test, build, package SSR, example, and bundle checks against React 18.3.1 and React 19.x. On the React 19.x leg it also runs the dev and production Playwright E2E suites in Chromium.

## License

[Apache-2.0](./LICENSE)
