# @gomodb/cedar-monaco-editor — Detailed Task List

Each task has acceptance criteria and verification steps. Tasks are ordered by dependency — complete them top to bottom within each phase. Phases can partially overlap where noted.

> Fork note: this repository is the community fork published as `@gomodb/cedar-monaco-editor` (`gomodb/cedar-monaco-editor`), based on the upstream `cedar-policy/cedar-monaco-editor` 0.5.0 line. The task history below includes upstream work; fork identity, attribution, and the release process are documented in `README.md`, `NOTICE`, and `RELEASING.md`. The fork keeps `@cedar-policy/cedar-wasm` as its peer dependency and is not affiliated with or endorsed by the upstream project.
>
> Historical note: Phases 3, 4, and 6 below describe an earlier LSP-based design. That unused LSP layer (`src/lsp`, `useLSPWorker`, `vscode-languageserver*`) was later removed and replaced by the custom worker protocol and shared `CedarWorkerService`/`CedarProvider` described in `README.md` and `PLAN.md`.

---

## P1 Increments (0.6.0)

These items are implemented and included in the 0.6.0 release. No breaking changes from 0.5.1.

- [x] Shared editor props on all three editors: `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, `errorText`, and `options: editor.IStandaloneEditorConstructionOptions`
- [x] `ref` via React 19 ref-as-prop + `CedarEditorHandle` (`focus`, `layout`, `getEditor`, `getModel`, `format`) with `useCedarEditorHandle`; exported from root
- [x] Wrapper accessibility/loading: custom `className` combined with `cedar-monaco-editor`, `role="group"` + `aria-label` when `ariaLabel` is set, `aria-busy` while loading, custom loading/error text; Monaco receives/updates `readOnly` and `ariaLabel`
- [x] Root exports for `CedarHookValidationResult` and `CedarHookFormatResult`
- [x] Phase 1 schema-aware policy completions/hover in `CedarPolicyEditor`: schema model normalizer (namespaces/common types/enums/tags/`appliesTo`/action groups), worker `describe-schema` via `cedarWasm.schemaToJson`, `CedarWorkerService.describeSchema` content cache/dedupe/8-entry cap, once-per-Monaco providers with `WeakMap` model binding and background preload, tolerant lexical context scanner, scope/entity/action/attribute completion contexts, escaped entity/action/attribute hover docs, `schemaIntelligence?: boolean` prop (default `true`); no new root exports
- [x] Phase 2 schema-aware JSON completion in `CedarJsonEditor`: tolerant `json-context.ts` path/state scanner (containers, partial strings, existing keys, enclosing objects); `context` mode action context keys (existing filtered); `entities` mode entity/uid/attrs keys and `uid.type` entity-type values (all entity attrs when type unknown); `schema` mode Cedar JSON schema structural keys/type values; in-string bare key vs `"key": ` and quoted/unquoted value insertion; provider responds only to `CedarJsonEditor` models; no JSON hover; `schemaIntelligence?: boolean` prop (default `true`)
- [x] Phase 2 `CedarSchemaEditor` completions + hover: keywords, built-in types, declared entity/common-type/action names; general/type-after-colon/appliesTo/in-list/action-UID-string contexts; comment/string suppression; keyword/type hover only (syntactic; no schema-symbol hover); `schemaIntelligence?: boolean` prop (default `true`)
- [x] Shared JSON/schema provider mechanics: once-per-Monaco registration and `WeakMap` model binding; `schemaIntelligence={false}` returns no completions/hover; no new root exports
- [x] Verified policy quick fixes: `cedar-quick-fixes.ts` code-action provider once per Monaco for `cedar`, `WeakMap` model bindings, `quickFixes?: boolean` prop (default `true`, suppressed by `readOnly`), validated-content/diagnostics snapshot; schema-suggested entity/action/attribute typo replacements (attribute edit trailing segment only); EOF missing-semicolon (inserted at parser EOF offset before trailing comments/whitespace) and unfinished-delimiter/quote fixes (including `invalid token` unterminated strings); each candidate re-validated through the Cedar worker and offered only with strictly fewer diagnostics and a ready service snapshot; stale/ambiguous/unsupported syntax diagnostics rejected
- [x] Framework coverage: Next.js 16.5.3 App Router + Turbopack fixture (`examples/frameworks/nextjs`; React 19.3.1; client component + `next/dynamic` `ssr: false`; `new Worker(new URL(...))` for Monaco/Cedar workers; workspace-root `turbopack.root`/`outputFileTracingRoot`; `next build` + `next start`) and Webpack 5.114.2 fixture (`examples/frameworks/webpack`; `swc-loader`; `publicPath: '/dist/'`; worker chunks + Cedar WASM asset; `concatenateModules: false` to avoid Monaco 0.58/Terser minification failure); Playwright framework E2E via `playwright.frameworks.config.ts` (Next.js 5301 / Webpack static 5302, 2 tests); root `framework:typecheck`/`framework:build`/`test:e2e:frameworks`; CI main leg builds/typechecks/runs framework E2E, minimum React 19.2 job skips fixtures (pin React 19.3.1)
- [x] Cross-browser coverage: `playwright.cross-browser.config.ts` reuses `e2e/production` (2 tests) in Firefox (Desktop Firefox) and WebKit (Desktop Safari) against `vite preview` of `examples/basic` on port 5201, output `test-results-cross-browser`; root script `test:e2e:cross-browser`; 4 tests (Firefox 2 + WebKit 2). Dedicated CI `cross-browser` job (ubuntu-latest, 20m) builds root + example, caches Playwright browsers, installs `--with-deps firefox webkit`, and runs the suite. Chromium keeps the full matrix (framework 2 + dev 19 + production 2). Scope: production smoke only; Playwright WebKit approximates Safari; Linux CI only; Firefox verified locally; WebKit verified in the Playwright v1.66.1 Ubuntu container; CI installs WebKit dependencies with `--with-deps` and runs both.
- [x] Unit tests: 74 total (schema-model 3, cedar-context 6, schema-intelligence 5, json-context 4, json-intelligence 5, cedar-schema-intelligence 5, cedar-quick-fixes 5, smoke 2, SSR 4, worker-hooks 14, useCedar 7, adapter 14); Playwright total 27 tests (dev E2E 19 including 6 quick-fix tests, framework E2E 2, Chromium production E2E 2, cross-browser production E2E 4: Firefox 2 + WebKit 2); 0.6.0 build: library 68.43 kB (17.90 kB gzip), worker 6.39 kB (2.07 kB gzip), example bundle 13 files / 9.48 MiB raw / 2.81 MiB gzip, package tarball 35 files

P1 is complete with the cross-browser increment and was released in 0.6.0, which remains the current release. Limitations: cross-browser coverage is Firefox/WebKit production smoke only (the full 19-test dev suite, 2 framework tests, and 2 Chromium production tests remain Chromium-only); Playwright WebKit approximates Safari, not real Safari/iOS; coverage is Linux CI only; Firefox was verified locally and WebKit was verified in the Playwright Ubuntu container (CI installs WebKit dependencies with `--with-deps`). Quick fixes are `CedarPolicyEditor`-only and handle EOF termination/delimiters plus schema-suggested typos (no mid-file/multi-policy missing semicolons, no JSON/schema-editor quick fixes); JSON completion has no hover yet; Cedar schema hover covers keywords/built-in types only (no schema-symbol hover); Cedar schema intelligence is syntactic; built-in Monaco JSON completion may also appear alongside schema-aware JSON suggestions.

---

## Post-0.6.0 Schema Intelligence Follow-up (Unreleased)

Current published release remains **0.6.0**; this follow-up is implemented on `main` and unreleased (version not bumped). No breaking changes and no new root exports.

- [x] `schema-types.ts` structured `CedarTypeInfo` resolver (primitive/entity/extension/common/set/record/unknown), namespace-qualified common-type resolution with cycle guard, common > entity > primitive/extension priority, nested records, `typeInfo`, and `recordAttributes`/`findNestedAttributes`/`findAttributeAtPath`; `schema-model.ts` imports/re-exports it
- [x] Common-type fix: common types used as entity `shape` or action `context` (including `EntityOrCommon`) resolve record attributes instead of none
- [x] Namespace/root resolution review fix: unqualified entity references prefer the current namespace then fall back to the root namespace (`App` action `principalTypes: ['User']` resolves root `User`), covering entity `memberOfTypes`, action `principalTypes`/`resourceTypes`, `Entity`/`EntityOrCommon`, and default action `memberOf` type
- [x] Explicit action `memberOf` `type` semantics: explicit unqualified `type: "Action"` resolves root `Action`, while omitting `type` uses the current namespace's action type (Cedar JSON schema semantics verified with `cedar-wasm`); schema test fixture `memberOf` entries updated
- [x] Nested policy completion/hover paths (`principal.flags.`, `context.photo.`, nested `has`, `context.photo.file_size`); `cedar-context.ts` attribute path segments
- [x] Nested JSON completion: `context` follows JSON object paths into nested context records/common types; `entities` follows nested `attrs` records/common shapes; existing-key filtering preserved
- [x] Schema editor: `external` keyword completion, extension types (`ipaddr`, `decimal`, `datetime`, `duration`), Cedarschema Monarch highlighting for `external`/`principal`/`resource`/`context` and extension types
- [x] Enum entity EIDs: policy completion inside entity UID strings (`App::Group::"` → `G1`/`G2`, prefix-filtered) via an `entity-eid` context; JSON `entities` suggests `uid.id` values for enum entities; JSON schema entity keys include `enum`; example adds `Color enum ["red", "blue"]` with an E2E assertion for enum EID completion (`App::Color::"` → `red`)
- [x] External declaration awareness: schema model preserves `external` flags on entities/actions; entity/action completion details label external types; hover appends “External declaration: defined by another linked schema.”; external definitions are resolved via `linkedSchemas` (next item)
- [x] Cedar schema structural quick fixes: `CedarSchemaEditor` `quickFixes?: boolean` (default `true`, suppressed by `readOnly`); code-action provider registered for both `cedar` and `cedarschema`; missing final semicolon and unclosed brace/closer fixes verified via `validateSchema` with stale-content/version and worker-readiness guards; policy typo suggestions remain policy-only; JSON structural quick fixes delivered separately (truncated closing quotes/brackets only)
- [x] JSON schema-mode name/action-id inference: new `json-schema-names.ts` tolerantly extracts namespace/entity/action names from current JSON (even incomplete/invalid) and maps completion paths to namespaces; schema mode infers `principalTypes`/`resourceTypes`/`memberOfTypes` entity values (current namespace/root unqualified, other namespaces qualified), action `memberOf` `type` values (current namespace first, root/other qualified; root schemas supported), and `id` values filtered by the selected type (falling back to current namespace/all actions), even without a `schema` prop
- [x] Cedar schema-symbol hover: `CedarSchemaModel.commonTypes` (`CedarCommonTypeInfo`: qualified name, display type, `typeInfo`, annotations) with `findCommonType`/`commonTypeMarkdown`; `cedar-schema-symbol-hover.ts` is CST-backed (`parseSchema`/`tokenAtOffset`/`nodePathAtOffset`; entity/common types, namespaces, attributes incl. nested/common-type attrs, action declarations/references, entity UID strings; explicit `actionRef`s use `writtenType`; multi-name enums resolve the final declared name), comments/annotation strings ignored; static keyword hover comment suppression is CST-backed too (`buildSchemaHover` via `parseSchema`/`tokenAtOffset`), so only annotation-argument-start detection and JSON hover's `stringAtOffset` token helper remain lexical helper usage. Async hover provider checks static keyword/type hover first, then worker/registry `describeSchema` → normalize → symbol docs; stale/disposed models and unparsable schemas return null; enum definition-string hover is added in the enum hover item below; JSON hover is added in the JSON editor hover item below
- [x] Policy tag methods + schema `tags` type context: `getEntityTags(model, actions, variable)` shares entity scoping with `getEntityAttributes`; tagged entities get `hasTag("")`/`getTag("")` completion after `principal.`/`resource.` and **Tag function** hover with their tag type(s); untagged entities/`context.` get none; schema-editor type completion triggers after `tags `; helpers split into `policy-hover.ts`, `policy-attribute-intelligence.ts`, and `policy-tag-intelligence.ts` (`buildPolicyHover` re-exported from `schema-intelligence.ts`); primitive JSON tag values remain arbitrary keys with no value completion (record/enum tag completion is added below); entities-mode hover shows declared tags type; JSON hover is added in the JSON editor hover item below
- [x] Cedar JSON structural quick fixes: new `json-quick-fixes.ts` computes missing JSON closing quotes/brackets for truncated documents (including unterminated strings and a lone trailing backslash), offering `Insert missing closing characters (...)`; `CedarJsonEditor` `quickFixes?: boolean` (default `true`, suppressed by `readOnly`) binds the current mode; provider registers `json` in addition to `cedar`/`cedarschema`; candidates verified via `validateJson(mode, candidate, schema)` under stale-content/version and readiness guards; truncated closers/quotes and AST-error-position missing commas (expanded in the next item); no trailing-comma/invalid-token/semantic fixes; primitive JSON tag values remain arbitrary keys with no value completion (record/enum tag completion is added below); entities-mode hover shows declared tags type; JSON hover is added in the JSON editor hover item below
- [x] External schema linking via `linkedSchemas`: all three editors accept `linkedSchemas`; `CedarPolicyEditor`/`CedarJsonEditor` use worker-resolved linked schemas for validation, `describeSchema` (completion/hover), and quick-fix verification, while `CedarSchemaEditor` uses them for symbol hover, linked-name completion, and linked validation/incomplete-external warnings (below). Worker protocol (`validate-policy`, `validate-json`, `describe-schema`) and `CedarWorkerService.validatePolicy`/`validateJson`/`describeSchema` accept linked schemas and include them in requests/cache keys only when present; schema-intelligence cache/loading keys include the linked set and re-prime on change; quick-fix bindings carry linked schemas; `useStableSchemas` stabilizes inline linked-schema arrays by type/content. Link failures become diagnostics/failed schema description; unresolved externals produce Cedar's incomplete-schema error plus incomplete-linked-set warnings in the schema editor; structured `issues` and editor target mapping are added below
- [x] Programmatic schema linking/completeness API: `useCedar()` exposes `linkSchemas(schemas: SchemaInput[]) → CedarSchemaLinkResult` and `schemaCompleteness(schema: SchemaInput) → CedarSchemaCompletenessResult`; both result types are root exports; `validate(policy, schema?, linkedSchemas?)` accepts any `SchemaInput` plus optional linked schemas. Worker protocol adds `link-schemas`/`schema-completeness`; `CedarWorkerService` adds both methods; handlers call `cedarWasm.linkSchemas`/`schemaCompleteness`, map failures to error strings, and include linked JSON/completeness/external lists. Schema resolution/link handlers extracted to `schema-linking.ts` (`resolvePolicySchema`, `resolveJsonSchema`, `resolvePolicySchemas`, `resolveJsonSchemas`, `linkErrorDiagnostics` with help, `handleLinkSchemas`, `handleSchemaCompleteness`, `setSchemaLinkingWasm`); worker sets linking WASM on init; existing validate/describe/linkedSchemas behavior preserved; structured `issues` and standalone root API are added below
- [x] Schema editor P1 edge coverage: `collectDeclaredNames` handles multi-name declarations (`entity A, B, C`, `action "read", "write"`); `in [...]` action references are namespace-qualified (`App::Action::"read"` inside a namespace); `@` trigger completes declared annotation names plus `doc`; action UID string completion and annotation argument handling are expanded below
- [x] Enum value hover: policy entity EID hover targets (`entity-eid`, e.g. `App::Group::"G1"`) and schema-editor enum definition strings (`entity Color enum ["red", "blue"]`) show enum value docs via shared `enumValueMarkdown`; hover target/base types extracted to `cedar-hover-types.ts`/`cedar-attribute-types.ts`; schema enum value completion remains absent
- [x] JSON schema-mode root/external keys: structural entity/action key completion includes `external`; root-schema documents support structural key completion for root object keys, root entity/action/common definitions, root action `memberOf` type/id, and root shape keys; namespaced behavior preserved
- [x] JSON editor schema-aware hover: new `json-hover.ts` (`buildJsonHover`, `registerJsonHoverProvider`) registers once per Monaco alongside JSON completion for `CedarJsonEditor`-bound models and honors `schemaIntelligence={false}`. `entities`: `attrs` keys/string values (incl. nested record/common-type attrs) → attribute docs; `uid.type` → entity docs; enum `uid.id` → enum-value docs; UID `parents` `type` → entity docs. `context`: context keys/string values → action-scoped context attribute docs (fallback all actions when unknown), incl. nested paths. Plain `json`/`schema` modes return null at this point; primitive JSON tag values remain arbitrary keys with no value completion (record/enum tag completion is added below); entities-mode hover shows declared tags type; hover uses `stringAtOffset`, `getJsonCompletionContext`, and the schema model (incl. linked schemas), returning null while unavailable; schema-mode structural hover and record/enum tag completion are added below
- [x] JSON tag value completion + JSON schema-mode structural hover: new `json-schema-data.ts` (`JSON_SCHEMA_KEY_DOCS`, `JSON_SCHEMA_TYPE_VALUES`, `JSON_SCHEMA_TYPE_DOCS`); `schema-types.ts`/`schema-model.ts` add structured `CedarEntityInfo.tagsType`. `entities` completion completes record tag keys/nested record paths and, for entity-typed tags, `type`/`id` keys/values inside tag value objects (`__entity` supported; `type` fixed to declared entity type, `id` from enum values); primitive/string tags unchanged. `schema` hover shows `**Cedar JSON schema key**`/`**Cedar JSON schema type**` without a schema model; plain JSON hover remains absent. New json-intelligence unit test (10) and schema-mode structural-key hover E2E (JSON/Cedar-schema file 7 tests; dev E2E 32)
- [x] Namespace-aware action UID strings + annotation arguments: new `cedar-schema-actions.ts` (`collectActionDeclarations`). Schema completion inside `Action::"` suggests root actions + current-namespace actions with root fallback, excluding other namespaces; root `Action::"` only root actions. Policy action UID string completion requires exact `actionType` match (no suffix fallback; `Action::"` root only, `App::Action::"` App only). Annotation completion after `@name(` inserts `""` (`annotation-argument-start`), suppresses general suggestions in other args, adds `(` trigger, resumes after `)`; annotation names remain declared + `doc`
- [x] Link error source mapping: `CedarSchemaLinkIssue` (`message`, `help?`, `schemaIndex?`, line/column, `target?`) + `issues?` on link/completeness results; protocol/service/hook/root API carry `issues`; `mapLinkIssues` maps source locations/duplicate declarations to schema index/line/column; `mapLinkDiagnostics` maps duplicate entity/action targets onto policy/JSON symbol references while parse-style errors stay 1:1 in the editor with structured schema positions in `issues`; worker link errors produce one diagnostic per error. New `schema-linking.test.ts` (2 tests); worker-hooks 16
- [x] Standalone root schema-linking API: new `src/api.ts` exports `linkSchemas(schemas, options)`/`schemaCompleteness(schema, options)` with `CedarStandaloneOptions { workerFactory, initTimeoutMs? }`; each call creates/connects/runs/disposes a dedicated `CedarWorkerService`, fails open with `{ success: false, errors }`, and operation failures include `issues` when Cedar reports them; `useCedar` linking methods unchanged; root exports include `linkSchemas`, `schemaCompleteness`, `CedarSchemaLinkIssue`, `CedarStandaloneOptions`
- [x] Core Cedar CST/AST foundation: new dependency-free `src/core/cedar/` lexer + recursive-descent CST/AST for policy sets and textual schemas (`parsePolicySet`, `parseSchema`, `lexCedar`, `nodePathAtOffset`, `tokenAtOffset`, `findAllNodes`, `isInsideStringOrComment`, tree/token helpers), exact UTF-16 spans, tolerant recovery with stable `CedarParseIssue` codes, policy scopes/UIDs/expressions, schema declarations/annotations/types/action refs, and an 8-entry parse cache per parser; node kinds/attrs documented in `src/core/cedar/README.md`; `core-cedar-ast.test.ts` adds 23 tests
- [x] Core JSON AST + cursor helpers: new dependency-free `src/core/json/` tolerant AST parser (`parseJsonDocument`) with positioned/decoded nodes and recovered error spans, plus `pathAtOffset`, `contextAtOffset`, key/value position helpers, existing-key tracking, unclosed containers/strings, commas/colons, comments, escape/number errors, depth guard, UTF-16 offsets, and an 8-entry parse cache; `core-json-ast.test.ts` adds 24 tests
- [x] CST/AST integration: policy context/action scope/hover targets in `cedar-context.ts` now use `parsePolicySet`/`nodePathAtOffset`/`tokenAtOffset` (synthetic policy wrapper for line hover, token-based UID recognition); JSON completion context in `json-context.ts` maps `parseJsonDocument`/`contextAtOffset`/`pathAtOffset` to the existing `JsonCompletionContext` shape incl. array value slots and AST container paths; Cedar schema completion context, declared names/common types, action declarations, annotation declarations, `in` refs, and current namespace use `parseSchema` (`cedar-schema-intelligence.ts`/`cedar-schema-actions.ts`), with bare `{}` action blocks tolerated; schema symbol hover (`cedar-schema-symbol-hover.ts`) and static keyword hover comment suppression (`buildSchemaHover`) are CST-backed; only annotation-argument-start detection (`annotationArgumentContext`) and JSON hover's `stringAtOffset` token helper remain lexical helper usage
- [x] Schema Registry + CedarClient: new `src/core/schema-registry.ts` content-addressed registry (`register`/`update`/`unregister`, transient `resolve`/`peek`, id-based `resolveById`/`peekById`, LRU cache default 32, invalidation, structured issues); single-schema resolution via `describeSchema` preserves common types; multi-schema resolution links then merges source `commonTypes` back best-effort. New `src/core/cedar-client.ts` `CedarClient` (shared worker/service + registry, `resolveSchema`/`resolveSchemaById`, validate/format/validateJson); `CedarProvider` creates a shared client and runtime exposes `client`/`schemas`; linked validation resolves/caches via registry and sends merged linked JSON to the worker; `useCedar.validate` uses client; schema-editor linked hover uses registry; model resolution uses registry `peek`; `CedarClient`/`SchemaRegistry` + option/result types are root exports; `core-schema-registry.test.ts` adds 6 tests; single-schema `describeSchema` path fixes schema hover E2E common-type regression
- [x] Core link-issue mapping: issue/editor mapping moved to `src/core/link-issues.ts` (`mapLinkIssues`, `mapLinkDiagnostics`, `linkIssuesToDiagnostics`), shared by worker and `CedarClient`; linked validation errors use registry-cached merged linked JSON; standalone `linkSchemas`/`schemaCompleteness` remain one-shot services while `CedarClient` is reusable
- [x] Quick-fix expansion — inner schema semicolons + JSON missing commas: `buildCedarQuickFixes` adds an inner missing-semicolon fix for `unexpected token` when the next token is `}` or a declaration keyword (`entity`/`type`/`action`/`namespace`/`permit`/`forbid`), inserting `;` before the token (`Add missing semicolon`); covers `namespace App { entity User { name: String } }` and missing semicolons between policies. `buildJsonQuickFixes` adds `Insert missing comma` at the tolerant JSON AST error position for `Expected comma or closing brace/bracket`, independent of host `JSON.parse` message formats (V8/Firefox/Safari messages no longer matter); existing truncated closer/quote fixes remain, with the truncated-closer/quote suffix still using the delimiter scanner. Schema typo/semantic fixes and JSON trailing-comma/invalid-token/semantic fixes remain out of scope; candidates still worker-verified
- [x] Policy operators and extension functions: new `policy-language-data.ts` defines operator metadata (`&&`, `||`, `!`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `+`, `-`, `*`) and extension constructors (`ip`, `decimal`, `datetime`, `duration`) with signatures/descriptions plus `findPolicyExtensionFunction`/`policyFunctionMarkdown`. Expression-context completion adds operator items and extension-function items (`fn("")` with docs) alongside keywords/entity/action candidates; policy hover documents extension-function identifiers with signature/description before entity/action fallback. Assertions added to existing completion/hover tests; Playwright totals 40 (unchanged by this batch). Operators/extension functions appear only in policy expression contexts
- [x] Policy extension methods: `policy-language-data.ts` adds `PolicyExtensionMethodInfo`, `POLICY_EXTENSION_METHODS` for `ipaddr` (`isIpv4`, `isIpv6`, `isLoopback`, `isMulticast`, `isInRange`, `lessThan`, `greaterThan`), `decimal` (`lessThan`, `lessThanOrEqual`, `greaterThan`, `greaterThanOrEqual`), `datetime` (`offset`, `durationSince`, `toDate`, `toTime`), and `duration` (`toMilliseconds`, `toSeconds`, `toMinutes`, `toHours`, `toDays`), plus `extensionMethodsForType`/`policyMethodMarkdown`. Policy attribute completion after extension-typed attributes (including nested and common-resolved) appends method items (`method()`, `filterText`, detail `extension method`, docs) sorted after normal attributes; non-extension attributes and tag methods unchanged. One new unit test in `schema-intelligence` covers all four extension types (94 unit; schema-intelligence 9; dev E2E 31 and Playwright 39 unchanged). Methods only after extension-typed attributes; literal/chained results (e.g. `ip("...").`) have no completion or hover
- [x] Policy extension-method hover + shared `extensionTypeName`: `extensionTypeName` moved to shared `schema-types.ts` (re-exported from `schema-model.ts`), used by policy completion, policy hover, and JSON hover helpers. Policy hover documents extension-method identifiers (`isIpv4`, `lessThan`, `offset`, `toMilliseconds`, etc.) when hovering the method on an extension-typed attribute (including nested/common-resolved attributes), returning `**Extension method**` with signature/description via `policyMethodMarkdown`; non-extension attributes keep normal hover. Assertions expanded only (94 unit unchanged; dev E2E 31 and Playwright 39 unchanged)
- [x] JSON entity-tag hover: in `entities` mode, JSON hover on `tags` object keys and string values shows `**Entity tags**` plus the entity's declared tags type (e.g. `String`); entities without declared tags return null, primitive tag values remain arbitrary keys with no value completion (record/enum tag completion is added below), and other modes return null. Assertions expanded only (94 unit unchanged; dev E2E 31 and Playwright 39 unchanged)
- [x] CedarSchemaEditor linkedSchemas hover: `CedarSchemaEditor` accepts `linkedSchemas?: SchemaInput[]`; its binding supplies stable linked schemas to schema-intelligence, and async symbol hover calls `describeSchema({type:'cedarFormat', value:text}, linkedSchemas)` so external declarations resolve to linked definitions in hover docs (e.g. `Folder` shows linked `name` instead of external-only). Validation and syntactic completion initially remained current-document-only; linked completion/validation and static keyword hover are extended in the next item. Example Linked Schemas page adds a **Schema** view (Cedar-format primary with `external entity Folder` + linked JSON `Folder`); E2E tests hover `Folder` and assert linked `name` (linked-schemas + schema-hover suites: 5 tests pass; dev E2E 32; Playwright 40)
- [x] CedarSchemaEditor linked completion + validation + CST static keyword hover: completion awaits/uses `SchemaRegistry.peek/resolve` for current schema + `linkedSchemas` and passes the resolved linked model to `buildSchemaCompletions` (linked entity/common-type full names in general/type contexts, linked actions in `in` action refs as `App::Action::"id"` for current namespace/root, linked action ids in action UID strings); validation calls `CedarClient.validateSchema(content, linkedSchemas)` with registry resolve/cache, maps link failures via new `mapSchemaLinkDiagnostics` (current-schema `schemaIndex 0` coordinates/targets; linked-schema issues prefixed `Linked schema #N (linkedSchemas[N-1])`), and emits warning diagnostics for unresolved external entity/action types in incomplete linked sets; without `linkedSchemas` it delegates to `validateSchema`/current-document behavior. `CedarClient.validateSchema` gained an optional `linkedSchemas` parameter; `mapSchemaLinkDiagnostics` lives in `src/core/link-issues.ts`. `buildSchemaHover` comment/string suppression uses Cedar CST tokens (`parseSchema`/`tokenAtOffset`) instead of `scanState`; `cedar-schema-intelligence.ts` no longer imports `scanState`. Only annotation-argument-start detection and JSON hover's `stringAtOffset` token helper remain lexical helpers. Tests: cedar-schema-intelligence 9 (new linked-name completion test), schema-linking 3 (new schema link-diagnostic mapping test), 153 unit total; linked-schemas + schema-hover E2E 5 passed
- [x] Example schema/defaults extended (`Profile` as User shape with nested `address.city` and context `meta.photo.file_size`; Cedar-format `Ctx` as action context; `Color` enum; `User` `tags: String`; `DEFAULT_ENTITIES` includes `attrs.address.city`, `DEFAULT_CONTEXT` includes `meta.photo.file_size` on both sample pages); main page adds a **Linked Schemas** tab with **Policy**, **Entities**, and **Schema** views (`LINKED_ENTITIES` includes `parents: []`; primary schema with `external` `Folder` + linked schema defining `Folder`; initial policy validates clean and `resource.` completes `name`; Schema view uses a Cedar-format primary with `external entity Folder` + linked JSON `Folder` and hovers `Folder` for linked `name`); E2E assertions expanded for nested policy/JSON context/JSON entities, enum EID completion, and `hasTag` after `principal.` in the policy schema-completion test, plus three Cedar schema quick-fix tests (EOF semicolon, inner missing semicolon, unclosed braces), two Cedar JSON quick-fix tests (truncated JSON schema closer, missing comma; quick-fixes file now 11 tests), one JSON schema-mode inference test, a JSON hover test (`documents JSON entity attributes and values on hover`, hovering `attrs.department` in the Entities view), a Cedar JSON schema structural-key hover test (`documents Cedar JSON schema structural keys on hover`; JSON/Cedar-schema intelligence file now 7 tests), `e2e/schema-hover.spec.ts` (entity, common type, action hover), and four `e2e/linked-schemas.spec.ts` tests (linked policy validation/completion, schema-editor linked `Folder` hover, linked policy quick fix, linked JSON entities validation/completion/quick fix) — dev E2E 19→32, total Playwright 27→40; dev suite green after single-schema registry resolution uses `describeSchema` preserving common types
- [x] Tests/build: 153 unit tests = 100 existing (schema-model 6, cedar-context 6, schema-intelligence 9, json-intelligence 10, cedar-schema-intelligence 9, json-context 4, cedar-quick-fixes 9, smoke 2, SSR 4, worker-hooks 16, useCedar 8, adapter 14, schema-linking 3) + `core-cedar-ast` 23 + `core-json-ast` 24 + `core-schema-registry` 6; Playwright 40 (dev 32, framework 2, Chromium production 2, cross-browser 4; quick-fixes file 11 tests; linked-schemas file 4 tests + schema-hover 1 = 5 passed); unreleased build: library 187.59 kB (42.70 kB gzip; up from 108.50/27.19 for dependency-free CST/AST parsers), worker 11.07 kB (3.39 kB gzip), example bundle 13 files / 9.58 MiB raw / 2.83 MiB gzip, package tarball 75 files. 0.6.0 shipped 74 unit tests, library 68.43 kB (17.90 kB gzip), and a 35-file tarball. Follow-up adds 79 unit tests since 0.6.0's 74.

