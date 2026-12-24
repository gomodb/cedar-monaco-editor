# Changelog

## Unreleased

Post-0.6.0 schema-intelligence follow-up; the current published release remains **0.6.0**. No breaking changes.

### Added

- Structured schema type resolver (`src/languages/schema-types.ts`) with `CedarTypeInfo` (primitive, entity, extension, common, set, record, unknown), namespace-qualified common-type resolution with a cycle guard, Cedar disambiguation priority (common > entity > primitive/extension), nested record attributes, `typeInfo` on `SchemaAttributeInfo`, and helpers `recordAttributes`, `findNestedAttributes`, and `findAttributeAtPath`; `schema-model.ts` imports and re-exports the resolver and types.
- Nested attribute paths in policy completion and hover (`principal.flags.`, `context.photo.`, nested `has` checks, and hover for e.g. `context.photo.file_size`), using the new path-aware schema resolver.
- Nested attribute completion in `CedarJsonEditor`: `context` mode follows JSON object paths into nested context records/common types and `entities` mode follows nested `attrs` records/common entity shapes, while still filtering existing keys.
- Schema-editor completion for the `external` keyword and extension types (`ipaddr`, `decimal`, `datetime`, `duration`); the Cedarschema Monarch tokenizer highlights `external`, `principal`, `resource`, and `context` as keywords and extension type names as type identifiers.
- Example schema expanded to exercise these constructs: JSON common type `Profile` as `User` shape with nested `address.city` and context `meta.photo.file_size`, plus Cedar-format common type `Ctx` as action context with nested `address.city`; E2E assertions cover nested policy, JSON context, and JSON entities completion (no new Playwright test count).
- Enum entity support: policy completion inside entity UID strings (`App::Group::"` → `G1`/`G2`, including prefix filtering) through the new `entity-eid` context; JSON `entities` completion suggests `uid.id` values when `uid.type` is an enum entity; both paths require the UID entity type to match the declared entity exactly (no cross-namespace short-name fallback); JSON schema-mode entity definition keys now include `enum`; the example schemas add `Color enum ["red", "blue"]` with an E2E assertion for enum EID completion.
- External declaration awareness: the schema model preserves `external` flags on entities and actions; hover docs add “External declaration: defined by another linked schema.”, and entity/action completion details identify external entity types/actions. External declarations are resolved through the editor `linkedSchemas` prop described below.
- Cedar schema structural quick fixes: `CedarSchemaEditor` gains `quickFixes?: boolean` (default `true`, suppressed when `readOnly`), and the verified code-action provider now registers for both `cedar` and `cedarschema`. Schema fixes cover missing final semicolons (`entity User { department: String }` → `... };`) and unclosed braces/closers (`entity User { department: String` → `... };`), with each candidate re-validated via `validateSchema` and the same stale-validation/readiness guards as policy. Policy typo suggestions remain policy-only; schema fixes are structural. New E2E tests cover schema semicolon and brace fixes.
- JSON schema-mode name/action-id inference: new `src/languages/json-schema-names.ts` tolerantly extracts namespace, entity-type, and action names from the current JSON text (even incomplete/invalid JSON). `CedarJsonEditor` schema mode now infers names from the edited document even when no `schema` prop/schema model is available: `principalTypes`/`resourceTypes`/`memberOfTypes` suggest current-namespace and root entity names unqualified plus other namespaces qualified; action `memberOf` object `type` suggests action entity types (current namespace first, root/other qualified; root schemas supported); `id` suggests action ids filtered by the selected type, falling back to current-namespace/all actions. Root-schema paths are supported for these value contexts.
- Cedar schema-symbol hover: `CedarSchemaModel` now exposes `commonTypes` (`CedarCommonTypeInfo` with name, display type, `typeInfo`, annotations), with `findCommonType` and `commonTypeMarkdown`. New `cedar-schema-lex.ts` (shared comment/scan-state/string-at-offset/enclosing-namespace helpers) and `cedar-schema-symbol-hover.ts` build hover docs for entity types, common types, namespaces, attributes (including nested/common-type attributes), action declarations/references, and entity UID strings; comments and annotation strings are ignored. `CedarSchemaEditor` hover is now async and worker-backed: static keyword/type hover is tried first; otherwise the current schema text is converted with `describeSchema({ type: 'cedarFormat', value })`, normalized, and used for symbol docs. Stale/disposed models and unparsable schemas return no hover. New `e2e/schema-hover.spec.ts` covers entity, common type, and action hover from the current schema; 2 new unit tests cover the symbol docs and comment/annotation/unknown suppression. Enum definition-string hover is added below; JSON hover remains a limitation. No new props.
- Policy tag methods and schema `tags` type context: `getEntityTags(model, actions, variable)` was added and shares entity scoping with `getEntityAttributes`. After `principal.`/`resource.` on tagged entities, policy completion now offers `hasTag("")` and `getTag("")`; hover on `principal.hasTag`/`resource.getTag` shows a **Tag function** doc with the entity's tag type(s), while untagged entities and `context.` return no tag methods/hover. `CedarSchemaEditor` type completion now also triggers after `tags ` (e.g. `entity User tags String;` / `} tags String;`), offering built-in and declared types. Policy hover/attribute/tag helpers were extracted into `policy-hover.ts`, `policy-attribute-intelligence.ts`, and `policy-tag-intelligence.ts` (`buildPolicyHover` remains re-exported from `schema-intelligence.ts`). The example schemas add `User` `tags: String` (JSON and Cedar), and the existing policy schema-completion E2E test asserts `hasTag` after `principal.`. JSON tag values remain validation-only with no completion/hover; JSON hover remains a limitation.
- Cedar JSON structural quick fixes: new `src/languages/json-quick-fixes.ts` computes missing closing quotes/brackets for truncated JSON (including unterminated strings and a lone trailing backslash) and offers `Insert missing closing characters (...)`; candidates are verified with worker `validateJson` for the current mode/schema. `CedarJsonEditor` gains `quickFixes?: boolean` (default `true`, suppressed by `readOnly`), binds quick-fix state with the current JSON mode, and applies the same stale-content/version and worker-readiness guards as policy/schema. The quick-fix provider now registers for `json` in addition to `cedar`/`cedarschema`; policy typo and schema structural behavior are unchanged. A new E2E test (`Cedar JSON quick fixes`) closes a truncated JSON schema from the code action menu; one new unit test covers JSON closing delimiters/strings (including trailing backslash).
- External schema linking via `linkedSchemas`: `CedarPolicyEditor` and `CedarJsonEditor` accept `linkedSchemas?: SchemaInput[]`; the worker resolves the primary and linked schemas and links them with `cedarWasm.linkSchemas` when more than one is supplied, using the linked schema for validation, schema description (completion/hover), and quick-fix candidate verification. Link failures surface as diagnostics (or a failed schema description); unresolved externals still produce Cedar's incomplete-schema validation error. The worker protocol (`validate-policy`, `validate-json`, `describe-schema`) and `CedarWorkerService.validatePolicy`/`validateJson`/`describeSchema` accept linked schemas, include them in requests and cache keys only when present, and schema-intelligence cache/loading keys include the linked set and re-prime when it changes. New internal `useStableSchemas` stabilizes inline linked-schema arrays by type/content, and quick-fix bindings carry linked schemas. The example adds a **Linked Schemas** tab (primary schema with `external` `Folder` + linked schema defining `Folder`) that validates cleanly and completes `resource.name`; new `e2e/linked-schemas.spec.ts` covers linking end-to-end. Linking is exposed via editor props only (no standalone public linking API; `CedarSchemaEditor` still edits a single schema).
- Cedar schema editor edge coverage: declared-name collection now handles multi-name declarations (`entity A, B, C`, `action "read", "write"`); `in [...]` action references are namespace-qualified (`App::Action::"read"` inside a namespace); and `@` triggers annotation-name completion from declared annotations plus `doc`. Action UID string completion inside `Action::"` remains unqualified, and annotation completion covers names only.
- Enum value hover: policy entity EID hover targets (`entity-eid`, e.g. `App::Group::"G1"`) and schema-editor enum definition strings (`entity Color enum ["red", "blue"]`) show enum value docs through shared `enumValueMarkdown` (value, entity type, full values list). Hover target/base types were extracted into `cedar-hover-types.ts` and `cedar-attribute-types.ts` to keep module sizes bounded. Schema enum value completion is still absent.
- JSON schema-mode root/external keys: structural entity/action key completion now includes `external`, and root-schema documents (no namespace wrapper) support structural key completion for root object keys, root entity/action/common definitions, root action `memberOf` `type`/`id`, and root shape keys; namespaced behavior is preserved.
- Linked Schemas example and E2E expanded: the example's **Linked Schemas** tab now has **Policy** and **Entities** views (`LINKED_ENTITIES` includes `parents: []`). `e2e/linked-schemas.spec.ts` now has 3 tests covering linked policy validation/completion, linked policy quick-fix verification, and linked JSON entities validation/completion/quick fix.

