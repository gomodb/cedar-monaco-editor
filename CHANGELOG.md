# Changelog

## Unreleased

Next minor; the current published release remains **0.5.1**. These additions are non-breaking.

### Added

- Shared editor props on `CedarPolicyEditor`, `CedarSchemaEditor`, and `CedarJsonEditor`: `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, and `errorText`, with `options` typed as Monaco's `editor.IStandaloneEditorConstructionOptions`.
- A React 19 `ref` prop (ref-as-prop) exposing the new `CedarEditorHandle` (`focus()`, `layout()`, `getEditor()`, `getModel()`, `format()`); `CedarEditorHandle` is exported from the package root.
- Root exports for the hook result types `CedarHookValidationResult` and `CedarHookFormatResult`.
- Accessibility and loading improvements: the wrapper appends a custom `className` to `cedar-monaco-editor`, adds `role="group"` and `aria-label` when `ariaLabel` is set, sets `aria-busy` while loading, and supports custom loading/error text; Monaco receives `readOnly` and `ariaLabel` and updates them live.
- Unit tests for the shared props, typed options, ref handle, and accessibility/loading behavior (39 tests total: SSR 4, adapter 13, worker-hooks 13, useCedar 7, smoke 2). Dev and production E2E remain 7 and 2 tests.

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