Remaining limitations: schema symbol hover and static keyword hover are CST-backed; only annotation-argument-start detection (`annotationArgumentContext`) and JSON hover's `stringAtOffset` token helper remain lexical helper usage; `CedarSchemaEditor` uses linked schemas for hover, linked-name completion, and linked validation/incomplete-external warnings when supplied (without `linkedSchemas`, validation/completion are current-document-only); JSON missing-comma quick fixes use tolerant JSON AST error positions (`Expected comma or closing brace/bracket`), independent of host `JSON.parse` message formats, while the truncated-closer/quote suffix still uses the delimiter scanner (no trailing-comma/invalid-token/semantic fixes); policy expression type inference, extension methods on literals/chains, and annotation value sets remain heuristic; standalone root `linkSchemas`/`schemaCompleteness` remain one-shot dedicated-worker services while `CedarClient` is the reusable worker/registry path; multi-schema common types are merged best-effort from source; the package remains a single root bundle (no `core`/`react`/`worker` subpath split yet), accounting for the 187.59 kB/42.70 kB gzip library size; Cedar schema quick fixes cover EOF fixes and inner missing semicolons before `}`/declaration tokens (no schema typo/semantic fixes); JSON tag values of primitive types still have no value completion (record/enum tags complete keys/entity refs/enum ids); entities-mode hover on `tags` keys/values shows **Entity tags** with the declared tags type; JSON hover covers entities/context attributes, UID type/enum values, entity tags, and schema-mode structural key/type docs only (plain JSON hover remains absent, and schema-mode hover is structural only); schema enum value completion is still absent; extension methods are completed and hovered only after attributes whose schema type is a known extension (or a common type resolving to one); methods on literal/chained expression results (e.g. `ip("...").`) have no completion or hover; operators and extension functions are offered only in policy expression contexts; annotation arguments are free-form `""` placeholders only (no declared annotation value sets); action UID string completion inserts ids only within the already-typed action type (no type-prefix rewriting); link diagnostics map to policy/JSON symbol references only when the error names an entity/action target (parse-style errors remain 1:1 in the editor, with structured schema positions in `issues`). Publish the follow-up as the next release via GitHub Release using the existing trusted-publishing workflow.