### Fixed

- Policy enum EID hover now requires the declared entity type exactly (no cross-namespace short-name fallback, matching policy UID semantics), and schema enum-definition hover resolves the final name in multi-name declarations such as `entity ColorA, ColorB enum [...]`.
- Schema-symbol hover now resolves explicit action UIDs namespace-exactly: bare `Action::"id"` refers to the root action type even inside a namespace, while `Ns::Action::"id"` is qualified; action declarations still use the enclosing namespace. Attribute hover now preserves optionality when the attribute is optional. `describeSchema` failures during hover are caught instead of rejecting the provider.
- Schema-mode name inference distinguishes namespaces named like schema root keys (e.g. `actions`) from a root schema object, so values inside such namespaces use the correct namespace; action `memberOf.id` completion with an explicit `type` returns no ids when that action type has no declared actions rather than falling back to unrelated action ids.
- Common types used as an entity `shape` or action `context` (including `EntityOrCommon`) now resolve their record attributes instead of returning none.
- Unqualified entity type references inside namespaces now prefer the current namespace and fall back to the root namespace (for example, an `App` action with `principalTypes: ['User']` resolves root `User`, not `App::User`). This applies to entity `memberOfTypes`, action `principalTypes`/`resourceTypes`, `Entity`/`EntityOrCommon` resolution, and the default action `memberOf` type.
- Action `memberOf` type semantics: an explicit unqualified `type: "Action"` resolves the root `Action` entity type, while omitting `type` uses the current namespace's action type, matching Cedar JSON schema semantics verified with `cedar-wasm`; the schema test fixture's `memberOf` entries were updated accordingly.

