# @gomodb/cedar-monaco-editor

[![npm version](https://img.shields.io/npm/v/@gomodb/cedar-monaco-editor.svg)](https://www.npmjs.com/package/@gomodb/cedar-monaco-editor)
[![CI](https://github.com/gomodb/cedar-monaco-editor/actions/workflows/ci.yml/badge.svg)](https://github.com/gomodb/cedar-monaco-editor/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@gomodb/cedar-monaco-editor.svg)](https://github.com/gomodb/cedar-monaco-editor/blob/main/LICENSE)

> **Community fork.** `@gomodb/cedar-monaco-editor` is a community fork of [`cedar-policy/cedar-monaco-editor`](https://github.com/cedar-policy/cedar-monaco-editor) (npm: [`@cedar-policy/cedar-monaco-editor`](https://www.npmjs.com/package/@cedar-policy/cedar-monaco-editor)), maintained by [gomodb](https://github.com/gomodb). It is **not** affiliated with or endorsed by the Cedar Policy project, Amazon, or the upstream maintainers. This fork is based on the upstream 0.5.0 line and keeps the upstream `@cedar-policy/cedar-wasm` peer dependency. Current fork release: **0.6.0** — see [CHANGELOG.md](./CHANGELOG.md) and [Upgrading to 0.6.0](#upgrading-to-060); 0.6.0 includes the complete P1 scope. See [NOTICE](./NOTICE) for attribution and [Migrating from the upstream package](#migrating-from-the-upstream-package) for the package-name change.

> **Unreleased (post-0.6.0).** The schema-intelligence follow-up on `main` (structured schema type resolver, common-type shape/context fixes, namespace/root entity resolution, explicit action `memberOf` semantics, nested attribute completion/hover, JSON tag value completion and JSON schema-mode structural hover, enum EID completion and enum-value hover, policy `hasTag`/`getTag` methods and hover, policy operator and extension-function completion/hover, policy extension-method completion/hover including extension-function and chained extension-method receiver types, broader policy expression type inference (operators, `has`/`is`, `if`/then/else, sets, records, entity attributes/UIDs, `context`; set and entity tag methods), JSON entity-tag hover, schema `tags` type completion, schema multi-name declarations, namespace-aware action UID string completion, annotation-argument placeholders, external declaration awareness, linked-schema resolution via editor `linkedSchemas` and `useCedar`, schema-editor linked-schema symbol hover/completion/validation with incomplete-external warnings (including timed/cancellable linked completion with background registry caching), CST static keyword hover, link-error source mapping with `CedarSchemaLinkIssue`, standalone `linkSchemas`/`schemaCompleteness` helpers backed by a shared `CedarClient`, schema-editor `external`/extension types, Cedar schema and JSON structural quick fixes including inner schema semicolons and JSON missing commas, JSON schema-mode name/action-id inference, JSON root-schema structural completion and `external` keys, CST-backed Cedar schema-symbol hover, and the `./core` + `./react` subpath split with a backward-compatible root barrel) is **unreleased**; the current published release remains **0.6.0**. Remaining limitations: `CedarSchemaEditor` uses linked schemas for hover, completion, and validation/incomplete-external warnings only when `linkedSchemas` is supplied (without it, validation/completion are current-document-only); JSON quick fixes handle truncated closing quotes/brackets and missing commas from JSON AST error positions (no trailing-comma/invalid-token/semantic fixes); Cedar schema quick fixes handle EOF fixes and inner missing semicolons before `}`/declaration tokens (no schema typo/semantic fixes); JSON tag values of primitive types still have no value completion (record/enum tags complete keys/entity refs/enum ids); entities-mode hover on `tags` keys/values shows **Entity tags** with the declared tags type; JSON hover covers entities/context attributes, UID type/enum values, entity tags, and schema-mode structural key/type docs only (plain JSON hover remains absent, and schema-mode hover is structural only); schema enum value completion is still absent (policy EID and enum definition-string hover show enum value docs); extension methods are completed and hovered after extension-typed attributes and extension-function/chained extension-method results, while boolean/long results offer no methods; mixed schema-attribute→extension-method chains (e.g. `principal.createdAt.offset(...).`, `.toDate().`, `principal.createdAt.toTime().`) are inferred for completion and hover when the attribute prefix resolves, and unknown or mixed expression receivers yield no suggestions; operators and extension functions are offered only in policy expression contexts; action UID string completion inserts ids only within the already-typed action type (no type-prefix rewriting); annotation arguments remain a free-form `""` placeholder because Cedar declares no annotation value sets; link diagnostics map to policy/JSON symbol references only when the error names an entity/action target (parse-style errors remain 1:1 in the editor, with structured schema positions in `issues`). See [CHANGELOG.md](./CHANGELOG.md#unreleased).

> **Unreleased architecture migration (post-0.6.0).** The follow-up now includes an AST/CST + Schema Registry foundation: dependency-free tolerant Cedar CST/AST parsers for policy sets and textual schemas (`src/core/cedar/`), a tolerant JSON AST parser and cursor helpers (`src/core/json/`), CST-backed policy context/action scope/hover targets, AST-backed JSON completion context, CST-backed Cedar schema completion context/declarations/actions/annotations/`in` refs/current namespace, and a content-addressed `SchemaRegistry` plus framework-neutral `CedarClient` (root, `./core`, and `./react` exports; `CedarProvider` creates a shared client and its runtime exposes `client`/`schemas`). Linked-schema validation now resolves/caches through the registry and sends the merged linked JSON to the worker; single-schema resolution uses `describeSchema` to preserve common types, and multi-schema linking merges source `commonTypes` back best-effort. The dependency-free parsers raise the full root library graph to **212.06 kB / 50.25 kB gzip** (summed over the emitted chunks; previous single bundle 189.70 kB / 43.11 kB gzip), but the new subpath split keeps the framework-neutral `@gomodb/cedar-monaco-editor/core` import graph at **38.27 kB / 10.14 kB gzip** and the React `@gomodb/cedar-monaco-editor/react` graph at **211.75 kB / 50.06 kB gzip**. The worker is **11.07 kB / 3.38 kB gzip** and the example bundle is **13 files / 9.59 MiB raw / 2.84 MiB gzip** (tarball **93 files**). The root entry remains a backward-compatible full barrel; the worker remains the separate `./workers/*` subpath.

> **Migration limits:** all editor intelligence paths are now CST/AST-backed: schema symbol hover, static keyword hover, annotation-argument detection (`annotationArgumentState`), and JSON hover string access (AST cursor `stringValue` via `json-context`); no legacy lex helper module remains. JSON quick fixes are fully AST-derived: missing-comma positions come from tolerant JSON AST errors, and truncated closer/quote suffixes come from `Unclosed string`/`Unclosed object`/`Unclosed array` AST errors (comments ignored structurally; EOF closers follow a newline for a trailing line comment or a `*/` terminator for an unclosed block comment (with an alternate trailing-comment removal candidate for strict JSON); containers implicitly closed by a mismatched closer are repaired by inserting the missing closer before that closer; root-level stray closers are replaced or removed; worker-verified); no delimiter scanner remains in `json-quick-fixes.ts`; extension receiver types are inferred through extension-function calls (`ip`/`decimal`/`datetime`/`duration`) and chained extension methods (return types), with mixed schema-attribute→extension-method chains (e.g. `principal.createdAt.offset(...).`, `.toDate().`, `principal.createdAt.toTime().`) inferred for completion and hover, while annotation values remain free-form strings because Cedar declares no annotation value sets, and policy type inference is a lightweight structural pass covering operators, `has`/`is`, `if`/then/else, sets, records, extension calls/methods, entity attributes/UIDs, and `context` (set methods and entity tag methods work after arbitrary receivers; mixed/unknown types yield no suggestions); standalone `linkSchemas`/`schemaCompleteness` require a shared `CedarClient` (`{ client }`) and delegate to `CedarClient.linkSchemas`/`schemaCompleteness`, reusing its worker and registry cache; multi-schema common-type merging is best-effort; and the root barrel still loads the full library graph (use `./core` or `./react` to split the import cost; the worker remains the separate `./workers/*` entry). All limitations listed above remain in force.

React components for editing [Cedar](https://www.cedarpolicy.com/) policies, schemas, and context using [Monaco Editor](https://microsoft.github.io/monaco-editor/). The package provides a thin internal Monaco adapter, a `CedarProvider` that owns a shared `CedarClient` (single Cedar worker + schema registry), and three editor components; your app supplies and bundles its own Monaco instance. No third-party React Monaco wrapper is required.

## Features

- **CedarPolicyEditor** — Edit Cedar policies with syntax highlighting, schema-aware validation, diagnostics, formatting, schema-aware completions, hover, and verified quick fixes
- **CedarSchemaEditor** — Edit Cedar schemas with syntax highlighting, validation (including linked-schema validation/incomplete-external warnings), schema-language completions (including linked names), linked-schema-aware symbol hover, and CST-backed keyword/type hover
- **CedarJsonEditor** — Edit Cedar entities and authorization context as JSON with Cedar-aware validation and schema-aware completion/hover for context/entities/schema modes
- **Core CST/AST foundation (unreleased)** — dependency-free tolerant Cedar CST/AST parsers for policy sets and textual schemas (`src/core/cedar/`, exact spans and error recovery) and a tolerant JSON AST parser + cursor helpers (`src/core/json/`: `parseJsonDocument`, `pathAtOffset`, `contextAtOffset`, key/value positions), each with an 8-entry parse cache
- **Schema registry + client (unreleased)** — content-addressed `SchemaRegistry` (register/update/unregister, transient/id-based resolve/peek, cache invalidation, structured issues) and framework-neutral `CedarClient` (one shared worker/service + registry, `resolveSchema`/`resolveSchemaById`, validation/format/JSON validation); exported from the root and the `./core` subpath
- **Subpath exports (unreleased)** — `@gomodb/cedar-monaco-editor/core` exposes the framework-neutral client, registry, standalone linking API, and shared types without React/Monaco runtime code; `@gomodb/cedar-monaco-editor/react` exposes the provider, editors, `useCedar`, `registerCedarLanguages`, and editor types; the root entry remains a backward-compatible barrel over both, and the worker stays at `@gomodb/cedar-monaco-editor/workers/*`
- **CedarProvider** — App-root provider that supplies your local Monaco instance and one shared Cedar worker; it creates a shared `CedarClient` and schema registry for editors and `useCedar`, and editors register the Cedar languages and formatting provider before creating models
- **useCedar hook** — Worker-backed async API for validation (including linked schemas), formatting, parsing, schema linking, and schema completeness; shares the provider's single Cedar worker/WASM instance and validates linked policies through `CedarClient`
- **Standalone schema linking API** — root and `./core` exports `linkSchemas(schemas, options)` and `schemaCompleteness(schema, options)` take a shared `CedarClient` (`CedarStandaloneOptions { client }`) and delegate to `CedarClient.linkSchemas`/`schemaCompleteness`; calls reuse the client's worker and registry cache with validation/completion, fail open with `{ success: false, errors }`, and return structured `issues` when Cedar reports source positions
- **Unified Web Worker architecture** — One `cedar.worker` handles policy validation/formatting, schema validation, and JSON validation over a small request/response protocol
- **Production-safe WASM** — the Cedar worker loads `@cedar-policy/cedar-wasm/web` and awaits its initializer explicitly, so Vite 8/Rolldown production tree-shaking cannot drop Cedar WASM initialization
- **App-owned, tree-shakeable Monaco 0.58** — consumers import only the Monaco editor core, editor features, and JSON language feature; the package never imports Monaco at runtime and ships no fallback loader; each editor registers only its own language providers, so single-editor imports can tree-shake unused Cedar/JSON/schema intelligence
- **React 19.2+** — Requires React 19.2 or newer (React 18 support removed); the Activity demo uses React 19.2's formal `<Activity>` support directly, and the owned Monaco adapter handles StrictMode double-mounts and `<Activity>` hide/show reconnects without leaking editors or models
- **SSR-safe** — components render a sized loading placeholder on the server; neither Monaco editors nor workers are created during SSR
- **Loading and error feedback** — shows a loading placeholder while an editor initializes and an error state plus optional `onError` callback when it cannot initialize
- **Worker retry recovery** — `useCedar().retry()` (and `CedarClient.retry()`/`CedarWorkerService.retry()`) can terminate a failed/timed-out shared worker and start a fresh one without remounting `CedarProvider`; recovery also invalidates cached schema/link resolutions so linked validation/completion re-link through the fresh worker
- **API & accessibility props** — shared `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, and `errorText` props, typed `options`, and a React 19 `ref` handle (`CedarEditorHandle`) on all three editors; wrapper accessibility attributes and custom loading/error text
- **Schema-aware policy completions & hover** — `CedarPolicyEditor` suggests schema entity types, action UIDs, action-scoped attributes, and methods derived from a lightweight structural expression type: extension methods after extension-typed attributes, extension-function/chained results (e.g. `ip(...)`→ipaddr, `datetime(...).offset(...)`→datetime; boolean/long results offer no methods), `if`/set/record/`context` expressions, standard set methods (`contains`, `containsAll`, `containsAny`, `isEmpty`), and entity tag methods (`hasTag`/`getTag`); it also offers operators and extension functions (`ip`, `decimal`, `datetime`, `duration`), and documents entities, actions, attributes, entity EIDs (enum values), extension functions, extension methods, set methods, tag functions, and nested entity-typed attributes on hover; context, action scope, and hover targets are CST-backed, and policy expression type inference covers operators, `has`/`is`, `if`/then/else, sets, records, entity UIDs, and `context` (mixed/unknown types yield no suggestions); controlled by `schemaIntelligence` (default `true`)
- **Schema-aware JSON completion & hover** — `CedarJsonEditor` suggests context keys, entity object/UID/attribute keys and entity types, record/enum tag-value keys and entity references, and Cedar JSON schema structural keys/type values, including `external` flags and root-schema structural keys; hover covers entity/context attributes, UID type/enum values, entity tags, and schema-mode structural keys/type docs; completion contexts are AST-backed via `json-context.ts`; controlled by `schemaIntelligence` (default `true`)
- **Linked schemas (unreleased follow-up)** — All three editors accept `linkedSchemas`: `CedarPolicyEditor`/`CedarJsonEditor` link them with the primary `schema` before validation, completion/hover, and quick-fix verification, while `CedarSchemaEditor` uses them for symbol hover, linked-name completion, and linked validation/incomplete-external warnings; link failures produce per-error diagnostics with structured `CedarSchemaLinkIssue` positions and target-based policy/JSON diagnostic mapping (schema-editor link failures map current-schema coordinates or `Linked schema #N (linkedSchemas[N-1])` labels); the example's **Linked Schemas** tab has Policy, Entities, and Schema views and resolves an `external` entity from a linked schema
- **Schema/JSON quick fixes (unreleased follow-up)** — `CedarSchemaEditor` and `CedarJsonEditor` offer verified structural quick fixes, expanded with inner missing semicolons (before `}`/declaration keywords) and JSON missing commas from JSON AST error positions; quick-fix providers are split per language so single-editor builds tree-shake unused builders
- **Cedar schema completions & hover** — `CedarSchemaEditor` suggests keywords, built-in types, multi-name declarations, namespace-qualified action references, namespace-aware action UID string ids, `@` annotation names plus `""` argument placeholders, declared entity/common-type/action names (plus linked entity/common-type names and linked action refs/ids when `linkedSchemas` is supplied) in the right positions, and documents keywords, built-in types, symbols (including linked-schema-resolved external declarations), and enum definition-string values on hover; completion context/declarations/actions/annotations/`in` refs/current namespace, symbol hover, and static keyword hover are CST-backed; controlled by `schemaIntelligence` (default `true`)
- **Verified policy quick fixes** — `CedarPolicyEditor` offers schema-provided entity/action/attribute typo replacements and EOF missing-semicolon/closer/quote fixes, each verified through the Cedar worker before being shown; controlled by `quickFixes` (default `true`, suppressed by `readOnly`)
- **Framework coverage** — production smoke fixtures for Next.js 16 App Router/Turbopack and Webpack 5, each exercised by a dedicated Playwright framework E2E suite
- **Cross-browser production smoke** — Playwright runs the production smoke suite in Firefox and WebKit (approximating Safari) in addition to the Chromium dev/framework/production suites
- **Schema intelligence follow-up (unreleased, post-0.6.0)** — structured schema type resolution for common types used as entity shapes/action contexts, nested attribute completion/hover in policy and JSON editors, JSON tag value completion for record/enum tags and JSON schema-mode structural key/type hover, entity `tags` hover, enum entity EID completion and policy/schema enum-value hover, policy `hasTag`/`getTag` methods and hover, policy operator and extension-function completion/hover, policy extension-method completion and hover after extension-typed attributes, schema `tags` type completion, schema multi-name declarations, namespace-aware action UID string completion, namespace-qualified action references, `@` annotation names plus argument placeholders, external declaration awareness and linked-schema resolution via `linkedSchemas`, schema-editor linked-name completion and linked validation/incomplete-external warnings, link-error source mapping with `issues` and editor target mapping, standalone `linkSchemas`/`schemaCompleteness` helpers backed by a shared `CedarClient`, programmatic `useCedar` schema linking/completeness and linked validation, schema-editor `external` keyword plus extension-type completion, verified Cedar schema and JSON structural quick fixes (including inner schema semicolons and JSON missing commas), JSON schema-mode entity/action name/action-id inference, root-schema structural completion and `external` keys, CST-backed schema-symbol hover and static keyword hover, and the AST/CST + Schema Registry architecture migration (Cedar CST/AST, JSON AST, CST/AST-backed contexts, `SchemaRegistry`/`CedarClient`, registry-cached linked validation), bounded worker requests (10 s per-request timeout), schema-editor linked completion/hover timeout + cancellation, retry cache invalidation, namespace-aware lexer-backed incomplete-external warning positioning, linked-schema schema quick-fix validation, and per-editor provider registration for single-editor tree-shaking)
- **Code quality** — ESLint 10 flat config with React Doctor's recommended rules (566 rules), React hooks rules, import sorting, and Prettier integration, plus Prettier 3; `pnpm lint` (including Prettier diagnostics) runs in CI
- **React Compiler compatible** — source components and hooks compile cleanly under the Oxc React Compiler; the compiler itself is not enabled in the build or CI

## Architecture and code structure

The unreleased follow-up adds a framework-neutral core below the React editors and worker. `cedar-wasm` remains the semantic/validation oracle; the new parsers provide tolerant syntax, spans, and cursor context for editor intelligence and schema resolution.

```
src/core/
├── cedar/        # Dependency-free tolerant Cedar CST/AST: lexer, recursive-descent parsers
│                 # for policy sets and textual schemas, spans, recovery, 8-entry parse cache
│                 # (node kinds/attrs documented in src/core/cedar/README.md)
├── json/         # Dependency-free tolerant JSON AST + cursor helpers
│                 # (parseJsonDocument, pathAtOffset, contextAtOffset, key/value positions; 8-entry cache)
├── schema-registry.ts  # Content-addressed schema registry: register/update/unregister,
│                       # transient + id-based resolve/peek, cache invalidation, structured issues
├── cedar-client.ts     # One shared worker/service + registry; resolveSchema/resolveSchemaById,
│                       # policy/JSON/schema validation (optional linked schemas), formatting
└── link-issues.ts      # Link issue -> policy/JSON targets or schema-editor diagnostics
                        # (mapLinkIssues/mapLinkDiagnostics/mapSchemaLinkDiagnostics)
```

- **Entry points:** `src/core.ts` re-exports the framework-neutral runtime/types (`CedarClient`, `SchemaRegistry`, `linkSchemas`, `schemaCompleteness`, and shared types); `src/react.ts` re-exports the provider, editors, `useCedar`, `registerCedarLanguages`, and editor types; `src/index.ts` keeps the root barrel backward-compatible over both. The Vite build emits `dist/core.js`, `dist/react.js`, `dist/cedar-monaco-editor.js`, shared chunks under `dist/chunks/`, and the unchanged `dist/workers/cedar.worker.js`.
- **CST/AST-backed paths:** policy context, action scope, and hover targets (`cedar-context.ts` via `parsePolicySet`/`nodePathAtOffset`/`tokenAtOffset`); JSON completion context (`json-context.ts` via `parseJsonDocument`/`contextAtOffset`/`pathAtOffset`, mapped to the existing `JsonCompletionContext` shape including array value slots); Cedar schema completion context, declared names/common types, action declarations, annotations, `in` refs, and current namespace (`cedar-schema-intelligence.ts`/`cedar-schema-actions.ts` via `parseSchema`; action parsing tolerates bare `{}` blocks).
- **Schema resolution:** `CedarProvider` creates a shared `CedarClient` and runtime `client`/`schemas`; editors and `useCedar` share its worker and registry. Linked policy/JSON validation resolves/caches linked schemas through the registry and sends the merged linked JSON to the worker, avoiding re-linking on every validation. Single-schema resolution uses `describeSchema` to preserve common types; multi-schema linking merges source `commonTypes` back into the linked JSON best-effort. `CedarClient`, `SchemaRegistry`, and their option/result types are exported from the root and the `./core` subpath for non-React consumers.
- **CST/AST coverage:** all editor intelligence paths are CST/AST-backed and no legacy lex helper module remains: annotation-argument detection uses CST `annotationArgumentState`, JSON hover string access uses the AST cursor's `stringValue` from `json-context`, and policy/JSON/schema completion, hover, action/annotation scanning, and namespace tracking use the Cedar CST/AST parsers. `CedarSchemaEditor` uses linked schemas for hover/completion/validation when supplied and current-document behavior without them; JSON quick fixes are fully AST-derived (missing commas from tolerant JSON AST errors; truncated closers/quotes from unclosed-string/container AST errors, comments ignored structurally and EOF closers placed after a newline (trailing line comment) or `*/` (unclosed block comment), with an alternate trailing-comment removal candidate for strict JSON; mismatched closers repaired by inserting the missing closer before the mismatched closer (worker-verified); root-level stray closers repaired or removed, with no delimiter scanner; extension receiver types are inferred through extension-function calls, chained extension methods, and mixed schema-attribute→extension-method chains, while annotation values are free-form strings (Cedar declares no annotation value sets) and policy expression type inference is a lightweight structural pass (operators, has/is, if, sets, records, extension calls/methods, entity attributes/UIDs, context) that resolves extension, set, and entity tag methods and nested entity attributes after arbitrary receivers (unknown or mixed types yield no suggestions).
- **Size tradeoff:** the dependency-free Cedar and JSON parsers raise the full root library graph to **212.06 kB / 50.25 kB gzip** (from 108.50/27.19 kB), but the `./core` subpath resolves to **38.27 kB / 10.14 kB gzip** and `./react` to **211.75 kB / 50.06 kB gzip** (gzip sums over emitted chunks); the tarball has **93 files**, the worker is 11.07 kB/3.38 kB gzip, and the example bundle is 13 files/9.59 MiB raw/2.84 MiB gzip.

## Installation

```bash
pnpm add @gomodb/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm
```

This installs the fork `@gomodb/cedar-monaco-editor`. The Cedar WASM peer dependency remains the upstream `@cedar-policy/cedar-wasm` package.

With npm, the equivalent is `npm install @gomodb/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm`. This repository itself is developed with pnpm (see [Requirements](#requirements)).

The following peer dependencies are required. `react` and `react-dom` are normally already installed in your app.

| Peer dependency | Version range |
| --- | --- |
| `react` | `^19.2.0` |
| `react-dom` | `^19.2.0` |
| `monaco-editor` | `^0.58.0` |
| `@cedar-policy/cedar-wasm` | `^4.16.0` |

`@cedar-policy/cedar-wasm` ^4.16.0 is the minimum supported version: 4.16.0 fixes GHSA-c33x-vcv4-vg3g. With this range, `pnpm audit --prod --registry https://registry.npmjs.org/` reports 0 vulnerabilities. Because `monaco-editor` 0.58.0 pins `dompurify` 3.4.17, the workspace overrides it to the patched 3.5.x line in `pnpm-workspace.yaml`; the published library does not bundle Monaco or dompurify.

`@monaco-editor/react` and `@monaco-editor/loader` are **not** dependencies or peer dependencies of this package — do not install them for this package. See [Migrating from `@monaco-editor/react`](#migrating-from-monaco-editorreact) if you are upgrading.

`monaco-editor` and `@cedar-policy/cedar-wasm` are peer dependencies so your app controls their versions and bundling. Your app bundles Monaco, its editor/JSON workers, and the single Cedar worker; the Cedar WASM module is not bundled into this package.

## Migrating from the upstream package

This fork is API-compatible with the upstream 0.5.0 line and publishes under the `@gomodb` npm scope. To switch from [`@cedar-policy/cedar-monaco-editor`](https://www.npmjs.com/package/@cedar-policy/cedar-monaco-editor):

```bash
pnpm remove @cedar-policy/cedar-monaco-editor
pnpm add @gomodb/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm
```

With npm, use `npm uninstall @cedar-policy/cedar-monaco-editor` and `npm install @gomodb/cedar-monaco-editor monaco-editor @cedar-policy/cedar-wasm` instead.

Then update imports and worker subpaths from the upstream package name to the fork:

- `@cedar-policy/cedar-monaco-editor` → `@gomodb/cedar-monaco-editor`
- `@cedar-policy/cedar-monaco-editor/workers/cedar.worker?worker` → `@gomodb/cedar-monaco-editor/workers/cedar.worker?worker`

Keep `@cedar-policy/cedar-wasm` unchanged — it is a separate upstream package and remains this fork's peer dependency. Remove the upstream editor package rather than installing both, so bundlers do not resolve duplicate component or worker code. The API (`CedarProvider`, editors, `useCedar`, `registerCedarLanguages`), worker protocol, and the [0.5.0 upgrade notes](#upgrading-to-050) otherwise apply unchanged.

## Requirements

- **Runtime**: React 19.2+ (`react`/`react-dom` `^19.2.0`; minimum 19.2.0 verified, dev/CI use 19.3.1), `monaco-editor` ^0.58.0, and `@cedar-policy/cedar-wasm` ^4.16.0 (peer dependencies); the package is ESM-only (see [Module Formats](#module-formats)); plus a bundler that supports Web Workers and WebAssembly assets. Vite 8.4.5 is the primary example/E2E toolchain, with Next.js 16 App Router/Turbopack and Webpack 5 smoke fixtures also tested; production smoke also runs in Firefox and WebKit. See [Bundler Configuration](#bundler-configuration), [Framework Coverage](#framework-coverage), and [Cross-browser Coverage](#cross-browser-coverage).
- **Package manager**: pnpm 12.30.1 or newer, enforced by `packageManager` (`pnpm@12.30.1`) and `engines.pnpm` (`>=12.30.1`). Root, `examples/basic`, and the Next.js/Webpack framework fixtures form one pnpm workspace with a single `pnpm-lock.yaml`; the examples depend on the package via `workspace:*`. The Node requirement is unchanged.
- **Repository toolchain**: Vite 8.4.5 (root + example), Next.js 16.5.3 and Webpack 5.114.2 (framework fixtures; swc-loader + @swc/core 1.16.32, css-loader/style-loader), Playwright Chromium/Firefox/WebKit (`@playwright/test`), Vitest 5.1.2, TypeScript 6.0.3 (`~6.0.3`, root + examples), ESLint 10.17.0 (flat config) with typescript-eslint 8.77.0 and eslint-plugin-react-doctor 0.9.23, Prettier 3.10.3, and `@vitejs/plugin-react` 6.3.1 (example). TypeScript is pinned to `~6.0.3` because typescript-eslint 8.77 supports `<6.1`; TypeScript 7 would require a dual-compiler setup and is a future follow-up. Node `^22.12.0 || ^24.0.0 || >=26.0.0` is required by Vitest 5.1.2; Vite 8.4.5 alone supports `^20.19.0 || >=22.12.0`. CI and the current development environment use Node 24. The package declares no Node `engines` constraint, so npm consumers only need a Node version supported by their own build tooling; pnpm users should use pnpm 12.30.1+ as required by `engines.pnpm`.

## Setup

Your app owns its Monaco bundle and worker setup, and wraps the tree that uses Cedar editors or `useCedar` in a `CedarProvider`. Each editor registers only the language providers it needs (the policy editor also registers the formatter) idempotently before creating its first model, and the provider lazily creates one shared Cedar worker for every editor and hook below it.

1. Import the tree-shakeable Monaco entries and bundle Monaco's editor and JSON workers via `self.MonacoEnvironment`.
2. Disable Monaco's built-in JSON diagnostics so `CedarJsonEditor`'s worker is the only source of JSON diagnostics (Monaco's JSON feature still provides highlighting, completion, and hover).
3. Bundle the single `cedar.worker` entry and pass a factory plus your Monaco instance to `<CedarProvider>`.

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

// Monaco's JSON language feature stays for highlighting/completion/hover and
// still starts json.worker, but CedarJsonEditor's worker owns validation.
jsonDefaults.setDiagnosticsOptions({ validate: false });

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'json') return new jsonWorker();
    return new editorWorker();
  },
};

export { CedarWorker, monaco };
```

```tsx
// main.tsx — wrap the app in CedarProvider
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

- **`CedarProvider` is required on the client.** Editors and `useCedar` read the provider's Monaco instance and shared worker service. Without a provider, `useCedar` throws a clear error and editors show their error state on the client; during SSR, editors still render their loading placeholders without creating Monaco editors or workers.
- **SSR frameworks:** keep the `monaco.ts` setup and `CedarWorker` import in client-only code; real Monaco cannot be imported in Node/SSR. Server-rendered Cedar editors still emit placeholders; `CedarProvider` has no render-time side effects, so SSR creates no worker, editor, or language registration. See [Next.js with App Router and Turbopack](#nextjs-with-app-router-and-turbopack) for the tested `next/dynamic` `ssr: false` client boundary.
- **The package never imports or loads Monaco.** You pass the local Monaco instance (`monaco-editor/editor` namespace or the full `monaco-editor` namespace) to the provider; see [`MonacoApi`](#monacoapi). No CDN loading and no fallback loader are involved.
- **One shared Cedar worker per provider.** The worker is created lazily on the first validation/format request or when `useCedar` connects, and is shared by every editor and hook under that provider. Create one provider at your app root (or one per React root). Provider props (`monaco`, `workerFactory`, `initTimeoutMs`, `requestTimeoutMs`) are read when the provider first mounts; changing them later does not reconfigure the existing runtime.
- **JSON is opt-in.** The package never imports Monaco's JSON language feature. If you use `CedarJsonEditor`, import `monaco-editor/languages/features/json/register` and provide Monaco's `json.worker` through `self.MonacoEnvironment` (as shown above); otherwise JSON editors have no JSON language support.
- **`workerFactory` must return a fresh `cedar.worker`.** The provider calls it lazily once for its own worker; return a new `Worker` from your bundle (for example `() => new CedarWorker()`). The provider defers disposal across StrictMode's setup → cleanup → setup cycle and terminates the shared worker when it really unmounts.
- **Worker initialization is bounded and failures are sticky.** If the worker errors, reports `ready: false`, or does not complete the `init` handshake within 10 seconds (default; configurable with `initTimeoutMs`), pending and later validation calls resolve with no diagnostics and formatting resolves to `null`, the worker is terminated, and the error is exposed through `useCedar().error`. The service stays failed until you call `useCedar().retry()` (`CedarClient.retry()`/`CedarWorkerService.retry()`) or unmount and remount `CedarProvider`; retry terminates the old worker, fails open its pending work, clears the error, invalidates cached schema resolutions, and starts a fresh worker. Editor-only trees that do not use `useCedar` can recover by remounting the provider.
- **Worker requests are independently bounded.** After initialization, each worker request gets a 10-second timeout (default; configurable with `requestTimeoutMs`). A timed-out validate/format/link/describe request resolves with its fail-open fallback, logs a warning, and ignores any late response; other requests keep working. After two consecutive request timeouts the service terminates and restarts the worker automatically so the next request initializes a fresh worker; `CedarClient` also invalidates cached schema resolutions so linked work re-links through the fresh worker. The schema editor's linked completion and hover waits are separately bounded at 250 ms with Monaco cancellation support.
- **JSON diagnostics.** With `jsonDefaults.setDiagnosticsOptions({ validate: false })`, only the Cedar worker emits markers/squiggles for `CedarJsonEditor`; Monaco's `json.worker` still loads for its non-diagnostic JSON features.
- **Worker bundling.** The `?worker` import syntax above is Vite-specific. With other bundlers, build `@gomodb/cedar-monaco-editor/workers/cedar.worker` plus Monaco's editor and JSON workers using your bundler's worker support, and pass a factory that constructs the Cedar worker to `CedarProvider`.
- **`self.MonacoEnvironment` is still required** for Monaco's built-in editor and JSON workers; the package does not configure it for you.

The Cedar worker is a plain Web Worker that speaks a small custom request/response protocol with the provider's shared service: `init` → `init-response` (with `ready`, `version`, optional `error`); `validate-policy`/`validate-schema`/`validate-json` → `*-response` diagnostics; `format-policy` → `format-policy-response`; `describe-schema` → `describe-schema-response`; and `link-schemas`/`schema-completeness` → result/error responses. Schema resolution and link/completeness handlers live in `src/workers/schema-linking.ts` (the worker injects WASM on init). No LSP client or `monaco-languageclient` layer is involved.

A complete working setup lives in [`examples/basic/src/monaco.ts`](./examples/basic/src/monaco.ts) and [`examples/basic/src/main.tsx`](./examples/basic/src/main.tsx).

## Quick Start

With [Setup](#setup) complete:

```tsx
import { useState } from 'react';
import { CedarPolicyEditor } from '@gomodb/cedar-monaco-editor';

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

Render `<App />` inside `<CedarProvider>` as shown in [Setup](#setup).

## Module Formats

This package is **ESM-only**. It ships three ESM library entries (`dist/cedar-monaco-editor.js`, `dist/core.js`, and `dist/react.js`) with shared chunks under `dist/chunks/`, plus the prebuilt ESM Cedar worker entry (`dist/workers/cedar.worker.js`). It sets `"type": "module"`, and each export exposes only `types` and `import` (no `require`):

```ts
import { CedarClient } from '@gomodb/cedar-monaco-editor/core';
import { CedarProvider, CedarPolicyEditor } from '@gomodb/cedar-monaco-editor/react';
import CedarWorker from '@gomodb/cedar-monaco-editor/workers/cedar.worker?worker';
```

The root entry remains the backward-compatible full barrel:

```ts
import { CedarProvider, CedarPolicyEditor } from '@gomodb/cedar-monaco-editor';
```

| Import | Contents |
| --- | --- |
| `@gomodb/cedar-monaco-editor` | Everything below (backward-compatible full graph) |
| `@gomodb/cedar-monaco-editor/core` | `CedarClient`, `SchemaRegistry`, `linkSchemas`, `schemaCompleteness`, shared types, `VERSION`; no React or Monaco runtime code |
| `@gomodb/cedar-monaco-editor/react` | `CedarProvider`, the three editors, `useCedar`, `registerCedarLanguages`, editor types, shared types, `VERSION` |
| `@gomodb/cedar-monaco-editor/workers/*` | The prebuilt `cedar.worker` worker entry |

The React entry intentionally does not re-export the `CedarClient`/`SchemaRegistry` runtime; import those from `./core` (or the root). The `./core` entry is the right choice for server-side validation/linking and other non-React consumers: its import graph contains no `react`, `react-dom`, or `monaco-editor` modules, and the browser example consumes the UI through `./react`. The package's own `pnpm check:package` traverses the core import graph to enforce that boundary.

CommonJS consumption is **not supported**: there is no `require` export or `.cjs` artifact, so `require('@gomodb/cedar-monaco-editor')` (and `require` of the subpaths) fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` (a 0.5.0 breaking change; see [Upgrading to 0.5.0](#upgrading-to-050)). Use ESM `import` from native Node ESM or an ESM-aware bundler such as Vite.

TypeScript declaration files use explicit `.js` relative specifiers, so consumers using `moduleResolution: "node16"` or `"nodenext"` can resolve internal declarations. `pnpm check:types` (Are The Types Wrong, `--profile esm-only`) verifies the published types, and `pnpm check:publint` validates the package exports.

Note: `@cedar-policy/cedar-wasm` is ESM-only and ships multiple entry points. The shared Cedar worker dynamically imports `@cedar-policy/cedar-wasm/web` and awaits its default initializer (`await mod.default()`) before using any Cedar API; `useCedar` and the editors reach WASM through that worker rather than loading a second copy on the main thread. That dynamic import runs in ESM consumer code, and the package does not rely on top-level await; your bundler must support WebAssembly assets (see [Bundler Configuration](#bundler-configuration)).

## API Reference

The package exports `CedarProvider`, `CedarPolicyEditor`, `CedarSchemaEditor`, `CedarJsonEditor`, `useCedar`, `CedarClient`, `SchemaRegistry`, `linkSchemas`, `schemaCompleteness`, `registerCedarLanguages`, and `VERSION`, plus the types `CedarProviderProps`, `WorkerFactory`, `MonacoApi`, `CedarEditorDiagnostic`, `CedarEditorHandle`, `CedarHookValidationResult`, `CedarHookFormatResult`, `CedarSchemaLinkResult`, `CedarSchemaCompletenessResult`, `CedarSchemaLinkIssue`, `CedarStandaloneOptions` (`{ client: CedarClient }`), `CedarClientOptions`, `SchemaRegistryOptions`, `SchemaRegistryEntry`, `ResolvedSchemaSet`, `SchemaLinker`, `SchemaInput`, `CedarJsonEditorMode`, and the editor prop types. The unreleased subpath split exposes the framework-neutral API (`CedarClient`, `SchemaRegistry`, the standalone `linkSchemas`/`schemaCompleteness` functions, linking/client/registry result and option types, `SchemaInput`, `CedarJsonEditorMode`, `CedarEditorDiagnostic`, `WorkerFactory`, `VERSION`) from `@gomodb/cedar-monaco-editor/core`, and the React/UI API (`CedarProvider`, the editors, `useCedar`, `registerCedarLanguages`, editor prop/handle types, `MonacoApi`, shared types, `VERSION`) from `@gomodb/cedar-monaco-editor/react`; the root re-exports both for backward compatibility. `CedarEditorHandle` and the hook result types are exported from the root (new in 0.6.0). Schema-aware intelligence, quick fixes, and editor `linkedSchemas` are configured through `schemaIntelligence`, `quickFixes`, and `linkedSchemas` props on the editors; public linking/completeness are available through `useCedar` methods, the standalone API, and `CedarClient`/`SchemaRegistry`. `useStableSchemas` is internal (stabilizes inline linked-schema arrays). `configureCedarEditors`, `CedarMonacoConfig`, and the dynamic Monaco fallback were removed in 0.5.0.

### CedarProvider

Required app-root provider for Cedar editors and `useCedar`. It supplies the Monaco instance, creates a shared `CedarClient` (one `CedarWorkerService`/`cedar.worker` plus a `SchemaRegistry`), and exposes `client`/`schemas` through its runtime to the editors and `useCedar`; each editor registers only the language providers it needs before creating a model (and the policy editor also registers the formatting provider). Its props are `monaco`, `workerFactory`, `initTimeoutMs`, `requestTimeoutMs`, and `children`.

```tsx
import { CedarProvider } from '@gomodb/cedar-monaco-editor';

<CedarProvider monaco={monaco} workerFactory={() => new CedarWorker()}>
  <App />
</CedarProvider>
```

| Prop | Type | Required | Description |
| --- | --- | --- | --- |
| `monaco` | `MonacoApi` | Yes | Local Monaco instance (see [`MonacoApi`](#monacoapi)). Each editor registers only its own language providers (policy, schema, or JSON) before creating a model; registration is idempotent. |
| `workerFactory` | `() => Worker` | Yes | Returns a fresh `cedar.worker` instance. Called lazily once for the provider's shared worker. |
| `initTimeoutMs` | `number` | No | Maximum time (default `10000`) to wait for the worker's `init-response` before failing open. |
| `requestTimeoutMs` | `number` | No | Maximum time (default `10000`, `0` disables) to wait for an individual worker request after initialization; timed-out requests fail open. |
| `children` | `React.ReactNode` | No | The editor tree and components that use `useCedar`. |

Props are read when the provider first mounts; later prop changes do not reconfigure the existing runtime. One shared worker/WASM instance serves all editors and `useCedar` hooks below the provider. On unmount, the provider disposes the service and terminates the worker (StrictMode's setup → cleanup → setup is handled by deferring disposal a microtask). The `CedarProviderProps` and `WorkerFactory` types are exported.

### MonacoApi

`CedarProvider`'s `monaco` prop accepts `MonacoApi`, the subset of the Monaco API this package uses:

```ts
import type { editor, languages } from 'monaco-editor';

export interface MonacoApi {
  readonly editor: typeof editor;
  readonly languages: typeof languages;
}
```

The tree-shakeable `monaco-editor/editor` namespace, the full `monaco-editor` namespace, and a custom subset bundle are all structurally compatible with `MonacoApi`. Import the type from the package when annotating your Monaco instance:

```ts
import type { MonacoApi } from '@gomodb/cedar-monaco-editor';
```

### Shared editor props

All three editors accept these shared props in addition to their editor-specific props. They are included in 0.6.0.

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `ref` | `React.Ref<CedarEditorHandle>` | — | React 19 ref-as-prop (no `forwardRef` wrapper); receives the imperative handle described in [`CedarEditorHandle`](#cedareditorhandle). |
| `className` | `string` | — | Extra class name appended to the wrapper's `cedar-monaco-editor` class. |
| `ariaLabel` | `string` | — | Accessible label. When set, the wrapper gets `role="group"` and `aria-label`; the label is also forwarded to Monaco's `ariaLabel` option and updated on change. |
| `readOnly` | `boolean` | — | Sets Monaco's `readOnly` option and updates it live; omit to keep the Monaco default/`options` value. |
| `debounceMs` | `number` | `300` | Validation debounce window in milliseconds. Superseded or in-flight validations are cancelled and ignored; markers and `onValidate` keep their last completed result until the next validation finishes. |
| `loadingText` | `string` | `'Loading editor…'` | Text for the loading placeholder (`role="status"`). |
| `errorText` | `string` | `'Failed to load editor.'` | Text for the initialization error alert (`role="alert"`). |
| `options` | `editor.IStandaloneEditorConstructionOptions` | — | Typed Monaco editor construction options (`import type { editor } from 'monaco-editor'`). |

The wrapper always renders `aria-busy` (`true` while loading, `false` otherwise); it adds `role="group"` and `aria-label` only when `ariaLabel` is provided. A custom `className` is combined with the base `cedar-monaco-editor` class. Cancelled/stale validation results are ignored (including requests already in flight), so rapid typing does not clear markers or emit empty callbacks, and unmounting does not emit a trailing result.

### CedarEditorHandle

Each editor accepts a React 19 `ref` prop (ref-as-prop) that exposes a stable imperative handle:

```tsx
import { useRef } from 'react';
import { CedarPolicyEditor, type CedarEditorHandle } from '@gomodb/cedar-monaco-editor';

function PolicyEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const editorRef = useRef<CedarEditorHandle>(null);

  return (
    <>
      <CedarPolicyEditor
        ref={editorRef}
        value={value}
        onChange={onChange}
        ariaLabel="Cedar policy"
      />
      <button type="button" onClick={() => editorRef.current?.layout()}>
        Fit editor
      </button>
    </>
  );
}
```

| Method | Type | Description |
| --- | --- | --- |
| `focus()` | `() => void` | Focus the underlying Monaco editor. |
| `layout()` | `() => void` | Re-run Monaco layout (useful after a container size transition). |
| `getEditor()` | `() => editor.IStandaloneCodeEditor \| null` | Underlying Monaco editor instance, or `null` before mount/after unmount. |
| `getModel()` | `() => editor.ITextModel \| null` | Underlying Monaco text model, or `null` before mount/after unmount. |
| `format()` | `() => Promise<void>` | Trigger Monaco's Format Document command when the language provides one. |

`CedarEditorHandle` is exported from the package root (`import type { CedarEditorHandle } from '@gomodb/cedar-monaco-editor'`). Focus/layout calls before mount are no-ops, `getEditor`/`getModel` return `null`, and `format()` resolves.

### CedarPolicyEditor

Editor for the Cedar policy language with worker-based validation and diagnostics. It uses the Monaco document formatting provider registered by the editor adapter and backed by the shared Cedar worker (for example, `Shift+Alt+F`). Shared props (`ref`, `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, `errorText`, and typed `options`) are documented under [Shared editor props](#shared-editor-props). Schema-aware completions and hover are enabled by default when a `schema` is supplied (see [Schema-aware policy authoring](#schema-aware-policy-authoring)); `linkedSchemas` adds external schema definitions (see [External schemas and linking](#external-schemas-and-linking)), and verified quick fixes are enabled by default (see [Quick fixes](#quick-fixes)).

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | Policy source text (required) |
| `onChange` | `(value: string) => void` | — | Called when the editor content changes |
| `schema` | `SchemaInput` | — | Cedar schema for schema-aware validation (see [`SchemaInput`](#schemainput)) |
| `linkedSchemas` | `SchemaInput[]` | — | Additional schemas linked with `schema` before validation, completion/hover, and quick-fix verification (unreleased follow-up; see [External schemas and linking](#external-schemas-and-linking)) |
| `schemaIntelligence` | `boolean` | `true` | Enable schema-aware completions and hover for this editor (`CedarPolicyEditor` only) |
| `quickFixes` | `boolean` | `true` | Enable verified quick fixes for Cedar diagnostics (`CedarPolicyEditor` only; suppressed when `readOnly`) |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation |
| `onError` | `(error: unknown) => void` | — | Called if Monaco fails to initialize, including when the editor renders outside `CedarProvider` on the client |
| `theme` | `string` | `'vs'` | Monaco theme name |
| `height` | `string \| number` | `'400px'` | Editor height |
| `options` | `editor.IStandaloneEditorConstructionOptions` | — | Typed Monaco editor construction options |

### Schema-aware policy authoring

`CedarPolicyEditor` provides schema-aware completions and hover when `schemaIntelligence` is enabled (default `true`) and a `schema` is supplied. It is included in 0.6.0 and adds no new root exports. The unreleased post-0.6.0 follow-up adds structured schema type resolution and nested attribute paths, as noted below.

```tsx
<CedarPolicyEditor
  value={policyText}
  onChange={setPolicyText}
  schema={schemaText} // Cedar text schema, or { type: 'cedarJson' | 'cedarFormat', value }
  schemaIntelligence // default true; set false to disable completions/hover
  ariaLabel="Cedar policy"
/>
```

**How it works**

- **Schema model:** `schema-model.ts` normalizes Cedar JSON into namespaces, entity types, a sorted `commonTypes` list (`CedarCommonTypeInfo`: qualified name, display type, `typeInfo`, annotations) with `findCommonType`/`commonTypeMarkdown`, enums, tags, `appliesTo` action scopes, context/principal/resource attributes, and action groups. `getEntityTags(model, actions, variable)` exposes the tag value types for the scoped actions' principal/resource entities and shares entity scoping with `getEntityAttributes`. The worker's `describe-schema` request converts Cedar-format schemas via `cedarWasm.schemaToJson`; JSON schemas are parsed locally when possible.
- **Type resolver (unreleased follow-up):** `schema-types.ts` resolves a structured `CedarTypeInfo` (primitive, entity, extension, common, set, record, unknown) with namespace-qualified common-type resolution, a cycle guard, and Cedar's disambiguation priority (common > entity > primitive/extension). Common types used as an entity `shape` or action `context` (including `EntityOrCommon`) now resolve their record attributes instead of returning none; attributes carry `typeInfo` for nested paths. `recordAttributes`, `findNestedAttributes`, and `findAttributeAtPath` power nested completion/hover.
- **Namespace/root and `memberOf` resolution (unreleased review fixes):** unqualified entity references inside namespaces prefer the current namespace and fall back to the root namespace (for example an `App` action with `principalTypes: ['User']` resolves root `User`, not `App::User`). This applies to entity `memberOfTypes`, action `principalTypes`/`resourceTypes`, `Entity`/`EntityOrCommon`, and the default action `memberOf` type. An explicit unqualified `memberOf` `type: "Action"` resolves the root `Action` entity type, while omitting `type` uses the current namespace's action type, matching Cedar JSON schema semantics verified with `cedar-wasm`.
- **Enum EIDs and external declarations (unreleased follow-up):** entities declared with `enum` produce EID completions inside entity UID strings (for example `App::Group::"` suggests `G1`/`G2` with prefix filtering), and hovering an entity EID string such as `App::Group::"G1"` shows enum value docs (the value, entity type, and full values list) via shared `enumValueMarkdown`. External entity/action declarations are preserved as `external` flags: without linked definitions, completion details label them “external entity type”/“external action”, hover appends “External declaration: defined by another linked schema.”, and Cedar validation reports an incomplete schema. Pass the defining schemas via `linkedSchemas` to link and resolve them in policy/JSON editors (see [External schemas and linking](#external-schemas-and-linking)).
- **Policy tags and schema `tags` type context (unreleased follow-up):** after `principal.`/`resource.` on tagged entities, completion offers `hasTag("")` and `getTag("")`; hover on `principal.hasTag`/`resource.getTag` shows a **Tag function** doc with the entity's tag type(s) (untagged entities and `context.` get no tag methods and no hover). Policy hover/attribute/tag helpers were extracted into `policy-hover.ts`, `policy-attribute-intelligence.ts`, and `policy-tag-intelligence.ts` (`buildPolicyHover` remains re-exported from `schema-intelligence.ts`); policy type inference lives in `policy-type-info.ts`/`policy-type-inference.ts`, and keyword/extension completion item builders live in `policy-completion-items.ts`. In `CedarSchemaEditor`, type completion also triggers after `tags ` (e.g. `entity User tags String;`), offering built-in and declared types. JSON tag values for primitive types remain arbitrary keys with no value completion; record tags complete keys and nested record paths, enum tags complete `type`/`id` (including `__entity`), and entities-mode hover on `tags` keys/values shows **Entity tags** with the declared tags type.
- **Cache and preload:** `CedarWorkerService.describeSchema` deduplicates in-flight conversions and caches results by schema content (8-entry cap); `schema-intelligence.ts` caches normalized models locally (also an 8-entry cap) and preloads the schema in the background. The unreleased `SchemaRegistry` adds a content-addressed resolved-set cache (LRU, default 32) used by linked validation, editors, and schema-editor hover. Completions never block on worker initialization and fall back to keyword/scope suggestions (or none) until ready; hover shows static keyword/type docs immediately, while the follow-up's async symbol hover waits for worker readiness/conversion and returns nothing when unavailable.
- **Monaco wiring:** completion and hover providers are registered once per Monaco instance and bound per model through a `WeakMap` that supplies the current schema, worker service, and enabled flag.
- **Context detection:** `cedar-context.ts` is CST-backed through the tolerant Cedar parser (`parsePolicySet`, `nodePathAtOffset`, `tokenAtOffset`); a synthetic policy wrapper supports line hover and token-based UID recognition. It recognizes scope variables, `is`/`has`/dot positions, action UID strings, `action ==`/`in` references (including arrays), and nested attribute paths (`principal.flags.`, `context.photo.`, nested `has`), and suppresses matches inside comments and ordinary strings. Policy expression type inference (`policy-type-info.ts`/`policy-type-inference.ts`) is a lightweight structural pass (not a full semantic type checker) covering primitives, extensions, entities, records, sets, calls, extension/non-extension methods, operators, `has`/`is`, `if`/then/else, record/set literals, entity UIDs, and `context`; completion/hover resolve extension, set, and entity tag methods and nested entity-typed attributes after arbitrary receivers, while mixed/unknown types yield no suggestions. Annotation values are free-form; Cedar declares no annotation value sets.
- **Scoping details:** action references are limited to the policy containing the cursor (multi-policy files do not leak constraints); actions with empty `appliesTo` do not fall back to unrelated entity attributes; namespace-prefixed completions (`App::`) replace the whole prefix instead of duplicating it; hover ignores comments and non-action strings.

**Completion contexts**

| Context | Suggestions |
| --- | --- |
| Scope variable (`permit(…`) | `principal`, `resource`, `action` |
| Entity type (`principal is …`, etc.) | Schema entity types, with entity documentation |
| Action UID (`action == …`, `action in …`, inside/outside string) | Schema actions/action groups; policy action UID strings complete ids only when the UID's action type exactly matches the schema action type (`Action::"` → root actions, `App::Action::"` → App actions; no suffix fallback) (unreleased follow-up); string positions insert the action id, outside string positions insert the full UID |
| Entity EID (`principal is App::Color::"`, etc.) | Enum entity values for the referenced enum entity with prefix filtering (e.g. `red`/`blue` for the example's `App::Color`, or `G1`/`G2` for an enum entity such as `App::Group`); no suggestions for non-enum entities (unreleased follow-up) |
| Attribute (`principal.`, `resource.`, `context.`, `has`; nested paths such as `principal.address.` or `context.meta.photo.`) | Principal/resource/context attributes scoped by action references, including nested record/common-type attributes and entity-typed attribute paths; attributes are offered for arbitrary record/entity receivers (record literals, `if` branches, `context` expressions, etc.); context attributes are filtered to the current action (unreleased follow-up) |
| Extension method (`principal.srcIp.`, extension-function/chained results such as `ip("...").` and `datetime(...).offset(...).`, nested/common-resolved extension-typed attributes, and mixed schema-attribute→method chains such as `principal.createdAt.offset(...).` / `.toDate().` / `principal.createdAt.toTime().`) | Methods for the receiver's extension type—`ipaddr` (`isIpv4`, `isIpv6`, `isLoopback`, `isMulticast`, `isInRange`, `lessThan`, `greaterThan`), `decimal` (`lessThan`, `lessThanOrEqual`, `greaterThan`, `greaterThanOrEqual`), `datetime` (`offset`, `durationSince`, `toDate`, `toTime`), `duration` (`toMilliseconds`, `toSeconds`, `toMinutes`, `toHours`, `toDays`)—inserting `method()` with docs and sorting after normal attributes (unreleased follow-up); boolean/long results offer no methods; mixed attribute→method chains and arbitrary expression receivers resolve through the structural policy type inference, and unknown or mixed expression receivers yield no suggestions |
| Tag method (`principal.`, `resource.`, entity-typed attributes/UIDs) | `hasTag("")` and `getTag("")` when the receiver's entity type declares `tags`—including scoped principal/resource and entity-typed attribute/UID receivers; no suggestions for untagged entities or `context.` (unreleased follow-up) |
| Set method (`[1, 2].`, `Set`-typed attributes, `if`/record results) | `contains()`, `containsAll()`, `containsAny()`, and `isEmpty()` with docs (unreleased follow-up) |
| Operators (`when { … }` and other expression positions) | `&&`, `||`, `!`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `+`, `-`, `*` with operator details (unreleased follow-up) |
| Extension function (`when { … }` and other expression positions) | `ip("")`, `decimal("")`, `datetime("")`, `duration("")`; inserts `fn("")` and documents signature/description (unreleased follow-up) |
| General expression (`when { … }`) | Keywords, operators, extension functions, entity types, and actions |

Without a usable schema, scope/expression positions fall back to scope variables/keywords. Comments and ordinary strings suppress suggestions.

**Hover**

Hovering an entity type, action UID (including inside `action ==`/`in`), entity EID (`App::Group::"G1"`), or attribute chain (including nested paths such as `context.photo.file_size`) shows schema-derived Markdown documentation (entity membership/tags, action `appliesTo`/context, attribute types/optionality). External declarations append “External declaration: defined by another linked schema.”, and enum entities list their values; **unreleased follow-up** entity EID hover shows the specific enum value docs. Hovering an extension-function identifier (`ip`, `decimal`, `datetime`, `duration`) shows an **Extension function** doc with its signature and description before the entity/action fallback. Hovering an extension-method identifier (`isIpv4`, `lessThan`, `offset`, `toMilliseconds`, etc.) on an extension-typed attribute, in an extension-function/chained extension-method chain (`ip("...").isIpv4()`, `datetime(...).offset(...).toDate()`), or in a mixed schema-attribute→method chain (`principal.createdAt.offset(...)`, `principal.createdAt.offset(...).toDate()`) resolves the receiver type through the chain (`inferPolicyExtensionType` for the attribute prefix plus method returns) and shows an **Extension method** doc with its signature and description; hover on extension function names still shows extension-function docs, and non-extension attributes fall back to normal attribute hover. `principal.hasTag`/`resource.getTag` (and `hasTag`/`getTag` on the other variable or entity-typed attribute/UID receivers) show a **Tag function** doc with the receiver's tag type(s); untagged entities and `context.` get no tag hover. Set methods show a **Set method** doc, and record-literal/`if`-expression attributes and methods resolve through the inferred structural type. Markdown content is escaped. Hover is suppressed inside comments and non-action strings. Policy EID hover targets are represented by the shared `CedarHoverTarget` type in `cedar-hover-types.ts` (with attribute bases in `cedar-attribute-types.ts`). Without a usable schema model, no schema hover is shown.

**Limits**

- Schema-aware intelligence also covers `CedarJsonEditor` (completion plus—in the unreleased follow-up—schema-aware entities/context, entity-tag, and schema-mode structural key/type hover; plain JSON hover remains absent) and `CedarSchemaEditor` (completions, keyword/type hover, enum definition-string value hover, and—in the unreleased follow-up—CST-backed schema-symbol hover, linked-name completion, and linked validation/incomplete-external warnings); see [Schema-aware JSON and Cedar schema authoring](#schema-aware-json-and-cedar-schema-authoring). Verified quick fixes cover `CedarPolicyEditor` diagnostics and, in the unreleased follow-up, `CedarSchemaEditor` and `CedarJsonEditor` structural diagnostics (see [Quick fixes](#quick-fixes)). P1 is complete and released in 0.6.0; the unreleased follow-up extends schema resolution, nesting, JSON tag value completion, JSON schema-mode structural hover, enum EID completion/hover, policy tag methods, policy operator/extension-function completion/hover, extension-function/chained extension-method receiver type inference, schema `tags` type completion, multi-name declarations, namespace-aware action UID strings and annotation arguments, external declaration awareness, linked-schema resolution, schema-editor linked-schema symbol hover/completion/validation, link-error source mapping, standalone schema linking/completeness helpers backed by a shared `CedarClient`, Cedar schema and JSON structural quick fixes (including inner schema semicolons and JSON missing commas), JSON schema-mode name/action-id inference, JSON root-schema structural completion/`external` keys, JSON editor schema-aware hover, and CST-backed Cedar schema-symbol hover. Limitations: `CedarSchemaEditor` uses linked schemas for hover/completion/validation when supplied (without `linkedSchemas`, validation/completion remain current-document-only); JSON quick fixes cover truncated closers/quotes and missing commas from JSON AST error positions; Cedar schema quick fixes cover EOF fixes and inner missing semicolons before `}`/declaration tokens; JSON tag values of primitive types still have no value completion (record/enum tags complete keys/entity refs/enum ids); entities-mode hover on `tags` keys/values shows **Entity tags** with the declared tags type; JSON hover covers entities/context attributes, UID type/enum values, entity tags, and schema-mode structural key/type docs only (plain JSON hover remains absent); schema enum value completion is still absent; policy expression type inference covers operators, `has`/`is`, `if`/then/else, sets, records, extension calls/methods, entity attributes/UIDs, and `context`; extension, set, and entity tag methods are completed/hovered after arbitrary receivers, nested entity-typed attribute paths resolve, and unknown or mixed types yield no methods; operators and extension functions are offered only in policy expression contexts; annotation arguments remain a free-form `""` placeholder because Cedar declares no annotation value sets; action UID string completion inserts ids only within the already-typed action type (no type-prefix rewriting); link diagnostics map to policy/JSON symbol references only when the error names an entity/action target; parse-style errors remain 1:1 in the editor, with structured schema positions in `issues`.
- There is no full semantic/type checker: CST-backed context detection and action scoping still rely on recognized `action ==`/`in` references and schema heuristics, so ambiguous or unusual policy shapes may fall back to keyword-only suggestions. Policy expression inference is a lightweight structural pass over operators, `has`/`is`, `if`/then/else, sets, records, extension calls/methods, entity attributes/UIDs, and `context`; it resolves extension, set, and entity tag methods and nested entity-attribute paths after arbitrary receivers, while unknown or mixed types (`foo().`, `foo.srcIp`) yield no methods. Cedar has no declared annotation value sets, so annotation arguments remain a free-form `""` placeholder.
- Hover documentation comes from the schema model plus static policy-language metadata for extension functions (no arbitrary semantic analysis).

### CedarSchemaEditor

Editor for the Cedar schema language with worker-based validation and diagnostics. Schema-language completions and keyword/type hover are enabled by default; the unreleased follow-up adds CST-backed schema-symbol hover and static keyword hover, with optional `linkedSchemas` used for symbol hover, linked-name completion, and linked validation/incomplete-external warnings. See [Schema-aware JSON and Cedar schema authoring](#schema-aware-json-and-cedar-schema-authoring). Unreleased structural quick fixes are enabled by default; see [Quick fixes](#quick-fixes). Shared props (`ref`, `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, `errorText`, and typed `options`) are documented under [Shared editor props](#shared-editor-props).

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | Schema source text (required) |
| `linkedSchemas` | `SchemaInput[]` | — | Additional schemas used for symbol hover, linked-name completion, and linked validation/incomplete-external warnings (unreleased follow-up; without it, validation/completion are current-document-only; see [External schemas and linking](#external-schemas-and-linking)) |
| `onChange` | `(value: string) => void` | — | Called when the editor content changes |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation |
| `onError` | `(error: unknown) => void` | — | Called if Monaco fails to initialize, including when the editor renders outside `CedarProvider` on the client |
| `schemaIntelligence` | `boolean` | `true` | Enable schema-language completions and hover (keyword/type plus unreleased schema-symbol hover) |
| `quickFixes` | `boolean` | `true` | Enable verified structural quick fixes for Cedar schema diagnostics (unreleased follow-up; suppressed when `readOnly`) |
| `theme` | `string` | `'vs'` | Monaco theme name |
| `height` | `string \| number` | `'400px'` | Editor height |
| `options` | `editor.IStandaloneEditorConstructionOptions` | — | Typed Monaco editor construction options |

### CedarJsonEditor

JSON editor with Cedar-aware validation for entities and context. Schema-aware completion for context/entities/schema modes is enabled by default; see [Schema-aware JSON and Cedar schema authoring](#schema-aware-json-and-cedar-schema-authoring). Unreleased structural quick fixes are enabled by default; see [Quick fixes](#quick-fixes). Shared props (`ref`, `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, `errorText`, and typed `options`) are documented under [Shared editor props](#shared-editor-props).

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | — | JSON source text (required) |
| `onChange` | `(value: string) => void` | — | Called when the editor content changes |
| `mode` | `CedarJsonEditorMode` | — | Validation mode (required) |
| `schema` | `SchemaInput` | — | Cedar schema for schema-aware validation (see [`SchemaInput`](#schemainput)) |
| `linkedSchemas` | `SchemaInput[]` | — | Additional schemas linked with `schema` before validation, completion, and quick-fix verification (unreleased follow-up; see [External schemas and linking](#external-schemas-and-linking)) |
| `schemaIntelligence` | `boolean` | `true` | Enable schema-aware JSON completion in `context`/`entities`/`schema` modes and hover in entities/context/schema modes, including entity `tags` and schema-mode structural key/type docs (unreleased follow-up; plain JSON hover absent) |
| `quickFixes` | `boolean` | `true` | Enable verified structural quick fixes for truncated JSON (unreleased follow-up; suppressed when `readOnly`) |
| `onValidate` | `(diagnostics: CedarEditorDiagnostic[]) => void` | — | Called with diagnostics after validation |
| `onError` | `(error: unknown) => void` | — | Called if Monaco fails to initialize, including when the editor renders outside `CedarProvider` on the client |
| `theme` | `string` | `'vs'` | Monaco theme name |
| `height` | `string \| number` | `'400px'` | Editor height |
| `options` | `editor.IStandaloneEditorConstructionOptions` | — | Typed Monaco editor construction options |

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

`json` mode performs no Cedar validation. For `schema`, `entities`, and `context`, the shared Cedar worker parses and validates the JSON and reports diagnostics; disable Monaco's built-in JSON diagnostics with `jsonDefaults.setDiagnosticsOptions({ validate: false })` as shown in [Setup](#setup) so only the Cedar worker's markers/squiggles appear.

### Schema-aware JSON and Cedar schema authoring

Phase 2 extends schema-aware intelligence to `CedarJsonEditor` (completion) and `CedarSchemaEditor` (completion + hover). Both are enabled by `schemaIntelligence` (default `true`) and are included in 0.6.0. The P1/Phase 2 work itself added no new root exports; the unreleased post-0.6.0 follow-up adds root and `./core` exports for `CedarClient`, `SchemaRegistry`, and schema-linking APIs (listed above). It also adds nested attribute paths, AST-backed JSON context, record/enum tag completion and schema-mode hover, `external`/extension-type schema-editor support, CST-backed schema completion/declarations, and CST-backed schema symbol hover, as noted below.

```tsx
// context mode: context keys for the selected action
<CedarJsonEditor
  mode={{ type: 'context', action: { actionType: 'App::Action', id: 'read' } }}
  schema={schemaText}
  schemaIntelligence
  value={context}
  onChange={setContext}
/>

// entities mode: entity keys, uid keys/values, and attrs from uid.type
<CedarJsonEditor
  mode={{ type: 'entities' }}
  schema={schemaText}
  value={entities}
  onChange={setEntities}
/>

// schema mode: Cedar JSON schema structure and type/entity values
<CedarJsonEditor mode={{ type: 'schema' }} value={schemaJson} onChange={setSchemaJson} />

// Cedar schema language: keywords, types, declared names, paired with keyword/type and schema-symbol hover
<CedarSchemaEditor value={schemaText} onChange={setSchemaText} schemaIntelligence />
```

**`CedarJsonEditor` completion and hover**

`json-context.ts` is AST-backed: it parses the document with the tolerant JSON AST parser (`parseJsonDocument`) and maps `contextAtOffset`/`pathAtOffset` cursor contexts to the existing `JsonCompletionContext` shape, including array value slots, partial strings, existing keys, and AST container paths, so completion works while the document is incomplete or invalid. Suggestions are filtered to the active mode:

| Mode | Completion behavior |
| --- | --- |
| `context` | Top-level context keys from the selected `mode.action` (existing keys filtered). If the action is not found, falls back to all actions' context attributes. **Unreleased follow-up:** follows nested JSON object paths into nested context records/common types (for example `"meta": { "photo": {` suggests `file_size`). |
| `entities` | Entity object keys (`uid`, `attrs`, `parents`, `tags`); UID keys (`type`, `id`) in `uid` and parent UID objects; `attrs` keys from the current entity's `uid.type` (or all entity attributes when the type is unknown); `uid.type` string values as schema entity types; `uid.id` string values from the enum values when `uid.type` is an enum entity (unreleased follow-up); nested `attrs` records/common entity shapes (for example `"address": {` suggests `city`) while still filtering keys already present; record `tags` keys (including nested record paths after a tag key), and for entity-typed tags, `type`/`id` keys and values inside tag value objects (`__entity` supported) — `type` suggests the fixed entity type and `id` its enum values (unreleased follow-up). |
| `schema` | Structural Cedar JSON schema keys: namespace (`entityTypes`, `actions`, `commonTypes`, `annotations`), entity (`shape`, `enum`, `memberOfTypes`, `tags`, `annotations`, plus `external` in the unreleased follow-up), action (`appliesTo`, `memberOf`, `annotations`, plus `external` in the unreleased follow-up), `appliesTo` (`principalTypes`, `resourceTypes`, `context`), shape/context (`type`, `attributes`, `additionalAttributes`), attribute type keys (including `required`, `element`, `name`), and action `memberOf` (`type`, `id`). Value positions suggest Cedar JSON type keywords (`String`, `Long`, `Boolean`, `Set`, `Record`, `Entity`, `EntityOrCommon`, `Extension`). **Unreleased follow-up:** `principalTypes`/`resourceTypes`/`memberOfTypes` infer entity names from the current JSON (current-namespace and root names unqualified, other namespaces qualified); action `memberOf` `type` suggests action entity types (current namespace first, root/other qualified; root schemas supported); `id` suggests action ids filtered by the selected type, falling back to current-namespace/all actions. |
| `json` | No schema-aware suggestions (plain JSON editing). |

- Insertion follows the cursor context: inside an unterminated string, keys insert the bare key; outside a string, keys insert `"key": `. Values are inserted quoted or unquoted as appropriate.
- The JSON completion provider is registered for the `json` language once per Monaco instance but only responds to models bound by `CedarJsonEditor`; unrelated JSON editors are untouched. Monaco's built-in JSON completion may also appear alongside these suggestions.
- Structural key suggestions do not require a schema; schema-dependent suggestions (context keys, attributes, entity types) appear once a schema model is available.
- **Schema-mode name/action-id inference (unreleased follow-up):** `json-schema-names.ts` tolerantly scans the current JSON text (including incomplete/invalid JSON) for namespace, entity-type, and action names. Schema-mode value completion uses these names even when no `schema` prop/schema model is present; root-schema paths are supported for `principalTypes`, `resourceTypes`, `memberOfTypes`, action `memberOf` `type`, and action `id`. Root-schema detection distinguishes namespaces named like root schema keys (e.g. `actions`) from the root schema object. Action `memberOf.id` completion with an explicit `type` returns no ids when that action type has no declared actions, instead of falling back to unrelated actions. Values insert unquoted inside strings and quoted JSON strings otherwise, as usual.
- **Root-schema structural completion and `external` flags (unreleased follow-up):** schema mode supports root-schema documents (no namespace wrapper): root object keys, root entity/action/common definitions, root action `memberOf` `type`/`id`, and root shape/attribute keys are suggested, while namespaced behavior is preserved. Entity and action definitions include `external` in their key suggestions.
- **JSON tag value completion (unreleased follow-up):** for an entity whose `tags` schema type is a record, entities mode completes tag keys and nested record paths (filtering existing keys). For an entity-typed tag, it offers `type`/`id` keys inside tag value objects (including under `__entity`), fixes `type` to the declared entity type, and completes `id` from that enum entity's values. String/primitive tag values and non-record tags remain unchanged, and primitive tag values get no value completion.
- **Structural quick fixes (unreleased follow-up):** `CedarJsonEditor` offers verified structural fixes for truncated JSON in any mode (`Insert missing closing characters (...)`, `Repair mismatched closing characters (...)`, and `Remove stray closing character (...)`), adding missing closing quotes/brackets (including a lone trailing backslash) derived from tolerant JSON AST unclosed-string/unclosed-container errors, plus `Insert missing comma` at the position reported by tolerant JSON AST errors (`Expected comma or closing brace/bracket`), verified through `validateJson` for the current mode/schema; see [Quick fixes](#quick-fixes). Truncated closers/quotes and AST-position commas are handled; trailing-comma, invalid-token, and semantic fixes are not. Comments are ignored structurally (brackets in comments do not confuse closers). EOF closers are placed after a newline for a trailing line comment or after `*/` for an unclosed block comment, and an alternate candidate removes the trailing comment so strict JSON validation can accept the repair. Containers implicitly closed by a mismatched closer are repaired by inserting the missing closer before that closer (e.g. `{"a":[1}` → `{"a":[1]}`, `[{"a":1]` → `[{"a":1}]`); root-level stray closers (e.g. `[[1}`) are replaced or removed, all verified by the worker. EOF append cases are otherwise unchanged and no delimiter scanner remains in `json-quick-fixes.ts`.
- **Linked schemas (unreleased follow-up):** pass `linkedSchemas` alongside `schema` to link external definitions before JSON validation and completion; see [External schemas and linking](#external-schemas-and-linking).
- **Schema-aware hover (unreleased follow-up):** `json-hover.ts` (`buildJsonHover` exported for tests, `registerJsonHoverProvider`) registers the JSON hover provider once per Monaco alongside completion; it responds only to models bound by `CedarJsonEditor` and honors `schemaIntelligence={false}`. Hover uses AST-backed cursor contexts from `json-context.ts` plus string values from the AST-backed `JsonCompletionContext.stringValue` (single parse) and the schema model (including linked schemas), and covers:
  - **`schema` mode:** structural Cedar JSON schema keys show `**Cedar JSON schema key**` docs and Cedar JSON type values show `**Cedar JSON schema type**` docs (`json-schema-data.ts`), without requiring a schema model.
  - **`entities` mode:** `attrs` keys and string values (including nested record/common-type attributes) show attribute docs; `uid.type` strings show entity docs; enum `uid.id` strings show enum-value docs; `parents` UID `type` strings show entity docs; `tags` object keys and string values show **Entity tags** with the entity's declared tags type (e.g. `String`), while tag values for primitive types remain arbitrary keys with no completion and entities without declared tags return null.
  - **`context` mode:** context keys and string values show action-scoped context attribute docs (falling back to all actions when the selected action is unknown), including nested context paths.
  - **Limits:** plain `json` mode returns no schema-aware hover; `schema`-mode hover is structural key/type documentation only (no schema-model-aware hover); tag hover applies only to `entities` mode `tags` objects for entities with a declared tags type.

**`CedarSchemaEditor` completion and hover**

Schema-editor completion is CST-backed through the tolerant Cedar schema parser (`parseSchema`) for context, declared names/common types, action declarations, annotation declarations, `in` references, and the current namespace; when `linkedSchemas` are supplied it additionally resolves the current + linked schemas through the shared registry and includes linked names/actions. The schema being edited is not its own semantic source of truth. Symbol hover and static keyword hover are CST-backed (`cedar-schema-symbol-hover.ts` via `parseSchema`/`tokenAtOffset`/`nodePathAtOffset`; `buildSchemaHover` via CST comment/string tokens), and annotation-argument detection uses CST `annotationArgumentState` from `cedar-schema-actions.ts`. With `linkedSchemas`, validation resolves/caches the linked set and reports link failures plus incomplete-external warnings; without it, validation delegates to current-document `validateSchema`:

- **Completions:** static keywords (`namespace`, `entity`, `external`, `action`, `type`, `in`, `appliesTo`, `enum`, `tags`, `principal`, `resource`, `context`); built-in types (`String`, `Long`, `Bool`, `Set`, `Record`, `Entity`, `Extension`); extension types (`ipaddr`, `decimal`, `datetime`, `duration`); declared entity/common-type/action names (including multi-name declarations such as `entity A, B, C` and `action "read", "write"`) collected by the CST parser; annotation names after `@` (declared annotations plus `doc`, CST-collected); and a `""` placeholder after `@name(`. With `linkedSchemas`, linked entity/common-type full names are added in general/type contexts, linked actions appear in `in` action refs (`App::Action::"id"` for current namespace/root), and linked action ids appear in action UID strings; without `linkedSchemas`, completion uses the current document alone. `external` completion and extension types are part of the unreleased follow-up; the Cedarschema Monarch tokenizer highlights `external`, `principal`, `resource`, and `context` as keywords and extension type names as type identifiers. External entity/action declarations are preserved as `external` flags: completion details label them “external entity type”/“external action”, and hover adds “External declaration: defined by another linked schema.” (see [External schemas and linking](#external-schemas-and-linking)).
- **Contexts:** general positions; type positions after `:` and after `tags ` (e.g. `entity User tags String;` or `} tags String;`, unreleased follow-up); `appliesTo` object keys (`principal`, `resource`, `context`); `in` lists (declared entity names and action references, namespace-qualified as `App::Action::"read"` inside a namespace, plus linked actions when supplied); action UID strings after `Action::"` (namespace-aware: root actions plus the current namespace's actions, with root fallback; other namespaces excluded; root `Action::"` offers only root actions; unreleased follow-up); and annotation names after `@` (triggered by `@`) with a `""` placeholder after `@name(` (`(` is also a completion trigger; inside other annotation arguments general schema suggestions are suppressed, and after the closing `)` general completion resumes). Context detection, action declarations, `in` refs, namespace tracking, and annotation-argument detection (`annotationArgumentState`) are CST-backed. Comments and strings are suppressed outside the action-UID string context.
- **Hover:** static documentation for Cedar schema keywords and built-in types first, with comment/string suppression from Cedar CST tokens (`buildSchemaHover` via `parseSchema`/`tokenAtOffset`). **Unreleased follow-up:** when static hover does not apply, the provider is async and registry-backed: it resolves the current schema text (with any `linkedSchemas`) through the shared `SchemaRegistry`/`CedarClient` (`describeSchema` for a single schema preserves common types; linked sets merge source `commonTypes` best-effort), normalizes the result, and builds symbol docs with the CST-backed resolver (`cedar-schema-symbol-hover.ts` via `parseSchema`/`tokenAtOffset`/`nodePathAtOffset`). Linked definitions resolve external declarations in the edited schema (for example hovering `Folder` in a schema declaring `external entity Folder` shows the linked `name` attribute). Stale/disposed models, unparsable schemas, and missing worker readiness return no hover. Comments and annotation strings are ignored. Enum definition strings (for example `"red"` in `entity Color enum ["red", "blue"]`) show enum value docs via shared `enumValueMarkdown`.
- `schemaIntelligence={false}` disables both completions and hover for that editor.

**Schema-symbol hover (unreleased follow-up)**

`CedarSchemaModel` now exposes normalized `commonTypes` (`CedarCommonTypeInfo`: fully qualified name, display type, structured `typeInfo`, annotations), with `findCommonType` and `commonTypeMarkdown` helpers. Hover docs cover:

- entity types and common types (type display/attributes, member-of, enum values, tags, annotations, external declaration note), plus enum definition-string values (`**Enum value**`, entity type, full values list); entity UID and enum-declaration hover types match the declared type exactly, and multi-name enum declarations resolve by their declared name;
- namespaces (direct entity types and actions);
- attributes, including nested and common-type attributes; optional attributes are marked as optional;
- action declarations (`action "read"`, using the enclosing namespace) and action reference strings (`Action::"read"` for the root action type, qualified `App::Action::"read"` for a namespace action);
- entity UID strings (`App::User::"alice"`).

**Schema symbol hover is CST-backed:** `cedar-schema-symbol-hover.ts` resolves declarations, references, enum values, action refs, entity/common types and attributes from the Cedar CST (`parseSchema`/`tokenAtOffset`/`nodePathAtOffset`), using `writtenType` for explicit action refs so root `Action::"id"` stays root and `App::Action::"id"` stays qualified, and the final declared entity name for multi-name enum hover; comments and annotation strings are ignored. Static keyword hover comment/string suppression is also CST-backed (`buildSchemaHover` via `parseSchema`/`tokenAtOffset`), and annotation-argument detection uses CST `annotationArgumentState`. Schema completion context/declarations/actions/annotations/`in` refs/current namespace and action UID id collection are CST-backed (`cedar-schema-actions.ts` `collectActionDeclarations`), shared by schema action UID string completion and policy exact-type action UID completion. Shared hover target types live in `cedar-hover-types.ts` and `cedar-attribute-types.ts`. When `linkedSchemas` are supplied, symbol hover, linked-name completion, and validation resolve through the shared registry (`describeSchema` for a single schema preserves common types; linked sets merge source `commonTypes` best-effort), so external declarations resolve to linked definitions (e.g. linked `Folder` attributes) instead of remaining external-only; without `linkedSchemas`, hover, completion, and validation operate on the current document alone. Schema-editor linked validation maps link failures via `mapSchemaLinkDiagnostics` (current-schema positions/targets; linked issues labeled `Linked schema #N (linkedSchemas[N-1])`) and emits warning diagnostics for unresolved external entity/action types in incomplete linked sets. Limitations: schema enum value completion is still absent (only enum definition-string and policy EID hover show value docs); action UID string completion inserts ids only within the already-typed action type (no type-prefix rewriting); annotation arguments remain a free-form `""` placeholder (Cedar declares no annotation value sets; annotation-argument detection is CST-backed); JSON hover covers entities/context attributes, UID type/enum values, entity tags, and schema-mode structural key/type docs only (plain JSON hover remains absent).

**Shared mechanics and limits**

- `CedarJsonEditor` and `CedarSchemaEditor` use the same once-per-Monaco provider registration and `WeakMap` model bindings as `CedarPolicyEditor`; when a `CedarJsonEditor` has a schema, models are parsed locally (`cedarJson`) or converted in the shared worker (Cedar text) with the same caching/preload behavior.
- `schemaIntelligence={false}` suppresses the editor's schema-aware completions and hover for all three editors (including JSON hover).
- JSON completion/hover contexts are AST-backed (tolerant parser + cursor helpers, with JSON hover string access via `JsonCompletionContext.stringValue`); JSON quick fixes are fully AST-derived: missing-comma positions come from `Expected comma or closing brace/bracket` errors, and truncated closer/quote suffixes come from `Unclosed string`/`Unclosed object`/`Unclosed array` errors (comments ignored structurally; EOF closers follow a newline for a trailing line comment or `*/` for an unclosed block comment, with an alternate trailing-comment removal candidate for strict JSON; containers implicitly closed by a mismatched closer are repaired by inserting the missing closer before that closer; root-level stray closers are repaired or removed; worker-verified; no delimiter scanner). Cedar schema completion, symbol hover, static keyword hover, and annotation-argument detection (`annotationArgumentState`) are CST-backed; no legacy lex helpers remain. `CedarSchemaEditor` uses linked schemas for hover/completion/validation (including incomplete-external warnings) when supplied, and current-document-only validation/completion without them; structural schema quick fixes remain. Policy context/action scoping/hover targets are CST-backed and extension-function/chained extension-method and mixed schema-attribute→extension-method receiver types are inferred, while annotation values are free-form strings (Cedar declares no annotation value sets) and policy expression type inference is a lightweight structural pass (operators, has/is, if, sets, records, extension calls/methods, entity attributes/UIDs, context) that resolves extension, set, and entity tag methods and nested entity attributes after arbitrary receivers (unknown or mixed types yield no suggestions). Linking/caching goes through `SchemaRegistry`/`CedarClient`; standalone `linkSchemas`/`schemaCompleteness` require a shared `CedarClient` and use its worker/registry cache; linked validation sends registry-merged linked JSON to the worker.
- Built-in Monaco JSON completion may appear in addition to Cedar schema-aware JSON suggestions.
- P1 is complete and released in 0.6.0 (cross-browser production smoke is covered; see [Cross-browser Coverage](#cross-browser-coverage)). The unreleased follow-up adds common-type shape/context resolution, nested JSON completion, JSON tag value completion for record/enum tags, JSON editor schema-aware hover (including schema-mode structural key/type docs), enum EID completion/hover, policy tag methods, policy operator/extension-function completion/hover, extension-function/chained extension-method receiver type inference, schema `tags` type completion, multi-name declarations, namespace action references, annotation-name/argument completion, external declaration awareness, linked-schema resolution, schema-editor linked-schema symbol hover/completion/validation with incomplete-external warnings (including timed/cancellable linked completion with background registry caching), link-error source mapping, standalone schema linking/completeness helpers backed by a shared `CedarClient`, Cedar schema and JSON structural quick fixes (including inner schema semicolons and JSON missing commas), JSON schema-mode name/action-id inference, JSON root-schema structural completion/`external` keys, and CST-backed schema-symbol hover (plus the P1-P3 items detailed in the schema/JSON/API sections). Limitations: `CedarSchemaEditor` uses linked schemas for hover/completion/validation/incomplete-external warnings when supplied (without `linkedSchemas`, validation/completion are current-document-only); JSON quick fixes cover truncated closers/quotes and missing commas from JSON AST error positions; Cedar schema quick fixes cover EOF fixes and inner missing semicolons before `}`/declaration tokens; JSON tag values of primitive types still have no value completion (record/enum tags complete keys/entity refs/enum ids); entities-mode hover on `tags` keys/values shows **Entity tags** with the declared tags type; JSON hover covers entities/context attributes, UID type/enum values, entity tags, and schema-mode structural key/type docs only (plain JSON hover remains absent); schema enum value completion is still absent; policy expression type inference covers operators, `has`/`is`, `if`/then/else, sets, records, extension calls/methods, entity attributes/UIDs, and `context`; extension, set, and entity tag methods are completed/hovered after arbitrary receivers, nested entity-typed attribute paths resolve, and unknown or mixed types yield no methods; operators and extension functions are offered only in policy expression contexts; annotation arguments remain a free-form `""` placeholder because Cedar declares no annotation value sets; action UID string completion inserts ids only within the already-typed action type (no type-prefix rewriting); link diagnostics map to policy/JSON symbol references only when the error names an entity/action target; parse-style errors remain 1:1 in the editor, with structured schema positions in `issues`.

### Quick fixes

`CedarPolicyEditor`, `CedarSchemaEditor`, and `CedarJsonEditor` offer verified quick fixes when `quickFixes` is enabled (default `true`) and the editor is not `readOnly`. Policy quick fixes are included in 0.6.0; Cedar schema and Cedar JSON structural quick fixes are part of the unreleased post-0.6.0 follow-up. They add no new root exports.

Open the code-action menu (`Control+.` on macOS/Linux, or the lightbulb) on a diagnostic. Schema-provided typos come from Cedar's `did you mean` error help; EOF fixes are derived from an `unexpected end of input` diagnostic, inner schema semicolons from an `unexpected token` before `}` or a declaration keyword, and JSON commas from the parser's expected-comma error position:

```cedar
// Before (missing closing paren and final semicolon)
permit(principal is App::User, action == App::Action::"read", resource

// After applying "Insert missing closing characters (`);`)"
permit(principal is App::User, action == App::Action::"read", resource);
```

```cedar
// Cedar schema before (missing closing brace and final semicolon)
entity User { department: String

// After applying "Insert missing closing characters (`};`)"
entity User { department: String};
```

```json
// Cedar JSON schema before (truncated object and actions)
{"App":{"entityTypes":{"User":{}},"actions":{}

// After applying "Insert missing closing characters (`}}`)"
{"App":{"entityTypes":{"User":{}},"actions":{}}}
```

```cedar
// Cedar schema before (missing inner semicolon before `}`)
namespace App { entity User { department: String } }

// After applying "Add missing semicolon"
namespace App { entity User { department: String ;} }
```

```json
// Cedar JSON schema before (missing comma between members)
{"App":{"entityTypes":{"User":{}} "actions":{}}}

// After applying "Insert missing comma"
{"App":{"entityTypes":{"User":{}}, "actions":{}}}
```

Fix types:

1. **Schema-suggested typo replacements** — entity types (`principal is App::Usr` → `App::User`), action UIDs, and attributes (`principal.departmnt` → `principal.department`). Attribute edits replace only the trailing accessed attribute, preserving the `principal.`/`resource.`/`context.` chain and any prefix.
2. **Missing final semicolon** — when an `unexpected end of input` diagnostic is reported, inserts `;` at the parser's end-of-input offset (before trailing whitespace or comments).
3. **Unfinished delimiters/quote** — closes unclosed `)`/`]`/`}` and adds `;`; an unterminated string reported as `invalid token` at the opening quote is closed at the trimmed end, then unfinished brackets and `;` are appended.
4. **Cedar schema structural fixes (unreleased follow-up)** — EOF fixes for an `unexpected end of input` schema diagnostic: missing final semicolon (`entity User { department: String }` → `... };`) and unclosed braces/closers (`entity User { department: String` → `... };`). **Expanded:** for an `unexpected token` whose next token is `}` or a declaration keyword (`entity`, `type`, `action`, `namespace`, `permit`, `forbid`), inserts a missing semicolon before that token (`Add missing semicolon`), covering e.g. `namespace App { entity User { name: String } }` and a missing semicolon between policies. Schema fixes remain structural only; schema typo/semantic fixes are not implemented.
5. **Cedar JSON structural fixes (unreleased follow-up)** — for a truncated JSON document, appends missing closing quote/bracket characters (`Insert missing closing characters (...)`), including unterminated strings and a lone trailing backslash (which is escaped before the closing quote). **Expanded:** for tolerant JSON AST errors `Expected comma or closing brace` / `Expected comma or closing bracket`, inserts a missing comma at the error span position (`Insert missing comma`). The closer/quote suffix is also derived from tolerant JSON AST errors: `Unclosed string` at EOF adds `"` (or `\"` when the text ends with an odd number of backslashes), and `Unclosed object`/`Unclosed array` errors ending at EOF add `}`/`]` sorted inner→outer; containers implicitly closed by a mismatched closer (span ending before EOF) are repaired by inserting the missing closer before that closer (`{"a":[1}` → `{"a":[1]}`, `[{"a":1]` → `[{"a":1}]`), with same-offset insertions grouped inner→outer. Comments are ignored structurally, but EOF closers follow a newline for a trailing line comment or `*/` for an unclosed block comment, and an alternate candidate removes the trailing comment for strict JSON. Fixes apply in any `CedarJsonEditor` mode and are verified with `validateJson` for the current mode/schema; root-level stray closers (e.g. root `[[1}`) are replaced or removed. Trailing-comma, invalid-token, and semantic JSON fixes are not implemented; missing-comma positions are engine-independent (V8/Firefox/Safari `JSON.parse` message differences no longer matter), and no delimiter scanner remains in `json-quick-fixes.ts`.

**Safety and verification**

- A code-action provider is registered once per Monaco for `cedar`, `cedarschema`, and `json` and bound per model with a `WeakMap`; each editor supplies a snapshot of the validated content and diagnostics, and the JSON editor also supplies the current mode.
- Actions are offered only when the validated content equals the current model text, `quickFixes` is enabled, the editor is not `readOnly`, and the shared worker service is ready.
- Every candidate is applied to a copy and re-validated through the Cedar worker (`validatePolicy` for policy, `validateSchema` for schema, `validateJson(mode, candidate, schema, linkedSchemas)` for JSON). Policy/JSON quick-fix bindings carry the editor's `linkedSchemas`, so candidate verification uses the same linked schema set. It is shown only when the candidate has **strictly fewer diagnostics** than the current text, the service snapshot is still ready after validation, and the model content/version is unchanged while candidates validate. This prevents stale ranges, fail-open zero-diagnostic false positives, and fixes that do not actually improve the document.
- `quickFixes={false}`, `readOnly`, stale diagnostics, ambiguous candidates, and unsupported syntax errors suppress or reject actions.

**Limits**

- All three editors have quick fixes. Policy fixes handle EOF termination and one inner case: a missing semicolon before `}` or a declaration keyword (`entity`/`type`/`action`/`namespace`/`permit`/`forbid`) when the parser reports `unexpected token`; other non-EOF syntax errors and ambiguous diagnostics are not fixed. Cedar schema fixes cover EOF structural fixes (missing final semicolon/unclosed braces) and inner missing semicolons before `}`/declaration tokens; schema typo/semantic fixes are not implemented. Cedar JSON fixes cover truncated closing quotes/brackets (including unterminated strings and a lone trailing backslash) and missing commas from the parser's expected-comma position; trailing-comma, invalid-token, and semantic JSON fixes are not implemented.
- Candidates are heuristic; worker verification is the safety gate, so a fix that does not strictly reduce the diagnostic count is not offered.
- P1 is complete and released in 0.6.0 (including cross-browser production smoke; see [Cross-browser Coverage](#cross-browser-coverage)). Remaining follow-up limitations: `CedarSchemaEditor` uses linked schemas for hover/completion/validation/incomplete-external warnings when supplied (without `linkedSchemas`, validation/completion are current-document-only); JSON quick fixes are fully AST-derived for truncated closers/quotes and missing commas; Cedar schema quick fixes cover EOF fixes and inner missing semicolons before `}`/declaration tokens; JSON tag values of primitive types still have no value completion (record/enum tags complete keys/entity refs/enum ids); entities-mode hover on `tags` keys/values shows **Entity tags** with the declared tags type; JSON hover covers entities/context attributes, UID type/enum values, entity tags, and schema-mode structural key/type docs only (plain JSON hover remains absent); schema enum value completion is still absent; policy expression type inference covers operators, `has`/`is`, `if`/then/else, sets, records, extension calls/methods, entity attributes/UIDs, and `context`; extension, set, and entity tag methods are completed/hovered after arbitrary receivers, nested entity-typed attribute paths resolve, and unknown or mixed types yield no methods; operators and extension functions are offered only in policy expression contexts; annotation arguments remain a free-form `""` placeholder because Cedar declares no annotation value sets; action UID string completion inserts ids only within the already-typed action type (no type-prefix rewriting); link diagnostics map to policy/JSON symbol references only when the error names an entity/action target; parse-style errors remain 1:1 in the editor, with structured schema positions in `issues`.

### Loading and error states

- **SSR / before effects:** editors render a sized loading placeholder (`role="status"`, default `Loading editor…`). Server-side rendering creates no Monaco editor, worker, or language registration; `CedarProvider` has no render-time side effects and starts its worker/editor only in browser effects.
- **Wrapper & accessibility:** the wrapper always includes `cedar-monaco-editor` plus any `className` you pass and sets `aria-busy` while loading. When `ariaLabel` is set, the wrapper gets `role="group"` and `aria-label`, and Monaco receives the same `ariaLabel`; `readOnly` sets Monaco's `readOnly` option. Both `readOnly` and `ariaLabel` update live when props change. `loadingText` and `errorText` replace the default status/error text.
- **Editor initialization failure:** if the passed Monaco instance cannot create the editor, or an editor is rendered on the client outside `CedarProvider`, the editor shows `Failed to load editor.` (`role="alert"`; overridable with `errorText`), logs the error, disposes any partially created model, and calls `onError` with the error.
- **Worker failures:** worker errors, an `init-response` with `ready: false`, an init timeout, or a per-request timeout after initialization fail open rather than throwing from editors: pending and later validation resolves with no diagnostics and formatting resolves to `null`. `useCedar` exposes init/worker failure through `error` (and returns error results); on timeout/worker failure the worker is terminated and a console warning/error is logged. The failure is sticky for that provider until `useCedar().retry()` is called or the provider unmounts and remounts; retry also invalidates cached schema resolutions. Worker failures do not trigger the editor `onError` callback or the editor error overlay.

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

### External schemas and linking

Cedar schemas can declare `external` entity/action types whose definitions live in another schema. All three editors accept `linkedSchemas?: SchemaInput[]`: `CedarPolicyEditor` and `CedarJsonEditor` link them with the primary `schema` for validation, completion/hover, and quick-fix verification, while `CedarSchemaEditor` uses them for symbol hover, linked-name completion, and linked validation/incomplete-external warnings (without `linkedSchemas`, its validation/completion remain current-document-only).

```tsx
<CedarPolicyEditor
  value={policy}
  onChange={setPolicy}
  schema={primarySchema} // declares App::Folder as external
  linkedSchemas={[folderSchema]} // defines App::Folder with name: String
/>
```

For example, a primary schema can declare `Folder: { external: true }`, while a linked schema defines `Folder` with a `name` attribute. With `linkedSchemas`, the initial policy validates cleanly and `resource.` completes `name`; the example's **Linked Schemas** tab now has **Policy**, **Entities**, and **Schema** views. The Policy view validates/tests the linked policy and quick-fix; the Entities view validates linked JSON entities, completes `attrs.name` for `App::Folder`, and offers the truncated-JSON quick fix; the Schema view edits a Cedar-format schema with `external entity Folder` plus the linked JSON `Folder` definition, where linked completion/validation use the linked definitions and hovering `Folder` shows its linked `name` attribute.

**How linking works**

- The shared `SchemaRegistry`/`CedarClient` resolves every `SchemaInput` (JSON or Cedar-format). Single-schema resolution converts through `describeSchema` (preserving `commonTypes`); multi-schema resolution links with `cedarWasm.linkSchemas` and then merges source `commonTypes` back into the linked JSON so common-type hover/resolution survives linking (best-effort). Resolved sets are cached by ordered schema content (LRU, default 32) and invalidated when inputs change.
- Linked policy/JSON validation resolves/caches through the registry and sends the merged linked JSON to the worker once, avoiding repeated `link-schemas` work on every validation. `useCedar.validate` and the editors use this client path; schema-editor linked hover/completion use the registry model, and linked schema validation resolves/caches the linked set before emitting diagnostics. The worker still accepts explicit `linkedSchemas` for direct service/protocol callers and quick-fix verification.
- Link failures are returned as diagnostics for policy/JSON validation, and map via `mapSchemaLinkDiagnostics` for schema-editor validation (current-schema `schemaIndex 0` positions/targets; linked-schema issues prefixed `Linked schema #N (linkedSchemas[N-1])`). Incomplete linked sets produce schema-editor warning diagnostics for unresolved external entity/action types; completion/hover fall back when linked resolution fails. Without linked definitions, unresolved `external` declarations still produce Cedar's incomplete-schema validation error. Linked-name completion filters out current-schema declarations that the resolved model also contains (avoiding duplicate unqualified/qualified labels). The schema-editor completion and hover providers await a cold resolution only for a short timeout (250 ms) and stop immediately when Monaco cancels the token; completion falls back to current-document suggestions on timeout while the registry continues linking and caching in the background, and hover returns nothing. Results are discarded if the model was disposed or changed, or the token was cancelled, after awaiting. Incomplete-external warnings use a lexer-based declaration index to map namespace-qualified `external entity`/`external action` names to their exact declaration spans, so duplicate short names across namespaces resolve correctly; malformed input falls back to the legacy regex locator and then line 1. E2E coverage includes an incomplete-external warning in the schema editor, local completion fallback when linked resolution fails, and a schema quick fix validated against linked schemas. Schema-editor quick-fix candidates are validated through `CedarClient.validateSchema(candidate, linkedSchemas)` when a shared client is available, so linked external declarations do not cause valid fixes to be rejected.
- Link failures produce one diagnostic per Cedar error (not a joined message) and map duplicate entity/action targets onto matching symbol references in the edited policy/JSON text when present; parse-style errors without a target remain at editor 1:1. Structured schema positions are returned in `issues` (`CedarSchemaLinkIssue`: `message`, `help?`, `schemaIndex?`, `startLineNumber`/`startColumn`/`endLineNumber`/`endColumn?`, `target?`): duplicate declarations locate the last declaration, and parse errors match the offending token at Cedar's reported offset.
- `describeSchema` returns the converted/linked JSON schema, so completion and hover include resolved linked definitions (for example attributes of an entity defined in a linked schema). Single-schema registry resolution prefers `describeSchema` so named common types are preserved for hover/completion.
- `CedarSchemaEditor` resolves its `linkedSchemas` through the registry for async hover, linked-name completion, and linked validation: external declarations resolve to linked definitions in hover/completion docs, link failures map via `mapSchemaLinkDiagnostics` (current-schema positions/targets; linked issues labeled `Linked schema #N (linkedSchemas[N-1])`), and incomplete linked sets emit warnings for unresolved external entity/action types. Symbol and static keyword hover are CST-backed; without `linkedSchemas`, validation/completion stay current-document-only.
- Policy/JSON quick-fix candidates are re-validated with the same linked schema set.
- The worker protocol (`validate-policy`, `validate-json`, `describe-schema`) accepts `linkedSchemas`; `CedarWorkerService.validatePolicy`, `validateJson`, and `describeSchema` accept and forward linked schemas, including them in request payloads and cache keys only when present. Schema-intelligence cache/loading keys include all linked schemas and re-prime when the linked set changes; resolved registry sets are keyed by the ordered schema content.
- `useStableSchemas` (internal, not exported) stabilizes inline linked-schema arrays by schema type/content so reconstructing a fresh array on every render does not trigger redundant validation; content changes are still picked up.
- **Programmatic API:** `useCedar()` exposes `linkSchemas(schemas: SchemaInput[])` and `schemaCompleteness(schema: SchemaInput)`, and `validate(policy, schema?, linkedSchemas?)` now accepts a `SchemaInput` (string, `cedarJson`, or `cedarFormat`) plus optional linked schemas; `validate` runs through `CedarClient` and the registry. `CedarSchemaLinkResult` and `CedarSchemaCompletenessResult` include `issues?: CedarSchemaLinkIssue[]` on failure (one issue per error with `message`, optional `help`, `target`, schema index, and line/column range). The worker protocol adds `link-schemas` and `schema-completeness`; `CedarWorkerService` adds `linkSchemas`/`schemaCompleteness`, and the handlers call `cedarWasm.linkSchemas`/`schemaCompleteness`, mapping failures to error strings plus `issues` and returning the linked JSON schema plus completeness/external entity and action lists. Link-issue/editor mapping now lives in `src/core/link-issues.ts` (`mapLinkIssues`, `mapLinkDiagnostics`, `linkIssuesToDiagnostics`); worker resolution/link handlers remain in `src/workers/schema-linking.ts` (`resolvePolicySchema`, `resolveJsonSchema`, `resolvePolicySchemas`, `resolveJsonSchemas`, `linkErrorDiagnostics`, `handleLinkSchemas`, `handleSchemaCompleteness`, `setSchemaLinkingWasm`); the worker sets linking WASM on init, and existing validate/describe/linkedSchemas behavior is unchanged.
- **Standalone linking API:** `src/api.ts` exports `linkSchemas(schemas, options)` and `schemaCompleteness(schema, options)` for non-React consumers (from the root and `./core`). `CedarStandaloneOptions` is `{ client: CedarClient }`; the functions delegate to `CedarClient.linkSchemas`/`schemaCompleteness`, so calls share the client's worker initialization and `SchemaRegistry` cache with linked validation/completion. They fail open with `{ success: false, errors }`, and operation failures include `issues` when Cedar reports them. Create one `CedarClient` and reuse it for repeated calls, then `dispose()` it when done.

```ts
import { CedarClient, linkSchemas, schemaCompleteness } from '@gomodb/cedar-monaco-editor/core';

const client = new CedarClient({ workerFactory });
try {
  const linked = await linkSchemas([primarySchema, linkedSchema], { client });
  const completeness = await schemaCompleteness(primarySchema, { client });
} finally {
  client.dispose();
}
```

**Limits**

- Public linking/completeness are available through `useCedar().linkSchemas`/`schemaCompleteness`, the standalone exports `linkSchemas`/`schemaCompleteness` (root and `./core`), and `CedarClient`/`SchemaRegistry`; result types and `CedarSchemaLinkIssue` are exported from the root and `./core`. `CedarSchemaEditor` uses `linkedSchemas` for symbol hover, linked-name completion, and linked validation/incomplete-external warnings; without `linkedSchemas`, validation/completion remain current-document-only. Symbol and static keyword hover, annotation-argument detection, and JSON hover string access are CST/AST-backed; no legacy lex helpers remain. External declarations can also be resolved when schemas are passed via `linkedSchemas` to `CedarPolicyEditor`/`CedarJsonEditor`, or through `useCedar().validate` with linked schemas.
- Unresolved externals still produce Cedar's incomplete-schema error, and schema-aware completion/hover degrades when linking fails.
- Link diagnostics map to policy/JSON symbol references only when the error names an entity/action target; parse-style errors remain 1:1 in the editor, with structured schema positions in `issues`. JSON quick fixes are fully AST-derived for truncated closers/quotes and missing commas; schema quick fixes cover EOF fixes and inner missing semicolons before `}`/declaration tokens; JSON tag values of primitive types still have no value completion (record/enum tags complete keys/entity refs/enum ids); entities-mode hover on `tags` keys/values shows **Entity tags** with the declared tags type; JSON hover covers entities/context attributes, UID type/enum values, entity tags, and schema-mode structural key/type docs only (plain JSON hover remains absent); schema enum value completion is still absent; policy expression type inference covers operators, `has`/`is`, `if`/then/else, sets, records, extension calls/methods, entity attributes/UIDs, and `context`; extension, set, and entity tag methods are completed/hovered after arbitrary receivers, nested entity-typed attribute paths resolve, and unknown or mixed types yield no methods; operators and extension functions are offered only in policy expression contexts; annotation arguments remain a free-form `""` placeholder because Cedar declares no annotation value sets; action UID string completion inserts ids only within the already-typed action type (no type-prefix rewriting).

### CedarClient and SchemaRegistry

Framework-neutral exports added in the unreleased follow-up and exposed from both the root and the `./core` subpath. `CedarClient` owns one `CedarWorkerService` plus a content-addressed `SchemaRegistry`; `CedarProvider` creates one internally and exposes `client`/`schemas` to its editors and `useCedar`. Use `CedarClient` outside React; the standalone `linkSchemas`/`schemaCompleteness` helpers take a shared client (`{ client }`) and reuse its worker/registry.

```ts
import { CedarClient } from '@gomodb/cedar-monaco-editor/core';

const client = new CedarClient({ workerFactory, initTimeoutMs: 10_000, requestTimeoutMs: 10_000, schemaCacheSize: 32 });
const ready = await client.connect();
const primaryId = client.schemas.register({ type: 'cedarFormat', value: primarySchema }, 'primary');
const linkedId = client.schemas.register({ type: 'cedarFormat', value: linkedSchema }, 'linked');
const resolved = await client.resolveSchemaById(primaryId, [linkedId]);
const diagnostics = await client.validatePolicy(policy, primarySchema, [linkedSchema]);
client.dispose();
```

- **`CedarClient`** — `service`, `schemas`, `connect()`, `getSnapshot()`, `subscribe()`, `retry()`, `dispose()`, `resolveSchema(primary, linked?)`, `resolveSchemaById(primaryId, linkedIds?)`, `linkSchemas(schemas)`, `schemaCompleteness(schema)`, `validatePolicy(policy, schema?, linkedSchemas?)`, `formatPolicy(policy)`, `validateSchema(text, linkedSchemas?)`, and `validateJson(mode, content, schema?, linkedSchemas?)`. `retry()` returns `Promise<boolean>` and, when the worker is not ready, invalidates cached schema resolutions before restarting so linked operations re-link through the fresh worker. `linkSchemas`/`schemaCompleteness` use the shared worker and registry cache (single-schema conversion preserves common types; multi-schema linking merges source common types best-effort). Linked validation resolves/caches through the registry and sends the merged linked JSON to the worker. `validateSchema(text, linkedSchemas?)` resolves/caches the linked set, maps link failures via `mapSchemaLinkDiagnostics`, and emits incomplete-external warnings anchored to matching namespace-qualified declarations using the lexer-based locator (regex/line-1 fallback); without `linkedSchemas`, it delegates to current-document `validateSchema`. `CedarClientOptions` is `{ workerFactory, initTimeoutMs?, requestTimeoutMs?, schemaCacheSize? }`.
- **`SchemaRegistry`** — `register(input, id?)`, `update(id, input)`, `unregister(id)`, `get(id)`, `clear()`, `invalidate(key?)`, `resolve(primary, linked?)`, `peek(primary, linked?)`, `resolveById(primaryId, linkedIds?)`, `peekById(primaryId, linkedIds?)`. Options are `{ link, describe?, maxCache? }` (default cache 32). `ResolvedSchemaSet` carries `key`, `model`, `schema`, `complete?`, `externalEntityTypes`, `externalActions`, `errors`, and `issues`.
- **Resolution behavior:** single-schema sets convert through `describeSchema` so common types are preserved; multi-schema sets link with `cedarWasm.linkSchemas` and merge source `commonTypes` back into the linked JSON best-effort. `SchemaRegistry` is content-addressed and invalidates cached sets when inputs change or `invalidate()`/`clear()` is called; an in-flight resolution cannot republish itself after invalidation.

### useCedar

Worker-backed hook for programmatic Cedar operations: validation (including linked schemas), formatting, parsing, schema linking, and schema completeness. It must be used inside [`CedarProvider`](#cedarprovider) (otherwise it throws) and shares the provider's single `CedarClient`/worker/registry with the editors. `validate` runs through `CedarClient.validatePolicy` (registry-cached linked resolution and merged linked JSON); `linkSchemas`/`schemaCompleteness` delegate to `CedarClient.linkSchemas`/`schemaCompleteness` and share the same worker/registry cache. The hook's return shape is unchanged in the follow-up; the provider runtime exposes `client`/`schemas` to editors and hooks.

```tsx
const {
  validate,
  format,
  parse,
  linkSchemas,
  schemaCompleteness,
  cedarVersion,
  isReady,
  error,
  retry,
} = useCedar();
```

`useCedar` connects the provider's worker on mount. All operations are **asynchronous** and resolve after the worker replies; if the worker cannot initialize, they fail open with error results (`{ success: false, errors: [...] }`) and `error` is set to an `Error`. `error` resets to `null` once initialization succeeds or when `retry()` starts a fresh worker. If the shared worker fails or times out, call `retry()` to recover without remounting `CedarProvider`; `retry()` terminates the old worker, fails open its pending work, clears the error, invalidates cached schema resolutions, and starts a fresh worker.

Result types exported from the package root: `CedarHookValidationResult` (`{ success: boolean; errors: string[] }`, used by `validate` and `parse`) and `CedarHookFormatResult` (`{ success: boolean; formatted: string }`, used by `format`), both new in 0.6.0; plus `CedarSchemaLinkResult` (`{ success: boolean; schema?: Record<string, unknown>; complete?: boolean; externalEntityTypes?: string[]; externalActions?: string[]; errors: string[]; issues?: CedarSchemaLinkIssue[] }`, used by `linkSchemas`), `CedarSchemaCompletenessResult` (`{ success: boolean; complete?: boolean; externalEntityTypes?: string[]; externalActions?: string[]; errors: string[]; issues?: CedarSchemaLinkIssue[] }`, used by `schemaCompleteness`), `CedarSchemaLinkIssue`, and `CedarStandaloneOptions`, exported from the root in the unreleased follow-up.

| Return | Type | Description |
| --- | --- | --- |
| `isReady` | `boolean` | `true` once the shared Cedar worker has initialized |
| `error` | `Error \| null` | Worker initialization error, or `null` while loading/after success |
| `cedarVersion` | `string` | Version string reported by the loaded Cedar WASM |
| `validate` | `(policy: string, schema?: SchemaInput, linkedSchemas?: SchemaInput[]) => Promise<CedarHookValidationResult>` | Validate a policy in the worker against an optional `SchemaInput` (string, `cedarJson`, or `cedarFormat`) plus optional linked schemas |
| `format` | `(policy: string) => Promise<CedarHookFormatResult>` | Format a Cedar policy in the worker; returns the input unchanged on failure |
| `parse` | `(policy: string) => Promise<CedarHookValidationResult>` | Parse a policy and check for syntax errors |
| `linkSchemas` | `(schemas: SchemaInput[]) => Promise<CedarSchemaLinkResult>` | Link schemas into one Cedar JSON schema; returns the linked `schema`, `complete` flag, external entity/action lists, and error strings plus structured `issues` on failure |
| `schemaCompleteness` | `(schema: SchemaInput) => Promise<CedarSchemaCompletenessResult>` | Report whether a schema is complete, plus external entity/action lists and error strings plus structured `issues` on failure |
| `retry` | `() => Promise<boolean>` | Retry a failed or timed-out shared worker: invalidate cached schema resolutions, terminate/detach the old worker, fail open its pending work, clear the error/version, and start a fresh worker. Resolves `true` when the worker is ready, `false` if the provider's service was disposed, and immediately `true` if a worker is already ready (no-op). |

```tsx
const { validate, linkSchemas, schemaCompleteness, isReady, error, retry } = useCedar();

async function check(policy: string) {
  const linked = await linkSchemas([primarySchema, folderSchema]);
  if (!linked.success) return linked.errors;
  const completeness = await schemaCompleteness(primarySchema);
  if (!completeness.complete) {
    console.log(completeness.externalEntityTypes, completeness.externalActions);
  }
  const result = await validate(policy, primarySchema, [folderSchema]);
  if (result.success) return 'ok';
  if (error) await retry();
  return result.errors;
}
```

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

Registers the `cedar` and `cedarschema` Monaco languages and tokenizers. `CedarProvider` does this automatically for its `monaco` instance, so calling this directly is optional. It accepts the same [`MonacoApi`](#monacoapi) subset.

```ts
import { registerCedarLanguages } from '@gomodb/cedar-monaco-editor';

registerCedarLanguages(monaco);
```

## Bundler Configuration

The primary example app and browser E2E suite are built and tested with Vite 8.4.5 (Rolldown) and `monaco-editor` 0.58's tree-shakeable entry points. Vite 8 resolves the explicit `@cedar-policy/cedar-wasm/web` entry used by the Cedar worker and handles the `.wasm` asset natively, so `vite-plugin-wasm`, `vite-plugin-top-level-await`, and `worker.plugins` are no longer needed. Next.js 16 App Router/Turbopack and Webpack 5 smoke fixtures are also tested; see [Framework Coverage](#framework-coverage).

### Vite

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Deduplicate when consuming the package through a workspace link or a
    // local file: alias (for example the repo's examples/basic app).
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
- The library build externalizes `monaco-editor` and its tree-shakeable subpaths; the library and worker builds externalize `@cedar-policy/cedar-wasm` and `@cedar-policy/cedar-wasm/web`, so your app's Vite build resolves and bundles one copy of each.
- Keep `optimizeDeps.include` in sync with the tree-shakeable Monaco imports. Listing the root `monaco-editor` entry there pre-bundles every language definition; the three subpaths above pre-bundle only what the example uses.
- The `resolve.dedupe` entry matters when the package is consumed through a workspace link (`workspace:*`, as `examples/basic` uses) or a local `file:` alias: the app and the repository root can each provide `monaco-editor` and React, and Vite would otherwise bundle two copies. Deduplicating `monaco-editor`, `react`, and `react-dom` makes the app and the package share one instance.

### Monaco 0.58 bundle profile

`monaco-editor` 0.58 exposes subpath exports. The example imports only `monaco-editor/editor`, `monaco-editor/features/register.all`, and `monaco-editor/languages/features/json/register` (see [Setup](#setup)); the package never imports Monaco itself. Importing the root `monaco-editor` entry pulls in every language definition plus the TypeScript, CSS, and HTML language services and workers.

Measured on the example production build (`examples/basic/dist`):

| Setup | Files | Raw | Gzip |
| --- | --- | --- | --- |
| `monaco-editor` 0.52.2 baseline (historical two-page example) | 99 | 8.69 MiB | 2.61 MiB |
| `monaco-editor` 0.58, root entry (historical two-page example) | 104 | 18.17 MiB | 4.74 MiB |
| `monaco-editor` 0.58, tree-shaken (current two-page example, unified worker) | 13 | 9.59 MiB | 2.84 MiB |

Historical note: an earlier 0.5.0 build that temporarily included a third fallback demo page and per-editor Cedar workers measured 27 files / 9.46 MiB raw / 2.81 MiB gzip, with initial editor assets around 1.07 MiB gzip versus about 0.89 MiB for 0.52.2 (fallback-entry preload plus Monaco 0.58 growth). That fallback page and the per-editor workers were removed in the `CedarProvider`/unified-worker architecture; the current example is back to two pages (`index.html` + `activity.html`) with one shared `cedar.worker`, and its production HTML preloads only the Monaco chunk and CSS (no fallback entry).

`pnpm check:bundle` inspects `examples/basic/dist` after the example build: it reports the total file count, raw size, and gzip size; requires the `editor`, `json`, and `cedar` worker bundles; rejects unexpected `ts`, `css`, or `html` workers (or any other unexpected worker); and enforces a budget of 12 MiB raw / 3.2 MiB gzip. CI runs it on the React 19 leg after the example build.

Importing individual editor features instead of `monaco-editor/features/register.all` did not reduce total bundle size while the JSON language feature is installed (the JSON mode pulls in many editor contributions anyway) and makes command palette/format behavior fragile. The all-features entry is the intended setup; the large savings come from omitting the other language definitions and their workers.

Deferring `monaco-editor/languages/features/json/register` was evaluated and not adopted: Monaco 0.58 already lazy-loads `jsonMode` and `json.worker` when the JSON tab opens, and additionally lazy-registering the JSON feature saved only ~0.3–0.7 KiB initially (and nothing in the deployed total) while requiring blocking editor creation because late registration does not work. The static JSON register plus `monaco-editor/features/register.all` setup is retained; the example disables Monaco's JSON diagnostics so the Cedar worker is the sole source of JSON markers.

### Cedar WASM loading

The shared Cedar worker loads `@cedar-policy/cedar-wasm/web` and awaits its default initializer (`await mod.default()`); you do not need to import the `/web` entry yourself, and neither editors nor `useCedar` load WASM on the main thread. The `/web` entry is required for Vite 8/Rolldown production builds: the default `@cedar-policy/cedar-wasm` ESM entry initializes WASM through import side effects, but its `sideEffects` field only lists `./snippets/*`, so Rolldown can tree-shake the default entry out of a production bundle. Importing `/web` and awaiting initialization explicitly keeps Cedar WASM reachable and initialized before the worker reports `ready: true`. The production E2E suite (`pnpm test:e2e:prod`) asserts that diagnostics come from real Cedar WASM (not a "Cedar wasm not initialized" fallback).

### Next.js with App Router and Turbopack

The Next.js fixture at [`examples/frameworks/nextjs`](./examples/frameworks/nextjs) uses Next.js 16.5.3 App Router with Turbopack and React 19.3.1. It is built with `next build` (Turbopack) and served with `next start` for the framework smoke E2E.

- **Client boundary:** `app/page.tsx` is a client component that loads `components/EditorShell` through `next/dynamic(..., { ssr: false, loading: ... })`. Keep Monaco, `self.MonacoEnvironment`, and worker creation behind a client-only boundary like this; do not import Monaco in a server component.
- **Workers:** `EditorShell` imports the tree-shaken Monaco entries, sets `self.MonacoEnvironment.getWorker` with `new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url))` (and the JSON worker for `label === 'json'`), and creates the Cedar worker with `new Worker(new URL('@gomodb/cedar-monaco-editor/workers/cedar.worker', import.meta.url))`.
- **Workspace root:** `next.config.ts` sets `reactStrictMode: true` plus `outputFileTracingRoot` and `turbopack.root` to the pnpm workspace root so Next traces the workspace-linked package, Monaco, and Cedar WASM across the fixture.

```tsx
// app/page.tsx (client component)
'use client';
import dynamic from 'next/dynamic';

const EditorShell = dynamic(() => import('../components/EditorShell'), {
  ssr: false,
  loading: () => <p>Loading editor…</p>,
});
```

No Next-specific WASM plugin is required: the Cedar worker resolves its `.wasm` asset through `new URL(..., import.meta.url)` and Turbopack emits it.

### Webpack 5

Webpack 5 is tested with the fixture at [`examples/frameworks/webpack`](./examples/frameworks/webpack): Webpack 5.114.2, `swc-loader` + `@swc/core` 1.16.32, `css-loader`/`style-loader`, and a production build served by [`scripts/serve-static.mjs`](./scripts/serve-static.mjs).

- Import the tree-shaken Monaco entries and JSON feature, set `self.MonacoEnvironment` with `new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url))` / the JSON worker, and create the Cedar worker with `new Worker(new URL('@gomodb/cedar-monaco-editor/workers/cedar.worker', import.meta.url))`.
- Worker chunks and the Cedar `.wasm` asset are emitted into `dist/`; the fixture sets `output.publicPath: '/dist/'` (served by the static server) and handles `.wasm` with `asset/resource`.
- Set `optimization.concatenateModules: false` for this production build: scope hoisting with Webpack/Terser and `monaco-editor` 0.58 can otherwise fail during module initialization with `Cannot read properties of undefined (reading 'getJSONSchema')`. The fixture is a smoke app, not a size benchmark.
- Webpack may print a `Critical dependency: the request of a dependency is an expression` warning for the Cedar worker's dynamic WASM URL resolution. It is expected for this fixture; the production bundle still initializes WASM and passes the framework smoke test.
- Webpack must respect the `monaco-editor` 0.58 `exports` map. Verify worker creation and WASM initialization in your production bundle.

## Framework Coverage

Two production smoke fixtures verify the built package outside the primary Vite example:

| Fixture | Toolchain | Production server |
| --- | --- | --- |
| [`examples/frameworks/nextjs`](./examples/frameworks/nextjs) | Next.js 16.5.3 App Router + Turbopack, React 19.3.1 | `next start`, port 5301 |
| [`examples/frameworks/webpack`](./examples/frameworks/webpack) | Webpack 5.114.2 + `swc-loader`, production bundle | `scripts/serve-static.mjs`, port 5302 |

Root scripts:

```bash
pnpm framework:typecheck   # typecheck both framework fixtures
pnpm framework:build       # next build (Turbopack) + Webpack production build
pnpm test:e2e:frameworks   # framework smoke E2E (requires pnpm build + framework:build)
```

- `playwright.frameworks.config.ts` defines `nextjs` (port 5301, `next start`) and `webpack` (port 5302, static server) projects, each with its own `webServer` and Chromium. `e2e/frameworks/smoke.spec.ts` runs one shared smoke test per project: Monaco renders, the initial diagnostics show `No issues found.`, at least one Web Worker starts, and pasting an invalid policy produces Cedar worker diagnostics and a squiggle. The suite runs **2 tests** (one per project).
- Both fixtures consume the local package via `workspace:*`; the root `pnpm install` includes them.
- CI's main React 19.3.1 leg runs `pnpm framework:build` and `pnpm framework:typecheck` after the package/example build and `pnpm check:bundle`, and runs `pnpm test:e2e:frameworks` after installing Chromium and before the dev E2E suite. The React 19.2.0 minimum job does not run framework fixtures (they pin React 19.3.1).
- Cross-browser production smoke is covered (see [Cross-browser Coverage](#cross-browser-coverage)); P1 is complete and released in 0.6.0.

## Cross-browser Coverage

Cross-browser production smoke coverage (new in 0.6.0; part of P1) runs the existing production smoke suite (`e2e/production`, 2 tests) in Firefox and WebKit against `vite preview` of `examples/basic`:

| Browser/project | Engine | Coverage |
| --- | --- | --- |
| Chromium | Chromium | Full matrix: 35 dev E2E + 2 framework E2E + 2 production E2E |
| Firefox | Playwright Desktop Firefox | 2 production smoke tests |
| WebKit | Playwright Desktop Safari (WebKit) | 2 production smoke tests |

The cross-browser production suite is **4 tests** (2 Firefox + 2 WebKit): the production main page (real Monaco + bundled Cedar worker/WASM diagnostics) and the production React 19.2 `<Activity>` hide/show flow. Together with Chromium's suites, the repository has **43 Playwright tests** (35 dev + 2 framework + 2 production + 4 cross-browser).

```bash
pnpm build
pnpm --dir examples/basic build
pnpm exec playwright install firefox webkit   # CI: --with-deps firefox webkit
pnpm test:e2e:cross-browser                  # Firefox 2 + WebKit 2
```

- **Config:** `playwright.cross-browser.config.ts` reuses `e2e/production` with `firefox` (Desktop Firefox) and `webkit` (Desktop Safari) projects, serving `vite preview` of `examples/basic` on `127.0.0.1:5201`, outputting to `test-results-cross-browser`. Root script: `test:e2e:cross-browser`.
- **CI:** a dedicated `cross-browser` job (ubuntu-latest, 20-minute timeout) runs checkout, pnpm setup, `pnpm install --frozen-lockfile`, root build, example build, Playwright browser cache, `pnpm exec playwright install --with-deps firefox webkit`, and `pnpm test:e2e:cross-browser`. Chromium remains the full matrix in the main React 19.3.1 job (framework E2E 2 + dev E2E 19 + production E2E 2); the cross-browser job adds Firefox 2 + WebKit 2 = 4.
- **Verification status:** Firefox production smoke plus WebKit production smoke in the Playwright v1.66.1 Ubuntu container were verified locally (2 passed each). Running WebKit directly on this Arch host still requires `libgtk-4`/`libicu74`/`libxml2`; CI installs them with `--with-deps` before running the same 4 tests.
- **Scope/limits:** cross-browser coverage is production smoke only — the full 35-test dev suite, 2 framework tests, and 2 Chromium production tests remain Chromium-only. Playwright WebKit approximates Safari; it is not a real Safari/iOS test. Coverage is Linux CI only (no Windows/macOS-specific browser coverage).
- **P1 status:** P1 is complete and released in 0.6.0.

## Upgrading to 0.6.0

0.6.0 is a minor release with no breaking changes from 0.5.1, and no migration steps are required. It adds:

- **New root exports:** `CedarEditorHandle` (imperative editor handle) and the hook result types `CedarHookValidationResult` and `CedarHookFormatResult`.
- **New optional editor props:** shared `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, and `errorText`; `ref` (React 19 ref-as-prop) exposing `CedarEditorHandle` (`focus`, `layout`, `getEditor`, `getModel`, `format`); typed `options`; and `schemaIntelligence` / `quickFixes` (both default `true`) on the editors that support them.
- **Schema-aware editing:** policy completions/hover, JSON completion, and Cedar schema completions plus keyword/type hover (policy-only quick fixes are also verified through the Cedar worker).
- **Tooling and coverage:** Next.js 16 App Router/Turbopack and Webpack 5 production smoke fixtures, plus Firefox/WebKit cross-browser production smoke (Chromium retains the full matrix).
- **Package validation and tests:** 74 unit tests, 27 Playwright tests across 3 CI jobs, and a 35-file package tarball.

See [CHANGELOG.md](./CHANGELOG.md) for the complete 0.6.0 notes. Users upgrading from 0.5.0 should read this section and [Upgrading to 0.5.1](#upgrading-to-051); the [Upgrading to 0.5.0](#upgrading-to-050) notes remain historical.

## Upgrading to 0.5.1

0.5.1 is a minor release with no breaking public API changes from 0.5.0:

- Added `useCedar().retry()` and `CedarWorkerService.retry()` to recover from a failed or timed-out shared worker without remounting `CedarProvider`; failures remain sticky until `retry()` is called or the provider is remounted.
- Declaration files now use explicit `.js` relative specifiers, fixing TypeScript `moduleResolution: "node16"`/`"nodenext"` resolution; bundler resolution was unchanged.
- Added package validation (`pnpm check:publint`, `pnpm check:types`, `pnpm check:consumer`), a React 19.2.0 minimum CI job, and `CHANGELOG.md` in the published tarball (25 files).
- CI and publishing use `actions/checkout@v7` and `pnpm/setup@v3` (Node 24 + pnpm + store cache).

See [CHANGELOG.md](./CHANGELOG.md) for details.

## Upgrading to 0.5.0

These notes cover the upstream 0.5.0 line that this fork is based on. If you are moving from the upstream package, follow [Migrating from the upstream package](#migrating-from-the-upstream-package) first.

Version 0.5.0 is a breaking release: it requires React 19.2+, is ESM-only, moves to `monaco-editor` ^0.58.0 and `@cedar-policy/cedar-wasm` ^4.16.0, and replaces global configuration/per-editor workers with `CedarProvider` and one shared unified `cedar.worker`.

1. **Migrate CommonJS consumers to ESM (breaking).** 0.5.0 no longer ships a CommonJS build or a `require` export. `require('@gomodb/cedar-monaco-editor')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`; switch to ESM `import` (native Node ESM or an ESM-aware bundler such as Vite). See [Module Formats](#module-formats).
2. **Upgrade React to 19.2+ (breaking).** `react` and `react-dom` peer ranges are now `^19.2.0`; React 18 and React 19.0/19.1 are no longer supported. Upgrade React to 19.2 or newer; the Activity example imports `<Activity>` directly and the React 18 fallback/availability probing is removed.
3. **Upgrade Cedar WASM.** Update `@cedar-policy/cedar-wasm` to `^4.16.0` in your app. The peer range is now `^4.16.0`; 4.16.0 fixes GHSA-c33x-vcv4-vg3g.
4. **Upgrade Monaco.** Update `monaco-editor` to `^0.58.0` and adopt its tree-shakeable imports: `monaco-editor/editor`, `monaco-editor/features/register.all`, and `monaco-editor/languages/features/json/register` (see [Setup](#setup)). Importing the root `monaco-editor` entry still works, but it bundles every language definition plus the TypeScript/CSS/HTML services and workers.
5. **Update Monaco worker imports.** `monaco-editor` 0.58 exposes worker files through package subpath exports:
   - `monaco-editor/esm/vs/editor/editor.worker?worker` → `monaco-editor/editor/editor.worker?worker`
   - `monaco-editor/esm/vs/language/json/json.worker?worker` → `monaco-editor/languages/features/json/json.worker?worker`
6. **Replace `configureCedarEditors` and three Cedar workers with `CedarProvider` and one `cedar.worker`.** The global setup function, `CedarMonacoConfig`, the three per-editor factories, and the dynamic Monaco fallback are removed. Import `@gomodb/cedar-monaco-editor/workers/cedar.worker?worker`, wrap your client tree in `<CedarProvider monaco={monaco} workerFactory={() => new CedarWorker()}>`, and remove `policyWorkerFactory`/`schemaWorkerFactory`/`jsonWorkerFactory` wiring. The package no longer loads Monaco; you always pass your local Monaco instance. See [Setup](#setup) and [`CedarProvider`](#cedarprovider).
7. **Update `useCedar` callers.** `useCedar` must be used under `CedarProvider`, is worker-backed, and its `validate`, `format`, and `parse` functions are now **async** (return Promises). It also exposes `isReady`, `cedarVersion`, and `error`. See [`useCedar`](#usecedar).
8. **Disable Monaco's JSON diagnostics.** `CedarJsonEditor` validation now comes from the shared Cedar worker; set `jsonDefaults.setDiagnosticsOptions({ validate: false })` (imported from `monaco-editor/languages/features/json/register`) so Monaco does not add a duplicate marker/squiggle. Monaco's JSON feature and `json.worker` still provide highlighting/completion/hover.
9. **Update typings and remove fallback assumptions.** `monaco` is now a required `CedarProvider` prop typed as [`MonacoApi`](#monacoapi); `CedarMonacoConfig` is gone, and `WorkerFactory`/`CedarProviderProps` are exported. There is no fallback loader when `monaco` is omitted — providing it is mandatory.

## Migrating from `@monaco-editor/react`

Version 0.4.0 replaced the `@monaco-editor/react` wrapper with a self-owned thin adapter around `monaco-editor` and added React 19 support; 0.5.0 moved to `CedarProvider` and a shared Cedar worker.

1. **Remove the wrapper.** Run `pnpm remove @monaco-editor/react` (or `npm uninstall @monaco-editor/react`) and remove `@monaco-editor/loader` too if you installed it directly. Neither package is a dependency or peer dependency anymore. Keep `monaco-editor` and `@cedar-policy/cedar-wasm` installed.
2. **Delete `loader.config(...)` calls.** The package no longer uses `@monaco-editor/loader`. You always pass your local Monaco instance to [`CedarProvider`](#cedarprovider); the editor adapter registers the Cedar languages and formatter before creating its first model.
3. **Configure local Monaco workers.** `@monaco-editor/react` could load Monaco from a CDN automatically. That no longer happens: Monaco is always your local `monaco-editor` dependency. Configure `self.MonacoEnvironment` for Monaco's editor and JSON workers as shown in [Setup](#setup).
4. **Wrap your app in `CedarProvider`.** Bundle the single `cedar.worker` and provide `monaco` + `workerFactory` at your app root; validation and formatting for all editors and `useCedar` share that worker. See [Setup](#setup).
5. **Upgrade React to 19.2+.** `react` and `react-dom` peer ranges are now `^19.2.0`; React 18 and React 19.0/19.1 are no longer supported. React 19.2+ is supported, including StrictMode and `<Activity>`.

## Example

A full working example is in [`examples/basic`](./examples/basic). It owns its Monaco setup in [`examples/basic/src/monaco.ts`](./examples/basic/src/monaco.ts) (tree-shakeable `monaco-editor/editor` + features + JSON feature, `jsonDefaults` validation disabled, Monaco editor/JSON workers, and one bundled `cedar.worker`), wraps the app in `<CedarProvider>` in `main.tsx` and `activity.tsx`, and runs with React 19.2+ and StrictMode. Its sample schemas exercise common types (`Profile` as an entity shape, `Ctx` as action context) with nested attributes (`address.city`, `meta.photo.file_size`), an enum entity (`Color enum ["red", "blue"]`), and `User` `tags: String` for the unreleased schema-intelligence follow-up; the defaults include the required nested fields (`DEFAULT_ENTITIES` `attrs.address.city`, `DEFAULT_CONTEXT` `meta.photo.file_size`) on both sample pages. The main page also has a **Linked Schemas** tab with **Policy**, **Entities**, and **Schema** views: a primary schema declares `App::Folder` as `external` and passes a linked schema defining `Folder` (`name: String`) through `linkedSchemas`; the initial policy validates cleanly and `resource.` completes `name`, linked JSON entities (`LINKED_ENTITIES`, including `parents: []`) validate, complete `attrs.name`, and support the JSON quick fix, and the Schema view edits a Cedar-format schema with `external entity Folder` plus the linked JSON `Folder` definition, with `Folder` hover resolving to its linked `name` attribute. It also includes a React 19.2 `<Activity>` demo at `examples/basic/activity.html` (served at `/activity.html`) that imports `<Activity>` directly from React. Both HTML pages are included in the example's two-page production build alongside `index.html` (the Linked Schemas tab is part of `index.html`). The example is a workspace package (`examples/basic`) that depends on this package via `workspace:*`; its `vite.config.ts` sets `resolve.dedupe: ['monaco-editor', 'react', 'react-dom']` so the app and the package share one copy of Monaco and React (see [Bundler Configuration](#bundler-configuration)).

The example consumes the local package build, so build the library first. `pnpm install` at the repository root installs both the root package and the example workspace:

```bash
# From the repository root
pnpm install
pnpm build

# Then run the example
pnpm --dir examples/basic typecheck
pnpm --dir examples/basic dev
```

The example also has a production build (`index.html` + `activity.html`) and a preview script; the production E2E suite runs against this output:

```bash
pnpm --dir examples/basic build
pnpm --dir examples/basic preview
```

After building, run `pnpm check:bundle` from the repository root to validate the emitted worker set and bundle-size budget (see [Testing](#testing)).

Framework smoke fixtures for Next.js 16 App Router/Turbopack and Webpack 5 live under [`examples/frameworks`](./examples/frameworks); see [Framework Coverage](#framework-coverage).

## Testing

The repository is developed and tested on Node 24 (CI) with pnpm 12.30.1+. Vitest 5.1.2 requires Node `^22.12.0 || ^24.0.0 || >=26.0.0`; Vite 8.4.5 alone supports `^20.19.0 || >=22.12.0`. Run `pnpm install` once at the repository root; the workspace install includes `examples/basic` and the Next.js/Webpack framework fixtures (see [Requirements](#requirements)).

```bash
pnpm test               # Vitest unit tests (179 tests; includes 0.6.0 P1 work, the schema-intelligence follow-up, the AST/CST + registry migration, and subpath entries)
pnpm test:coverage      # Same unit tests with v8 coverage and enforced thresholds (statements 82, branches 72, functions 87, lines 84)
pnpm typecheck          # TypeScript 6 check (tsc 6.0.3)
pnpm lint               # ESLint 10 flat config, zero warnings
pnpm lint:fix           # ESLint autofix
pnpm format:check       # Prettier check
pnpm format             # Prettier write
pnpm build              # Vite 8 library/worker builds + declarations
pnpm check:size         # root/core/react/worker library-size budgets (run after build)
pnpm check:package      # built ESM exports + SSR render
pnpm check:publint      # publint --strict package validation
pnpm check:types        # Are The Types Wrong (attw --pack . --profile esm-only)
pnpm check:consumer     # pack tarball + temporary consumer smoke test
pnpm framework:typecheck # Next.js + Webpack fixture typecheck
pnpm framework:build     # Next.js (Turbopack) + Webpack 5 production builds
pnpm test:e2e:frameworks # framework smoke E2E (requires pnpm build + framework:build)
pnpm test:e2e:cross-browser # Firefox 2 + WebKit 2 production smoke (requires build + example build)
```

`pnpm build` emits the three ESM library entries (`dist/cedar-monaco-editor.js`, `dist/core.js`, `dist/react.js`) and shared chunks under `dist/chunks/`, plus the single Cedar worker (`dist/workers/cedar.worker.js`) with Vite 8, and generates TypeScript declarations using `tsconfig.build.json`. That config extends `tsconfig.json` (which sets `rootDir: "src"`) and excludes `src/__tests__`, so test declarations are not published in `dist`.

The unreleased post-0.6.0 build on `main` is a chunked ESM library: the full root graph is 212.06 kB (50.25 kB gzip) across the entry and shared chunks, the `./core` graph is 38.27 kB (10.14 kB gzip), the `./react` graph is 211.75 kB (50.06 kB gzip), and the worker is 11.07 kB (3.38 kB gzip), alongside the TypeScript declarations. (Gzip figures sum the emitted chunks.) `pnpm pack` produces a 93-file tarball containing `dist` (including `dist/core.js`, `dist/react.js`, `dist/chunks/*`, and the declaration files), `README.md`, `CHANGELOG.md`, `LICENSE`, and `NOTICE`. The published **0.6.0** build was a single 68.43 kB (17.90 kB gzip) bundle with a 35-file tarball. The core graph includes the tolerant Cedar lexer for namespace-aware incomplete-external warning positions (the worker bundle is unchanged); the increase from 108.50 kB (27.19 kB gzip) is the tradeoff for dependency-free Cedar CST/AST and JSON AST parsers; the `./core` subpath lets non-React consumers avoid the React/editor-intelligence chunks, while the root barrel remains a full backward-compatible graph. Editor-specific provider registration keeps single-editor imports smaller: a temporary consumer build (peer dependencies external) measured `CedarPolicyEditor` at 97.51 kB / 23.86 kB gzip, `CedarSchemaEditor` at 78.40 kB / 19.60 kB gzip, and `CedarJsonEditor` at 61.59 kB / 16.97 kB gzip, versus 183.64 kB / 42.17 kB gzip for all three editors.

`pnpm check:package` imports the built root, `./core`, and `./react` entries, asserts the package is ESM-only (no `dist/cedar-monaco-editor.cjs` and no `require` export), checks the public exports (`CedarProvider`, editors, `useCedar`, `CedarClient`, `SchemaRegistry`, `linkSchemas`, `schemaCompleteness`, `registerCedarLanguages`, `VERSION`, plus the core/react split), verifies `VERSION` matches `package.json`, traverses the `./core` import graph to ensure no React/Monaco runtime dependency, and server-renders the editor placeholders (root and `./react`). CI runs the `Check built package ESM SSR` step after the package build on the React 19 leg.

The 179 unit tests (123 existing tests + 56 core-parser tests) cover the 0.6.0 P1 work plus the unreleased schema-intelligence follow-up, AST/CST + registry migration, and subpath entries: API/a11y tests for wrapper classes/ARIA/busy state/custom loading text, `readOnly`, `ariaLabel`, typed `options`, the `ref`/`CedarEditorHandle` API, and custom error text; smoke-test assertions for the public API and the `./core`/`./react` split; schema-model tests (6: namespaces, common types, enums, tags including structured `tagsType`, action groups, the follow-up common-type shape/context + nested-record resolver, namespace/root fallback, explicit action `memberOf` type semantics, external entity/action flags, and normalized `commonTypes`); the Cedar context scanner tests (6: scope/entity/action positions, nested paths, action refs, hover targets including entity EID `entity-eid`); schema-intelligence tests (11: policy completions including operators and extension functions, action-scoped attributes, nested attribute paths, extension-method completion/hover for extension-typed attributes and extension-function/chained extension-method results (nested calls, boolean/long no-method cases), exact-action-type action UID string completion, enum EID completion, enum value hover, extension-function hover, `hasTag`/`getTag` on tagged principal/resource entities, keyword fallback, external declaration labels, untagged suppression, broader expression-receiver inference (if/set/record/context/literal receivers, set methods, entity-typed attribute chains and tag methods), and expression result-type inference (operators, has, is, if, sets, records, context)); JSON context/intelligence tests (10: path tracking, context/entities/schema-mode completions, nested context/entity records, existing-key filtering, schema-mode entity/action name and action-id inference, schema keys including `external`, root-schema structural keys, root value inference, record/enum tag value completion, JSON entity/context/enum/tags hover, and schema-mode structural key/type hover); Cedar schema intelligence tests (9: keywords, types, declared names, multi-name declarations, namespace-aware action UID strings, namespace-qualified action refs, `@` annotation names and `@name(` argument placeholder, contexts, linked-name completion, keyword/type hover including CST comment suppression, types after `tags `, enum definition-string hover, symbol hover for entities/common types/namespaces/attributes/actions, and comment/annotation/unknown suppression); `schema-linking` tests (6: duplicate/parse error issue mapping, schema-editor link diagnostic mapping via `mapSchemaLinkDiagnostics`, editor diagnostic target mapping, and namespace-aware incomplete-external warning anchoring (duplicate short names, nested namespaces, multi-name lists, comments/strings)); worker-hooks tests (18, including service `linkSchemas`/`schemaCompleteness` success, failure `issues`, request timeout with late-response ignoring, consecutive-timeout worker auto-restart, and standalone shared-client worker/registry reuse and fail-open behavior); useCedar hook tests (8, including linked `validate`, `linkSchemas`, and `schemaCompleteness`); quick-fix tests (10, including entity/action typo replacement, trailing attribute-only edit, EOF semicolon/closer/quote insertion, trailing whitespace/comments, Cedar schema EOF semicolon/brace fixes, inner schema semicolon before `}`/declaration keywords, JSON closing-quote/bracket fixes including trailing backslash, JSON missing-comma fixes from JSON AST errors, AST-derived truncated JSON closers/strings (nested containers, mismatched-closer repairs and reverse mismatch, root-level stray-closer repair/removal verified by the worker, trailing line/block comment closers and removal candidate, brackets in line comments ignored), and rejection of unclear/unverified fixes); linked-schema-resolution tests (7: cached linked model lookup, single-schema hover resolution, timeout with background registry completion, Monaco cancellation-token stop for completion and hover, stale completion result drop, and current-document fallback after timeout); use-debounced-validation tests (3: superseded/in-flight cancellation resolves null, unmount cancellation, rejection fail-open); **core-cedar-ast tests (23: lexer spans/escapes/offset suppression, scope forms, UID kinds, expression precedence/literals/calls, incomplete UID prefixes, tree helpers, schema declarations/annotations/enums/tags/appliesTo/action refs, namespace/annotation context, malformed recovery, deterministic token-soup tolerance); core-json-ast tests (24: positioned/decoded AST, escapes/numbers, unclosed strings/keys/objects/arrays, trailing commas, missing commas/colons/values, mismatched closers, trailing comment state (`trailingComment`), depth guard, cursor paths/contexts/key/value positions, existing keys, UTF-16 offsets, malformed fuzz invariants); and core-schema-registry tests (9: registered link-once/caching/update, structured failures/unknown ids, common-type merge, single-schema completeness/external lists, transient inputs, shared client service/registry + validation/link/completeness caching, invalidation of in-flight resolution, worker retry invalidating cached link failures, and consecutive-timeout auto-restart invalidating cached link failures)**. The follow-up adds 105 unit tests since 0.6.0's 74. The 179 unit tests remain green, including annotation-argument completion, JSON hover, the extended AST-derived JSON closer/quote test (mismatched-closer repairs and reverse mismatch), and extended extension-method and mixed schema-attribute→extension-method chain assertions (existing schema-intelligence test). New coverage also covers request timeouts, consecutive-timeout worker auto-restart, retry cache invalidation, registry invalidation races, declaration-anchored external warnings, schema-editor hover cancellation, debounced-validation cancellation, component-level stale/unmount marker suppression, and editor-specific provider registration for policy, schema, and JSON editors. Linked-schema editor behavior is covered end-to-end by the E2E tests below; the JSON quick-fix E2E (11 tests) and targeted schema-hover + JSON-schema-intelligence + linked-schemas suites (1 + 7 + 7 = 15 tests) pass, covering JSON quick-fix candidates, schema-symbol hover, JSON/schema-mode hover, and linked completion/hover/validation, with single-schema registry resolution using `describeSchema` to preserve common types. Playwright coverage totals **43 tests**: 35 dev E2E (including 11 quick-fix tests: 6 policy + 3 Cedar schema + 2 Cedar JSON; a schema-symbol hover test; a JSON entity hover test; a Cedar JSON schema structural-key hover test; and 7 linked-schemas tests), 2 framework E2E (Next.js and Webpack 5), 2 Chromium production E2E, and 4 cross-browser production smoke tests (Firefox 2 + WebKit 2).

Package validation runs after `pnpm build`:

- `pnpm check:publint` (`publint --strict`) validates package exports, files, and entry points.
- `pnpm check:types` (`attw --pack . --profile esm-only`) checks the packed ESM types with Are The Types Wrong.
- `pnpm check:size` measures the built root/core/react/worker graphs (raw + gzip) and enforces budgets (root/react 220 kB raw / 52 kB gzip, core 42 kB / 11 kB, worker 13 kB / 4.5 kB).
- `pnpm check:consumer` packs the tarball, extracts it into a temporary consumer project with symlinked peers, and verifies the shipped files, SSR import of the root/`./core`/`./react` entries without Monaco, `workers/*` subpath resolution, and ESM-only `require()` rejection for all three library entries.

The main CI job and the publish workflow run these checks (publish runs them before `pnpm publish --no-git-checks`).

After building the example (`pnpm --dir examples/basic build`), `pnpm check:bundle` validates the tree-shaken Monaco output: it inspects `examples/basic/dist`, reports total file count/raw/gzip size, requires the `editor`, `json`, and `cedar` workers, rejects unexpected `ts`, `css`, `html`, or other workers, and enforces a 12 MiB raw / 3.2 MiB gzip budget. CI runs it on the React 19 leg after the example build.

### Linting and formatting

The repository uses ESLint 10's flat config (`eslint.config.js`, adapted from `cuiyu/web` with TanStack-specific rules omitted) and Prettier 3. `pnpm lint` runs `eslint . --max-warnings 0`; `pnpm lint:fix` applies ESLint autofixes; `pnpm format` rewrites files with Prettier and `pnpm format:check` verifies formatting without writing.

- Linting combines `@eslint/js` recommended, `typescript-eslint` recommended, `eslint-plugin-react-hooks` flat recommended, `simple-import-sort` for imports/exports, and `eslint-plugin-react-doctor`'s `recommended` config (566 rules). React Doctor is enabled globally in `eslint.config.js` and ordered before Prettier so formatting resolves last. No type-aware ESLint rules are enabled; `pnpm typecheck` (`tsc --noEmit`) owns type checking.
- `eslint-plugin-react-doctor` is pinned to exactly `0.9.23` as a devDependency; it is not shipped in the published package. Its license is Modified MIT (it adds prior-written-permission requirements for using the code as AI training/fine-tuning/evaluation data and for selling or offering a substantially derived hosted/managed service); this was reviewed and accepted for dev-only lint usage.
- `eslint-plugin-react-refresh` is scoped to `examples/basic/src/**`; the library entry exports components, hooks, constants, and types and is not a Fast Refresh boundary.
- `max-lines` (400) and `max-lines-per-function` (300) are warnings for production source only (tests and E2E are exempt). Because `pnpm lint` runs with `--max-warnings 0`, any new warning fails CI. Underscore-prefixed unused parameters/variables are allowed.
- Prettier uses `.prettierrc`: single quotes, semicolons, trailing commas (`all`), a 100-column print width, and always-parenthesized arrow parameters. `.prettierignore` excludes dependencies/build output, lockfiles, documentation (`*.md`), HTML, YAML, and `.vscode`.
- Formatting violations are also reported through `eslint-plugin-prettier` during `pnpm lint`, so CI's Lint step enforces them; `pnpm format:check` is a fast standalone local check.
- React Doctor findings fixed in the example/tests: stable diagnostic keys in `examples/basic/src/App.tsx` and `examples/basic/src/activity.tsx` (array-index keys removed), and an `async`/`await` click handler in the adapter test replacing a floating `.then`.
- `react-you-might-not-need-an-effect` was evaluated but is **not** introduced: it reported 5 false-positive errors in `MonacoEditor` (`no-adjust-state-on-prop-change`, `no-external-store-subscription`, `no-event-handler`) and overlaps effect rules already enforced by React Doctor. It is deferred and not part of v1.

### Browser E2E

Playwright tests live in [`e2e/`](./e2e). Chromium runs the dev, production, and framework suites; Firefox and WebKit run the production smoke suite. The dev and production suites start their own server through Playwright using the workspace pnpm scripts (`pnpm run dev` for the dev suite and `pnpm run preview` for the production suite); the framework suite starts each fixture's production server; the cross-browser suite runs `vite preview` of the example on port 5201:

- **Dev suite (`pnpm test:e2e`, 35 tests)** — `playwright.config.ts` runs the example's Vite dev server on `127.0.0.1:5199` serving `/` and `/activity.html`, and ignores `e2e/production/`. It covers the example main page (4 tests: real Monaco rendering, Policy/Schema/Entities/Context tabs on both sample pages, invalid-policy diagnostics, and invalid content/diagnostics surviving a tab round trip), the React 19.2 `<Activity>` demo, Format Document (`Shift+Alt+F`) policy formatting, the JSON editor's Cedar diagnostic, two schema-aware policy-editing tests (JSON schema completions; Cedar text schema completion via the worker), seven JSON/Cedar-schema intelligence tests (context keys, entity attributes from `uid.type`, Cedar JSON schema namespace keys, schema-mode entity/action/action-id inference, Cedar schema built-in types after `:`, JSON entity attribute/value hover, and Cedar JSON schema structural-key hover), six policy quick-fix tests (missing semicolon, entity typo, unfinished delimiters, attribute typo, unterminated string, trailing comment), three Cedar schema quick-fix tests (EOF semicolon, inner missing semicolon, unclosed braces), two Cedar JSON quick-fix tests (truncated JSON schema closer, missing comma), one schema-symbol hover test (`e2e/schema-hover.spec.ts`: entity, common type, and action hover from the current schema), and seven linked-schemas tests (`e2e/linked-schemas.spec.ts`: linked policy validation + `resource.name` completion; schema-editor hover resolving linked `Folder` to its `name` attribute; policy quick fix using linked schemas; linked JSON entities validation, `attrs.name` completion, and JSON quick fix; schema-editor incomplete-external warning; local schema completion fallback when linked resolution fails; schema quick fix using linked schemas). The follow-up expands existing assertions (including `hasTag` after `principal.` in the policy schema-completion test) and adds the schema/JSON quick-fix, schema-mode inference, JSON hover, schema-mode structural-key hover, schema-hover, and linked-schemas tests; nested policy completion (`principal.address.` → `city`, `context.meta.photo.` → `file_size`), enum EID completion (`App::Color::"` → `red`), nested JSON context (`meta.photo.` → `file_size`), and nested JSON entities (`address.` → `city`) are covered. Worker assertions verify the unified `/cedar.worker` and that the removed per-editor `cedar-policy`/`cedar-schema`/`cedar-json` workers never load. The JSON test asserts a single `.squiggly-error` marker (Monaco JSON diagnostics are disabled in `examples/basic/src/monaco.ts`) and that `editor.worker` + `json.worker` still load for Monaco while validation uses `cedar.worker`.
- **Production suite (`pnpm test:e2e:prod`, 2 tests)** — `playwright.prod.config.ts` runs `e2e/production/` against `vite preview` of `examples/basic/dist` on `127.0.0.1:5200`. It requires the example production build and covers the production main page (real bundled-worker Cedar diagnostics) and the production React 19.2 Activity hide/show flow; both assert the unified bundled `cedar.worker` and no legacy Cedar workers.
- **Framework suite (`pnpm test:e2e:frameworks`, 2 tests)** — `playwright.frameworks.config.ts` runs `e2e/frameworks/smoke.spec.ts` once per project: `nextjs` on `127.0.0.1:5301` (`next start` of the Next.js 16 App Router/Turbopack build) and `webpack` on `127.0.0.1:5302` (static server for the Webpack 5 production build). Each run asserts Monaco renders, initial diagnostics show `No issues found.`, at least one Web Worker starts, and an invalid policy produces Cedar worker diagnostics plus a squiggle. See [Framework Coverage](#framework-coverage).
- **Cross-browser suite (`pnpm test:e2e:cross-browser`, 4 tests)** — `playwright.cross-browser.config.ts` runs `e2e/production/` (2 tests) in Firefox and WebKit against `vite preview` of `examples/basic` on `127.0.0.1:5201`. It covers production main-page diagnostics from the bundled Cedar worker/WASM and the production React 19.2 Activity hide/show flow in both browsers. See [Cross-browser Coverage](#cross-browser-coverage).

The Activity demo at `examples/basic/activity.html` hides and shows the policy editor inside React 19.2's `<Activity>` (imported directly from `react`; there is no availability probing or React 18 fallback). Hiding runs editor effect cleanups (disposing the Monaco editor/model) while the provider-owned shared Cedar worker remains available; showing recreates the editor and recomputes diagnostics from the same worker. The invalid policy and its validation errors survive the round trip. Activity unit and E2E tests run unconditionally; nothing is skipped.

Make sure the workspace is installed and the library is built (see [Example](#example)), and install the Playwright browsers you need (Chromium for dev/production/framework, Firefox and WebKit for cross-browser). The production and cross-browser suites additionally need the example production build; the framework suite needs both framework fixture production builds:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm exec playwright install --with-deps chromium   # or run with PLAYWRIGHT_CHANNEL=chrome to use system Chrome

pnpm test:e2e                     # dev suite (no example production build needed)

pnpm --dir examples/basic build
pnpm check:bundle                 # validate emitted workers + bundle budget
pnpm test:e2e:prod                # production suite (preview build)

pnpm framework:build              # Next.js + Webpack 5 production fixture builds
pnpm framework:typecheck          # fixture TypeScript checks
pnpm test:e2e:frameworks          # framework smoke suite (2 tests)

pnpm exec playwright install firefox webkit   # CI: --with-deps firefox webkit
pnpm test:e2e:cross-browser       # Firefox 2 + WebKit 2 production smoke
```

See `playwright.config.ts`, `playwright.prod.config.ts`, `playwright.frameworks.config.ts`, and `playwright.cross-browser.config.ts` for the browser and server setup. CI uses three jobs, all on Node 24 with `actions/checkout@v7`, `pnpm/setup@v3` (installs Node 24 and pnpm, caches the pnpm store), and `pnpm install --frozen-lockfile` (the workspace install covers `examples/basic` and the framework fixtures):

- **React 19 (main)** — React 19.3.1: unit tests with coverage (all 179 tests, no skips), `pnpm lint`, `pnpm build`, `pnpm check:size`, `pnpm check:package`, `pnpm check:publint`, `pnpm check:types`, `pnpm check:consumer`, `pnpm --dir examples/basic typecheck`, `pnpm --dir examples/basic build`, `pnpm check:bundle` (13 files / 9.59 MiB raw / 2.84 MiB gzip), `pnpm framework:build`, and `pnpm framework:typecheck`. It then installs bundled Chromium (`pnpm exec playwright install --with-deps chromium`) and runs `pnpm test:e2e:frameworks` (2 tests), `pnpm test:e2e` (35 tests), and `pnpm test:e2e:prod` (2 tests).
- **Cross-browser production smoke** — dedicated job: `pnpm install --frozen-lockfile`, `pnpm build`, example build, cached Playwright browsers, `pnpm exec playwright install --with-deps firefox webkit`, and `pnpm test:e2e:cross-browser` (4 tests: Firefox 2 + WebKit 2).
- **React 19.2.0 (minimum)** — installs React 19.2.0 via `pnpm add` overrides and runs unit tests (179), typecheck, build, `pnpm check:size`, `pnpm check:package`, example typecheck/build, and `pnpm check:bundle` (13 files / 9.42 MiB raw / 2.79 MiB gzip); no E2E or framework-fixture job on this leg (fixtures pin React 19.3.1).

## React Compiler compatibility

React Compiler is **not enabled** in the Vite build, the library output, or CI, and no compiler plugin/runtime dependency is shipped. The source is kept compatible so adopting it later is low-friction.

An audit with `oxc-transform-react` 0.156.0 (`reportDiagnostics`) reproduced three diagnostics in the original source: two `react-hooks/exhaustive-deps` suppression failures (inline schema dependencies in `CedarPolicyEditor` and `CedarJsonEditor`) and one `try`/`finally`-without-`catch` HIR-lowering failure in `MonacoEditor`. After the fixes, every component and hook under `src/` compiles with 0 diagnostics and emits compiler memoization output.

- `src/hooks/useStableSchema.ts` reconstructs `SchemaInput` from its primitive kind/value so inline schema objects keep a stable identity across renders; `CedarPolicyEditor` and `CedarJsonEditor` use it and no longer need `eslint-disable react-hooks/exhaustive-deps` suppressions (no `eslint-disable` directives remain in `src/`).
- `MonacoEditor` resets its external-value guard in a `catch` block and rethrows, then resets it on success, preserving the previous behavior without a `try`/`finally` that lacks a `catch`.
- Optional future work: add `oxc-transform-react` as a devDependency and run this compilation check in CI before enabling React Compiler for the build. Neither the audit tool nor a compiler plugin is part of the current dependency set or CI.

## Contributing

Contributions are welcome! Node `^22.12.0 || ^24.0.0 || >=26.0.0` and pnpm 12.30.1+ are required; CI uses Node 24 and pnpm 12.30.1 (see [Requirements](#requirements)). Run `pnpm install` at the repository root — the workspace install includes `examples/basic` and the Next.js/Webpack framework fixtures. Please:

1. Fork [gomodb/cedar-monaco-editor](https://github.com/gomodb/cedar-monaco-editor)
2. Create a feature branch
3. Make your changes
4. Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, and `pnpm test:coverage` (use `pnpm lint:fix`/`pnpm format` to auto-fix locally)
5. Run `pnpm build`, `pnpm check:size`, `pnpm check:package`, `pnpm check:publint`, `pnpm check:types`, and `pnpm check:consumer`
6. If you touched the example, run `pnpm --dir examples/basic typecheck` and `pnpm --dir examples/basic build`, then `pnpm check:bundle` from the repository root; root `lint`/`format:check` also cover the example sources
7. If you touched the framework fixtures, bundler/worker setup, or the built package, run `pnpm framework:typecheck` and `pnpm framework:build`, then `pnpm test:e2e:frameworks`
8. Run `pnpm test:e2e` if you touched the example, the provider, the Cedar worker/service, Monaco imports, or React 19.2 `<Activity>` behavior; also build the example and run `pnpm test:e2e:prod` if you touched the worker/WASM loading, build configuration, Monaco imports, or bundling (see [Testing](#testing))
9. If you touched production smoke behavior, worker/WASM loading, or browser compatibility, run `pnpm test:e2e:cross-browser` (install Firefox/WebKit with `pnpm exec playwright install firefox webkit` or `--with-deps`)
10. Submit a pull request

CI runs three jobs: the main React 19.3.1 leg (tests, lint, build, package/type/export/packed-consumer checks, example checks, bundle guard, framework build/typecheck, then framework, dev, and production Playwright E2E in Chromium), a dedicated cross-browser production-smoke job (Firefox 2 + WebKit 2), and a React 19.2.0 minimum-peer job (tests, typecheck, build, package check, example checks, and bundle guard; no E2E or framework fixtures).

## License

[Apache-2.0](./LICENSE)

This fork retains the upstream Apache-2.0 license and attribution. See [NOTICE](./NOTICE) for upstream attribution and fork modifications. Upstream project: [cedar-policy/cedar-monaco-editor](https://github.com/cedar-policy/cedar-monaco-editor). Fork: [gomodb/cedar-monaco-editor](https://github.com/gomodb/cedar-monaco-editor).