---

## Phase 1: Project Scaffolding (0.5 day) ✅ COMPLETE

### 1.1 Initialize package and pnpm workspace ✅
### 1.2 Install dependencies (workspace; single `pnpm-lock.yaml`) ✅
### 1.3 Configure Vite library build ✅
### 1.4 Create directory structure ✅
### 1.5 Set up example app ✅

---

## Phase 2: Monarch Tokenizers (1 day) ✅ COMPLETE

### 2.1 Cedar policy Monarch grammar ✅
### 2.2 Cedar schema Monarch grammar ✅
### 2.3 Language registration ✅
### 2.4 Theme contributions (optional) — deferred

---

## Phase 3: Cedar Policy LSP Worker (1.5 days) ✅ COMPLETE

### 3.1 WASM loading utility ✅
### 3.2 Diagnostic conversion utilities ✅
### 3.3 Cedar policy LSP server ✅
### 3.4 Policy completion provider ✅ (historical: static keywords only; superseded by the Phase 1 schema-aware policy completions/hover in the P1 section)
### 3.5 Policy LSP Web Worker entry ✅

---

## Phase 4: Cedar Schema LSP Worker (1 day) ✅ COMPLETE

### 4.1 Cedar schema LSP server ✅
### 4.2 Schema completion provider ✅ (historical LSP schema completion; schema-editor intelligence delivered in the Phase 2 P1 section)
### 4.3 Schema LSP Web Worker entry ✅

