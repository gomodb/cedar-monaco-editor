# Changelog

## Unreleased

Next minor; the current published release remains **0.5.1**. These additions are non-breaking.

### Added

- Shared editor props on `CedarPolicyEditor`, `CedarSchemaEditor`, and `CedarJsonEditor`: `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, and `errorText`, with `options` typed as Monaco's `editor.IStandaloneEditorConstructionOptions`.
- A React 19 `ref` prop (ref-as-prop) exposing the new `CedarEditorHandle` (`focus()`, `layout()`, `getEditor()`, `getModel()`, `format()`); `CedarEditorHandle` is exported from the package root.
- Root exports for the hook result types `CedarHookValidationResult` and `CedarHookFormatResult`.
- Accessibility and loading improvements: the wrapper appends a custom `className` to `cedar-monaco-editor`, adds `role="group"` and `aria-label` when `ariaLabel` is set, sets `aria-busy` while loading, and supports custom loading/error text; Monaco receives `readOnly` and `ariaLabel` and updates them live.
- Schema-aware policy completions and hover in `CedarPolicyEditor`:
  - A schema model normalizer covering namespaces, entity types, common types, enums, tags, `appliesTo` action scopes, and action groups.
  - A worker `describe-schema` request using `cedarWasm.schemaToJson`, and `CedarWorkerService.describeSchema` with content cache, in-flight deduplication, and an 8-entry cap.
  - Completion/hover providers registered once per Monaco and bound per model with a `WeakMap`; JSON-format schemas are parsed locally, Cedar-format schemas are converted in the worker with background preload (completions/hover do not block on worker initialization).
  - A tolerant lexical context scanner (`cedar-context.ts`) for scope variables, `is`/`has`/dot positions, action UID strings, `action ==`/`in` references, and comment/string suppression.
  - Completion contexts for scope variables, entity types, action UIDs (inside/outside strings), action-scoped `principal`/`resource`/`context` attributes, and expression fallback; keyword/scope fallback when no usable schema is available.
  - Hover documentation for entity types, action UIDs, and attributes, with escaped Markdown.
  - Action scoping is limited to the policy containing the cursor (multi-policy files do not leak constraints), actions with empty `appliesTo` do not fall back to unrelated entity attributes, namespace-prefixed completions (`App::`) replace the whole prefix, and hover ignores comments/non-action strings.
- New `schemaIntelligence?: boolean` prop on `CedarPolicyEditor` (default `true`) to enable/disable completions and hover; this increment adds no new root exports.
- Unit tests for the shared props, typed options, ref handle, accessibility/loading behavior, schema model, context scanner, and schema intelligence (55 tests total: schema-model 3, cedar-context 6, schema-intelligence 5, smoke 2, SSR 4, worker-hooks 14, useCedar 7, adapter 14). Dev E2E is 9 tests (2 new schema-aware completion tests) and production E2E remains 2 tests.
- Current `main` build metrics (unreleased): library 43.68 kB (11.95 kB gzip), worker 6.39 kB (2.07 kB gzip), example bundle 13 files / 9.46 MiB raw / 2.80 MiB gzip.
- Scope: schema-aware intelligence supports `CedarPolicyEditor` only; JSON/schema editor intelligence, quick fixes, and cross-browser/framework coverage remain P1 work. Context detection and action scoping are heuristic (no full semantic parser).

## 0.5.1

### Added

- `useCedar().retry()` and `CedarWorkerService.retry()` to recover from a failed
  or timed-out worker without remounting `CedarProvider`; failed in-flight work
  still settles fail-open and the error clears before the fresh worker starts.
- Package validation in CI: `publint`, Are The Types Wrong (`--profile esm-only`),
  and a packed-tarball consumer smoke test covering shipped files, SSR imports,
  worker subpath resolution, and ESM-only `require()` rejection.
- A separate CI job that installs React 19.2.0 (the minimum peer) and runs unit
  tests, typechecking, builds, bundle verification, and `check:package`.
- `CHANGELOG.md` and a `check:consumer` script.

### Fixed

- Declaration files now use explicit `.js` relative specifiers, so TypeScript
  consumers using `moduleResolution: node16`/`nodenext` can resolve internal
  declarations. Bundler resolution was already working.

### Changed

- CI and publishing run on `actions/checkout@v7` and `pnpm/setup@v3` (Node 24 +
  pnpm 12.30.1 + pnpm store cache), without `actions/setup-node`.
- Added package checks to CI after the build; documentation and release notes
  updated for the new retry API and validation steps.
- The published tarball now includes `CHANGELOG.md` and contains 25 files.

## 0.5.0

Initial release under `@gomodb/cedar-monaco-editor`, based on the upstream 0.5.0
line:

- `CedarProvider` owns one shared Cedar WASM worker; one `cedar.worker` handles
  policy formatting/validation, schema validation, and JSON validation.
- Owned Monaco adapter (no `@monaco-editor/react` / loader), ESM-only output,
  app-owned tree-shakeable Monaco 0.58 setup, React 19.2+ baseline with direct
  `<Activity>` support.
- Async worker-backed `useCedar`; JSON diagnostics owned by the shared worker.
- pnpm workspace tooling, React Doctor/ESLint/Prettier, React Compiler
  compatibility, and a patched `dompurify` override for the example.