### Changed

- Example defaults were updated to remain valid with the new required nested fields: `DEFAULT_ENTITIES` includes `attrs.address.city` and `DEFAULT_CONTEXT` includes `meta.photo.file_size` (used by both the JSON and Cedar sample pages).
- Unit tests increased to 88 (schema-model 6, cedar-context 6, schema-intelligence 8, json-intelligence 8, cedar-schema-intelligence 8, json-context 4, cedar-quick-fixes 7, smoke 2, SSR 4, worker-hooks 14, useCedar 7, adapter 14); Playwright totals 35 (27 dev, 2 framework, 2 Chromium production, 4 cross-browser; `e2e/linked-schemas.spec.ts` now has 3 tests).
- Current unreleased build metrics: library 91.92 kB (23.75 kB gzip), worker 7.26 kB (2.27 kB gzip), example bundle 13 files / 9.50 MiB raw / 2.82 MiB gzip, package tarball 46 files. The 0.6.0 release build was 68.43 kB (17.90 kB gzip) with a 35-file tarball.
- Scope/remaining limitations: current release remains 0.6.0; this follow-up is unreleased. Policy, Cedar schema, and Cedar JSON quick fixes, enum value hover, schema annotation/multi-name/namespace-action completion, JSON root/external keys, and linked-schema resolution via `linkedSchemas` are supported. Limitations: linked schemas are exposed through editor `linkedSchemas` only (no standalone public linking API; `useCedar` and `CedarSchemaEditor` accept a single schema); JSON quick fixes cover truncated closing quotes/brackets only; Cedar schema quick fixes cover EOF structural fixes only; JSON tag values remain validation-only (no completion/hover); JSON hover is absent; schema enum value completion is still absent; policy extension functions/operators and full grammar contexts remain limited; annotation completion covers names only; action UID string completion inside `Action::"` remains unqualified; link errors are not source-mapped.