---

## Phase 5: Cedar JSON Validation Worker (1 day) ✅ COMPLETE

### 5.1 JSON validation overlay ✅
### 5.2 JSON worker message protocol ✅

---

## Phase 6: Monaco ↔ Worker Bridge (1 day) ✅ COMPLETE

### 6.1 LSP client hook (useLSPWorker) ✅
### 6.2 JSON worker client hook (useJsonWorker) ✅
### 6.3 Diagnostic bridge to Monaco markers ✅
### 6.4 Worker factory pattern via configureCedarEditors() ✅

---

## Phase 7: React Components (1.5 days) ✅ COMPLETE

### 7.1 CedarPolicyEditor component ✅
### 7.2 CedarSchemaEditor component ✅
### 7.3 CedarJsonEditor component ✅
### 7.4 useCedar hook ✅
### 7.5 Public exports ✅

---

## Phase 8: Build & Packaging (1 day) ✅ COMPLETE

### 8.1 Library build output ✅
### 8.2 Package.json fields ✅
### 8.3 Consumer bundler compatibility — IN PROGRESS
### 8.4 Worker loading strategy — IN PROGRESS

---

## Phase 9: Example App, Docs & Verification (1.5 days) — IN PROGRESS

### 9.1 Example app ✅ (created, debugging worker loading)
### 9.2 README.md ✅
### 9.3 Monaco internal worker configuration

