# Changelog

Notable changes to `@gomodb/cedar-monaco-editor`.

## Unreleased

### Added

- `CedarJsonEditor` schema mode now links the edited JSON schema with `linkedSchemas`. External entity and action definitions resolve through the linked schema for validation and hover; link errors are reported; and unresolved externals produce incomplete-schema warnings anchored to their declarations. Schema-mode completion stays current-document-only, so a linked-only declaration must be marked `external` in the current schema before it can be referenced.
- `CedarClient.validateJson` in schema mode links the edited schema with `linkedSchemas` and reports schema/link errors. Incomplete-external warnings are emitted by the JSON schema editor.
- JSON data-mode completion now offers primitive literal templates outside JSON strings (`""` for String, `0` for Long, `true`/`false` for Boolean/Bool), including common-type aliases, tag values, and set elements. Extension `arg` positions suggest signature-derived example values for `ipaddr`, `decimal`, `datetime`, and `duration`.
- JSON data-mode hover now documents entity/extension value keys (`__entity`, `__extn`, `type`, `id`, `fn`, `arg`) and record-tag attribute keys and primitive values, including nested records and `Set<Record>` tag values.

## 0.7.0

0.7.0 is a minor release with no public API removals from 0.6.0. It adds broader schema-aware editing across all three editors, linked external schemas, structural quick fixes for schemas and JSON, and a framework-neutral API for non-React use. Behavior changes to schema-aware editing are listed below.

### Highlights

- **Nested and richer schema intelligence**
  - Policy completion and hover follow nested attributes, common-type shapes, records, sets, and extension-method chains. Operators, extension functions and methods, tag methods, and enum entity IDs are documented and completed in the right contexts.
  - Policy completion and hover narrow types through `is` guards and relevant conditions, and restrict attributes, context, and tags to the applicable actions and entities.
  - Schema editing adds contextual completion for declarations, types, actions, annotation names, enums, attributes, external declarations, and namespace-qualified references; symbol hover for schema declarations; and hover for built-in types, with validator-aligned positions and help text.
  - JSON editing adds mode-aware completion for context, entities, and JSON schemas—including entity and action structures, attributes, UIDs, enum and extension values, tags, and parents—plus schema-aware hover for attributes, UIDs, enum and extension values, tags, and JSON schema values. JSONC comments are tolerated while editing; validation still uses strict JSON.
- **Linked external schemas**
  - All three editors accept `linkedSchemas`. Policy and JSON validation use the linked schema and use linked definitions for completion, hover, and quick-fix verification; the schema editor adds linked-name completion, symbol hover, linked validation, and incomplete-external warnings.
  - Link errors are reported as diagnostics and anchored to the relevant declaration or reference where possible.
- **Verified quick fixes**
  - `CedarPolicyEditor` fixes schema-suggested typos and structural errors, including missing semicolons, unfinished delimiters, and unterminated strings.
  - `CedarSchemaEditor` fixes missing or inner semicolons and unclosed braces, and `CedarJsonEditor` fixes truncated closers and quotes and missing commas. Candidates are revalidated before being offered; warnings do not block structural fixes.
  - Quick fixes are controlled by `quickFixes` (default `true`) and are disabled for read-only editors.
- **Framework-neutral API**
  - New `CedarClient`, `SchemaRegistry`, `linkSchemas`, and `schemaCompleteness` APIs, available from `@gomodb/cedar-monaco-editor/core` and the package root. `CedarClient` covers schema resolution and linking, policy/schema/JSON validation (including verified variants), formatting, and worker recovery.
  - New `./core` and `./react` entries, alongside the backward-compatible root and prebuilt Cedar worker. The `./core` graph contains no React or Monaco runtime.
  - `useCedar()` adds `linkSchemas` and `schemaCompleteness`, and `validate` accepts `SchemaInput` plus linked schemas. Result, issue, mode, and standalone-client types are exported.
- **Schema input and diagnostics**
  - The `schema` prop accepts raw Cedar schema text, `{ type: 'cedarFormat', value }`, or `{ type: 'cedarJson', value }`. Raw strings whose trimmed text starts with `{` or `[` are parsed strictly as JSON; other raw strings are treated as Cedar schema language.
  - Schema resolution and parse errors are reported before content errors, at line 1, column 1, with a `Schema:` prefix. Diagnostics include Cedar help and use UTF-16 columns, including for CJK, emoji, and CRLF content.

### Behavior changes