## 0.6.0

0.6.0 is a minor release with no breaking changes from 0.5.1.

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
- Schema-aware JSON completion in `CedarJsonEditor` for `context`, `entities`, and `schema` modes:
  - A tolerant JSON path/state scanner (`json-context.ts`) that tracks object/array containers, partial strings, existing keys, and enclosing objects while the document is incomplete or invalid.
  - `context` mode suggests top-level context keys for the selected action (existing keys filtered; falls back to all actions' context attributes if the action is unknown).
  - `entities` mode suggests entity object keys (`uid`, `attrs`, `parents`, `tags`), UID keys (`type`, `id`), attribute keys from the current `uid.type` (all entity attributes when unknown), and entity-type values for `uid.type`.
  - `schema` mode suggests structural Cedar JSON schema keys (namespace, entity, action, `appliesTo`, shape/context, attribute type, and action `memberOf` keys) and type/entity values; JSON type keywords and entity types are offered where appropriate.
  - In-string keys insert bare keys, otherwise `"key": `; values are inserted quoted or unquoted as appropriate. The `json` completion provider only responds to models bound by `CedarJsonEditor`, leaving unrelated JSON editors untouched; Monaco's built-in JSON completion may also appear. No JSON hover yet.
- Schema-language completions and hover in `CedarSchemaEditor`:
  - Static keywords, built-in types (`String`, `Long`, `Bool`, `Set`, `Record`, `Entity`, `Extension`), and declared entity/common-type/action names.
  - Contexts for general positions, type positions after `:`, `appliesTo` keys (`principal`, `resource`, `context`), `in` lists (entity names and `Action::"name"` UIDs), and action UID strings; comments/strings are suppressed outside action UID strings.
  - Hover documentation for keywords and built-in types only; this pass is syntactic (no schema-symbol hover). Hover is suppressed inside comments and non-action strings, and declared names are collected from source outside comments.
- Verified quick fixes in `CedarPolicyEditor`:
  - A new `quickFixes?: boolean` prop (default `true`); actions are suppressed when `quickFixes` is disabled or the editor is `readOnly`.
  - A code-action provider registered once per Monaco for `cedar`, bound per model with a `WeakMap`; the editor supplies a snapshot of the validated content and diagnostics and actions are offered only when that content matches the current model text and the shared worker is ready.
  - Schema-provided typo replacements parsed from Cedar `did you mean` error help for entity types, action UIDs, and attributes (attribute edits replace only the trailing accessed attribute, preserving the `principal.`/`resource.`/`context.` chain).
  - Missing final semicolon (`unexpected end of input`) inserting `;` at the parser's end-of-input offset before trailing whitespace/comments, and unfinished delimiters/quote closing `)`/`]`/`}` and an unterminated string (reported as `invalid token` at the opening quote) before adding `;`.
  - Every candidate is re-validated through the Cedar worker; it is offered only when the candidate has strictly fewer diagnostics than the current text and the service snapshot is ready after validation, rejecting stale ranges, stale diagnostics, and fail-open false positives. No fix is offered for ambiguous diagnostics or non-EOF syntax errors.
  - Quick fixes are policy-only; JSON/schema-editor quick fixes are not implemented. Only EOF termination is handled (no mid-file or multi-policy missing-semicolon fixes).
- Framework coverage:
  - Next.js 16.5.3 App Router + Turbopack fixture (`examples/frameworks/nextjs`) with React 19.3.1, a client component loading the editor shell via `next/dynamic` with `ssr: false`, worker URLs via `new Worker(new URL(..., import.meta.url))`, and `outputFileTracingRoot`/`turbopack.root` set to the pnpm workspace root; production `next build` and `next start` smoke.
  - Webpack 5.114.2 fixture (`examples/frameworks/webpack`) with `swc-loader` + `@swc/core`, `css-loader`/`style-loader`, production build, `output.publicPath: '/dist/'`, worker chunks and Cedar WASM asset, and `optimization.concatenateModules: false` to avoid the Monaco 0.58/Terser production minification failure.
  - Framework smoke E2E (`pnpm test:e2e:frameworks`, 2 tests via `playwright.frameworks.config.ts`): one shared smoke test per project (Next.js on port 5301, Webpack 5 static server on port 5302) checking Monaco rendering, initial diagnostics, a Web Worker, and invalid-policy Cedar worker diagnostics/squiggle. Root scripts `framework:typecheck` and `framework:build`; CI's main React 19.3.1 leg builds/typechecks fixtures and runs the framework E2E, while the React 19.2.0 minimum job does not (fixtures pin React 19.3.1).
- Cross-browser production smoke coverage:
  - New `playwright.cross-browser.config.ts` reuses the existing production smoke suite (`e2e/production`, 2 tests) in Firefox (`Desktop Firefox`) and WebKit (`Desktop Safari`) against `vite preview` of `examples/basic` on port 5201, with output in `test-results-cross-browser`; root script `test:e2e:cross-browser`.
  - A dedicated CI `cross-browser` job (ubuntu-latest, 20-minute timeout) installs the workspace, builds the package and example, caches Playwright browsers, runs `pnpm exec playwright install --with-deps firefox webkit`, and runs `pnpm test:e2e:cross-browser` (Firefox 2 + WebKit 2 = 4 tests).
  - Chromium remains the full matrix (framework E2E 2 + dev E2E 19 + production E2E 2 in the main job). Cross-browser coverage is production smoke only; the dev suite, framework fixtures, and Chromium production smoke are Chromium-only. Playwright WebKit approximates Safari (not real Safari/iOS) and coverage is Linux CI only. Firefox smoke was verified locally and WebKit smoke was verified in the Playwright v1.66.1 Ubuntu container; CI installs WebKit dependencies with `--with-deps` and runs both.
- New `schemaIntelligence?: boolean` prop on `CedarPolicyEditor`, `CedarJsonEditor`, and `CedarSchemaEditor` (default `true`) to enable/disable editor-specific completions/hover; schema-aware increments add no new root exports.
- Unit tests for the shared props, typed options, ref handle, accessibility/loading behavior, schema model/context/intelligence, JSON context/intelligence, Cedar schema intelligence, and quick fixes (74 tests total: schema-model 3, cedar-context 6, schema-intelligence 5, json-context 4, json-intelligence 5, cedar-schema-intelligence 5, cedar-quick-fixes 5, smoke 2, SSR 4, worker-hooks 14, useCedar 7, adapter 14). Playwright totals 27 tests: dev E2E 19 (6 quick-fix tests: missing semicolon, entity typo, unfinished delimiters, attribute typo, unterminated string, trailing comment), framework E2E 2 (Next.js and Webpack 5), Chromium production E2E 2, and cross-browser production E2E 4 (Firefox 2 + WebKit 2).
- 0.6.0 build metrics: library 68.43 kB (17.90 kB gzip), worker 6.39 kB (2.07 kB gzip), example bundle 13 files / 9.48 MiB raw / 2.81 MiB gzip, package tarball 35 files.
- Scope/limits: schema-aware intelligence covers all three editors (JSON completion only/no hover; Cedar schema syntactic with keyword/type hover and no schema-symbol hover). Verified quick fixes cover policy diagnostics only (EOF termination/delimiters and schema-suggested typos; no mid-file/multi-policy semicolons, no JSON/schema quick fixes yet). Policy context detection and action scoping remain heuristic (no full semantic parser). Framework coverage spans Next.js 16 App Router/Turbopack and Webpack 5 production smoke fixtures. Cross-browser coverage is Firefox/WebKit production smoke only (Playwright WebKit approximates Safari; Linux CI only). 0.6.0 includes the complete P1 scope.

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