- [ ] Configure `self.MonacoEnvironment.getWorker` to load Monaco's editor.worker and json.worker from local node_modules via Vite `?worker` imports
- [ ] Verify NO requests to cdn.jsdelivr.net

**Verify:**
- Network tab shows zero requests to jsdelivr or any CDN
- Monaco editor renders and functions normally

### 9.4 Cedar LSP worker loading

- [ ] Configure Cedar LSP workers to load via Vite `?worker` imports in example app
- [ ] Verify NO `data:video/mp2t` requests
- [ ] Verify workers actually start and connect

**Verify:**
- No video/mp2t requests in network tab
- Console shows no worker loading errors
- Workers respond to LSP initialize handshake

### 9.5 End-to-end annotation verification

- [ ] Open policy editor, remove semicolon → red squiggly annotation appears
- [ ] Open schema editor, introduce syntax error → annotation appears
- [ ] Open JSON editor in entities mode, add invalid JSON → annotation appears
- [ ] Fix errors → annotations disappear

**Verify:**
- Visual confirmation of annotations in all 3 editor types
- `onValidate` callback fires with correct diagnostics

### 9.6 Unit test setup ✅
- Vitest covers exports, SSR placeholders (including P1 wrapper class/ARIA/busy/custom loading text), the owned Monaco adapter (StrictMode, controlled value, options/theme, inline `onValidate`, React 19.2 `<Activity>`, P1 `readOnly`/`ariaLabel`/typed options/ref handle/custom error text, and Cedar JSON schema completion binding), worker reconnect/cleanup and `retry()` recovery behavior, worker service `linkSchemas`/`schemaCompleteness` success/error and `issues`, standalone root `linkSchemas`/`schemaCompleteness` dedicated-worker/fail-open behavior, `useCedar` retry recovery plus linked `validate` and `linkSchemas`/`schemaCompleteness`, schema model normalization (incl. action groups/attribute scoping, the follow-up common-type shape/context + nested-record resolver, namespace/root fallback, explicit action `memberOf` type semantics, external entity/action flags, and normalized `commonTypes`), the Cedar context scanner (comments/strings, action refs, hover targets incl. entity EID `entity-eid`, nested paths), schema-aware policy completion/hover (incl. nested record/common-type paths, policy operators and extension-function completion, extension-function hover, extension-method completion/hover after extension-typed attributes, exact-action-type action UID strings, enum EID completion + enum value hover, `hasTag`/`getTag` on tagged entities, Tag function hover, external declaration labels), JSON path/context and completion behavior (context/entities/schema modes, existing-key filtering, unknown-type fallback, nested context/entity records, enum `uid.id`, record/enum tag value completion, schema-mode entity/action name and action-id inference, schema keys incl. `external`, root-schema structural keys, JSON hover for entity/context attributes, UID type/enum values, entity tags, and schema-mode structural keys/types), Cedar schema language completions/hover (keywords/types/declared names incl. multi-name declarations, namespace-aware action UID strings, namespace-qualified action refs, `@` annotation names + `@name(` argument placeholder, external/extensions, contexts, types after `tags `, linked-name completion, comment suppression incl. CST static keyword hover, enum definition-string hover, CST-backed symbol hover for entities/common types/namespaces/attributes/actions incl. `writtenType` action refs and final multi-name enum names, comment/annotation/unknown suppression), link issue/target mapping (`mapLinkIssues`/`mapLinkDiagnostics`/`mapSchemaLinkDiagnostics`), CST/AST contexts (`cedar-context`/`json-context`/schema completion), and quick-fix generation/edits (entity/action/attribute typos, EOF semicolon/closers, trailing whitespace, Cedar schema EOF semicolon/brace fixes, inner schema semicolon before `}`/declaration tokens, JSON closing quotes/brackets incl. trailing backslash, JSON missing comma from tolerant JSON AST errors (engine-independent), rejection of unclear/unverified fixes). Core suite: `core-cedar-ast` 23, `core-json-ast` 24, `core-schema-registry` 6 (registry/client/validation caching, common-type merge, single-schema completeness/external lists, shared service); single-schema `describeSchema` resolution preserves common types and keeps schema-hover E2E green. All 153 tests run unconditionally on React 19.2+ (no React 18 skip); 0.6.0 shipped 74. Linked-schema editor behavior (policy/JSON linking plus schema-editor linked symbol hover) is covered end-to-end by E2E.
- CI runs the suite on both the React 19.3.1 main leg and the React 19.2.0 minimum-peer job.