- **JSON schema mode is namespace-map-only.** Wrap the root namespace in `{"": {...}}`; unwrapped root schemas are no longer supported. Namespaces named `actions`, `entityTypes`, or `commonTypes` are ordinary namespace keys.
- **`additionalAttributes` is no longer offered** in completion, hover, or docs. cedar-wasm accepts only `false`.
- **Entity ID completion and hover apply only at valid entity-UID positions** (such as `==`, `in`, UID lists, and expressions), not after `is`.
- **Policy scope semantics are validator-safe.** `action ==` applies only to the referenced action; `action in` and unconstrained scopes intersect applicable actions and entity types; request-applicable action groups only; unknown actions and empty groups yield no attribute suggestions. Narrowing remains conservative: UID equality/membership tests do not narrow, action clauses are not narrowed in expressions, and `||`/`else`/`unless` branches are not narrowed.
- **Tag methods are guard-aware.** `hasTag` is available for any entity; `getTag` requires a matching positive `hasTag` guard and a single common tag type across applicable entities.
- **Linked schemas are validation-safe.** Validation receives the linked schema (common types inlined, annotations restored), while merged display common types are used only for hover and completion.
- **Cedar-text built-ins are narrowed.** JSON-only `Record`, `Entity`, and `Extension` names are no longer offered as Cedar schema language types; use record braces, entity type names, and `__cedar::`-qualified primitive or extension names.
- **Standalone linking helpers share a client.** `linkSchemas` and `schemaCompleteness` accept `{ client }` so repeated calls reuse one worker and schema cache.

### Fixes

- Corrected diagnostic and insertion positions for UTF-8 byte offsets, CJK, emoji, and CRLF; JSON schema syntax and duplicate-key diagnostics now use the most specific source position and no longer treat schema errors as content errors.
- Fixed linked-schema error attribution and restored annotations for multi-schema links, including namespace, entity, attribute, action, and context annotations.
- Corrected schema completion and hover for external declarations, action `memberOf` semantics, unqualified names inside namespaces, keyword-named attributes, shadowed built-in names, enums, empty attribute names, and `context: Set<...>` element types.
- Corrected JSON completion and hover for in-string replacement, unterminated strings, JSONC line and block comments (including U+2028/U+2029 line separators), entity UID and attribute lookup, tags, and enum/extension values.
- Fixed quick-fix verification and applicability: stale diagnostics, stale ranges, warnings, ambiguous paths, and fail-open worker results no longer produce invalid offers.
- Improved worker recovery: retries replace a failed or timed-out worker once, invalidate affected schema caches, and preserve fail-open behavior for normal validation.

### Known limitations

- JSON completion and hover do not cover primitive scalar values, wrapper-key docs, extension `arg` values, tags-record attribute-key hover, JSON action/`memberOf` hover, or plain JSON hover. JSON schema mode ignores `linkedSchemas` and emits no external-schema warnings.
- JSON and schema quick fixes are structural; schema enum-value completion and annotation-value suggestions are not available.
- Policy narrowing is conservative, UID tests do not narrow, and action clauses are not narrowed in expressions.
- There is no schema formatter or JSON-to-Cedar-text conversion; Cedar WASM warnings are not surfaced; request/action validation is unavailable in cedar-wasm 4.16.

See [README.md](./README.md#known-limitations) for the current limitations.

## 0.6.0

0.6.0 is a minor release with no breaking changes from 0.5.1.

### Added

- Shared editor props on `CedarPolicyEditor`, `CedarSchemaEditor`, and `CedarJsonEditor`: `className`, `ariaLabel`, `readOnly`, `debounceMs`, `loadingText`, and `errorText`, plus typed `options`.
- React 19 ref-as-prop support exposing `CedarEditorHandle` (`focus()`, `layout()`, `getEditor()`, `getModel()`, `format()`) and its exported type.
- Accessibility and loading states: `ariaLabel`, `aria-busy`, `role="group"`, and customizable loading and error text.
- Schema-aware policy completion and hover for scope variables, entity types, action UIDs, action-scoped attributes, and expression fallbacks, enabled by default when a schema is supplied.
- Schema-aware JSON completion in `context`, `entities`, and `schema` modes for keys, attributes, UIDs, entity types, and schema structures.
- Cedar schema completion for keywords, built-in types, declared names, `appliesTo`, `in` lists, and action UIDs, plus keyword and built-in type hover.
- Verified policy quick fixes for schema-suggested typos, missing final semicolons, and unfinished delimiters and strings.
- `schemaIntelligence` and `quickFixes` props, both defaulting to enabled.
- Next.js App Router/Turbopack and Webpack 5 smoke fixtures, framework browser smoke tests, and Firefox/WebKit production smoke tests.

## 0.5.1

### Added

- `useCedar().retry()` to recover from a failed or timed-out worker without remounting `CedarProvider`.
- CI package validation (`publint`, Are The Types Wrong, packed-tarball consumer checks) and a React 19.2 minimum-peer CI job.

### Fixed

- Published declarations now use explicit `.js` relative specifiers, so TypeScript consumers using `node16`/`nodenext` module resolution resolve internal declarations.

### Changed

- CI and publishing run on Node 24 with pnpm 12.30.1.
- The published tarball includes `CHANGELOG.md`.

## 0.5.0

Initial release under `@gomodb/cedar-monaco-editor`, based on the upstream 0.5.0 line:

- `CedarProvider` owns one shared Cedar WASM worker for policy, schema, and JSON validation and formatting.
- App-owned Monaco adapter (no `@monaco-editor/react` or loader), ESM-only output, tree-shakeable Monaco 0.58 setup, and React 19.2+ with direct `<Activity>` support.
- Asynchronous worker-backed `useCedar`; JSON diagnostics are owned by the shared Cedar worker.
- pnpm workspace tooling, ESLint, Prettier, and a patched `dompurify` override for the example.
