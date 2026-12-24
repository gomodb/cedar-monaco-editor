# @gomodb/cedar-monaco-editor — Project Plan

An open-source React component library that provides Monaco-based editors for Cedar policies, schemas, and context/entities. No Amazon internal dependencies — built entirely on open-source packages.

This repository is the community fork [`gomodb/cedar-monaco-editor`](https://github.com/gomodb/cedar-monaco-editor), published as `@gomodb/cedar-monaco-editor`. It is based on the upstream [`cedar-policy/cedar-monaco-editor`](https://github.com/cedar-policy/cedar-monaco-editor) 0.5.0 line, is maintained by gomodb, and is not affiliated with or endorsed by the Cedar Policy project, Amazon, or the upstream maintainers. The upstream `@cedar-policy/cedar-wasm` peer dependency is retained; attribution and fork modifications are recorded in `LICENSE` and `NOTICE`.

---

## Fork Identity & Publication

- Package: `@gomodb/cedar-monaco-editor` (v0.6.0), repository [`gomodb/cedar-monaco-editor`](https://github.com/gomodb/cedar-monaco-editor), npm homepage/bugs point at the fork.
- Upstream: [`cedar-policy/cedar-monaco-editor`](https://github.com/cedar-policy/cedar-monaco-editor) (npm `@cedar-policy/cedar-monaco-editor`), Apache-2.0. This fork retains the upstream Apache-2.0 `LICENSE`, records upstream attribution in `NOTICE` and the source history, and keeps `@cedar-policy/cedar-wasm` as its peer dependency.
- Workspace: the repository is a pnpm workspace (root + `examples/basic`) with a single `pnpm-lock.yaml` and `workspace:*` linking for the example; npm lockfiles were removed. `packageManager` pins `pnpm@12.30.1` and `engines.pnpm` requires `>=12.30.1`.
- Publishing: a GitHub Release `published` event triggers `.github/workflows/publish.yml` (guarded to `github.repository == 'gomodb/cedar-monaco-editor'`, using `actions/checkout@v7`, `pnpm/setup@v3` (Node 24 + pnpm + store cache), and `pnpm install --frozen-lockfile`), which runs `pnpm test`, `pnpm lint`, `pnpm build`, `pnpm check:package`, `pnpm check:publint`, `pnpm check:types`, and `pnpm check:consumer` before `pnpm publish --no-git-checks` via npm trusted publishing (GitHub OIDC, provenance, no long-lived token). The first-publish bootstrap (including the `bootstrap` tag) and rollback process are documented in `RELEASING.md`; the package publishes `dist`, `README.md`, `CHANGELOG.md`, `LICENSE`, and `NOTICE`.

---

## Goals

1. Vend 3 React components: `CedarPolicyEditor`, `CedarSchemaEditor`, `CedarJsonEditor`
2. Use Monaco Editor (not Ace/CloudEditor) as the underlying editor; consumers own and bundle Monaco
3. Integrate `@cedar-policy/cedar-wasm` for validation, formatting, and parsing
4. Run Cedar validation, formatting, and JSON validation in one shared Web Worker per provider using a lightweight custom request/response protocol
5. Publish as a single ESM-only npm package with tree-shakeable output
6. Zero Amazon internal dependencies — fully open-source
7. Support React 19.2+ only (React 18 support removed), including StrictMode and React 19.2's formal `<Activity>` support
8. Build with Vite 8 (Rolldown) and TypeScript 6, and verify production WASM/worker loading with dev and production browser E2E
9. Use `monaco-editor` 0.58's tree-shakeable entry points and guard the example production bundle against unused TS/CSS/HTML workers
10. Require an explicit `CedarProvider` (local `monaco` + `workerFactory`) for client editors and `useCedar`; no global configuration or dynamic Monaco fallback
11. Enforce code quality with ESLint 10 flat config (React Doctor recommended rules, React hooks, import sorting, Prettier integration) and Prettier 3 in CI
12. Keep `src/` compatible with React Compiler (0 Oxc React Compiler diagnostics) without enabling the compiler in build or CI yet
13. Maintain a pnpm workspace (root + `examples/basic`, pnpm >= 12.30.1, single lockfile) with pnpm-based development, CI, and release commands

---

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│ React Application                                            │
│                                                              │
│  <CedarProvider monaco={...} workerFactory={...}>            │
│                                                              │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐        │
│  │ CedarPolicy  │  │ CedarSchema  │  │ CedarJson    │        │
│  │ Editor       │  │ Editor       │  │ Editor       │        │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘        │
│         │                 │                 │                │
│  ┌──────┴─────────────────┴─────────────────┴──────────────┐ │
│  │ MonacoEditor adapter + useDebouncedValidation           │ │
│  │ useCedar -> shared CedarWorkerService (one per provider)│ │
│  └──────┬───────────────────────────────┬──────────────────┘ │
│         │ postMessage (unified protocol)│ MonacoEnvironment  │
│  ┌──────┴──────────────┐        ┌───────┴────────────────┐   │
│  │ One Cedar worker    │        │ Monaco built-in workers│   │
│  │ validate-policy     │        │ editor + JSON          │   │
│  │ format-policy       │        └────────────────────────┘   │
│  │ validate-schema     │                                     │
│  │ validate-json       │                                     │
│  └──────┬──────────────┘                                     │
│         │                                                    │
│  ┌──────┴──────────────────────────────────────────────┐     │
│  │ @cedar-policy/cedar-wasm/web (explicit await init())│     │
│  └─────────────────────────────────────────────────────┘     │
└──────────────────────────────────────────────────────────────┘
```

The React components render an internal thin adapter (`src/components/MonacoEditor.tsx`) instead of a third-party React Monaco wrapper. The app supplies its own Monaco instance to `<CedarProvider>`; the package never imports or loads Monaco at runtime and has no fallback loader. The editor adapter registers the Cedar languages and document formatter in an effect before creating a model, and the provider owns one shared `CedarWorkerService`/`cedar.worker` for every editor and `useCedar` hook below it.

The shared Cedar worker is created lazily on the first validation/format request or `useCedar` connect. It loads `@cedar-policy/cedar-wasm/web` and awaits its default initializer before replying to `init` with `ready: true` and the Cedar version; the default ESM entry is unsafe under Vite 8/Rolldown production tree-shaking because its `sideEffects` metadata only covers `./snippets/*`. One worker handles `validate-policy`, `format-policy`, `validate-schema`, `validate-json`, `describe-schema`, `link-schemas`, and `schema-completeness` requests over a small custom request/response protocol (`src/workers/cedar.protocol.ts`), with request ids, pending-request fallback, stale-worker guards, a 10-second init timeout, and cleanup/fail-open handling; schema resolution/link/completeness handlers live in `src/workers/schema-linking.ts`. There is no LSP layer, `monaco-languageclient`, or `vscode-languageserver*` dependency.

`CedarProvider` requires both `monaco` and `workerFactory`; client editors render an error alert without a provider, `useCedar` throws without one, and SSR renders editor placeholders without creating Monaco editors, workers, or language registrations (the provider has no render-time side effects). The provider reads its props on first mount, defers disposal across StrictMode's setup → cleanup → setup cycle, and terminates the shared worker when it really unmounts. Editors and React 19.2 `<Activity>` hide/show do not tear down the worker; it stays available for the rest of the provider's lifetime.

---

## Public API

The package exports `CedarProvider`, `CedarPolicyEditor`, `CedarSchemaEditor`, `CedarJsonEditor`, `useCedar`, `registerCedarLanguages`, and `VERSION`, plus the types `CedarProviderProps`, `WorkerFactory`, `MonacoApi`, `CedarEditorDiagnostic`, `CedarEditorHandle`, `CedarHookValidationResult`, `CedarHookFormatResult`, `CedarSchemaLinkResult`, `CedarSchemaCompletenessResult`, `SchemaInput`, `CedarJsonEditorMode`, and the editor prop types. `CedarEditorHandle` and the hook result types are exported from the root in 0.6.0; `CedarSchemaLinkResult`/`CedarSchemaCompletenessResult` are exported in the unreleased follow-up. Schema-aware policy/JSON/schema editor intelligence, quick fixes, and editor `linkedSchemas` add no new root exports; they are enabled through `schemaIntelligence?: boolean` (default `true`), `quickFixes?: boolean` (default `true`), and `linkedSchemas?: SchemaInput[]` props, while public schema linking/completeness are exposed through `useCedar` methods. `configureCedarEditors`, `CedarMonacoConfig`, and the dynamic Monaco fallback were removed in 0.5.0.

### CedarProvider

Required app-root provider for client editors and `useCedar`. It supplies `monaco` and owns one shared `CedarWorkerService`/`cedar.worker`; the editor adapter registers the Cedar languages and formatting provider before creating a model.

```tsx
<CedarProvider monaco={monaco} workerFactory={() => new CedarWorker()}>
  <App />
</CedarProvider>
```

| Prop | Type | Required | Description |
| --- | --- | --- | --- |
| `monaco` | `MonacoApi` | Yes | Local Monaco instance; the editor adapter registers the `cedar`/`cedarschema` languages and document formatter before creating a model. |
| `workerFactory` | `() => Worker` | Yes | Returns a fresh `cedar.worker`; the provider calls it lazily once for its shared worker. |
| `initTimeoutMs` | `number` | No | Maximum wait for the worker's `init-response` before failing open (default `10000`). |
| `children` | `React.ReactNode` | No | Editor tree and components using `useCedar`. |

Props are read when the provider first mounts; later prop changes do not reconfigure the existing runtime. One provider creates one service and one shared worker; multiple providers are isolated. On unmount the provider disposes the service and terminates the worker. `CedarProviderProps` and `WorkerFactory` are exported.

### MonacoApi

`CedarProvider`'s `monaco` prop accepts the subset of Monaco the package uses:

```ts
import type { editor, languages } from 'monaco-editor';

export interface MonacoApi {
  readonly editor: typeof editor;
  readonly languages: typeof languages;
}
```

The tree-shakeable `monaco-editor/editor` namespace, the full `monaco-editor` namespace, and custom subset bundles are structurally compatible with `MonacoApi`.

### Shared editor props

All three editors accept these shared props in addition to their editor-specific props; they are included in 0.6.0.

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `ref` | `React.Ref<CedarEditorHandle>` | — | React 19 ref-as-prop (no `forwardRef` wrapper); exposes the imperative handle. |
| `className` | `string` | — | Appended to the wrapper's `cedar-monaco-editor` class. |
| `ariaLabel` | `string` | — | Adds `role="group"` + `aria-label` to the wrapper and forwards `ariaLabel` to Monaco; updated live. |
| `readOnly` | `boolean` | — | Sets Monaco's `readOnly` option; updated live; omit to keep Monaco/default/options value. |
| `debounceMs` | `number` | `300` | Validation debounce window (passed to `useDebouncedValidation`). |
| `loadingText` | `string` | `'Loading editor…'` | Loading placeholder text (`role="status"`). |
| `errorText` | `string` | `'Failed to load editor.'` | Initialization error alert text (`role="alert"`). |
| `options` | `editor.IStandaloneEditorConstructionOptions` | — | Typed Monaco editor construction options. |

The wrapper always renders `aria-busy` (true while loading, false otherwise), combines any custom `className` with `cedar-monaco-editor`, and only adds `role="group"`/`aria-label` when `ariaLabel` is set.

### CedarEditorHandle

Each editor accepts `ref?: React.Ref<CedarEditorHandle>` (React 19 ref-as-prop) via `useCedarEditorHandle`, exposing:

- `focus(): void` — focus the underlying Monaco editor.
- `layout(): void` — re-run Monaco layout.
- `getEditor(): editor.IStandaloneCodeEditor | null` — underlying editor, or `null` before mount/after unmount.
- `getModel(): editor.ITextModel | null` — underlying model, or `null` before mount/after unmount.
- `format(): Promise<void>` — run Monaco's Format Document command when available.

Focus/layout before mount are no-ops, getters return `null`, and `format()` resolves. `CedarEditorHandle` is exported from the root.

### CedarPolicyEditor

```tsx
<CedarPolicyEditor
  value={policyText}
  onChange={setPolicyText}
  schema={schemaJson}             // optional — string or { type: 'cedarJson' | 'cedarFormat', value }
  schemaIntelligence              // schema-aware completions/hover, default true
  quickFixes                      // verified policy quick fixes, default true (suppressed by readOnly)
  onValidate={handleDiagnostics}  // receives diagnostics array
  onError={handleError}           // optional — Monaco init failures (including missing CedarProvider on the client)
  theme="vs-dark"                 // Monaco theme
  height="400px"
  options={{}}                    // pass-through Monaco editor options
/>
```

Policy validation and `Shift+Alt+F` formatting run through the shared Cedar worker. Completions and hover use the schema model described in the [P1 Increment Progress](#p1-increment-progress-060) and design decision 12; `schemaIntelligence={false}` disables them for this editor. Verified quick fixes are described in design decision 14; `quickFixes={false}` or `readOnly` suppresses them.

### CedarSchemaEditor

```tsx
<CedarSchemaEditor
  value={schemaText}
  onChange={setSchemaText}
  schemaIntelligence              // keyword/type/name completions + keyword/type hover, default true
  onValidate={handleDiagnostics}
  onError={handleError}           // optional — Monaco init failures (including missing CedarProvider on the client)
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
  schemaIntelligence              // schema-aware completion for context/entities/schema modes, default true
  onValidate={handleDiagnostics}
  onError={handleError}           // optional — Monaco init failures (including missing CedarProvider on the client)
  theme="vs-dark"
  height="400px"
  options={{}}
/>
```

JSON language support is opt-in: the package does not import Monaco's JSON feature. Apps using `CedarJsonEditor` must import `monaco-editor/languages/features/json/register` and provide `json.worker` through `MonacoEnvironment`. The example disables Monaco's JSON diagnostics (`jsonDefaults.setDiagnosticsOptions({ validate: false })`) so the Cedar worker is the sole source of JSON markers; `json.worker` still loads for the JSON feature's non-diagnostic capabilities. JSON completion is provided by `json-intelligence.ts`/`json-context.ts` (see design decision 13); Cedar schema completions/hover come from `cedar-schema-intelligence.ts`; neither adds root exports.

### Utility Hook

```tsx
const { validate, format, parse, linkSchemas, schemaCompleteness, cedarVersion, isReady, error, retry } = useCedar();
```

`useCedar` must be used inside `CedarProvider`. It shares the provider's single Cedar worker/WASM instance and connects it on mount. `validate`, `format`, `parse`, `linkSchemas`, and `schemaCompleteness` are **async** and resolve after the worker replies; if the worker cannot initialize, they fail open with error results and `error` is set to an `Error` (`validate`/`parse`/`linkSchemas`/`schemaCompleteness` return `{ success: false, errors: [message] }`, `format` returns `{ success: false, formatted: policy }`). `error` resets to `null` once initialization succeeds. After a failure or timeout, `retry()` (`CedarWorkerService.retry()`) terminates the old worker, fails open its pending work, clears the error/version, and starts a fresh worker without remounting the provider. The result types `CedarHookValidationResult` (used by `validate`/`parse`) and `CedarHookFormatResult` (used by `format`) are exported from the root (new in 0.6.0); `CedarSchemaLinkResult` (`{ success, schema?, complete?, externalEntityTypes?, externalActions?, errors }`) and `CedarSchemaCompletenessResult` (`{ success, complete?, externalEntityTypes?, externalActions?, errors }`) are exported from the root in the follow-up. `validate(policy, schema?, linkedSchemas?)` accepts a `SchemaInput` plus optional linked schemas; `linkSchemas(schemas: SchemaInput[])` links schemas and `schemaCompleteness(schema: SchemaInput)` reports completeness and external entity/action lists.

---

## P1 Increment Progress (0.6.0)

Status: P1 increments are implemented and included in the 0.6.0 release. No breaking changes from 0.5.1.

- **Shared editor API:** `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, `errorText`, and `options: editor.IStandaloneEditorConstructionOptions` on all three editors; `ref?: React.Ref<CedarEditorHandle>` via React 19 ref-as-prop.
- **Imperative handle:** `CedarEditorHandle` (`focus`, `layout`, `getEditor`, `getModel`, `format`) exported from the root; `useCedarEditorHandle` binds it to the mutable Monaco editor ref.
- **Accessibility/loading:** wrapper gets custom `className` combined with `cedar-monaco-editor`, `role="group"` + `aria-label` when `ariaLabel` is set, `aria-busy` while loading, and custom loading/error text; Monaco receives `readOnly`/`ariaLabel` and updates them live.
- **Type exports:** `CedarEditorHandle`, `CedarHookValidationResult`, `CedarHookFormatResult` from the root.
- **Schema-aware policy intelligence (Phase 1):** schema model normalizer (namespaces, common types, enums, tags, `appliesTo`, action groups); worker `describe-schema` via `cedarWasm.schemaToJson`; `CedarWorkerService.describeSchema` content cache/dedupe/8-entry cap; once-per-Monaco completion/hover providers with `WeakMap` model binding and background preload; tolerant lexical context scanner; completion contexts (scope variables, entity types, action UID strings, action-scoped attributes, expression fallback); entity/action/attribute hover with escaped Markdown. `schemaIntelligence?: boolean` (default `true`) on `CedarPolicyEditor`; no new root exports. Action scope is restricted to the current policy in multi-policy files, known actions with empty `appliesTo` do not fall back to unrelated entity attributes, namespace-prefixed completions replace the typed prefix, and hover ignores comments/non-action strings.
- **Schema-aware JSON and Cedar schema intelligence (Phase 2):** `CedarJsonEditor` completion for `context`/`entities`/`schema` modes via `json-context.ts` + `json-intelligence.ts` (tolerant path/state scanner, existing-key filtering, context keys per action, entity/UID/attribute keys and `uid.type` entity types, Cedar JSON schema structural keys/type values, in-string vs quoted insertion); `CedarSchemaEditor` syntactic completions (keywords, built-in types, declared names, type/appliesTo/in/action-UID contexts) and keyword/type hover via `cedar-schema-intelligence.ts`; `schemaIntelligence` prop on both (default `true`). JSON has no hover yet; Cedar schema-symbol hover is added in the unreleased follow-up (design decision 17); built-in Monaco JSON completion may also appear. Providers once per Monaco and `WeakMap` model-bound; disabled `schemaIntelligence` returns no suggestions/hover.
- **Verified policy quick fixes (P1):** `CedarPolicyEditor` `quickFixes?: boolean` (default `true`, suppressed by `readOnly`), `cedar-quick-fixes.ts` code-action provider once per Monaco and `WeakMap` model-bound, validated-content/diagnostics snapshot, schema-provided `did you mean` typo replacements (entity/action/attribute; attribute edits trailing segment only), EOF missing semicolon and unfinished delimiters/quote completion; every candidate re-validated through the Cedar worker and offered only with strictly fewer diagnostics and a ready service snapshot (stale ranges/diagnostics and fail-open false positives rejected); no fix for ambiguous or non-EOF errors. Policy-only in 0.6.0; structural Cedar schema and JSON fixes are delivered in design decision 17.
- **Framework coverage (P1):** production smoke fixtures for Next.js 16.5.3 App Router/Turbopack (`examples/frameworks/nextjs`, React 19.3.1, client boundary via `next/dynamic` with `ssr: false`, worker URLs via `new Worker(new URL(...))`, workspace-root `turbopack.root`/`outputFileTracingRoot`, `next build` + `next start`) and Webpack 5.114.2 (`examples/frameworks/webpack`, `swc-loader`, `output.publicPath: '/dist/'`, worker chunks + Cedar WASM asset, `concatenateModules: false` to avoid the Monaco 0.58/Terser minification failure). Playwright framework E2E runs 2 tests (one shared smoke test per project) via `playwright.frameworks.config.ts`; root scripts are `framework:typecheck`, `framework:build`, and `test:e2e:frameworks`. CI's main React 19.3.1 leg builds/typechecks the fixtures and runs framework E2E; the React 19.2.0 minimum job does not (fixtures pin React 19.3.1).
- **Cross-browser coverage (P1):** `playwright.cross-browser.config.ts` reuses `e2e/production` (2 tests: production main page with real Monaco + bundled Cedar worker/WASM diagnostics; production React 19.2 Activity hide/show) in Firefox (`Desktop Firefox`) and WebKit (`Desktop Safari`) against `vite preview` of `examples/basic` on port 5201, output `test-results-cross-browser`; root script `test:e2e:cross-browser`. A dedicated CI `cross-browser` job installs dependencies, builds root + example, installs Firefox/WebKit with `--with-deps`, and runs the 4 tests (Firefox 2 + WebKit 2). Chromium remains the full matrix (framework 2 + dev 19 + production 2) in the main job. Scope: production smoke only; Playwright WebKit approximates Safari; Linux CI only; Firefox verified locally; WebKit verified in the Playwright v1.66.1 Ubuntu container; CI installs WebKit dependencies with `--with-deps` before running both.
- **Tests and build:** 74 unit tests (schema-model 3, cedar-context 6, schema-intelligence 5, json-context 4, json-intelligence 5, cedar-schema-intelligence 5, cedar-quick-fixes 5, smoke 2, SSR 4, worker-hooks 14, useCedar 7, adapter 14); Playwright total 27 tests (dev E2E 19, framework E2E 2, Chromium production E2E 2, cross-browser production E2E 4: Firefox 2 + WebKit 2); main React 19.3.1 example bundle 13 files / 9.48 MiB raw / 2.81 MiB gzip; library 68.43 kB (17.90 kB gzip), worker 6.39 kB (2.07 kB gzip).
- **P1 complete in 0.6.0:** all P1 checklist items are implemented and covered (API/a11y, policy/JSON/schema intelligence, verified quick fixes, framework coverage, cross-browser production smoke). 0.6.0 is the current release with P1 complete; the unreleased post-0.6.0 follow-up is tracked in the section below. P1 limitations: JSON hover and JSON/schema-editor quick fixes are not implemented in 0.6.0; Cedar schema-symbol hover and structural quick fixes are delivered in the post-0.6.0 follow-up (design decision 17). Policy quick fixes handle EOF termination/delimiters and schema typos only; policy context detection/action scoping and JSON completion are heuristic; Cedar schema intelligence is syntactic; cross-browser coverage is production smoke only and Playwright WebKit approximates Safari.

---

## Post-0.6.0 Schema Intelligence Follow-up (Unreleased)

Status: implemented on `main` and **unreleased**; the current published release remains **0.6.0** and the version is not bumped. No breaking changes. Internal only — no new root exports.

- **Schema type resolver (`src/languages/schema-types.ts`):** structured `CedarTypeInfo` (primitive, entity, extension, common, set, record, unknown), namespace-qualified common-type resolution with a cycle guard, Cedar disambiguation priority (common > entity > primitive/extension), nested record attributes, `typeInfo` on `SchemaAttributeInfo`, and helpers `recordAttributes`, `findNestedAttributes`, and `findAttributeAtPath`; `schema-model.ts` imports and re-exports the resolver/types.
- **Common-type fix:** common types used as an entity `shape` or action `context` (including `EntityOrCommon`) now resolve their record attributes instead of returning none.
- **Namespace/root resolution (review fix):** unqualified entity references prefer the current namespace and fall back to the root namespace (e.g. an `App` action with `principalTypes: ['User']` resolves root `User`, not `App::User`), covering entity `memberOfTypes`, action `principalTypes`/`resourceTypes`, `Entity`/`EntityOrCommon`, and default action `memberOf` type.
- **Explicit `memberOf` type semantics (review fix):** an explicit unqualified `type: "Action"` resolves the root `Action` entity type, while omitting `type` uses the current namespace's action type, matching Cedar JSON schema semantics verified with `cedar-wasm`; the schema test fixture's `memberOf` entries were updated accordingly.
- **Nested policy completion/hover:** attribute contexts carry path segments (`principal.flags.`, `context.photo.`, nested `has`); policy candidate resolution and hover use nested paths (e.g. `context.photo.file_size`).
- **Nested JSON completion:** `context` mode follows JSON object paths into nested context records/common types; `entities` mode follows nested `attrs` records/common entity shapes; existing-key filtering still applies.
- **Schema editor additions:** `external` keyword completion; extension types `ipaddr`, `decimal`, `datetime`, `duration`; Cedarschema Monarch highlights `external`/`principal`/`resource`/`context` as keywords and extension type names as type identifiers.
- **Enum EIDs and external declarations:** policy completion inside entity UID strings (`App::Group::"` → `G1`/`G2`, prefix-filtered) through an `entity-eid` context; JSON `entities` suggests `uid.id` values for enum entities; JSON schema entity keys include `enum`; external entity/action flags are preserved and surface as completion details (“external entity type”/“external action”) and hover notes (“External declaration: defined by another linked schema.”). Linked definitions can be supplied via the editor `linkedSchemas` prop (below).
- **Cedar schema structural quick fixes:** `CedarSchemaEditor` `quickFixes?: boolean` (default `true`, suppressed by `readOnly`), code-action provider registered for both `cedar` and `cedarschema`, structural fixes for missing final semicolon and unclosed braces/closers, each candidate verified via `validateSchema` with stale-content/version and worker-readiness guards. Policy typo suggestions remain policy-only; schema fixes are structural. JSON structural quick fixes are delivered in the same follow-up (`json-quick-fixes.ts`; truncated closing quotes/brackets only).
- **JSON schema-mode name/action-id inference:** `json-schema-names.ts` tolerantly extracts namespace/entity/action names from current JSON (even incomplete/invalid) and maps completion paths to namespaces. Schema mode infers `principalTypes`/`resourceTypes`/`memberOfTypes` entity values (current namespace/root unqualified, other namespaces qualified), action `memberOf` `type` values (current namespace first, root/other qualified; root schemas work), and action `id` values filtered by the selected type (falling back to current namespace/all actions) — even without a `schema` prop; root-schema paths are supported for these contexts.
- **Cedar schema-symbol hover:** `CedarSchemaModel.commonTypes` (`CedarCommonTypeInfo`: qualified name, display type, `typeInfo`, annotations) with `findCommonType`/`commonTypeMarkdown`; new `cedar-schema-lex.ts` (comment/string scan state, string at offset, enclosing namespace) and `cedar-schema-symbol-hover.ts` (entity/common types, namespaces, attributes incl. nested/common-type attrs, action declarations/references, entity UID strings). `CedarSchemaEditor` hover is async: static keyword/type hover first, otherwise worker `describeSchema({type:'cedarFormat'})` → normalize → symbol docs; comments/annotation strings ignored; stale/disposed models and unparsable schemas return null. Enum definition-string values are now documented via the enum hover bullet below; JSON hover remains a limitation.
- **Policy tag methods and schema `tags` type context:** `getEntityTags(model, actions, variable)` shares entity scoping with `getEntityAttributes`. On tagged entities, `principal.`/`resource.` completion offers `hasTag("")`/`getTag("")`; hover shows a **Tag function** doc with the scoped entity tag type(s); untagged entities and `context.` get no tag methods/hover. Schema-editor type completion triggers after `tags ` as well as after `:`, offering built-in/declared types. Helpers were split into `policy-hover.ts`, `policy-attribute-intelligence.ts`, and `policy-tag-intelligence.ts`; `buildPolicyHover` is re-exported from `schema-intelligence.ts`. JSON tag values remain validation-only (no completion/hover).
- **Cedar JSON structural quick fixes:** new `json-quick-fixes.ts` appends missing closing quotes/brackets for truncated JSON (including unterminated strings and a lone trailing backslash), offering `Insert missing closing characters (...)`; candidates are verified with `validateJson` for the current mode/schema. `CedarJsonEditor` `quickFixes?: boolean` (default `true`, suppressed by `readOnly`) binds the current mode and uses stale-content/version and readiness guards; provider registers `json` alongside `cedar`/`cedarschema`. Truncated closers only (no missing-comma/semantic fixes).
- **External schema linking (`linkedSchemas`):** `CedarPolicyEditor`/`CedarJsonEditor` accept `linkedSchemas?: SchemaInput[]`; the worker resolves all inputs and links primary + linked schemas with `cedarWasm.linkSchemas` when >1, using the linked schema for validation, `describeSchema` (completion/hover), and quick-fix verification. Worker protocol (`validate-policy`, `validate-json`, `describe-schema`) and `CedarWorkerService.validatePolicy`/`validateJson`/`describeSchema` accept linked schemas and include them in requests/cache keys only when present; schema-intelligence cache/loading keys include the linked set and re-prime on change; quick-fix bindings carry linked schemas. New internal `useStableSchemas` stabilizes inline linked-schema arrays by type/content. Link failures become diagnostics or failed schema description; unresolved externals still produce Cedar's incomplete-schema error. The public programmatic API is on `useCedar` (below); `CedarSchemaEditor` remains single-schema.
- **Schema editor P1 edge coverage:** `collectDeclaredNames` handles multi-name declarations (`entity A, B, C`, `action "read", "write"`); `in [...]` action references are namespace-qualified (`App::Action::"read"` inside a namespace); `@` is a completion trigger and annotation-name completion offers declared annotations plus `doc`. Action UID string completion inside `Action::"` remains unqualified; annotation completion covers names only.
- **Enum value hover:** policy entity EID hover targets (`entity-eid`, e.g. `App::Group::"G1"`) and schema-editor enum definition strings (`entity Color enum ["red", "blue"]`) show enum value docs via shared `enumValueMarkdown` (value, entity type, full values list). Hover target/base types were extracted to `cedar-hover-types.ts`/`cedar-attribute-types.ts`. Schema enum value completion remains absent.
- **JSON schema-mode root/external keys:** structural entity/action key completion includes `external`; root-schema documents (no namespace wrapper) support structural key completion for root object keys, root entity/action/common definitions, root action `memberOf` type/id, and root shape keys; namespaced behavior preserved.
- **Public schema linking/completeness API:** `useCedar()` exposes `linkSchemas(schemas: SchemaInput[]) → CedarSchemaLinkResult` and `schemaCompleteness(schema: SchemaInput) → CedarSchemaCompletenessResult`; both result types are exported from the package root. `validate(policy, schema?, linkedSchemas?)` accepts any `SchemaInput` (string/`cedarJson`/`cedarFormat`) plus optional linked schemas. Worker protocol adds `link-schemas`/`schema-completeness`; `CedarWorkerService` adds `linkSchemas`/`schemaCompleteness`; handlers call `cedarWasm.linkSchemas`/`schemaCompleteness`, map failures to error strings, and return the linked JSON schema plus completeness/external entity/action lists. Schema resolution/link handlers are extracted into `src/workers/schema-linking.ts` (`resolvePolicySchema`, `resolveJsonSchema`, `resolvePolicySchemas`, `resolveJsonSchemas`, `linkErrorDiagnostics` with help text, `handleLinkSchemas`, `handleSchemaCompleteness`, `setSchemaLinkingWasm`); the worker sets linking WASM on init, preserving existing validate/describe/linkedSchemas behavior.
- **Example schema + E2E:** example uses JSON common type `Profile` as `User` shape (nested `address.city`, context `meta.photo.file_size`), Cedar-format common type `Ctx` as action context, `Color enum ["red", "blue"]`, `User` `tags: String`, and a **Linked Schemas** main-page tab with **Policy** and **Entities** views (primary schema with `external` `Folder` + linked schema defining `Folder` with `name: String`; `LINKED_ENTITIES` includes `parents: []`). E2E assertions cover nested policy/JSON context/JSON entities and enum EID completion (`App::Color::"` → `red`), two schema quick-fix tests (missing semicolon, unclosed braces), one Cedar JSON quick-fix test (truncated JSON schema), one schema-mode name/action-id inference test, a `e2e/schema-hover.spec.ts` test (entity, common type, action hover from the current schema), a `hasTag` assertion after `principal.` in the existing policy schema-completion test, and three `e2e/linked-schemas.spec.ts` tests (linked policy validation/completion, linked policy quick fix, linked JSON entities validation/completion/quick fix); dev E2E is 27 tests and Playwright totals 35.
- **Tests/build:** 90 unit tests (schema-model 6, cedar-context 6, schema-intelligence 8, json-intelligence 8, cedar-schema-intelligence 8, json-context 4, cedar-quick-fixes 7, smoke 2, SSR 4, worker-hooks 15, useCedar 8, adapter 14); Playwright 35 (27 dev, 2 framework, 2 Chromium production, 4 cross-browser; no E2E count change); unreleased build: library 93.46 kB (23.94 kB gzip), worker 8.63 kB (2.50 kB gzip), example bundle 13 files / 9.50 MiB raw / 2.82 MiB gzip, package tarball 47 files. 0.6.0 shipped 74 unit tests, library 68.43 kB (17.90 kB gzip), and a 35-file tarball.
- **Remaining limitations:** public linking/completeness are exposed through `useCedar` methods (not standalone root functions); `CedarSchemaEditor` still edits a single schema and has no `linkedSchemas` prop; JSON quick fixes cover truncated closing quotes/brackets only; Cedar schema quick fixes cover EOF structural fixes only; JSON tag values remain validation-only (no completion/hover); JSON hover is absent; schema enum value completion is still absent; policy extension functions/operators and full grammar contexts remain limited; annotation completion covers names only; action UID string completion inside `Action::"` remains unqualified; link errors are not source-mapped.

---

## Open-Source Dependencies & Tooling

| Package | Version | Purpose |
|---|---|---|
| `@cedar-policy/cedar-wasm` | ^4.16.0 | Cedar validation, formatting, parsing (WASM); peer dependency, with explicit root devDependency and example dependency |
| `monaco-editor` | ^0.58.0 | Code editor; peer dependency used by the consumer app and passed to `CedarProvider` through `MonacoApi` |
| `vite` (root + example) | ^8.4.5 | Library, worker, and example builds with Rolldown |
| `@vitejs/plugin-react` (example) | ^6.3.1 | React plugin for the example app |
| `typescript` (root + example) | ~6.0.3 | Typechecking and declaration emit (`rootDir: "src"`; `tsconfig.build.json` excludes tests); pinned to TS 6 because typescript-eslint 8.77 supports `<6.1` |
| `eslint`, `@eslint/js`, `typescript-eslint`, `globals`, `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh`, `eslint-plugin-simple-import-sort`, `eslint-plugin-prettier`, `eslint-config-prettier` | ESLint ^10.17.0 / @eslint/js ^10.0.1 / typescript-eslint ^8.77.0 / globals ^17.15.1 / hooks ^7.1.1 / refresh ^0.5.8 / simple-import-sort ^14.0.0 / prettier plugin ^5.5.7 / config-prettier ^10.2.0 | ESLint 10 flat-config linting and Prettier integration |
| `eslint-plugin-react-doctor` | 0.9.23 (exact) | React Doctor recommended rules (566 rules) in flat config; dev-only; Modified MIT license reviewed for dev lint use |
| `prettier` | ^3.10.3 | Code formatting and `format:check` |
| `vitest`, `@testing-library/react`, `@testing-library/dom`, `jsdom` | Vitest ^5.1.2 / Testing Library ^16 / jsdom ^31 | Unit and component tests |
| `@playwright/test` | ^1.66.1 | Dev and production browser E2E tests against the example app |
| `publint`, `@arethetypeswrong/cli` | publint ^0.3.25 / attw ^0.18.6 | Package export validation (`check:publint`) and ESM type/export validation (`check:types`) |

Peer dependencies: `react ^19.2.0`, `react-dom ^19.2.0`, `monaco-editor ^0.58.0`, `@cedar-policy/cedar-wasm ^4.16.0`. React 18 and React 19.0/19.1 are no longer supported; React 19.2+ is the supported baseline so the Activity demo can use the formal `<Activity>` API directly (the library itself does not import Activity). There is no third-party React Monaco wrapper dependency (`@monaco-editor/react` / `@monaco-editor/loader`), and the package has no other runtime dependencies. The `vscode-languageserver*` dependencies were removed together with the unused LSP layer; the worker uses the custom protocol in `src/workers/cedar.protocol.ts`. The Vite 8 upgrade also removed `vite-plugin-wasm` and `vite-plugin-top-level-await`; WASM is loaded through `/web` with an explicit initializer.

`@cedar-policy/cedar-wasm` 4.16.0 fixes GHSA-c33x-vcv4-vg3g; the peer/runtime minimum is `^4.16.0` and `pnpm audit --prod --registry https://registry.npmjs.org/` reports 0 vulnerabilities. `monaco-editor` 0.58.0 pins vulnerable `dompurify` 3.4.17, so `pnpm-workspace.yaml` overrides it to `>=3.5.0 <4.0.0` for the example's Monaco runtime; the published library does not bundle Monaco/dompurify.

Version 0.5.0 bumps `monaco-editor` to `^0.58.0` (consumed through tree-shakeable subpath exports: `monaco-editor/editor`, `monaco-editor/features/register.all`, `monaco-editor/languages/features/json/register`, plus the editor/JSON worker entries) and `@cedar-policy/cedar-wasm` to `^4.16.0`, and makes the package ESM-only (`formats: ['es']`, no CommonJS build or `require` export). See decisions 5 and 6 below.

Package manager: pnpm 12.30.1 or newer (`packageManager: pnpm@12.30.1`, `engines.pnpm: >=12.30.1`). Root, `examples/basic`, and the Next.js/Webpack framework fixtures form one pnpm workspace with a single `pnpm-lock.yaml`; the examples depend on the package via `workspace:*`. CI and publishing use `actions/checkout@v7`, `pnpm/setup@v3` (Node 24 + pnpm + store cache), and `pnpm install --frozen-lockfile`.

Node for repository tooling: Vite 8.4.5 requires `^20.19.0 || >=22.12.0`, and Vitest 5.1.2 requires `^22.12.0 || ^24.0.0 || >=26.0.0`. CI and the current development environment use Node 24. The package declares no Node `engines` constraint; `engines.pnpm` applies to pnpm-based tooling, so pnpm consumers should use 12.30.1 or newer, while npm users only need a Node version supported by their own build tooling.

TypeScript is pinned to `~6.0.3` for root and example because `typescript-eslint` 8.77 supports `<6.1`; adopting TypeScript 7 would require a dual-compiler setup and is a future follow-up. ESLint 10.17.0 (flat config), `eslint-plugin-react-doctor` 0.9.23, and Prettier 3.10.3 enforce code quality; see decision 8.

---

## Package Structure

```
cedar-monaco-editor/
├── src/
│   ├── index.ts                      # Public exports
│   ├── types.ts                      # Shared types (MonacoApi, diagnostics, editor modes)
│   ├── provider.tsx                  # CedarProvider, useCedarRuntime, optional-runtime hook
│   ├── components/
│   │   ├── MonacoEditor.tsx          # Internal thin Monaco adapter (loading/error states, lifecycle, StrictMode/Activity safe)
│   │   ├── CedarPolicyEditor.tsx     # Policy editor component
│   │   ├── CedarSchemaEditor.tsx     # Schema editor component
│   │   ├── CedarJsonEditor.tsx       # JSON editor component (multi-mode)
│   │   └── useDebouncedValidation.ts # Debounced validation + stale-result cancellation
│   ├── languages/
│   │   ├── cedar.monarch.ts          # Monarch tokenizer for Cedar policy syntax
│   │   ├── cedarschema.monarch.ts    # Monarch tokenizer for Cedar schema syntax
│   │   ├── register.ts               # Language registration with Monaco
│   │   ├── format-provider.ts        # Monaco document formatting provider binding
│   │   ├── cedar-context.ts          # Tolerant lexical scanner (completion contexts incl. nested attribute paths, action refs, entity-EID/attribute hover targets)
│   │   ├── cedar-hover-types.ts      # Shared CedarHoverTarget union incl. entity-eid (keeps modules small)
│   │   ├── cedar-attribute-types.ts  # Shared CedarAttributeBase type (`principal`/`resource`/`context`)
│   │   ├── schema-types.ts           # Structured CedarTypeInfo resolver: common-type resolution/cycle guard, nested records, commonTypes list, path helpers
│   │   ├── schema-model.ts           # Schema normalizer + local Cedar JSON parsing + action/attribute/tag scopes + commonTypes/findCommonType (re-exports schema-types)
│   │   ├── schema-markdown.ts        # Escaped Markdown docs for entities/actions/common types/attributes/enum values
│   │   ├── policy-hover.ts           # Policy hover docs (entities/actions/attributes/tag functions/enum EIDs)
│   │   ├── policy-attribute-intelligence.ts # Policy attribute candidate resolution/scoping
│   │   ├── policy-tag-intelligence.ts # Policy hasTag/getTag completion + Tag function hover
│   │   ├── schema-intelligence.ts    # Once-per-Monaco completion/hover providers, model binding, schema preload/cache (re-exports buildPolicyHover)
│   │   ├── cedar-schema-data.ts      # Schema keyword/type docs incl. external, ipaddr, decimal, datetime, duration
│   │   ├── json-context.ts           # Tolerant JSON path/state scanner for JSON completion contexts
│   │   ├── json-schema-names.ts      # Tolerant namespace/entity/action name extraction for schema-mode value inference
│   │   ├── json-intelligence.ts      # CedarJsonEditor completion provider (context/entities/schema modes; nested paths, root schema, external keys)
│   │   ├── cedar-schema-lex.ts       # Shared schema lexical helpers: comments, scan state, string-at-offset, enclosing namespace
│   │   ├── cedar-schema-symbol-hover.ts # Worker-backed hover docs for entity/common types, namespaces, attributes, action/entity UIDs
│   │   ├── cedar-schema-intelligence.ts # CedarSchemaEditor completions (multi-name decls, namespace action refs, @ annotations, external/extensions, tags types) + async symbol/enum hover
│   │   ├── json-quick-fixes.ts       # Missing JSON closing quotes/brackets for truncated documents (incl. trailing backslash)
│   │   └── cedar-quick-fixes.ts      # Verified code actions for cedar/cedarschema/json, model bindings + worker re-validation
│   ├── workers/
│   │   ├── cedar.worker.ts           # Single unified Web Worker (validate policy/schema/JSON, format, describe/link/completeness; cedar-wasm/web + await init)
│   │   ├── schema-linking.ts         # Schema resolution/link/completeness handlers (resolvePolicy/JsonSchema(s), link errors, link-schemas/schema-completeness, setSchemaLinkingWasm)
│   │   ├── cedar.protocol.ts         # Unified request/response protocol types incl. linkedSchemas, link-schemas, schema-completeness
│   │   └── cedar-service.ts          # Shared CedarWorkerService (lazy worker, init handshake, timeout, pending fallback, describeSchema cache, linkSchemas/schemaCompleteness, snapshot)
│   ├── hooks/
│   │   ├── useCedar.ts               # Async worker-backed hook sharing the provider service (validate incl. linked, format, parse, linkSchemas, schemaCompleteness)
│   │   ├── useLatest.ts              # Ref sync via effect (satisfies react-hooks/refs)
│   │   ├── useStableSchema.ts        # Stable SchemaInput identity from primitive kind/value (React Compiler-compatible)
│   │   └── useStableSchemas.ts       # Stable linked-schema array identity by type/content (internal)
│   └── __tests__/                    # Vitest tests (smoke, SSR, useCedar, adapter, worker service, schema model/context/intelligence, JSON context/intelligence, Cedar schema intelligence, quick fixes)
├── e2e/                              # Playwright tests: example, Activity, format, JSON, policy/JSON/schema intelligence, quick fixes, schema hover, linked schemas, frameworks/; production/ for built output
├── examples/
│   ├── basic/                        # Vite 8 example workspace package (two-page build; workspace:* dependency; src/monaco.ts shared setup)
│   └── frameworks/
│       ├── nextjs/                   # Next.js 16.5.3 App Router + Turbopack smoke fixture (next/dynamic ssr:false; worker URLs; workspace root)
│       └── webpack/                  # Webpack 5.114.2 production smoke fixture (swc-loader; publicPath; worker chunks + WASM)
├── pnpm-workspace.yaml               # pnpm workspace (root + examples/basic + framework fixtures; pnpm-managed minimumReleaseAgeExclude entries; allowBuilds @swc/core)
├── pnpm-lock.yaml                    # Single workspace lockfile
├── package.json                     # @gomodb/cedar-monaco-editor v0.6.0; ESM-only ("type": "module"; exports: types + import)
├── tsconfig.json                     # rootDir: "src"
├── tsconfig.build.json               # Declaration emit config (excludes src/__tests__)
├── vite.config.ts                    # Vite 8 / Rolldown ESM-only library build config
├── vite.workers.config.ts            # Vite 8 / Rolldown single-worker build config
├── vitest.config.ts                  # Unit test config
├── playwright.config.ts              # Dev E2E config (Vite dev server, port 5199)
├── playwright.prod.config.ts         # Production E2E config (vite preview, port 5200)
├── playwright.frameworks.config.ts   # Framework E2E config (Next.js port 5301; Webpack static server port 5302)
├── playwright.cross-browser.config.ts # Cross-browser production smoke (Firefox + WebKit; vite preview port 5201)
├── scripts/
│   ├── check-example-bundle.mjs      # Example bundle guard (required workers, no ts/css/html, size budget)
│   ├── check-package-ssr.mjs         # ESM-only exports + SSR render check (asserts no CJS artifact/require export)
│   ├── check-consumer.mjs            # Packs tarball + temp consumer smoke test (files, SSR, worker subpath, require rejection)
│   └── serve-static.mjs              # Minimal static server for the Webpack framework smoke fixture
├── eslint.config.js                  # ESLint 10 flat config (React Doctor recommended, React hooks, import sorting, Prettier; react-refresh scoped to example)
├── .prettierrc                       # Prettier config (singleQuote, semi, trailingComma all, printWidth 100, arrowParens always)
├── .prettierignore                   # Excludes build output, lockfiles, docs, HTML, YAML, .vscode
├── README.md
├── CHANGELOG.md                      # Release notes (included in package files)
├── LICENSE                           # Apache-2.0 (upstream license retained)
├── NOTICE                            # Upstream attribution + fork modifications (included in package files)
├── RELEASING.md                      # @gomodb release process (trusted publishing, bootstrap, rollback)
├── PLAN.md                           # This file
└── TASKS.md                          # Detailed task breakdown
```

---

## Key Design Decisions

### 1. Owned thin Monaco adapter and explicit `CedarProvider`

Components render an internal adapter (`src/components/MonacoEditor.tsx`) instead of a third-party React wrapper such as `@monaco-editor/react`. The app owns its Monaco bundle and workers and passes the Monaco instance to `<CedarProvider>`; the package never imports or loads Monaco at runtime. The provider:

- Requires `monaco` (`MonacoApi`) and `workerFactory`; removes global configuration (`configureCedarEditors`) and the dynamic Monaco fallback.
- Has no render-time side effects: language/formatting-provider registration happens in the editor adapter's effect before model creation; the provider only supplies the Monaco instance and owns the shared worker service.
- Creates one `CedarWorkerService` per provider and exposes it to editors and `useCedar` through React context.
- Renders SSR placeholder editors without creating Monaco editors, workers, or language registrations (real Monaco cannot be imported in Node/SSR). On the client without a provider, editors show an error alert and `useCedar` throws a clear `CedarProvider is required` error.
- Reads props on first mount, defers service disposal across StrictMode's setup → cleanup → setup cycle, and terminates the shared worker on real unmount.

The adapter creates and disposes the Monaco editor, model, and content subscription as one symmetric effect, making StrictMode double-mounts and React 19.2 `<Activity>` hide/show reconnects safe without leaking models. It shows `Loading editor…` while initializing and `Failed to load editor.` plus optional `onError` when Monaco initialization fails (including a missing provider). Render values consumed by effects and event handlers are kept in refs via `src/hooks/useLatest.ts`, which synchronizes refs in an effect rather than writing them during render to satisfy the `react-hooks/refs` lint rule and concurrent-rendering expectations.

### 2. Monarch over TextMate for syntax highlighting

TextMate grammars exist in `vscode-cedar` but require `monaco-vscode-api` which adds significant bundle weight. Monarch tokenizers are Monaco-native, simpler to maintain, and sufficient for Cedar's relatively small keyword set. Can upgrade to TextMate later if needed.

### 3. `CedarProvider`, shared Cedar worker service, and unified protocol

The library does NOT bundle the Cedar worker into the main entry — it exports it through the `./workers/*` package subpath as `dist/workers/cedar.worker.js` and accepts a `WorkerFactory` via `<CedarProvider workerFactory={...}>`. The consumer's bundler handles bundling the worker entry. This avoids the `data:video/mp2t` base64 encoding issue that occurs when Vite lib mode tries to inline `.ts` worker files.

The single worker uses a small custom request/response protocol (`src/workers/cedar.protocol.ts`), not LSP: requests are `init`, `validate-policy`, `format-policy`, `validate-schema`, `validate-json`, and `describe-schema`; responses are `init-response` (`ready`, `version`, optional `error`), `validate-policy-response`, `format-policy-response` (`formatted: string | null`), `validate-schema-response`, `validate-json-response`, and `describe-schema-response` (`schema`, optional `error`), all correlated by request id. `describe-schema` converts Cedar-format policy schemas to Cedar JSON with `cedarWasm.schemaToJson`.

`CedarWorkerService` (`src/workers/cedar-service.ts`) owns the shared lifecycle:

- Creates the worker lazily on the first `connect()`/request (`useCedar` connects on mount; editors connect when they validate or format).
- Runs the init handshake, records `isReady`, `cedarVersion`, and `error` in a stable snapshot for `useSyncExternalStore`, and notifies subscribers.
- Tracks pending requests by id and resolves them with per-request fallbacks on init failure, worker error, timeout, disposal, or a `postMessage` throw.
- Enforces a 10-second init timeout (configurable via `initTimeoutMs`), logs a warning, terminates the worker, and fails open.
- Treats failures as sticky for that provider: once initialization fails, requests fail open until `useCedar().retry()` / `CedarWorkerService.retry()` is called, or the provider is unmounted and mounted again (a new service/worker).
- Detaches handlers and terminates the worker on provider unmount; editors and `<Activity>` hide/show do not tear it down.
- Exposes `retry(): Promise<boolean>` on the service and as `useCedar().retry()`. If the worker is already ready it is a no-op resolving `true`; if the service is disposed it resolves `false`. Otherwise `retry()` resets and terminates the old worker, fails open its pending requests, clears `error`, `cedarVersion`, and ready state, notifies subscribers, and starts a fresh worker via `workerFactory`. Editor-only trees without `useCedar` can recover by remounting `CedarProvider`.
- Exposes `describeSchema(schema): Promise<Record<string, unknown> | null>` for schema-aware policy intelligence: caches by schema content, deduplicates in-flight conversions, caps the cache at 8 entries, and returns `null` when the schema is invalid or the worker cannot convert it (intelligence then falls back to keyword/scope suggestions).

`workerFactory` must return a fresh `cedar.worker` instance; the provider calls it once per mounted provider (and again on `retry()`). Worker failures do not trigger editor `onError` or the editor error overlay; they surface through `useCedar().error` and fail-open results.

### 4. Why one shared worker per provider

A single `cedar.worker` and one WASM instance serve policy validation/formatting, schema validation, and JSON validation for all editors and `useCedar` hooks under a provider. This avoids loading a second WASM module on the main thread, keeps startup and memory bounded as users open multiple tabs/editors, and preserves one consistent Cedar version/diagnostic source. Provider boundaries provide isolation when needed: each provider gets its own service and worker, and a failed worker is replaced by `useCedar().retry()`/`service.retry()` or by remounting the provider. Failures fail open rather than hanging editors, and `useCedar` exposes the error.

### 5. Vite 8 (Rolldown) build, ESM-only packaging, and explicit `/web` WASM loading

The library, worker, and example are built with Vite 8.4.5 (Rolldown). The Vite 8 configs use `rolldownOptions` (in place of `rollupOptions`) and `import.meta.dirname` (in place of `__dirname`). The library build externalizes `react`, `react-dom`, `react/jsx-runtime`, `monaco-editor` plus the three tree-shakeable Monaco subpaths (`monaco-editor/editor`, `monaco-editor/features/register.all`, `monaco-editor/languages/features/json/register`), and both Cedar WASM entries (`@cedar-policy/cedar-wasm` and `@cedar-policy/cedar-wasm/web`); the worker build externalizes both Cedar WASM entries and emits only `dist/workers/cedar.worker.js`. The example build has two Rolldown inputs (`index.html` and `activity.html`) and uses only `@vitejs/plugin-react` as a Vite plugin; `vite-plugin-wasm`, `vite-plugin-top-level-await`, and `worker.plugins` were removed.

**ESM-only (breaking in 0.5.0).** The library build uses `formats: ['es']` and emits only `dist/cedar-monaco-editor.js`; `package.json` sets `"type": "module"`, points `main` at that ESM file, and exposes only `types` and `import` in `exports` (no `require`). `require('@gomodb/cedar-monaco-editor')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`; CommonJS consumers must migrate to ESM `import` (native Node ESM or an ESM-aware bundler). `pnpm check:package` asserts the package is ESM-only and that no `.cjs` artifact or `require` export exists.

The unreleased post-0.6.0 build on `main` is one ESM library bundle of 93.46 kB (23.94 kB gzip) plus one `cedar.worker` of 8.63 kB (2.50 kB gzip), alongside the declarations. The 0.6.0 release build was 68.43 kB (17.90 kB gzip).

The shared worker loads `@cedar-policy/cedar-wasm/web` and awaits its default initializer (`await mod.default()`). The `/web` entry is required for production builds: the default `@cedar-policy/cedar-wasm` ESM entry initializes WASM through import side effects, but its `sideEffects` field only lists `./snippets/*`, so Vite 8/Rolldown can tree-shake the default entry out of a production bundle. Importing `/web` and awaiting initialization explicitly keeps Cedar WASM reachable and initialized before the worker reports `ready: true`. Neither editors nor `useCedar` load WASM on the main thread.

`pnpm build` emits declarations with `tsc --emitDeclarationOnly -p tsconfig.build.json`. `tsconfig.build.json` extends `tsconfig.json` (which sets `rootDir: "src"`) and excludes `src/__tests__`, so test declarations are not published in `dist`. Source-relative imports/exports use explicit `.js` specifiers, so emitted declarations resolve under TypeScript `moduleResolution: "node16"`/`"nodenext"` (bundler resolution was already working). The unreleased follow-up's `pnpm pack` produces a 47-file tarball containing `dist` (including the new declaration files), `README.md`, `CHANGELOG.md`, `LICENSE`, and `NOTICE`; 0.6.0 shipped 35 files.

Before publishing, the package is validated with `pnpm check:package` (ESM/SSR smoke), `pnpm check:publint` (`publint --strict`), `pnpm check:types` (`attw --pack . --profile esm-only`), and `pnpm check:consumer` (packs the tarball, extracts it into a temporary consumer project with symlinked peers, and checks shipped files, SSR imports, `workers/*` subpath resolution, and ESM-only `require()` rejection). The main CI job and the publish workflow run these checks; publish runs them before `pnpm publish --no-git-checks`.

Vite 8 is the primary build toolchain and needs no `optimizeDeps.exclude` entries. The Next.js 16 App Router/Turbopack and Webpack 5 smoke fixtures verify the built package outside Vite (design decision 15).

When the package is consumed through a pnpm workspace link (`workspace:*`, as `examples/basic` does) or a local `file:` alias, the app and the repository root can each resolve `monaco-editor` and React. `examples/basic/vite.config.ts` sets Vite's `resolve.dedupe: ['monaco-editor', 'react', 'react-dom']` so the app and the package share one instance; the README documents the same setting for workspace/local-link consumers.

### 6. Monaco 0.58 tree-shakeable imports, JSON opt-in, and bundle guard

Version 0.5.0 bumps `monaco-editor` to `^0.58.0` and consumes only the pieces the app needs:

- App/setup: `monaco-editor/editor`, `monaco-editor/features/register.all`, and `monaco-editor/languages/features/json/register`; Monaco workers: `monaco-editor/editor/editor.worker?worker` and `monaco-editor/languages/features/json/json.worker?worker`. The package never imports Monaco at runtime (types only) and has no dynamic fallback.
- `CedarProvider`'s `monaco` accepts the exported, narrower `MonacoApi` (`editor` + `languages`), structurally satisfied by the tree-shaken namespace, the full namespace, or a custom subset.
- JSON is opt-in: apps using `CedarJsonEditor` must import `monaco-editor/languages/features/json/register` and provide `json.worker`. The example calls `jsonDefaults.setDiagnosticsOptions({ validate: false })` so only the Cedar worker emits JSON markers while Monaco's JSON feature still provides highlighting/completion/hover and `json.worker` still loads.
- The root Vite config externalizes `monaco-editor` plus the three tree-shakeable subpaths; the worker build externalizes both Cedar WASM entries. The Vitest `monaco-editor` alias was removed because 0.58 exposes ESM entries through `exports`.
- The example's `optimizeDeps.include` lists the same three Monaco subpaths. Listing root `monaco-editor` there pre-bundles every language definition in dev, while omitting the subpaths on a cold start can trigger a dev-server re-optimization. Importing individual editor features instead of `features/register.all` did not reduce total bundle size while the JSON feature is present (JSON mode pulls in many editor contributions) and made features such as command palette/format fragile, so the all-features entry is intentional.
- `pnpm check:bundle` (`scripts/check-example-bundle.mjs`) inspects `examples/basic/dist` after the example build, reports total file count/raw/gzip size, requires the `editor`, `json`, and `cedar` worker bundles, rejects unexpected `ts`/`css`/`html` (or any other) workers, and enforces a 12 MiB raw / 3.2 MiB gzip budget. CI runs it on the React 19 leg.

Measured example production bundle (`examples/basic/dist`):

| Configuration | Files | Raw | Gzip |
|---|---|---|---|
| `monaco-editor` 0.52.2 baseline (historical two-page example) | 99 | 8.69 MiB | 2.61 MiB |
| `monaco-editor` 0.58, root entry (historical two-page example) | 104 | 18.17 MiB | 4.74 MiB |
| `monaco-editor` 0.58, tree-shaken (current two-page example, unified worker) | 13 | 9.50 MiB | 2.82 MiB |

Historical note: an earlier 0.5.0 build that temporarily included a third fallback demo page and per-editor Cedar workers measured 27 files / 9.46 MiB raw / 2.81 MiB gzip, with initial editor assets around 1.07 MiB gzip versus about 0.89 MiB for 0.52.2 (fallback-entry preload plus Monaco 0.58 growth). That fallback page and the per-editor workers were removed in the `CedarProvider`/unified-worker architecture; the current example is back to two pages (`index.html` + `activity.html`) with one shared `cedar.worker`, and its production HTML preloads only the Monaco chunk and CSS (no fallback entry).

Importing the root entry pulls in every language definition plus the TypeScript, CSS, and HTML services and workers. The tree-shaken build keeps the example near the 0.52 baseline. E2E verifies the worker set: the JSON flow loads `editor.worker`, `json.worker`, and the unified `cedar.worker`; format, Activity, and production flows assert the unified `cedar.worker`; and the removed per-editor `cedar-policy`/`cedar-schema`/`cedar-json` workers never load.

Deferring `monaco-editor/languages/features/json/register` was evaluated and not adopted. Monaco 0.58 already lazy-loads `jsonMode` and `json.worker` when the JSON tab opens; additionally lazy-registering the JSON feature saved only ~0.3–0.7 KiB initially and nothing in the deployed total, and it required blocking editor creation because late registration does not work. The static JSON register plus `features/register.all` setup is retained.

### 7. TypeScript 6.0.3

Root and example use TypeScript `~6.0.3` (`tsc` 6.0.3). The toolchain was moved from TypeScript 7 to TypeScript 6 because `typescript-eslint` 8.77 supports TypeScript `<6.1`; adopting TypeScript 7 would require running a dual compiler for linting and is deferred to a future follow-up. `tsconfig.json` keeps `rootDir: "src"`, which remains required for declaration emit: without it, TypeScript 6's `tsc --emitDeclarationOnly -p tsconfig.build.json` reports TS5011 because the common source directory must be set explicitly, while `--noEmit` typechecking is unaffected. No source migration was required and the emitted declarations are unchanged. Project build/typecheck scripts consume TypeScript through its CLI (`tsc --noEmit` and `tsc --emitDeclarationOnly`); `typescript-eslint` additionally uses the TypeScript 6 compiler API for parsing, but no type-aware rules/`parserOptions.project` are enabled, so `pnpm typecheck` owns type checking.

### 8. Code quality: ESLint 10 flat config, React Doctor, and Prettier 3

The repository uses ESLint 10 (`eslint.config.js`, adapted from `cuiyu/web` with TanStack-specific rules omitted), `eslint-plugin-react-doctor` 0.9.23, and Prettier 3.10.3:

- `eslint.config.js` combines `@eslint/js` recommended, `typescript-eslint` recommended (non-type-aware; no `parserOptions.project`), `eslint-plugin-react-hooks` flat recommended, `simple-import-sort` for imports/exports, and `reactDoctor.configs.recommended` (566 rules) enabled globally and immediately before the Prettier config so formatting resolves last. `eslint-plugin-react-refresh` is scoped to `examples/basic/src/**` only, since the library entry exports components, hooks, constants, and types and is not a Fast Refresh boundary.
- `eslint-plugin-react-doctor` is pinned to exactly `0.9.23` as a devDependency and is not shipped in the published package. Its license is Modified MIT: it adds prior-written-permission requirements for using the code as AI training/fine-tuning/evaluation data and for selling or offering a substantially derived hosted/managed service. This was reviewed and accepted for dev-only lint usage.
- `max-lines` (400) and `max-lines-per-function` (300) are warnings for production source and are exempted for tests and E2E. `pnpm lint` uses `--max-warnings 0`, so new warnings fail CI. Underscore-prefixed unused parameters/variables are allowed (`argsIgnorePattern`/`varsIgnorePattern: '^_'`).
- Prettier config (`.prettierrc`): `singleQuote: true`, `semi: true`, `trailingComma: 'all'`, `printWidth: 100`, `arrowParens: 'always'`. `.prettierignore` excludes dependencies/build output, lockfiles, docs (`*.md`), HTML, YAML, and `.vscode`. `eslint-plugin-prettier/recommended` runs formatting diagnostics inside `pnpm lint`; `pnpm format:check` is a standalone local check and `pnpm format` writes changes.
- `react-you-might-not-need-an-effect` was evaluated but is **not** introduced: it reported 5 false-positive errors in `MonacoEditor` (`no-adjust-state-on-prop-change`, `no-external-store-subscription`, `no-event-handler`) and overlaps effect rules already enforced by React Doctor. It is deferred and not part of v1.
- Fixes driven by the new rules include stable diagnostic keys in `examples/basic/src/App.tsx` and `examples/basic/src/activity.tsx` (array-index keys removed), an async/await click handler in the adapter test replacing a floating `.then`, `src/hooks/useLatest.ts` (effect-based ref sync instead of render-time ref writes to satisfy `react-hooks/refs`), regex `no-useless-escape` cleanups, and a renamed fixture parameter.
- Scripts: `lint` (`eslint . --max-warnings 0`), `lint:fix`, `format` (`prettier --write .`), `format:check` (`prettier --check .`). CI runs `Lint` after tests on the React 19 leg.

### 9. React Compiler compatibility

React Compiler is **not enabled** in the Vite build, the library output, or CI; no compiler plugin or runtime dependency is added. The source is nevertheless kept compiler-compatible so adoption can be evaluated later.

- An audit using `oxc-transform-react` 0.156.0 (`reportDiagnostics`) reproduced three diagnostics in the pre-fix source: two `react-hooks/exhaustive-deps` suppression failures (inline schema dependencies in `CedarPolicyEditor` and `CedarJsonEditor`) and one `try`/`finally`-without-`catch` HIR-lowering failure in `MonacoEditor`.
- After the fixes, all components and hooks under `src/` compile with 0 diagnostics and emit compiler memoization output. No `eslint-disable` directives remain in `src/`.
- `src/hooks/useStableSchema.ts` reconstructs `SchemaInput` from its primitive kind/value, giving inline `{ type, value }` schema objects a stable identity via `useMemo`; `CedarPolicyEditor` and `CedarJsonEditor` use it in their validation callbacks and no longer carry `eslint-disable react-hooks/exhaustive-deps` suppressions.
- `MonacoEditor` sets its external-value guard to `false` in a `catch` block and rethrows, then sets it to `false` after the `try` on success; this preserves behavior while avoiding a `try`/`finally` without a `catch`.
- Optional future work: add `oxc-transform-react` as a devDependency and a CI step that runs this compilation check before enabling React Compiler for builds. The audit tool and compiler plugin are not part of the current dependency set or CI.

### 10. Progressive feature delivery

- **v0.1**: Validation + formatting (diagnostics via WASM, no completion)
- **v0.2**: Basic completion (keywords, built-in types)
- **v0.3**: Schema-aware completion (entity types, attributes, actions)
- **v1.0**: Full feature parity with internal CedarCodeEditor
- **P1 increments (0.6.0)**: shared editor props, typed options, React 19 ref handle, and accessibility/loading improvements; plus Phase 1 schema-aware policy completions/hover, Phase 2 schema-aware JSON completion and Cedar schema completion/hover, verified policy quick fixes, Next.js/Webpack 5 framework coverage, and Firefox/WebKit cross-browser production smoke. P1 is complete in 0.6.0, which is the current release; the unreleased post-0.6.0 schema follow-up is tracked above with tests 90, library 93.46 kB (23.94 kB gzip), worker 8.63 kB (2.50 kB gzip), 47-file tarball, and limitations (public linking/completeness via useCedar methods; CedarSchemaEditor single-schema/no linkedSchemas; JSON quick fixes truncated closers only; schema quick fixes EOF structural only; JSON tag values validation-only/no hover; JSON hover absent; schema enum value completion absent; annotation names only; unqualified action UID strings; link errors not source-mapped)

### 11. Testing and CI coverage

- **Unit/component tests (`pnpm test`, 12 files / 90 tests)**: smoke (2: exports include `CedarProvider` and removed setup is absent), SSR (4: placeholders without provider, numeric height, wrapper className/aria/busy/custom loading text, provider with no render-time side effects/no worker/editor/language registration), `useCedar` (8: connect/snapshot, async validate/format/parse, linked validate + `linkSchemas`/`schemaCompleteness`, init failure, worker failure during a request, retry recovery without provider remount, timeout, throws outside provider), Monaco adapter (14: lazy shared worker reuse, per-provider isolation, `useCedar`/editor worker sharing, StrictMode, controlled value, options/theme, inline `onValidate`, error state, client behavior without provider, fail-open init failure, Activity, `readOnly`/`ariaLabel`/`options` + ref handle, custom error text, Cedar JSON schema completion binding), `CedarWorkerService` (15: lazy init/version, shared concurrent routing, JSON modes, unknown ids, `ready:false` + default error, retry after failure and while initializing, timeout/clearance, worker errors before/after ready, describe-schema cache/dedupe, `linkSchemas`/`schemaCompleteness` success/error, dispose), schema model (6: namespaces/common types/enums/tags/actions, local JSON vs worker Cedar text, action groups + attribute scoping, common-type shape/context + nested-record resolution, namespace/root fallback + explicit action `memberOf` type semantics, external entity/action flags), Cedar context (6: scope/entity/action positions, dot/has attributes, nested paths, comment/string suppression, action refs in equality/group/array, hover targets incl. entity EID `entity-eid`), schema intelligence (8: entity/action completions, action-scoped attributes, no-schema fallback, hover docs, nested record/common-type completion/hover, enum EID completion + enum value hover, external declaration labels, tag method completion + Tag function hover on tagged entities), JSON context (4: top-level keys/existing keys, entity/UID/attrs/parent paths, enclosing ranges, incomplete strings/comments), JSON intelligence (8: context attributes/existing-key filtering, entity structure/attrs incl. enum `uid.id`, unknown-type fallback, schema keys/type values incl. `enum`/`external`, plain-JSON/no-suggestion cases, nested context/entity attribute keys, schema-mode entity/action name and action-id inference, root-schema structural keys), Cedar schema intelligence (8: general keywords/types/names incl. external/extensions, multi-name entity/action declarations, namespace-qualified action refs, `@` annotation names, type-after-colon, appliesTo/in contexts, action UID strings/comment suppression, types after `tags `, keyword/type hover, enum definition-string hover, symbol hover for entities/common types/namespaces/attributes/actions, comment/annotation/unknown suppression), and quick fixes (7: entity/action typo replacement, trailing attribute-only edit, EOF semicolon/closers, trailing whitespace, Cedar schema EOF semicolon/brace fixes, JSON closing quotes/brackets incl. trailing backslash, rejection of unclear/unverified fixes). The 0.6.0 P1/schema-intelligence/quick-fix tests shipped 74 tests; the unreleased follow-up adds 16 tests (schema-model +3, schema-intelligence +3, json-intelligence +3, cedar-schema-intelligence +3, cedar-quick-fixes +2, worker-hooks +1, useCedar +1) for 90. All 90 tests run unconditionally on React 19.2+; the Activity test is no longer skipped.
- **Lint/format checks**: `pnpm lint` (`eslint . --max-warnings 0`, including React Doctor's 566 recommended rules and `eslint-plugin-prettier` diagnostics) and `pnpm format:check` (`prettier --check .`) both pass clean. CI runs the `Lint` step after tests on the React 19 leg; `format:check` is available locally and formatting violations also fail `lint`.
- **Package artifact check (`pnpm check:package`)**: `scripts/check-package-ssr.mjs` imports the built ESM entry, asserts the package is ESM-only (`"type": "module"`, no `dist/cedar-monaco-editor.cjs`, no `require` export), verifies the public exports (`CedarProvider`, editors, `useCedar`, `registerCedarLanguages`, `VERSION`) and `VERSION` match `package.json`, and server-renders each editor placeholder. CI runs the `Check built package ESM SSR` step after the package build on the React 19 leg.
- **Packaging/type/export checks**: `pnpm check:package` (ESM-only exports/VERSION + SSR placeholder smoke), `pnpm check:publint` (`publint --strict`), `pnpm check:types` (`attw --pack . --profile esm-only`), and `pnpm check:consumer` (packs the tarball, extracts it into a temporary consumer project with symlinked peers, and verifies shipped files, SSR import without Monaco, `workers/*` subpath resolution, and ESM-only `require()` rejection). The main CI job runs these after `pnpm build`; the publish workflow runs them before `pnpm publish --no-git-checks`. The current unreleased tarball has 47 files (0.6.0 shipped 35); `pnpm check:package` passes with 0.6.0.
- **Bundle guard (`pnpm check:bundle`)**: `scripts/check-example-bundle.mjs` inspects `examples/basic/dist` after the example build, reports total file count/raw/gzip size (currently 13 files / 9.50 MiB raw / 2.82 MiB gzip on React 19.3.1), requires the `editor`, `json`, and `cedar` workers, rejects unexpected `ts`/`css`/`html` (or other) workers, and enforces a 12 MiB raw / 3.2 MiB gzip budget. CI runs it on the React 19 leg.
- **Dev E2E (`pnpm test:e2e`, 27 tests)**: `playwright.config.ts` runs `e2e/` (ignoring `e2e/production/`) in Chromium against a Vite dev server launched via `pnpm run dev` from `examples/basic` on `127.0.0.1:5199` serving `/` and `/activity.html`. The example production build is not required for this suite. Coverage: main page (4 tests: real Monaco + initial diagnostics, Policy/Schema/Entities/Context tabs on both sample schema modes, invalid-policy diagnostics, invalid content/diagnostics surviving a tab round trip), the React 19.2 `<Activity>` demo, Format Document (`Shift+Alt+F`) policy formatting, JSON-editor diagnostics, two schema-aware policy-editing tests (entity/attribute completions with a JSON schema, including `hasTag` after `principal.`; Cedar-text schema conversion via the worker), five JSON/Cedar-schema intelligence tests (context keys, entity attrs from `uid.type`, Cedar JSON schema namespace keys, schema-mode entity/action/action-id inference, Cedar schema type after `:`), six policy quick-fix tests (missing semicolon, entity typo, unfinished delimiters, attribute typo, unterminated string, trailing comment), two Cedar schema quick-fix tests (missing semicolon, unclosed braces), one Cedar JSON quick-fix test (closes a truncated JSON schema from the code action menu), one schema-symbol hover test (`e2e/schema-hover.spec.ts`: entity, common type, and action hover from the current schema), and three linked-schemas tests (`e2e/linked-schemas.spec.ts`: linked policy validation + `resource.name` completion; policy quick fix with linked schemas; linked JSON entities validation + `attrs.name` completion + JSON quick fix). The follow-up expands existing assertions (including the `hasTag` assertion) and adds the schema/JSON quick-fix, schema-mode inference, schema-symbol hover, and linked-schemas tests; nested policy completion (`principal.address.` → `city`, `context.meta.photo.` → `file_size`), enum EID completion (`App::Color::"` → `red`), nested JSON context (`meta.photo.` → `file_size`), and nested JSON entities (`address.` → `city`) are covered. Tests assert the unified `/cedar.worker` and that legacy per-editor Cedar workers never load; the JSON test asserts a single `.squiggly-error` marker with `editor.worker` + `json.worker` + `cedar.worker` loaded. The Activity demo imports `<Activity>` directly from `react` and hides/shows the policy editor inside it; hiding runs editor effect cleanups (disposing Monaco) while the provider-owned shared worker remains available, showing recreates the editor and recomputes diagnostics. There is no availability probe or React 18 fallback; Activity tests run unconditionally. Locally, bundled Chromium is used by default; `PLAYWRIGHT_CHANNEL=chrome` selects a system Chrome.
- **Production E2E (`pnpm test:e2e:prod`, 2 tests)**: `playwright.prod.config.ts` runs `e2e/production/` against `vite preview` (launched via `pnpm run preview`) of `examples/basic/dist` on `127.0.0.1:5200`; the example must be built first. It covers the production main page (real bundled-worker Cedar diagnostics, not a "Cedar wasm not initialized" fallback) and the production Activity hide/show flow; both assert the unified bundled `cedar.worker` and no legacy Cedar workers, and the Activity test runs unconditionally. This guards Rolldown tree-shaking, `/web` initialization, and worker bundling in the built output.
- **Framework E2E (`pnpm test:e2e:frameworks`, 2 tests)**: `playwright.frameworks.config.ts` defines `nextjs` (port 5301, `next start` of `examples/frameworks/nextjs`) and `webpack` (port 5302, `scripts/serve-static.mjs` serving `examples/frameworks/webpack/dist`) projects; both require `pnpm build` + `pnpm framework:build`. `e2e/frameworks/smoke.spec.ts` runs one shared test per project: Monaco renders, initial `No issues found.`, at least one Web Worker starts, and an invalid policy yields Cedar worker diagnostics plus a squiggle. Covers the Next.js 16 App Router/Turbopack and Webpack 5 production bundles; see design decision 15.
- **Cross-browser E2E (`pnpm test:e2e:cross-browser`, 4 tests)**: `playwright.cross-browser.config.ts` runs `e2e/production` (2 tests) in Firefox and WebKit against `vite preview` of `examples/basic` on `127.0.0.1:5201`; output `test-results-cross-browser`. Requires `pnpm build` + example build + Firefox/WebKit browsers. Firefox production smoke was verified locally and WebKit production smoke was verified in the Playwright v1.66.1 Ubuntu container; CI runs both with `--with-deps` (see design decision 16).
- **React Compiler compatibility (out-of-band, not CI)**: an audit with `oxc-transform-react` 0.156.0 (`reportDiagnostics`) confirmed all `src/` components and hooks compile with 0 diagnostics after the fixes in decision 9. No compiler plugin is enabled in the build or CI, and the audit tool is not currently a dependency.
- **CI**: GitHub Actions runs three jobs, all on Node 24 with `actions/checkout@v7`, `pnpm/setup@v3` (Node 24 + pnpm + store cache), and `pnpm install --frozen-lockfile` (the workspace install covers `examples/basic` and the framework fixtures):
  - **React 19 (main)** — React 19.3.1: `pnpm test` (all 90 tests, no skips), `pnpm lint`, `pnpm build`, `pnpm check:package`, `pnpm check:publint`, `pnpm check:types`, `pnpm check:consumer`, `pnpm --dir examples/basic typecheck`, `pnpm --dir examples/basic build`, `pnpm check:bundle` (13 files / 9.50 MiB raw / 2.82 MiB gzip), `pnpm framework:build`, and `pnpm framework:typecheck`; then installs Playwright's bundled Chromium (`pnpm exec playwright install --with-deps chromium`, cached) and runs `pnpm test:e2e:frameworks` (2 tests), `pnpm test:e2e` (27 tests), and `pnpm test:e2e:prod` (2 tests).
  - **Cross-browser production smoke** — dedicated job: Node 24, frozen workspace install, root build, example build, cached Playwright browsers, `pnpm exec playwright install --with-deps firefox webkit`, and `pnpm test:e2e:cross-browser` (4 tests: Firefox 2 + WebKit 2).
  - **React 19.2.0 (minimum)** — installs React 19.2.0 via `pnpm add` overrides and runs 90 unit tests, typecheck, build, `pnpm check:package`, example typecheck/build, and `pnpm check:bundle` at 13 files / 9.42 MiB raw / 2.79 MiB gzip; no E2E or framework-fixture job on this leg (fixtures pin React 19.3.1).

### 12. Schema-aware policy editing (Phase 1, 0.6.0)

`CedarPolicyEditor` offers schema-aware completions and hover when `schemaIntelligence` is enabled (default `true`) and a `schema` is supplied. It is included in 0.6.0 and adds no new root exports.

- **Schema model (`src/languages/schema-model.ts`):** normalizes the JSON produced by `cedarWasm.schemaToJson` into flattened, namespace-qualified namespaces, entity types (including common types, enums, tags, and entity names), actions (`appliesTo` principal/resource/context attributes and action groups), a sorted `commonTypes` list (`CedarCommonTypeInfo`: name, display type, `typeInfo`, annotations) with `findCommonType`/`commonTypeMarkdown`, and local Cedar JSON parsing/scoping helpers. `getEntityAttributes`/`getEntityTags` share the entity-scoping helper so policy tag support follows action context.
- **Worker/describe-schema:** the worker's `describe-schema` request converts Cedar-format schemas with `schemaToJson`; `CedarWorkerService.describeSchema` caches by schema content, deduplicates in-flight conversions, and caps the cache at 8 entries.
- **Providers and preload (`src/languages/schema-intelligence.ts`):** completion and hover providers register once per Monaco instance (`WeakSet`) and bind per model through a `WeakMap` supplying schema/service/enabled state. `cedarJson` schemas are parsed locally; Cedar-text schemas are converted in the worker in the background so completions/hover never block on initialization. Resolved models are cached (8-entry cap).
- **Context scanner (`src/languages/cedar-context.ts`):** a tolerant lexical scan (not a full Cedar parser) handles scope variables, `is`/`has`/dot positions, action UID strings, `action ==`/`in` references including arrays, and suppresses matches in comments and ordinary strings. Completion contexts: scope variable, entity type, action UID (in/out string), attribute (`principal`/`resource`/`context`, scoped by action references), and expression fallback; without a usable schema, scope/expression positions fall back to scope variables/keywords.
- **Hover:** entity types, action UIDs, and attributes resolve to schema-derived documentation built with escaped Markdown; hover uses the same action scope heuristic for attributes.
- **Limits:** Phase 1 covers `CedarPolicyEditor`; JSON/schema editor intelligence is delivered in Phase 2 (design decision 13), policy quick fixes in design decision 14, framework coverage in design decision 15, and cross-browser production smoke in design decision 16 (P1 complete). JSON hover remains a limitation in P1; Cedar schema and JSON structural quick fixes are delivered in the post-0.6.0 follow-up (design decision 17). Action scoping is heuristic and there is no full semantic parser or arbitrary hover analysis.

### 13. Schema-aware JSON and Cedar schema editing (Phase 2, 0.6.0)

`CedarJsonEditor` and `CedarSchemaEditor` accept `schemaIntelligence?: boolean` (default `true`). They are included in 0.6.0 and add no root exports.

- **JSON context scanner (`src/languages/json-context.ts`):** tolerant scan (not an AST) up to the cursor, tracking object/array containers, partial strings, existing keys, current key, enclosing object ranges, and array indices, so completion works while JSON is incomplete/invalid.
- **JSON completions (`src/languages/json-intelligence.ts`):** `context` mode suggests top-level context keys for `mode.action` (existing keys filtered; unknown action falls back to all actions' context attributes); `entities` mode suggests entity keys (`uid`, `attrs`, `parents`, `tags`), UID keys (`type`, `id`), attribute keys from the current `uid.type` (or all entity attributes when unknown), and entity types for `uid.type`; `schema` mode suggests Cedar JSON schema structural keys (namespace/entity/action/appliesTo/shape/attribute-type/memberOf) and type keywords/entity values. In-string keys insert bare keys; elsewhere `"key": `; values are quoted/unquoted as appropriate. No suggestions in plain `json` mode. A `json` completion provider registers once per Monaco but only responds to `CedarJsonEditor`-bound models; unrelated JSON editors are untouched and Monaco's built-in JSON completion may also appear. **No JSON hover yet.**
- **Cedar schema intelligence (`src/languages/cedar-schema-intelligence.ts`):** syntactic completions for static keywords, built-in types (`String`, `Long`, `Bool`, `Set`, `Record`, `Entity`, `Extension`), and names declared in the current document; contexts for general positions, type positions after `:` and after `tags ` (unreleased follow-up), `appliesTo` keys (`principal`, `resource`, `context`), `in` lists (entity names/`Action::"name"` UIDs), and action UID strings; comments/strings suppressed outside action UID string context. Static keyword/type hover remains; the unreleased follow-up adds async worker-backed symbol hover for entities/common types/namespaces/attributes/actions/entity UIDs (design decision 17).
- **Shared mechanics/limits:** same once-per-Monaco registration and `WeakMap` model bindings; `schemaIntelligence={false}` returns no completions/hover. JSON completion is cursor-path heuristic and has no hover; JSON tag values remain validation-only (no completion/hover); Cedar schema completion remains syntactic, with keyword/type hover, enum definition-string value hover, and the unreleased async symbol hover; schema enum value completion remains absent; annotation completion covers names only; action UID string completion inside `Action::"` remains unqualified. Policy extension functions/operators and full grammar contexts remain limited. No schema validation beyond worker diagnostics, and only structural schema/JSON quick fixes (schema EOF structural only; JSON truncated closers only); link errors are not source-mapped. Public linking/completeness are exposed through `useCedar` methods (not standalone root functions); editor linking uses `linkedSchemas` props; `CedarSchemaEditor` remains single-schema with no `linkedSchemas`. Built-in Monaco JSON completion may also appear. Quick fixes are delivered for policy in design decision 14 and structural schema/JSON fixes in the follow-up; cross-browser smoke in design decision 16 (P1 complete); JSON hover remains a limitation.

### 14. Verified policy quick fixes (P1, 0.6.0)

`CedarPolicyEditor` accepts `quickFixes?: boolean` (default `true`; suppressed when `readOnly`). In 0.6.0 quick fixes are policy-only and add no root exports; Cedar schema and JSON structural fixes are delivered in the post-0.6.0 follow-up (design decision 17).

- **Provider and binding (`src/languages/cedar-quick-fixes.ts`):** a `cedar` code-action provider registers once per Monaco (`WeakSet`) and binds per model via `WeakMap`. `CedarPolicyEditor` supplies a snapshot of validated content and diagnostics; actions are offered only when validated content equals current model text, `quickFixes` is enabled, the editor is not `readOnly`, diagnostics are non-empty, and the worker service exists/ready.
- **Typo fixes:** parse Cedar's `did you mean \`…\`?` help and the unrecognized entity/action/attribute message. Replace entity types, action UIDs, and attributes; attribute edits replace only the trailing accessed attribute so `principal.`/`resource.`/`context.` chains are preserved. Edits check current text at the target range to reject stale diagnostics.
- **EOF/quote fixes:** when `unexpected end of input` is reported, insert `;` at the parser's end-of-input offset (before trailing whitespace/comments), or close unclosed `)`/`]`/`}` then add `;`. An unterminated string reported as `invalid token` at the opening quote is closed at the trimmed end and unfinished brackets/`;` are appended.
- **Verification/safety:** every candidate is applied to a copy and re-validated through the shared Cedar worker. It is offered only when the candidate has strictly fewer diagnostics than the current text and the service snapshot is ready afterwards, avoiding stale ranges and fail-open zero-diagnostic false positives. Ambiguous candidates and non-EOF syntax errors yield no fix. `quickFixes={false}`/`readOnly` suppress actions.
- **Limits:** `CedarPolicyEditor` only; EOF termination/delimiters (plus unterminated-string invalid-token repair) and schema typos only (mid-file/multi-policy missing semicolons and other syntax errors are not fixed); JSON/schema editors have no quick fixes yet. Cross-browser production smoke is delivered in design decision 16; P1 is complete.

### 15. Framework coverage: Next.js 16 App Router/Turbopack and Webpack 5 (P1, 0.6.0)

Two production smoke fixtures under `examples/frameworks` verify the built package outside Vite. No library API changes are involved.

- **Next.js (`examples/frameworks/nextjs`):** Next.js 16.5.3 App Router + Turbopack with React 19.3.1. `app/page.tsx` is a client component that loads `components/EditorShell` via `next/dynamic` with `ssr: false`; `EditorShell` is a client component that sets `self.MonacoEnvironment` workers with `new Worker(new URL('monaco-editor/editor/editor.worker.js' | '.../json.worker.js', import.meta.url))` and creates the Cedar worker with `new Worker(new URL('@gomodb/cedar-monaco-editor/workers/cedar.worker', import.meta.url))`. `next.config.ts` sets `reactStrictMode`, `outputFileTracingRoot`, and `turbopack.root` to the pnpm workspace root. Verified with `next build` (Turbopack) and `next start` smoke.
- **Webpack (`examples/frameworks/webpack`):** Webpack 5.114.2, `swc-loader` + `@swc/core` 1.16.32, `css-loader`/`style-loader`, production build, `output.publicPath: '/dist/'`, `.wasm` handled as `asset/resource`, worker chunks and the Cedar WASM asset emitted, served by `scripts/serve-static.mjs`. `optimization.concatenateModules: false` is required: Webpack/Terser scope hoisting with Monaco 0.58 otherwise fails in production initialization with `Cannot read properties of undefined (reading 'getJSONSchema')`. The fixture is a smoke app, not a size benchmark.
- **Framework E2E:** `playwright.frameworks.config.ts` defines `nextjs` (port 5301, `next start`) and `webpack` (port 5302, static server) projects. `e2e/frameworks/smoke.spec.ts` runs one shared test per project: Monaco renders, initial diagnostics show `No issues found.`, at least one Web Worker starts, and an invalid policy yields Cedar worker diagnostics plus a squiggle. The suite has 2 tests.
- **Scripts/CI:** root scripts `framework:typecheck`, `framework:build`, and `test:e2e:frameworks`; both fixtures are pnpm workspace packages consuming the local package via `workspace:*`. CI's main React 19.3.1 leg runs `pnpm framework:build` and `pnpm framework:typecheck` after the package/example build and `check:bundle`, then `pnpm test:e2e:frameworks` after Chromium install and before dev E2E. The React 19.2.0 minimum job does not run framework fixtures (they pin React 19.3.1).
- **P1 status:** cross-browser production smoke is delivered in design decision 16; P1 is complete.

### 16. Cross-browser production smoke: Firefox and WebKit (P1, 0.6.0)

- **Config:** `playwright.cross-browser.config.ts` reuses the existing production smoke suite (`e2e/production`, 2 tests) with `firefox` (Desktop Firefox) and `webkit` (Desktop Safari) projects against `vite preview` of `examples/basic` on `127.0.0.1:5201`, outputting to `test-results-cross-browser`. Root script: `test:e2e:cross-browser` (4 tests: Firefox 2 + WebKit 2).
- **Coverage:** production main page with real Monaco and bundled Cedar worker/WASM diagnostics, plus the production React 19.2 `<Activity>` hide/show flow. Chromium continues to run the full matrix in the main job (framework E2E 2 + dev E2E 19 + production E2E 2); the cross-browser suite is production smoke only.
- **CI:** a dedicated `cross-browser` job (ubuntu-latest, 20-minute timeout) runs checkout, pnpm setup, `pnpm install --frozen-lockfile`, root build, example build, Playwright browser cache, `pnpm exec playwright install --with-deps firefox webkit`, and `pnpm test:e2e:cross-browser`. The minimum React 19.2.0 job runs neither E2E suite nor framework fixtures.
- **Verification/limits:** Firefox production smoke was verified locally (2 passed), and WebKit production smoke was verified in the Playwright v1.66.1 Ubuntu container (2 passed). Running WebKit directly on the Arch host requires `libgtk-4`/`libicu74`/`libxml2`; CI installs them with `--with-deps`. Playwright WebKit approximates Safari, not real Safari/iOS. Coverage is Linux CI only (no Windows/macOS-specific browser coverage) and production smoke only (the 19-test dev suite, 2 framework tests, and 2 Chromium production tests remain Chromium-only).
- **P1 complete in 0.6.0:** this closes the P1 checklist; 0.6.0 is the current release. The unreleased post-0.6.0 schema-intelligence follow-up is tracked in design decision 17.

### 17. Post-0.6.0 schema intelligence follow-up (unreleased)

This follow-up is on `main` and unreleased; the current release remains 0.6.0 (version not bumped) and no new root exports are added.

- **Type resolver (`src/languages/schema-types.ts`):** structured `CedarTypeInfo` (primitive, entity, extension, common, set, record, unknown), namespace-qualified common-type resolution with cycle guard, Cedar disambiguation priority (common > entity > primitive/extension), nested record attributes, `typeInfo` on `SchemaAttributeInfo`, and helpers `recordAttributes`, `findNestedAttributes`, and `findAttributeAtPath`. `schema-model.ts` imports/re-exports the resolver/types.
- **Common-type fix:** common types used as entity `shape` or action `context` (including `EntityOrCommon`) resolve their record attributes instead of returning none.
- **Namespace/root resolution (review fix):** unqualified entity references prefer the current namespace and fall back to the root namespace (e.g. `App` action `principalTypes: ['User']` → root `User`, not `App::User`); applies to entity `memberOfTypes`, action `principalTypes`/`resourceTypes`, `Entity`/`EntityOrCommon`, and default action `memberOf` type.
- **Explicit `memberOf` type semantics (review fix):** explicit unqualified `type: "Action"` resolves root `Action`, while omitting `type` uses the current namespace's action type, matching Cedar JSON schema semantics verified with `cedar-wasm`; schema test fixture `memberOf` entries updated.
- **Nested policy/JSON completion and hover:** `cedar-context.ts` attribute contexts carry path segments (`principal.flags.`, `context.photo.`, nested `has`); policy candidate resolution/hover use nested paths (e.g. `context.photo.file_size`). `json-intelligence.ts` follows JSON object paths into nested context records/common types and nested `attrs` records/common entity shapes, preserving existing-key filtering.
- **Schema editor:** `external` keyword completion and extension types (`ipaddr`, `decimal`, `datetime`, `duration`); Cedarschema Monarch highlights `external`/`principal`/`resource`/`context` and extension type names.
- **Enum EIDs and external declarations:** policy EID completion inside entity UID strings (`App::Group::"` → `G1`/`G2`, prefix-filtered) via an `entity-eid` context; JSON `entities` suggests `uid.id` for enum entities; JSON schema entity keys include `enum`; schema model preserves `external` flags, surfaced as completion details (“external entity type”/“external action”) and hover notes (“External declaration: defined by another linked schema.”). Linked definitions can be supplied via the editor `linkedSchemas` prop (below).
- **Cedar schema structural quick fixes:** `CedarSchemaEditor` `quickFixes?: boolean` (default `true`, suppressed by `readOnly`); code-action provider registers for both `cedar` and `cedarschema`; structural fixes for missing final semicolons and unclosed braces/closers are verified via `validateSchema` with stale-content/version and worker-readiness guards. Policy typo suggestions remain policy-only.
- **Cedar JSON structural quick fixes:** `json-quick-fixes.ts` computes missing closing quotes/brackets for truncated JSON (including unterminated strings and a lone trailing backslash) and offers `Insert missing closing characters (...)`; `CedarJsonEditor` `quickFixes?: boolean` (default `true`, suppressed by `readOnly`) binds the current mode; candidates are verified with `validateJson(mode, candidate, schema)` under stale-content/version and readiness guards. Provider registers `json` alongside `cedar`/`cedarschema`; truncated closers only (no missing-comma/semantic fixes).
- **External schema linking (`linkedSchemas`):** `CedarPolicyEditor`/`CedarJsonEditor` gain `linkedSchemas?: SchemaInput[]`; the worker resolves and links primary + linked schemas with `cedarWasm.linkSchemas` when >1, using the linked schema for validation, `describeSchema` (completion/hover), and quick-fix verification. Worker protocol (`validate-policy`, `validate-json`, `describe-schema`) and `CedarWorkerService.validatePolicy`/`validateJson`/`describeSchema` accept linked schemas and include them in requests/cache keys only when present; schema-intelligence cache/loading keys include the linked set and re-prime on change; quick-fix bindings carry linked schemas. Internal `useStableSchemas` stabilizes inline arrays by type/content. Link failures become diagnostics or failed schema description; unresolved externals still produce Cedar's incomplete-schema error. Public `useCedar` linking/completeness and linked `validate` are covered in the API bullet below; `CedarSchemaEditor` remains single-schema.
- **JSON schema-mode name/action-id inference:** `json-schema-names.ts` tolerantly extracts namespace/entity/action names from the current JSON text (even incomplete/invalid) and maps completion paths to namespaces. Schema mode infers entity values for `principalTypes`/`resourceTypes`/`memberOfTypes` (current namespace/root unqualified, other namespaces qualified), action entity types for `memberOf.type` (current namespace first, root/other qualified; root schemas supported), and action ids for `memberOf.id` filtered by the selected type (falling back to current namespace/all actions) even without a `schema` prop; root-schema paths are supported for these value contexts.
- **Cedar schema-symbol hover:** `CedarSchemaModel.commonTypes` (`CedarCommonTypeInfo` with name, display type, `typeInfo`, annotations), `findCommonType`, and `commonTypeMarkdown`; new `cedar-schema-lex.ts` (comment/string scan state, string at offset, enclosing namespace) and `cedar-schema-symbol-hover.ts` (entity/common types, namespaces, attributes incl. nested/common-type attrs, action declarations/references, entity UID strings, and enum definition-string values via `enumValueMarkdown`). Hover provider is async: static keyword/type hover first; otherwise worker `describeSchema({ type: 'cedarFormat' })` → normalize → symbol docs; comments and annotation strings are ignored; stale/disposed models and unparsable schemas return null. JSON hover remains a limitation.
- **Policy tag methods and schema `tags` type context:** `getEntityTags(model, actions, variable)` shares entity scoping with `getEntityAttributes`; after `principal.`/`resource.` on tagged entities, completion offers `hasTag("")`/`getTag("")` and hover shows a **Tag function** doc with the scoped entity tag type(s); untagged entities and `context.` get nothing. Schema-editor type completion triggers after `tags ` as well as after `:`. Helpers are split into `policy-hover.ts`, `policy-attribute-intelligence.ts`, and `policy-tag-intelligence.ts`; `buildPolicyHover` is re-exported from `schema-intelligence.ts`. JSON tag values remain validation-only (no completion/hover).
- **Schema editor P1 edge coverage:** `collectDeclaredNames` supports multi-name entity/action declarations; `in [...]` action references are namespace-qualified (`App::Action::"read"` inside a namespace); `@` triggers annotation-name completion from declared annotations plus `doc`. Action UID string completion inside `Action::"` remains unqualified; annotation completion covers names only.
- **Enum value hover:** policy EID hover targets (`entity-eid`) and schema-editor enum definition strings both show enum value docs via shared `enumValueMarkdown`; hover targets/bases were split into `cedar-hover-types.ts`/`cedar-attribute-types.ts`. Schema enum value completion remains absent.
- **JSON schema-mode root/external keys:** entity/action definitions include `external`; root-schema documents support structural key completion for root object keys, root entity/action/common definitions, root action `memberOf` type/id, and root shape keys; namespaced behavior preserved.
- **Public schema linking/completeness API:** `useCedar()` exposes `linkSchemas(schemas)`/`schemaCompleteness(schema)` with root-exported `CedarSchemaLinkResult`/`CedarSchemaCompletenessResult`; `validate(policy, schema?, linkedSchemas?)` accepts any `SchemaInput` plus optional linked schemas. Worker protocol adds `link-schemas`/`schema-completeness`; `CedarWorkerService` adds both methods; handlers call `cedarWasm.linkSchemas`/`schemaCompleteness`, map failures to error strings, and return linked JSON plus completeness/external lists. Schema resolution/link handlers were extracted into `schema-linking.ts` (`resolvePolicySchema`, `resolveJsonSchema`, `resolvePolicySchemas`, `resolveJsonSchemas`, `linkErrorDiagnostics` with help, `handleLinkSchemas`, `handleSchemaCompleteness`, `setSchemaLinkingWasm`); worker sets linking WASM on init, preserving validate/describe/linkedSchemas behavior.
- **Example/E2E:** `examples/basic/src/App.tsx` uses JSON common type `Profile` as `User` shape (nested `address.city`, context `meta.photo.file_size`), Cedar-format common type `Ctx` as action context, `Color enum ["red", "blue"]`, `User` `tags: String`, and a **Linked Schemas** main-page tab with **Policy** and **Entities** views (primary schema with `external` `Folder` + linked schema defining `Folder` with `name: String`; `LINKED_ENTITIES` includes `parents: []`). E2E assertions cover nested policy/JSON context/JSON entities and enum EID completion (`App::Color::"` → `red`), two Cedar schema quick-fix tests (missing semicolon, unclosed braces), one Cedar JSON quick-fix test (truncated JSON schema from the code action menu), one schema-mode name/action-id inference test, one `e2e/schema-hover.spec.ts` test (entity, common type, action hover from the current schema), `hasTag` after `principal.` in the existing policy schema-completion test, and three `e2e/linked-schemas.spec.ts` tests (linked policy validation/completion, linked policy quick fix, linked JSON entities validation/completion/quick fix); dev E2E is 27 tests and Playwright totals 35.
- **Tests/build:** 90 unit tests (schema-model 6, cedar-context 6, schema-intelligence 8, json-intelligence 8, cedar-schema-intelligence 8, json-context 4, cedar-quick-fixes 7, smoke 2, SSR 4, worker-hooks 15, useCedar 8, adapter 14); 35 Playwright tests (27 dev, 2 framework, 2 Chromium production, 4 cross-browser); library 93.46 kB (23.94 kB gzip), worker 8.63 kB (2.50 kB gzip), bundle 13 files / 9.50 MiB raw / 2.82 MiB gzip, 47-file tarball.
- **Remaining limitations:** public linking/completeness are exposed through `useCedar` methods (not standalone root functions); `CedarSchemaEditor` still edits a single schema and has no `linkedSchemas` prop; JSON quick fixes cover truncated closing quotes/brackets only; Cedar schema quick fixes cover EOF structural fixes only; JSON tag values remain validation-only (no completion/hover); JSON hover is absent; schema enum value completion is still absent; policy extension functions/operators and full grammar contexts remain limited; annotation completion covers names only; action UID string completion inside `Action::"` remains unqualified; link errors are not source-mapped.

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| WASM loading in CSP-restricted envs | Blocks usage in some apps | Document CSP requirements; the worker loads `/web` explicitly |
| Worker bundling across bundlers | Consumer build issues | Vite `?worker` example; Next.js fixture with a `next/dynamic` `ssr: false` client boundary and `new Worker(new URL(..., import.meta.url))`; Webpack 5 fixture with worker chunks, `.wasm` asset emission, and `concatenateModules: false`; framework smoke E2E covers all three |
| Missing `CedarProvider` on the client | Editors error; `useCedar` throws | Documented as required in Setup/API/Upgrade; client error alert + `onError`; SSR placeholders without provider; unit tests cover both provider and no-provider paths |
| Shared worker failure affects all editors/hooks under one provider | Validation/formatting unavailable for the whole tree | Fail open (`[]`/`null`), expose `error` through `useCedar`, terminate on failure/timeout, isolate providers; recover with `useCedar().retry()`/`CedarWorkerService.retry()` (terminates old worker, fails open old work, clears error, starts fresh worker) or remount the provider; 10-second init timeout |
| Worker never acknowledges init | Validation/formatting hangs | `CedarWorkerService` fails open after 10 seconds, terminates the worker, and fails open later requests; `retry()` restarts a fresh worker, or remount the provider |
| Duplicate JSON diagnostics | Two markers/squiggles for one JSON error | JSON is opt-in; example disables Monaco JSON validation (`jsonDefaults.setDiagnosticsOptions({ validate: false })`); E2E asserts exactly one squiggle; `json.worker` still loads for Monaco's JSON feature |
| Provider / StrictMode / React 19.2 Activity lifecycle | Worker or editor churn, leaks, or premature teardown | Provider defers disposal a microtask for StrictMode; one shared worker per provider outlives editor/Activity hide/show; editors dispose models/editors symmetrically; direct `<Activity>` import (no fallback/skip); unit + dev/prod E2E cover Activity and per-provider isolation |
| React 19.2+ minimum / React 18 removal | Consumers on React 18 or React 19.0/19.1 cannot install or use the package; older fallback workarounds no longer apply | Peer ranges `^19.2.0`; upgrade notes call out the breaking React requirement and direct `<Activity>` import; CI runs a dedicated React 19.2.0 minimum job (90 tests, typecheck, build, package check, example checks, bundle 13/9.42/2.79, no E2E/framework fixtures) alongside the React 19.3.1 main leg (90 tests, dev E2E 27/2 + framework E2E 2, bundle 13/9.50/2.82) and a cross-browser job (Firefox 2 + WebKit 2) |
| Post-0.6.0 follow-up / next-release drift | Unreleased follow-up docs, version, or tarball drift; current release 0.6.0 facts overwritten; follow-up shipped without a release bump | Current release remains 0.6.0 and `package.json`/`VERSION` stay 0.6.0; CHANGELOG has an `Unreleased` section above 0.6.0; README/PLAN/TASKS mark follow-up behavior unreleased and keep 0.6.0/P1 historical facts (74 tests, 35-file tarball); current follow-up is 90 unit tests / 35 Playwright tests with a 47-file tarball; `check:package` passes with 0.6.0; publish the next release via GitHub Release and the existing trusted-publishing workflow |
| Schema-aware intelligence heuristics and background conversion | No full semantic parser: unusual policy shapes may get broader/narrower suggestions; JSON completion uses cursor-path heuristics; Cedar schema intelligence is syntactic; schema conversion might lag or fail | Tolerant Cedar/JSON scanners with comment/string suppression; structured type resolver with namespace-qualified common types, current-namespace-then-root fallback, cycle guard, and common > entity > primitive priority; explicit action `memberOf` type semantics verified with `cedar-wasm`; nested record path helpers; entity-scoped `getEntityTags` for policy tag methods and Tag function hover; schema `tags` type completion; multi-name declarations, namespace-qualified action refs, and `@` annotation names; enum EID completion and enum-value hover (policy EID + schema definition strings, shared `enumValueMarkdown`); external declaration flags; JSON root-schema structural keys and `external` keys; Cedar schema EOF structural quick fixes verified with `validateSchema`; JSON truncated-closer quick fixes verified with `validateJson`; tolerant JSON schema-name/action-id inference from incomplete text; async worker-backed schema-symbol hover with shared lex helpers and static keyword/type fallback; background worker conversion plus local JSON parsing with dedupe/8-entry caches; keyword/scope fallback on missing/invalid schema; `schemaIntelligence={false}` opt-out; tests cover policy/JSON/schema contexts, common-type shapes/contexts, namespace/root refs, nested paths, enum EIDs/hover, tag methods, schema annotations, external declarations, schema-mode/root value inference, fallback, hover/symbol hover, schema/JSON quick fixes; README/PLAN document limitations (public linking/completeness via useCedar methods; CedarSchemaEditor single-schema/no linkedSchemas; JSON/schema quick-fix scope; JSON tag values validation-only; schema enum value completion absent; JSON hover absent; policy extension/operator limits; annotation names only; unqualified action UID strings; link errors not source-mapped) |
| Linked schemas / external resolution | External definitions unresolved, stale schema caches, or link failures producing misleading suggestions/diagnostics | Editor `linkedSchemas` (policy/JSON) plus `useCedar` `linkSchemas`/`schemaCompleteness` and linked `validate`; worker resolves/links >1 schemas with `cedarWasm.linkSchemas` and exposes `link-schemas`/`schema-completeness`; resolution/link handlers extracted into `schema-linking.ts` with `setSchemaLinkingWasm` on init; `describeSchema` includes linked set; service requests/cache keys include linked schemas only when present; schema-intelligence cache/loading keys include linked set and re-prime; quick-fix bindings carry linked schemas; `useStableSchemas` stabilizes inline arrays; link errors become diagnostics/failed schema description/error strings (not source-mapped); unresolved externals produce Cedar's incomplete-schema error; the Linked Schemas tab has Policy/Entities views and 3 E2E tests cover linked policy validation/completion/quick-fix and linked JSON entities validation/completion/quick-fix |
| Policy/schema/JSON quick fixes: stale or false-positive edits | Wrong fix applied, stale range overwrites newer text, or a fail-open worker makes a broken candidate look clean | Provider requires validated content == current model text, enabled `quickFixes`, not `readOnly`, non-empty diagnostics, and a ready service; edits check current text ranges; every candidate is re-validated (`validatePolicy`, `validateSchema`, or `validateJson(mode, candidate, schema, linkedSchemas)`) and offered only when diagnostics strictly decrease, the service is still ready, and the model content/version is unchanged; `quickFixes={false}`/`readOnly` disable; policy fixes are EOF-only; schema fixes are EOF structural only; JSON fixes are truncated closers only; tests + E2E cover policy semicolon/closers/typos, schema semicolon/brace fixes, JSON closing quotes/brackets, and linked-schema quick fixes |
| Bundle size / Monaco root-entry regression | Large bundles and unused TS/CSS/HTML language workers | Use `monaco-editor` 0.58 tree-shakeable entries; current example 13 files / 9.50 MiB raw / 2.82 MiB gzip; `pnpm check:bundle` guards workers and a 12 MiB raw / 3.2 MiB gzip budget in CI |
| Vite 8/Rolldown tree-shakes Cedar WASM initialization in production | Workers return "Cedar wasm not initialized" in built apps | Worker loads `@cedar-policy/cedar-wasm/web` and awaits `mod.default()`; production E2E asserts real Cedar diagnostics from the bundled worker |
| Framework fixtures (Next.js/Turbopack and Webpack 5) drift or production-only bundling regressions | SSR import of Monaco, missing worker/WASM assets, or minification failures in real framework builds | Next.js fixture uses a client boundary (`next/dynamic` `ssr: false`) and workspace-root `turbopack.root`/`outputFileTracingRoot`; Webpack fixture sets `publicPath: '/dist/'`, emits worker chunks + WASM, and disables `concatenateModules`; `framework:typecheck`/`framework:build` and framework smoke E2E run in CI main leg |
| Cross-browser production regressions (Firefox/WebKit) | Production works in Chromium but fails in Firefox or Safari-like WebKit | Production smoke suite runs in Firefox and WebKit in a dedicated CI job with `--with-deps firefox webkit`; Chromium keeps the full matrix; Playwright WebKit approximates Safari; scope/limits documented (production smoke only, Linux CI only); Firefox and WebKit production smoke verified (WebKit in the Playwright Ubuntu container; CI runs both) |
| `monaco-editor` 0.58 worker/entry path changes | Existing consumer setups break or import the root entry | Peer range bumped to `^0.58.0`; 0.5.0 upgrade notes list old → new worker/editor paths, the `CedarProvider` rewrite, and tree-shakeable imports; `check:bundle` catches root-entry regressions in the example |
| Duplicate Monaco/React copies with workspace or local `file:` links | Editor/worker mismatch or duplicate React | `resolve.dedupe` documented and set in `examples/basic`; pnpm workspace uses `workspace:*` with a single lockfile |
| Cedar WASM / DOMPurify security advisories | Vulnerable runtime or example dependency | Peer/runtime minimum `@cedar-policy/cedar-wasm` ^4.16.0 fixes GHSA-c33x-vcv4-vg3g; `pnpm-workspace.yaml` overrides Monaco's pinned `dompurify` 3.4.17 to `>=3.5.0 <4.0.0` (resolved 3.5.2); root and example pin `@cedar-policy/cedar-wasm` ^4.16.0; `pnpm audit --prod --registry https://registry.npmjs.org/` reports 0 vulnerabilities |
| CommonJS consumers / `require()` (ESM-only 0.5.0) | Existing CommonJS apps fail with `ERR_PACKAGE_PATH_NOT_EXPORTED` | 0.5.0 is ESM-only; Module Formats and Upgrading to 0.5.0 document migration to ESM `import`; `check:package` asserts no CJS artifact or `require` export in CI |
| TypeScript 6 / typescript-eslint compatibility | TS7 upgrade blocked; declaration emit errors (TS5011) or typescript-eslint compiler-API incompatibility | Pin TypeScript `~6.0.3` because typescript-eslint 8.77 supports `<6.1`; `rootDir: "src"` keeps declaration emit valid; TS7 would require a dual-compiler design and is deferred; `typescript-eslint` uses the TS6 API for parsing but no type-aware ESLint rules are enabled |
| Lint/format churn or noisy rules | CI friction, formatting conflicts, or large-file growth | ESLint 10 flat config with `--max-warnings 0`; file/function size limits are warnings for source only (tests/e2e exempt); Prettier integration + `format:check`; react-refresh scoped to the example; no type-aware rules (`tsc --noEmit` owns types); React Doctor recommended rules enabled; react-you-might-not-need-an-effect rejected for v1 after 5 `MonacoEditor` false positives |
| React Doctor adoption (license, rule volume, plugin compatibility) | 566 new rules could block CI; Modified MIT license conditions; plugin maintenance | Pin `eslint-plugin-react-doctor` exactly `0.9.23`; recommended config enabled globally before Prettier; Modified MIT reviewed and accepted for dev-only lint use; devDependency only, not shipped; findings fixed (stable keys, async/await handler); YNE not introduced; lint gate runs in CI on the React 19 leg |
| React Compiler compatibility drift | Future compiler adoption could surface HIR-lowering or suppression diagnostics | Keep `src/` at 0 diagnostics under `oxc-transform-react` 0.156.0; `useStableSchema` removes inline-schema loops and `eslint-disable` suppressions; `MonacoEditor` avoids `try`/`finally` without `catch`; compiler is not enabled in build/CI; optional future `oxc-transform-react` devDependency + CI check before adoption |
| Fork publication / first-publish bootstrap | Wrong scope/repo could publish; new package lacks trusted-publisher settings; manual bootstrap token could leak | `publish.yml` guarded to `gomodb/cedar-monaco-editor`; pnpm install/test/lint/build/check:package plus `check:publint`/`check:types`/`check:consumer` then `pnpm publish --no-git-checks`; trusted publisher configured for org `gomodb`/repo `cedar-monaco-editor`/workflow `publish.yml`; `bootstrap`-tag manual publish, token revocation, verification, and `pnpm deprecate` rollback documented in `RELEASING.md`; `NOTICE`/`LICENSE`/`README`/`CHANGELOG` shipped |
| Packaging/type-resolution regression | Consumers fail to resolve types under `node16`/`nodenext`, hit missing tarball files, or break on import/require edge cases | Declarations use explicit `.js` relative specifiers; `check:publint`, `check:types` (attw, esm-only), and `check:consumer` (packed tarball consumer smoke) run in CI and before publish; current unreleased tarball is 47 files (0.6.0 shipped 35), including `CHANGELOG.md` and the declaration files |
| pnpm workspace / minimum version migration | Older pnpm or npm lockfiles mis-install the workspace; `examples/basic` resolves a stale/npm copy | `packageManager: pnpm@12.30.1` and `engines.pnpm: >=12.30.1`; one `pnpm-lock.yaml`; `pnpm-workspace.yaml` (root + `examples/basic`, pnpm-managed `minimumReleaseAgeExclude` entries); example dependency `workspace:*`; CI/publish use `actions/checkout@v7` + `pnpm/setup@v3` (Node 24 + pnpm + cache) + `pnpm install --frozen-lockfile`; docs/scripts use pnpm commands |
| Node version mismatch | Build/test failures | Document Vite 8 (`^20.19.0 \|\| >=22.12.0`) and Vitest 5 (`^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`) requirements; CI uses Node 24 |

---

## Effort Estimate

| Phase | Effort | Description |
|---|---|---|
| 1. Scaffolding | 0.5 day | Project setup, pnpm workspace (root + example), Vite 8 config, TypeScript 6, dependencies |
| 2. Monarch tokenizers | 1 day | Cedar + Cedar schema syntax highlighting |
| 3. Unified Cedar worker + shared service | 1.5 days | Single `cedar.worker` for policy/schema/JSON validation + formatting, custom protocol, init/version handshake, 10s timeout, fail-open/sticky behavior |
| 4. `CedarProvider` + Monaco adapter | 1.5 days | App-owned Monaco, provider runtime, worker lifecycle, StrictMode/React 19.2 Activity, loading/error states |
| 5. React components + hooks | 1.5 days | 3 editors, async worker-backed `useCedar`, shared validation debounce |
| 6. Build & packaging | 1 day | Vite 8/Rolldown ESM-only build, single worker, `/web` WASM initialization, Monaco 0.58 tree-shaken app setup, declaration emit |
| 7. Code quality tooling | 1 day | ESLint 10 flat config (React Doctor recommended, React hooks, import sorting, Prettier; react-refresh scoped to example), Modified MIT license review, stable-key/async-handler fixes, YNE evaluation, Prettier 3, `useLatest` refactor, lint/format scripts, CI lint step |
| 8. React Compiler compatibility | 0.5 day | Audit with `oxc-transform-react` 0.156.0, `useStableSchema`, remove exhaustive-deps suppressions, `MonacoEditor` catch/reset fix; optional CI check deferred |
| 9. Tests & docs | 2.5 days | 36 unit tests (no skips), React 19.2.0 minimum verification, lint/format checks, package SSR check, dev + production Playwright E2E (7/2), bundle guard, example app, README, fork identity/NOTICE/RELEASING docs, pnpm workspace/CI/release migration and `pnpm pack` verification |
| 10. 0.5.1 retry + packaging/CI | 0.5 day | `useCedar().retry()`/`CedarWorkerService.retry()` + tests (36 total), `.js` declaration specifiers, `check:publint`/`check:types`/`check:consumer`, React 19.2.0 minimum CI job, `CHANGELOG.md` (25-file tarball) + docs |
| 11. P1 API/a11y increment (0.6.0) | 0.5 day | Shared props + typed options, React 19 ref/`CedarEditorHandle`, wrapper a11y/custom loading and error text, root hook-result and handle type exports, 3 new unit tests (39 total); schema-aware completion delivered in phase 12 |
| 12. Phase 1 schema-aware policy editing (0.6.0) | 1 day | Schema model + worker `describe-schema`/service cache, once-per-Monaco completion/hover providers, tolerant context scanner, action-scoped attributes, escaped hover docs, `schemaIntelligence` prop, 15 new unit tests (55 total) and 2 E2E tests (9/2); JSON/schema editor intelligence delivered in phase 13 |
| 13. Phase 2 schema-aware JSON/Cedar schema editing (0.6.0) | 1 day | JSON path/state scanner + `CedarJsonEditor` context/entities/schema completion; `CedarSchemaEditor` syntactic completions + keyword/type hover; `schemaIntelligence` props; 14 new unit tests (69 total), 4 new E2E tests (13/2), build metrics; quick fixes delivered in phase 14 (JSON hover and schema-symbol hover not implemented in 0.6.0; symbol hover added in phase 17) |
| 14. P1 verified policy quick fixes (0.6.0) | 0.5 day | `cedar-quick-fixes.ts` code-action provider + `quickFixes` prop; schema typo replacements + EOF semicolon/closer/quote fixes; worker re-verification/readiness; 5 new unit tests (74 total), 6 new E2E tests (19/2), build metrics; policy-only/EOF-only limits; cross-browser coverage delivered in phase 16 |
| 15. P1 framework coverage (0.6.0) | 1 day | Next.js 16 App Router/Turbopack fixture + Webpack 5 fixture, framework scripts/config, workspace/CI wiring, framework E2E (2 tests), typecheck/build verification; cross-browser coverage delivered in phase 16 |
| 16. P1 cross-browser coverage (0.6.0) | 0.5 day | Firefox/WebKit production smoke config (port 5201, 4 tests), root script, dedicated CI cross-browser job with `--with-deps firefox webkit`, limits (production smoke only; Playwright WebKit approximates Safari; Linux CI only); P1 complete and 0.6.0 is the current release |
| 17. Post-0.6.0 schema intelligence follow-up (unreleased) | 0.5 day | `schema-types.ts` resolver/common-type shape+context fix, namespace/root fallback + explicit action `memberOf` review fixes, enum EID completion + external declaration awareness, linked-schema resolution via `linkedSchemas` plus public `useCedar` `linkSchemas`/`schemaCompleteness`/linked `validate` and root-exported result types, worker `link-schemas`/`schema-completeness` and `schema-linking.ts` extraction, Cedar schema EOF structural quick fixes, Cedar JSON structural quick fixes, JSON schema-mode name/action-id inference, Cedar schema-symbol hover, policy tag methods + schema `tags` type completion, schema multi-name declarations, namespace-qualified action refs, `@` annotation-name completion, enum-value hover (policy EID + schema definition strings), JSON root-schema structural/`external` keys, nested policy/JSON attribute completion/hover, schema-editor `external`/extension types, example schema/default extensions + Linked Schemas Policy/Entities tabs, 16 new unit tests (90 total) and 8 new E2E tests (35 Playwright total), library 93.46 kB (23.94 gzip), worker 8.63 kB (2.50 gzip), bundle 9.50 MiB raw / 2.82 MiB gzip, 47-file tarball; remaining limitations: public linking/completeness via `useCedar` methods (not standalone root functions), `CedarSchemaEditor` single-schema/no `linkedSchemas`, JSON quick fixes truncated closers only, schema quick fixes EOF structural only, JSON tag values validation-only, JSON hover absent, schema enum value completion absent, policy extension functions/operators/full grammar contexts limited, annotation names only, action UID string completion unqualified, link errors not source-mapped |
| **Total** | **~16.5 days** | Single experienced engineer |