### 9.7 CI setup ✅
- GitHub Actions uses `actions/checkout@v7`, `pnpm/setup@v3` (Node 24 + pnpm + store cache), and `pnpm install --frozen-lockfile` (the workspace install covers `examples/basic` and the framework fixtures) in three jobs:
  - **React 19 (main, 19.3.1):** `pnpm lint`, `pnpm test` (153 tests), `pnpm build`, `pnpm check:package`, `pnpm check:publint`, `pnpm check:types`, `pnpm check:consumer`, example typecheck/build, `pnpm check:bundle` (13 files / 9.58 MiB raw / 2.83 MiB gzip), `pnpm framework:build`, `pnpm framework:typecheck`, and framework + dev + production Playwright E2E (2/32/2) via pnpm.
  - **Cross-browser production smoke:** dedicated ubuntu-latest job (20-minute timeout): checkout, pnpm setup, frozen workspace install, root build, example build, Playwright browser cache, `pnpm exec playwright install --with-deps firefox webkit`, and `pnpm test:e2e:cross-browser` (Firefox 2 + WebKit 2 = 4).
  - **React 19.2.0 (minimum):** React 19.2.0 overrides via `pnpm add`, then tests (153), typecheck, build, `pnpm check:package`, example typecheck/build, and `pnpm check:bundle` (13 files / 9.42 MiB raw / 2.79 MiB gzip); no E2E or framework fixtures (fixtures pin React 19.3.1).
