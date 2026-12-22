# cedar-monaco-editor — Project Plan

An open-source React component library that provides Monaco-based editors for Cedar policies, schemas, and context/entities. No Amazon internal dependencies — built entirely on open-source packages.

---

## Goals

1. Vend 3 React components: `CedarPolicyEditor`, `CedarSchemaEditor`, `CedarJsonEditor`
2. Use Monaco Editor (not Ace/CloudEditor) as the underlying editor
3. Integrate `@cedar-policy/cedar-wasm` for validation, formatting, and parsing
4. Run Cedar validation, formatting, and JSON validation in Web Workers using a lightweight custom request/response protocol
5. Publish as a single npm package with tree-shakeable ESM output
6. Zero Amazon internal dependencies — fully open-source
7. Support React 18.2+ and 19.x, including StrictMode and React 19 `<Activity>`
8. Build with Vite 8 (Rolldown) and TypeScript 7, and verify production WASM/worker loading with dev and production browser E2E

---

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│ React Application                                            │
│                                                              │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐        │
│  │ CedarPolicy  │  │ CedarSchema  │  │ CedarJson    │        │
│  │ Editor       │  │ Editor       │  │ Editor       │        │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘        │
│         │                 │                 │                │
│         └─────────────────┼─────────────────┘                │
│                           │                                  │
│  ┌────────────────────────┴──────────────────────────────┐   │
│  │ MonacoEditor adapter + useWorkerClient hooks          │   │
│  └──────┬───────────────────────────────┬────────────────┘   │
│         │ postMessage (custom protocol) │ MonacoEnvironment  │
│  ┌──────┴──────────────┐        ┌───────┴────────────────┐   │
│  │ Cedar Web Workers   │        │ Monaco built-in workers│   │
│  │ policy / schema /   │        │ editor + JSON          │   │
│  │ JSON validation     │        └────────────────────────┘   │
│  └──────┬──────────────┘                                     │
│         │                                                    │
│  ┌──────┴──────────────────────────────────────────────┐     │
│  │ @cedar-policy/cedar-wasm/web (validation,           │     │
│  │ formatting, parsing; explicit await init())         │     │
│  └─────────────────────────────────────────────────────┘     │
└──────────────────────────────────────────────────────────────┘
```

For the JSON editor (`CedarJsonEditor`), Monaco's built-in JSON language support handles syntax, and a Web Worker overlays Cedar-specific WASM validation (schema validation, entity validation, context validation).

The React components render an internal thin adapter (`src/components/MonacoEditor.tsx`) instead of a third-party React Monaco wrapper. The adapter uses the `monaco` instance passed to `configureCedarEditors()` when provided, otherwise dynamically imports the `monaco-editor` peer, and owns editor/model lifecycle.

Each Cedar worker and `useCedar` loads `@cedar-policy/cedar-wasm/web` and awaits its default initializer (`await mod.default()`) before using any Cedar API. The `/web` entry is required for Vite 8/Rolldown production builds; see the build decision below.

Workers communicate with the main thread over a small custom request/response protocol (`src/workers/*.protocol.ts`) using messages such as `init` / `init-response`, `validate` / `validate-response`, and `format` / `format-response`. A shared internal worker client (`src/components/useWorkerClient.ts`) owns worker creation, the init handshake (10-second timeout, fail-open), request ids, pending-request fallback, stale-worker guards, and cleanup. There is no LSP layer, `monaco-languageclient`, or `vscode-languageserver*` dependency.

---

## Public API

### configureCedarEditors

Called once at startup, before mounting editors. Accepts an optional local Monaco instance and the Cedar worker factories used for validation and formatting. Worker factories are required at runtime for validation and formatting; `monaco` is optional because the adapter can import the `monaco-editor` peer itself.

```ts
configureCedarEditors({
  monaco, // optional — falls back to the peer monaco-editor import
  policyWorkerFactory: () => new CedarPolicyWorker(),
  schemaWorkerFactory: () => new CedarSchemaWorker(),
  jsonWorkerFactory: () => new CedarJsonWorker(),
});
```

Each factory must return a fresh `Worker` on every call. Workers are torn down and recreated on unmount, React StrictMode remounts, and React 19 `<Activity>` hide/show cycles, so factories must not return a shared or already-terminated worker.

### CedarPolicyEditor

```tsx
<CedarPolicyEditor
  value={policyText}
  onChange={setPolicyText}
  schema={schemaJson}             // optional — string or { type: 'cedarJson' | 'cedarFormat', value }
  onValidate={handleDiagnostics}  // receives diagnostics array
  onError={handleError}           // optional — Monaco load/init failures
  theme="vs-dark"                 // Monaco theme
  height="400px"
  options={{}}                    // pass-through Monaco editor options
/>
```

### CedarSchemaEditor

```tsx
<CedarSchemaEditor
  value={schemaText}
  onChange={setSchemaText}
  onValidate={handleDiagnostics}
  onError={handleError}           // optional — Monaco load/init failures
  theme="vs-dark"
  height="400px"
  options={{}}
/>
```

### CedarJsonEditor

```tsx
<CedarJsonEditor
  value={jsonText}
  onChange={setJsonText}
  mode={{ type: 'entities' }}     // { type: 'json' | 'schema' | 'entities' } | { type: 'context', action: { actionType, id } }
  schema={schemaJson}             // optional — string or { type: 'cedarJson' | 'cedarFormat', value }
  onValidate={handleDiagnostics}
  onError={handleError}           // optional — Monaco load/init failures
  theme="vs-dark"
  height="400px"
  options={{}}
/>
```

### Utility Hook

```tsx
const { validate, format, parse, cedarVersion } = useCedar();
```

---

## Open-Source Dependencies & Tooling

| Package | Version | Purpose |
|---|---|---|
| `@cedar-policy/cedar-wasm` | ^4.9.0 | Cedar validation, formatting, parsing (WASM); peer dependency |
| `monaco-editor` | ^0.52.0 | Code editor; peer dependency used by the internal adapter and by consumers for `MonacoEnvironment` |
| `vite` (root + example) | ^8.4.5 | Library, worker, and example builds with Rolldown |
| `@vitejs/plugin-react` (example) | ^6.3.1 | React plugin for the example app |
| `typescript` (root + example) | ^7.1.2 | Typechecking and declaration emit (`rootDir: "src"`; `tsconfig.build.json` excludes tests) |
| `vitest`, `@testing-library/react`, `@testing-library/dom`, `jsdom` | Vitest ^5.1.2 / Testing Library ^16 / jsdom ^31 | Unit and component tests |
| `@playwright/test` | ^1.66.1 | Dev and production browser E2E tests against the example app |

Peer dependencies: `react ^18.2.0 || ^19.0.0`, `react-dom ^18.2.0 || ^19.0.0`, `monaco-editor ^0.52.0`, `@cedar-policy/cedar-wasm ^4.9.0`. There is no third-party React Monaco wrapper dependency (`@monaco-editor/react` / `@monaco-editor/loader`), and the package has no other runtime dependencies. The `vscode-languageserver*` dependencies were removed together with the unused LSP layer; workers use the custom protocol in `src/workers/*.protocol.ts`. The Vite 8 upgrade also removed `vite-plugin-wasm` and `vite-plugin-top-level-await`; WASM is loaded through `/web` with an explicit initializer.

Node for repository tooling: Vite 8.4.5 requires `^20.19.0 || >=22.12.0`, and Vitest 5.1.2 requires `^22.12.0 || ^24.0.0 || >=26.0.0`. CI and the current development environment use Node 24. The package itself declares no `engines` constraint.

---

## Package Structure

```
cedar-monaco-editor/
├── src/
│   ├── index.ts                      # Public exports
│   ├── types.ts                      # Shared types (diagnostics, props)
│   ├── config.ts                     # configureCedarEditors() setup
│   ├── components/
│   │   ├── MonacoEditor.tsx          # Internal thin Monaco adapter (loading/error states, lifecycle, StrictMode/Activity safe)
│   │   ├── CedarPolicyEditor.tsx     # Policy editor component
│   │   ├── CedarSchemaEditor.tsx     # Schema editor component
│   │   ├── CedarJsonEditor.tsx       # JSON editor component (multi-mode)
│   │   ├── useWorkerClient.ts        # Shared worker lifecycle + request/response client
│   │   ├── usePolicyWorker.ts        # Policy worker client (validate + format)
│   │   ├── useSchemaWorker.ts        # Schema worker client
│   │   └── useJsonWorker.ts          # JSON validation worker client
│   ├── languages/
│   │   ├── cedar.monarch.ts          # Monarch tokenizer for Cedar policy syntax
│   │   ├── cedarschema.monarch.ts    # Monarch tokenizer for Cedar schema syntax
│   │   ├── register.ts               # Language registration with Monaco
│   │   └── format-provider.ts        # Monaco document formatting provider binding
│   ├── workers/
│   │   ├── cedar-policy.worker.ts    # Web Worker entry: policy validation + formatting (cedar-wasm/web + await init)
│   │   ├── cedar-policy.protocol.ts  # Custom protocol message types (init/validate/format)
│   │   ├── cedar-schema.worker.ts    # Web Worker entry: schema validation (cedar-wasm/web + await init)
│   │   ├── cedar-schema.protocol.ts  # Custom protocol message types (init/validate)
│   │   ├── cedar-json.worker.ts      # Web Worker entry: JSON + WASM validation (cedar-wasm/web + await init)
│   │   └── cedar-json.protocol.ts    # Custom protocol message types (init/validate)
│   ├── hooks/
│   │   └── useCedar.ts               # React hook for direct WASM usage (cedar-wasm/web + await init)
│   └── __tests__/                    # Vitest unit/component tests (API, SSR, adapter, worker client)
├── e2e/                              # Playwright tests: example + Activity demo; production/ for built output
├── examples/
│   └── basic/                        # Vite 8 example app (multi-page build: index.html + activity.html)
├── package.json
├── tsconfig.json                     # rootDir: "src"
├── tsconfig.build.json               # Declaration emit config (excludes src/__tests__)
├── vite.config.ts                    # Vite 8 / Rolldown library build config
├── vite.workers.config.ts            # Vite 8 / Rolldown worker build config
├── vitest.config.ts                  # Unit test config
├── playwright.config.ts              # Dev E2E config (Vite dev server, port 5199)
├── playwright.prod.config.ts         # Production E2E config (vite preview, port 5200)
├── README.md
├── LICENSE                           # Apache-2.0 (matching cedar-policy)
├── PLAN.md                           # This file
└── TASKS.md                          # Detailed task breakdown
```

---

## Key Design Decisions

### 1. Owned thin Monaco adapter over `monaco-editor`

Components render an internal adapter (`src/components/MonacoEditor.tsx`) instead of a third-party React wrapper such as `@monaco-editor/react`. The adapter:

- Uses the `monaco` instance passed to `configureCedarEditors()` when provided; otherwise it dynamically imports the `monaco-editor` peer and registers the Cedar languages and formatting provider lazily.
- Creates and disposes the Monaco editor, model, and content subscription as one symmetric effect. This makes React StrictMode double-mounts and React 19 `<Activity>` hide/show reconnects safe and avoids leaking models.
- Shows a loading placeholder while Monaco initializes and an error state (plus optional `onError` callback) if initialization fails.
- Never loads Monaco from a CDN. Consumers bundle `monaco-editor` locally and configure `self.MonacoEnvironment` for Monaco's built-in editor and JSON workers.

React 18.2+ and 19.x are supported. CI runs unit tests, package build, and the example against React 18.3.1 and React 19.x, with dev and production browser E2E on the React 19.x leg.

### 2. Monarch over TextMate for syntax highlighting

TextMate grammars exist in `vscode-cedar` but require `monaco-vscode-api` which adds significant bundle weight. Monarch tokenizers are Monaco-native, simpler to maintain, and sufficient for Cedar's relatively small keyword set. Can upgrade to TextMate later if needed.

### 3. Worker factory pattern and custom protocol

The library does NOT bundle the Cedar workers into the main entry — it exports them through the `./workers/*` package subpath and accepts `WorkerFactory` functions via `configureCedarEditors()` (`policyWorkerFactory`, `schemaWorkerFactory`, `jsonWorkerFactory`). The consumer's bundler (Vite, Webpack) handles worker bundling. This avoids the `data:video/mp2t` base64 encoding issue that occurs when Vite lib mode tries to inline `.ts` worker files.

Workers use a small custom request/response protocol (`src/workers/*.protocol.ts`), not LSP. The main thread posts `init`, `validate`, and (for policies) `format` messages with request ids; workers reply with `init-response`, `validate-response`, and `format-response`. Each worker imports `@cedar-policy/cedar-wasm/web` and awaits its default initializer before replying to `init` with `ready: true`. A shared `useWorkerClient` hook owns worker creation, the init handshake, request ids, pending-request fallback, stale-worker guards, cleanup, and a 10-second init timeout. Worker errors, an init response with `ready: false`, and timeouts fail open (validation resolves with no diagnostics, formatting resolves to `null`) instead of hanging; on timeout the worker is also terminated.

Worker factories are required for validation, diagnostics, and formatting, and each factory must return a fresh `Worker` on every call. StrictMode remounts and React 19 `<Activity>` hide/show cycles tear down and recreate workers, so returning a cached or already-terminated worker breaks subsequent requests.

### 4. Separate workers per editor type

Each editor type gets its own Web Worker to avoid cross-contamination and simplify the implementation. Workers are lightweight — the main cost is the WASM module.

### 5. Vite 8 (Rolldown) build and explicit `/web` WASM loading

The library, workers, and example are built with Vite 8.4.5 (Rolldown). The Vite 8 configs use `rolldownOptions` (in place of `rollupOptions`) and `import.meta.dirname` (in place of `__dirname`). The library build externalizes `react`, `react-dom`, `react/jsx-runtime`, `monaco-editor`, and both Cedar WASM entries (`@cedar-policy/cedar-wasm` and `@cedar-policy/cedar-wasm/web`); the worker build externalizes both Cedar WASM entries and emits `dist/workers/*.js`. The example build has two Rolldown inputs (`index.html` and `activity.html`) and uses only `@vitejs/plugin-react` as a Vite plugin; `vite-plugin-wasm`, `vite-plugin-top-level-await`, and `worker.plugins` were removed.

The package loads `@cedar-policy/cedar-wasm/web` and awaits its default initializer (`await mod.default()`) in each worker and in `useCedar`. The `/web` entry is required for production builds: the default `@cedar-policy/cedar-wasm` ESM entry initializes WASM through import side effects, but its `sideEffects` field only lists `./snippets/*`, so Vite 8/Rolldown can tree-shake the default entry out of a production bundle. Importing `/web` and awaiting initialization explicitly keeps Cedar WASM reachable and initialized before any Cedar API is called or a worker reports `ready: true`.

`npm run build` emits declarations with `tsc --emitDeclarationOnly -p tsconfig.build.json`. `tsconfig.build.json` extends `tsconfig.json` (which sets `rootDir: "src"`) and excludes `src/__tests__`, so test declarations are not published in `dist`.

Vite 5 compatibility was verified with the `/web` entry plus `optimizeDeps.exclude: ['@cedar-policy/cedar-wasm', '@cedar-policy/cedar-wasm/web']` (dev E2E 5/5). Vite 8 needs no `optimizeDeps.exclude` entries.

When the package is consumed through a local `file:` link in a monorepo or workspace (as `examples/basic` is via `file:../../`), the app and the repository root can each resolve `monaco-editor` and React. `examples/basic/vite.config.ts` sets Vite's `resolve.dedupe: ['monaco-editor', 'react', 'react-dom']` so the app and the package share one instance; the README documents the same setting for local-link consumers.

### 6. TypeScript 7.1.2

Root and example use TypeScript 7.1.2. `tsconfig.json` sets `rootDir: "src"`; without it, TypeScript 7's declaration emit (`tsc --emitDeclarationOnly -p tsconfig.build.json`) reported TS5011 because the common source directory had to be set explicitly, while `--noEmit` typechecking was unaffected. No source migration was required and the emitted declarations are unchanged. The repository consumes TypeScript only through its CLI (`tsc --noEmit` and `tsc --emitDeclarationOnly`); there are no TypeScript compiler API consumers. Tools that use the compiler API (for example typescript-eslint) should be evaluated separately before being added.

### 7. Progressive feature delivery

- **v0.1**: Validation + formatting (diagnostics via WASM, no completion)
- **v0.2**: Basic completion (keywords, built-in types)
- **v0.3**: Schema-aware completion (entity types, attributes, actions)
- **v1.0**: Full feature parity with internal CedarCodeEditor

### 8. Testing and CI coverage

- **Unit/component tests (`npm test`)**: Vitest 5.1.2 covers public exports, SSR placeholders, the owned Monaco adapter (StrictMode, controlled value, options/theme, inline `onValidate`, React 19 `<Activity>`, loading/error states), and the shared worker client (init handshake, reconnect/cleanup, stale workers, 10-second init timeout).
- **Dev E2E (`npm run test:e2e`)**: `playwright.config.ts` runs `e2e/` (ignoring `e2e/production/`) in Chromium against a Vite dev server from `examples/basic` on `127.0.0.1:5199` serving both `/` and `/activity.html`. The example production build is not required for this suite. The Activity demo hides/shows the policy editor inside `<Activity>`; hiding runs effect cleanups (disposing Monaco and terminating the Cedar worker), showing recreates the editor and reconnects the worker, and the invalid policy and its validation errors survive the round trip. On React 18 the demo falls back to unmounting while hidden. Locally, bundled Chromium is used by default; `PLAYWRIGHT_CHANNEL=chrome` selects a system Chrome.
- **Production E2E (`npm run test:e2e:prod`)**: `playwright.prod.config.ts` runs `e2e/production/` against `vite preview` of `examples/basic/dist` on `127.0.0.1:5200`; the example must be built first. It covers the example and Activity production flows and requires real Cedar diagnostics (not a "Cedar wasm not initialized" fallback), so it guards Rolldown tree-shaking, `/web` initialization, and worker bundling in the built output.
- **CI**: GitHub Actions runs `npm test`, `npm run build`, and the example's `typecheck` and `build` against React 18.3.1 and React 19.x (Node 24). On the React 19.x leg only, after the package and example builds, CI installs Playwright's bundled Chromium (`npx playwright install --with-deps chromium`, cached) and runs `npm run test:e2e` and `npm run test:e2e:prod`.

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| WASM loading in CSP-restricted envs | Blocks usage in some apps | Document CSP requirements, offer `initSync` fallback |
| Worker bundling across bundlers | Consumer build issues | Provide `?worker` examples for Vite and worker guidance for Webpack 5 |
| Bundle size (Monaco is ~2MB) | Large for some apps | Document tree-shaking, offer lazy-loading pattern |
| Cedar WASM API changes | Breaking updates | Pin to specific cedar-wasm version, test in CI |
| React 19 StrictMode / `<Activity>` lifecycle | Editor/model leaks or lost worker connections | Owned adapter owns model + editor disposal per mount; unit tests + dev/production Playwright Activity demos cover remounts; CI matrix covers React 18.3.1 and 19.x |
| Duplicate Monaco/React copies with local `file:` links | Editor/worker mismatch or duplicate React | `resolve.dedupe` documented and set in `examples/basic` |
| Worker never acknowledges init | Validation/formatting hangs | Shared worker client fails open after 10 seconds and terminates the worker |
| Vite 8/Rolldown tree-shakes Cedar WASM initialization in production | Workers return "Cedar wasm not initialized" in built apps | Load `@cedar-policy/cedar-wasm/web` and `await mod.default()`; production E2E asserts real Cedar diagnostics from the bundled worker |
| Vite 5 consumers pre-bundle `/web` incorrectly | Vite 5 dev/production build issues | `optimizeDeps.exclude` for both Cedar WASM entries (dev E2E 5/5 on Vite 5); Vite 8 needs no exclude |
| TypeScript 7 tooling/ecosystem compatibility | Declaration emit errors (TS5011) or tools using the TypeScript API misbehave | `rootDir: "src"`; declarations verified unchanged; TypeScript is CLI-only in this repo, so evaluate TS-API tools (e.g. typescript-eslint) separately |
| Node version mismatch | Build/test failures | Document Vite 8 (`^20.19.0 \|\| >=22.12.0`) and Vitest 5 (`^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`) requirements; CI uses Node 24 |

---

## Effort Estimate

| Phase | Effort | Description |
|---|---|---|
| 1. Scaffolding | 0.5 day | Project setup, Vite 8 config, TypeScript 7, dependencies |
| 2. Monarch tokenizers | 1 day | Cedar + Cedar schema syntax highlighting |
| 3. Policy worker | 1.5 days | Validation, formatting, custom protocol |
| 4. Schema worker | 1 day | Validation, custom protocol |
| 5. JSON validation worker | 1 day | Monaco JSON + WASM validation overlay |
| 6. Monaco ↔ Worker bridge | 1 day | Worker factory pattern + shared request/response client |
| 7. React components | 1.5 days | 3 components + shared utilities |
| 8. Build & packaging | 1 day | Vite 8/Rolldown library + worker builds, `/web` WASM initialization, declaration emit |
| 9. Tests & docs | 1.5 days | Unit tests, dev + production Playwright E2E, example app, README |
| **Total** | **~10 days** | Single experienced engineer |
