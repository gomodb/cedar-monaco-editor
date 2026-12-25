# Releasing

This package is published as [`@gomodb/cedar-monaco-editor`](https://www.npmjs.com/package/@gomodb/cedar-monaco-editor) from the [gomodb/cedar-monaco-editor](https://github.com/gomodb/cedar-monaco-editor) repository. Publishing runs automatically when a GitHub Release is published.

The repository is a pnpm workspace: the root package, `examples/basic`, and the Next.js/Webpack framework fixtures under `examples/frameworks` share one `pnpm-lock.yaml`, and the examples depend on the package via `workspace:*`. Releases are built and published from the workspace root; `pnpm install --frozen-lockfile` installs the root, the example, and the framework fixtures.

This repository is a community fork of [`cedar-policy/cedar-monaco-editor`](https://github.com/cedar-policy/cedar-monaco-editor); see [NOTICE](./NOTICE) and [README.md](./README.md) for attribution and fork details. The release process below applies only to this fork's `@gomodb` package, not to the upstream package.

## Current release: 0.6.0

**0.6.0 is the current published release.** It was published via the existing trusted-publishing workflow described below (GitHub Release `v0.6.0`, target `main`), with no changes to `.github/workflows/publish.yml`. The 0.6.0 release facts are historical: package tarball 35 files, 74 unit tests, library 68.43 kB (17.90 kB gzip), example bundle 13 files / 9.48 MiB / 2.81 MiB, and 27 Playwright tests. `pnpm check:package` passes with 0.6.0.

The next release is the unreleased schema-intelligence follow-up on `main`, including the AST/CST + Schema Registry architecture migration (dependency-free Cedar CST/AST for policies/schemas, tolerant JSON AST + cursor helpers, CST/AST-backed policy/JSON/schema completion contexts, CST-backed schema symbol and static keyword hover, complete CST/AST-backed editor intelligence with no legacy lex helper module remaining (annotation-argument detection via `annotationArgumentState`; JSON hover string access via the AST cursor's `stringValue` from `json-context`), AST-position JSON missing-comma quick fixes, content-addressed `SchemaRegistry` and framework-neutral `CedarClient`, registry-cached linked validation, `CedarProvider` shared client, core link-issue mapping, and single-schema `describeSchema` resolution that preserves common types), namespace/root resolution, explicit action `memberOf` review fixes, enum EID completion and enum-value hover, JSON tag value completion for record/enum tags, JSON editor schema-aware hover (entities/context attributes, UID type/enum values, entity `tags`, and schema-mode structural key/type docs), policy operator and extension-function completion/hover, policy extension-method completion and hover after extension-typed attributes and extension-function/chained extension-method results (with receiver-type inference through `ip`/`decimal`/`datetime`/`duration` calls, chained methods, and mixed schema-attribute→extension-method chains via `inferPolicyExtensionType`; boolean/long offer none, and unknown or mixed expression receivers yield no suggestions; annotation values are free-form strings (Cedar declares no annotation value sets) and policy expression type inference is a lightweight structural pass (operators, has/is, if, sets, records, extension calls/methods, entity attributes/UIDs, context) that resolves extension, set, and entity tag methods and nested entity attributes after arbitrary receivers (unknown or mixed types yield no suggestions)), namespace-aware action UID string completion and annotation-argument placeholders, external declaration awareness and linked-schema resolution via `linkedSchemas` (including `CedarSchemaEditor` symbol hover, linked-name completion with a 250 ms timeout and Monaco cancellation fallback (background registry caching), linked validation/incomplete-external warnings with `mapSchemaLinkDiagnostics`, schema-editor quick-fix candidate validation through `CedarClient.validateSchema(candidate, linkedSchemas)`, and the example's Linked Schemas **Schema** view; linked-schemas E2E covers the incomplete-external warning, link-failure completion fallback, and a schema quick fix), worker retry invalidating cached schema resolutions, bounded post-init worker requests (`requestTimeoutMs`), schema-editor hover timeout/cancellation, namespace-aware lexer-indexed incomplete-external warning positions, debounced-validation cancellation, per-editor provider registration and per-language quick-fix provider splitting for single-editor tree-shaking (policy/schema/JSON consumer builds further reduced), two-consecutive-timeout worker auto-restart, v8 coverage thresholds and library-size budgets wired into CI, link-error source mapping with `CedarSchemaLinkIssue`/`issues` and editor target mapping, standalone and `./core` `linkSchemas`/`schemaCompleteness` helpers backed by a shared `CedarClient` (`CedarStandaloneOptions { client }`), with `CedarClient.linkSchemas`/`schemaCompleteness` and `useCedar` delegating through the shared worker/registry, programmatic `useCedar` schema linking/completeness and linked `validate`, Cedar schema multi-name/namespace-action/`@`-annotation completion, Cedar schema and fully AST-derived JSON structural quick fixes (including inner schema semicolons, JSON missing commas, and AST-derived truncated closer/quote suffixes with comments ignored structurally and EOF closers placed after a newline (trailing line comment) or `*/` (unclosed block comment), with an alternate trailing-comment removal candidate for strict JSON; mismatched-closer containers repaired by inserting the missing closer before the mismatched closer; root-level stray closers replaced or removed; worker-verified), JSON schema-mode name/action-id inference plus root-schema/`external` keys, CST-backed Cedar static keyword and symbol hover, policy tag methods/hover, schema `tags` type completion, and the `./core`/`./react` ESM subpath split (root barrel retained; framework-neutral core graph without React/Monaco, shared chunks, updated package exports/types/checks/example/docs; the core graph now includes the Cedar lexer for namespace-aware warning positions while the worker bundle is unchanged) (current `package.json`/`VERSION` remain 0.6.0 until the version bump). It has **179 unit tests** (123 existing + 56 core; 105 more than 0.6.0's 74; smoke test covers the subpath split; extension-method and mixed attribute→method chain assertions extended inside the existing schema-intelligence test; AST truncated-closer test extended for mismatched-closer repairs) and **43 Playwright tests** (35 dev, 2 framework, 2 Chromium production, 4 cross-browser), with JSON quick-fix E2E (11) and targeted schema-hover + JSON-schema-intelligence + linked-schemas E2E (15) passing, and its `pnpm pack` tarball contains **93 files** (0.6.0 shipped 35); publish it as the next GitHub Release using the same trusted-publishing workflow. Expect the reviewed library-size tradeoff: full root graph 212.06 kB (50.25 kB gzip) across the entry and shared chunks versus 108.50 kB (27.19 kB gzip) before the dependency-free parsers, with the `./core` subpath at 38.27 kB (10.14 kB gzip), `./react` at 211.75 kB (50.06 kB gzip), worker 11.07 kB (3.38 kB gzip), and example bundle 13 files / 9.59 MiB raw / 2.84 MiB gzip.

## How publishing is wired up

- The package is published under the `@gomodb` npm org as `@gomodb/cedar-monaco-editor`.
- **Minimum tooling:** pnpm 12.30.1 or newer (`packageManager: pnpm@12.30.1`, `engines.pnpm: >=12.30.1`) and Node 24 in CI. The repository previously used npm; npm lockfiles were removed in favor of the single `pnpm-lock.yaml`.
- Authentication uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers): the `@gomodb/cedar-monaco-editor` package on npmjs.com must be configured to trust this repository's `.github/workflows/publish.yml` workflow via GitHub's OIDC. No `NPM_TOKEN` secret is used or supported.
  - Trusted publisher settings: **GitHub Actions**, organization `gomodb`, repository `cedar-monaco-editor`, workflow `publish.yml`.
  - Trusted publishing is performed by pnpm 12.30.1+; the earlier npm CLI >= 11.5.1 requirement is no longer needed. CI uses Node 24 via `pnpm/setup@v3` (which installs Node 24 and pnpm and caches the pnpm store).
- `publishConfig` in `package.json` pins `access: public`, `registry: https://registry.npmjs.org/`, and `provenance: true`, so every workflow publish is public and carries an [npm provenance attestation](https://docs.npmjs.com/generating-provenance-statements) linking the tarball back to the exact workflow run that built it.
- The workflow triggers on GitHub Release `published` events only — pushing a tag alone does not publish. A job-level guard (`github.repository == 'gomodb/cedar-monaco-editor'`) prevents forks from publishing, and the job has a 15-minute timeout.
- Workflow steps: `actions/checkout@v7`, `pnpm/setup@v3` (installs Node 24 and pnpm, caches the pnpm store keyed on `pnpm-lock.yaml`), `pnpm install --frozen-lockfile`, `pnpm test:coverage`, `pnpm lint`, `pnpm build`, `pnpm check:size`, `pnpm check:package`, `pnpm check:publint`, `pnpm check:types`, `pnpm check:consumer`, and `pnpm publish --no-git-checks`.
- The package `files` list includes `dist`, `README.md`, `CHANGELOG.md`, `LICENSE`, and `NOTICE`. The next-release tarball from `pnpm pack` contains 93 files; 0.6.0 shipped 35 files.

## First publish bootstrap

`@gomodb/cedar-monaco-editor` is a new package. npm currently does not support configuring a trusted publisher for a package that has never been published, so **one manual bootstrap publish is required**. See npm documentation issue [#1926](https://github.com/npm/documentation/issues/1926) for the current limitation.

Because this repository publishes from a GitHub Release workflow, the cleanest path is to create the package record with a placeholder, then let the workflow publish the real version:

1. Bootstrap the package with a placeholder in a temporary worktree/copy (see [Creating a placeholder](#creating-a-placeholder)), so the real version remains unclaimed.
2. Verify the package exists (`pnpm view @gomodb/cedar-monaco-editor versions dist-tags`), then configure the trusted publisher on npmjs.com: **GitHub Actions**, organization `gomodb`, repository `cedar-monaco-editor`, workflow `publish.yml`, no environment unless you add one to the workflow. Allow `npm publish` (not stage-only).
3. A newly created trusted-publisher configuration must complete a successful publish within **2 days** or it expires. Within that window, publish the real version through the GitHub Release workflow (`vX.Y.Z` tag, target `main`); it will use OIDC/provenance.
4. Verify the npm page/provenance, `pnpm view @gomodb/cedar-monaco-editor version dist-tags`, and that the tarball includes `dist`, `NOTICE`, `LICENSE`, `README.md`, and `CHANGELOG.md`. Optionally deprecate the placeholder.

### Creating a placeholder

In a temporary worktree or copy, so the real version remains unclaimed:

1. Set the version to `0.0.0-bootstrap.0` in `package.json` and `VERSION` in `src/version.ts` (re-exported by the root, `./core`, and `./react` entries), then run `pnpm install --lockfile-only`, `pnpm build`, and `pnpm check:package`.
2. Log in to npm with an account that can publish to the `@gomodb` scope (`pnpm login` / `pnpm whoami` / `pnpm org ls gomodb`), and publish **once** under the `bootstrap` dist-tag with provenance disabled:

   ```bash
   pnpm publish --tag bootstrap --access public --no-provenance --otp=<code>
   ```

   `pnpm` prompts for the one-time password if `--otp` is omitted. `publishConfig.registry` points at `https://registry.npmjs.org/`. `--tag bootstrap` keeps this placeholder off the `latest` dist-tag, and a manual publish cannot produce a GitHub OIDC provenance attestation.
3. Discard the temporary version changes; do not commit them.

### Alternative: publish the first real version manually

If a placeholder is undesirable, you can publish the real version once, then publish the next version through CI:

1. In a clean checkout at the release commit, verify the workspace build:

   ```bash
   pnpm install --frozen-lockfile
   pnpm test:coverage
   pnpm lint
   pnpm build
   pnpm check:size
   pnpm check:package
   pnpm check:publint
   pnpm check:types
   pnpm check:consumer
   ```

2. Log in to npm with a granular token that can publish `@gomodb/cedar-monaco-editor`, then publish **once** with provenance disabled. `pnpm` prompts for the one-time password, or pass `--otp=<code>`:

   ```bash
   pnpm publish --access public --no-provenance --otp=<code>
   ```

   `publishConfig.registry` points at `https://registry.npmjs.org/`, and `--access public` is applied explicitly. A manual publish from a workstation cannot produce a GitHub OIDC provenance attestation, so this first version has no provenance.

3. Verify the package exists and the tarball includes the expected files:

   ```bash
   pnpm view @gomodb/cedar-monaco-editor version dist-tags
   pnpm pack --dry-run
   ```

   The published tarball must include `NOTICE`, `LICENSE`, `README.md`, `CHANGELOG.md`, and `dist`.

4. Configure the trusted publisher on npmjs.com: **GitHub Actions**, organization `gomodb`, repository `cedar-monaco-editor`, workflow `publish.yml`.
5. Revoke/delete the bootstrap token and remove any CI secret holding it, so later releases rely only on OIDC trusted publishing. Restrict any remaining account/org token access appropriately.
6. Because the manually published version already exists on npm, **do not create a GitHub Release for that version** — the workflow would try to publish it again and fail. Publish the next version (for example `0.6.1`) through the GitHub Release workflow within the 2-day configuration window to validate trusted publishing. Bump `version` in `package.json` and `VERSION` in `src/version.ts`, and refresh lockfile metadata with `pnpm install --lockfile-only` if needed.

## Cutting a release

1. On a branch, bump `version` in `package.json` to the new semver (for example, `0.6.1`) **and** update `VERSION` in `src/version.ts` to match (the root, `./core`, and `./react` entries re-export it). Refresh lockfile metadata if needed with `pnpm install --lockfile-only`. Commit as `chore: release vX.Y.Z`.
2. Open a PR to `main`. CI (using `pnpm install --frozen-lockfile`) must pass: coverage tests, lint, build, `check:size`, `check:package`, `check:publint`, `check:types`, `check:consumer`, example checks, bundle guard, `framework:build`/`framework:typecheck`, and framework + dev + production E2E on the main React 19.3.1 leg; the dedicated cross-browser job (`pnpm test:e2e:cross-browser`, Firefox 2 + WebKit 2 production smoke); and the React 19.2.0 minimum-peer job (which does not run E2E or framework fixtures). Merge.
3. On GitHub, go to **Releases → Draft a new release**:
   - **Tag**: `vX.Y.Z` (matching the `package.json` version, create on publish)
   - **Target**: `main`
   - **Title**: `vX.Y.Z`
   - **Notes**: use "Generate release notes" and edit as needed
4. Click **Publish release**.
5. The `Publish Package to npmjs` workflow runs automatically: workspace install, coverage tests, lint, build, `check:size`, `check:package`, `check:publint`, `check:types`, `check:consumer`, and `pnpm publish --no-git-checks` via trusted publishing. The `gomodb/cedar-monaco-editor` guard, registry, access, and provenance settings are enforced by the workflow and `publishConfig`.
6. Verify the release:

   ```bash
   pnpm view @gomodb/cedar-monaco-editor version dist-tags
   ```

   - The expected version and `latest` dist-tag are reported.
   - The npm page and provenance attestation are present at https://www.npmjs.com/package/@gomodb/cedar-monaco-editor.
   - `NOTICE`, `LICENSE`, `README.md`, `CHANGELOG.md`, and `dist` are present in the published tarball (93 files for the next release; 0.6.0 shipped 35).

## Tag convention

Tags are `v`-prefixed semver: `v0.5.0`, `v0.5.1`, `v0.6.0`, `v1.0.0-beta.1`, etc. The tag name is informational only — the version that gets published is whatever is in `package.json` at the commit the release points to. `pnpm check:package` fails if `VERSION` in the built ESM entry does not match `package.json`.

## Rolling back

Published versions cannot be overwritten. To fix a bad release, bump the patch version and publish again through the release workflow. Use `pnpm deprecate @gomodb/cedar-monaco-editor@X.Y.Z "reason"` to mark the bad version as deprecated, and direct users to the replacement version. If a trusted-publisher or token issue prevents publishing, fix the npm access/trusted-publisher configuration first and re-run the release workflow; do not commit tokens or secrets.