- Publishing: a GitHub Release `published` event runs `.github/workflows/publish.yml` (guarded to `gomodb/cedar-monaco-editor`, `actions/checkout@v7` + `pnpm/setup@v3` + `pnpm install --frozen-lockfile`), which runs `pnpm test`, `pnpm lint`, `pnpm build`, `pnpm check:package`, `pnpm check:publint`, `pnpm check:types`, `pnpm check:consumer`, and `pnpm publish --no-git-checks` via npm trusted publishing; first-publish bootstrap (`--tag bootstrap --no-provenance`) and `pnpm deprecate` rollback are documented in `RELEASING.md`. 0.6.0 is the current release (35-file tarball, 74 unit tests) and was published via GitHub Release using the existing workflow; the unreleased follow-up tarball has 75 files, 153 unit tests, and 40 Playwright tests, and will publish as the next GitHub Release.

---

## Task Dependency Graph

```
Phase 1 (Scaffolding) ✅
    ├──→ Phase 2 (Monarch Tokenizers) ✅
    ├──→ Phase 3 (Policy LSP Worker) ✅
    ├──→ Phase 4 (Schema LSP Worker) ✅
    ├──→ Phase 5 (JSON Worker) ✅
    └──→ Phase 6 (Monaco ↔ Worker Bridge) ✅
             └──→ Phase 7 (React Components) ✅
                      └──→ Phase 8 (Build & Packaging) ✅
                               └──→ Phase 9 (Example, Docs, Verify) ← CURRENT
```

---

## Summary

| Phase | Tasks | Status |
|---|---|---|
| 1. Scaffolding | 5 tasks | ✅ Complete |
| 2. Monarch Tokenizers | 4 tasks | ✅ Complete |
| 3. Policy LSP Worker | 5 tasks | ✅ Complete |
| 4. Schema LSP Worker | 3 tasks | ✅ Complete |
| 5. JSON Validation Worker | 2 tasks | ✅ Complete |
| 6. Monaco ↔ Worker Bridge | 4 tasks | ✅ Complete |
| 7. React Components | 5 tasks | ✅ Complete |
| 8. Build & Packaging | 4 tasks | ✅ Complete |
| 9. Example, Docs, Verify | 7 tasks | 🔧 In Progress |
