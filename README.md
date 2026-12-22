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
| `monaco-editor` | `^0.52.0` |
| `@cedar-policy/cedar-wasm` | `^4.9.0` |

`@monaco-editor/react` and `@monaco-editor/loader` are **not** dependencies or peer dependencies of this package — do not install them for this package. See [Migrating from `@monaco-editor/react`](#migrating-from-monaco-editorreact) if you are upgrading.

`monaco-editor` and `@cedar-policy/cedar-wasm` are peer dependencies so your bundler can deduplicate them and so you control their versions. The Cedar WASM module is not bundled into this package; see [Bundler Configuration](#bundler-configuration) for the required WASM setup.

## Setup

Monaco is not loaded from a CDN, and neither Monaco's built-in workers nor the Cedar workers are wired up automatically. Before mounting any editor:

1. Point `self.MonacoEnvironment` at your locally bundled Monaco editor and JSON workers.
2. Bundle the Cedar workers with your bundler and pass factory functions to `configureCedarEditors`.
3. Optionally pass your local `monaco` instance so your app and the package share one Monaco instance.

```tsx
// main.tsx — run once before rendering any editor
import * as monaco from 'monaco-editor';
import { configureCedarEditors } from '@cedar-policy/cedar-monaco-editor';

// Monaco's built-in workers — bundled locally, never loaded from a CDN.
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';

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
  monaco, // optional — omit to use the package's peer `monaco-editor` import
  policyWorkerFactory: () => new CedarPolicyWorker(),
  schemaWorkerFactory: () => new CedarSchemaWorker(),
  jsonWorkerFactory: () => new CedarJsonWorker(),
});
```

- Call `configureCedarEditors` once at startup, before rendering editors. Passing `monaco` is optional: when omitted, the internal adapter dynamically imports the `monaco-editor` peer and registers the Cedar languages and formatter lazily. When provided, Cedar languages and the formatting provider are registered immediately.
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

This package ships both ESM (`.js`) and CommonJS (`.cjs`) builds, resolved automatically via the `exports` map:

- `import { CedarPolicyEditor } from '@cedar-policy/cedar-monaco-editor'` — ESM
- `const { CedarPolicyEditor } = require('@cedar-policy/cedar-monaco-editor')` — CommonJS

Note: `@cedar-policy/cedar-wasm` itself is ESM-only and uses top-level await. The `useCedar` hook and the workers load it via dynamic `import()`, which works in both ESM and CommonJS consumer code at runtime, but your bundler must support WebAssembly and top-level await (see [Bundler Configuration](#bundler-configuration)).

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
| `monaco` | `typeof import('monaco-editor')` | No | Local Monaco instance to use. When omitted, the package's internal adapter dynamically imports the `monaco-editor` peer. When provided, Cedar languages and the formatting provider are registered immediately. |
| `policyWorkerFactory` | `() => Worker` | For policy validation and formatting | Creates a fresh Cedar policy worker for `CedarPolicyEditor` on each mount. |
| `schemaWorkerFactory` | `() => Worker` | For schema validation | Creates a fresh Cedar schema worker for `CedarSchemaEditor` on each mount. |
| `jsonWorkerFactory` | `() => Worker` | For JSON validation | Creates a fresh Cedar JSON validation worker for `CedarJsonEditor` on each mount. |

Each factory must return a new `Worker` every time it is called. The components tear down and recreate their workers on unmount, StrictMode remounts, and React 19 `<Activity>` hide/show cycles, so a shared or terminated worker cannot be reused. The `CedarMonacoConfig` and `WorkerFactory` types are exported for TypeScript consumers.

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
const { validate, format, parse, cedarVersion, isReady } = useCedar();
```

| Return | Type | Description |
| --- | --- | --- |
| `isReady` | `boolean` | `true` once the WASM module has loaded |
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

Registers the `cedar` and `cedarschema` Monaco languages and tokenizers. `configureCedarEditors` does this automatically for the Monaco instance it receives, so calling this directly is optional.

```ts
import { registerCedarLanguages } from '@cedar-policy/cedar-monaco-editor';

registerCedarLanguages(monaco);
```

## Bundler Configuration

### Vite

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';

export default defineConfig({
  plugins: [react(), wasm(), topLevelAwait()],
  resolve: {
    // Deduplicate when consuming the package through a local file: link
    // (for example the repo's examples/basic app); harmless otherwise.
    dedupe: ['monaco-editor', 'react', 'react-dom'],
  },
  optimizeDeps: {
    include: ['monaco-editor'],
  },
  worker: {
    format: 'es',
    // The Cedar workers import @cedar-policy/cedar-wasm (WASM + top-level await).
    plugins: () => [wasm(), topLevelAwait()],
  },
});
```

The `resolve.dedupe` entry matters when the package is linked locally with `file:` in a monorepo or workspace (as `examples/basic` is with `file:../../`): the app and the repository root can each provide `monaco-editor` and React, and Vite would otherwise bundle two copies. Deduplicating `monaco-editor`, `react`, and `react-dom` makes the app and the package share one instance.

### Webpack 5

```js
// webpack.config.js
module.exports = {
  experiments: {
    asyncWebAssembly: true,
    topLevelAwait: true,
  },
  module: {
    rules: [
      {
        test: /\.wasm$/,
        type: 'webassembly/async',
      },
    ],
  },
};
```

The config above covers the WASM requirements. You must also serve Monaco's editor and JSON workers and the Cedar workers using your bundler's worker support, and pass the corresponding Cedar factories to `configureCedarEditors` (see [Setup](#setup)).

## Migrating from `@monaco-editor/react`

Version 0.4.0 replaces the `@monaco-editor/react` wrapper with a self-owned thin adapter around `monaco-editor` and adds React 19 support.

1. **Remove the wrapper.** Run `npm uninstall @monaco-editor/react` (and remove `@monaco-editor/loader` too if you installed it directly). Neither package is a dependency or peer dependency anymore. Keep `monaco-editor` and `@cedar-policy/cedar-wasm` installed.
2. **Delete `loader.config(...)` calls.** The package no longer uses `@monaco-editor/loader`. Passing your local Monaco instance is now optional via `configureCedarEditors({ monaco })`; if you omit it, the package imports the `monaco-editor` peer.
3. **Configure local Monaco workers.** `@monaco-editor/react` could load Monaco from a CDN automatically. That no longer happens: Monaco is always your local `monaco-editor` dependency. Configure `self.MonacoEnvironment` for Monaco's editor and JSON workers as shown in [Setup](#setup).
4. **Register your Cedar worker factories.** Call `configureCedarEditors` with `policyWorkerFactory`, `schemaWorkerFactory`, and `jsonWorkerFactory`; validation and formatting rely on them.
5. **Update React versions if needed.** `react` and `react-dom` peer ranges are now `^18.2.0 || ^19.0.0`. Existing React 18 apps only need the wrapper removal and worker setup; React 19 apps are supported, including StrictMode and `<Activity>`.

## Example

A full working example is in [`examples/basic`](./examples/basic). It uses local Monaco workers and the package's worker subpath imports, and runs with React 19 and StrictMode. It also includes a React 19 `<Activity>` demo at `examples/basic/activity.html` (served at `/activity.html` in dev and included in the example's multi-page production build). Because the example consumes the package through a local `file:../../` link, its `vite.config.ts` sets `resolve.dedupe: ['monaco-editor', 'react', 'react-dom']` so the app and the package share one copy of Monaco and React (see [Bundler Configuration](#bundler-configuration)).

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

## Testing

```bash
npm test            # Vitest unit/component tests
npm run typecheck   # TypeScript check
npm run build       # ESM/CJS bundles, workers, and declarations
```

`npm run build` emits ESM and CommonJS bundles and the Cedar workers, and generates TypeScript declarations using `tsconfig.build.json`. That config excludes `src/__tests__`, so test declarations are not published in `dist`.

Browser E2E tests use Playwright and live in [`e2e/`](./e2e). They cover the example app in Chromium (real Monaco rendering, Cedar worker diagnostics, editing invalid policy content, tab switching, and both sample schema modes) and the React 19 `<Activity>` demo page. The Activity demo at `examples/basic/activity.html` hides and shows the policy editor inside React 19 `<Activity>`; hiding runs effect cleanups (disposing the Monaco editor and terminating the Cedar worker), showing recreates the editor and reconnects the worker, and the invalid policy and its validation errors survive the round trip. On React 18, where `<Activity>` is not available, the demo falls back to unmounting the editor while hidden.

Make sure the library is built and the example dependencies are installed (see [Example](#example)), and install Chromium for Playwright if you have not already:

```bash
npm ci
npm run build
(cd examples/basic && npm ci)
npx playwright install chromium   # or run with PLAYWRIGHT_CHANNEL=chrome to use system Chrome
npm run test:e2e
```

Playwright starts the example's Vite dev server automatically, so you do not need to run `npm run dev` yourself and the example production build is not required for E2E. See `playwright.config.ts` for the browser and server setup. CI runs unit tests, the package build, and the example `typecheck`/`build` on React 18.3.1 and React 19.x. On the React 19.x leg only, CI installs bundled Chromium and runs the Playwright E2E suite after the package and example builds.

## Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Run `npm run typecheck`, `npm test`, and `npm run build` to verify
5. If you touched the example, run `npm run typecheck` and `npm run build` in `examples/basic`
6. Run `npm run test:e2e` if you touched the example, workers, or React 19 `<Activity>` behavior (see [Testing](#testing))
7. Submit a pull request

CI runs the test, build, and example checks against React 18.3.1 and React 19.x, with browser E2E on the React 19.x leg.

## License

[Apache-2.0](./LICENSE)
