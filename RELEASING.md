# Releasing

This package is published as [`@gomodb/cedar-monaco-editor`](https://www.npmjs.com/package/@gomodb/cedar-monaco-editor) from the [gomodb/cedar-monaco-editor](https://github.com/gomodb/cedar-monaco-editor) repository. Publishing runs automatically when a GitHub Release is published.

The repository is a pnpm workspace: the root package, `examples/basic`, and the Next.js/Webpack framework fixtures share one `pnpm-lock.yaml`, and the examples depend on the package via `workspace:*`. Releases are built and published from the workspace root.

This is a community fork of [`cedar-policy/cedar-monaco-editor`](https://github.com/cedar-policy/cedar-monaco-editor); see [NOTICE](./NOTICE) and [README.md](./README.md). The process below applies only to this fork's `@gomodb` package.

## Current release: 0.7.0

`package.json` and `VERSION` in `src/version.ts` are **0.7.0** on `main`. Publish 0.7.0 by creating GitHub Release `v0.7.0`; see [Cutting a release](#cutting-a-release) and [CHANGELOG.md](./CHANGELOG.md).

0.7.0 is a minor release that adds schema-aware editing across the policy, schema, and JSON editors, linked external schemas, verified structural quick fixes, and the framework-neutral `CedarClient`/`SchemaRegistry` API with `./core` and `./react` entries.

`main` also contains unreleased JSON schema linked-schema support and JSON data-mode completion/hover improvements (see the `Unreleased` section of [CHANGELOG.md](./CHANGELOG.md)); bump to the next minor version when cutting that release.

## Previous release: 0.6.0

0.6.0 was published through the trusted-publishing workflow with GitHub Release `v0.6.0` targeting `main`. It introduced the shared editor props and ref handle, schema-aware policy/JSON/schema editing, verified policy quick fixes, and framework/cross-browser smoke coverage.

## Publishing setup

- The package is published under the `@gomodb` npm scope as `@gomodb/cedar-monaco-editor`.
- **Tooling:** pnpm 12.30.1+ and Node 24 in CI.
- **Authentication:** npm trusted publishing. The `@gomodb/cedar-monaco-editor` package on npmjs.com trusts this repository's `.github/workflows/publish.yml` workflow via GitHub OIDC. No `NPM_TOKEN` secret is used.
  - Trusted publisher settings: **GitHub Actions**, organization `gomodb`, repository `cedar-monaco-editor`, workflow `publish.yml`.
- `publishConfig` pins `access: public`, the npm registry, and `provenance: true`, so each publish is public and carries an npm provenance attestation.
- The workflow runs only on GitHub Release `published` events; pushing a tag alone does not publish. A job-level guard (`github.repository == 'gomodb/cedar-monaco-editor'`) prevents forks from publishing.
- Workflow steps: install the workspace with `pnpm install --frozen-lockfile`, run coverage tests, lint, build, `check:size`, `check:package`, `check:publint`, `check:types`, and `check:consumer`, then run `pnpm publish --no-git-checks` through trusted publishing.
- The package `files` list includes `dist`, `README.md`, `CHANGELOG.md`, `LICENSE`, and `NOTICE`.

## Cutting a release

1. On a branch, bump `version` in `package.json` to the new semver **and** update `VERSION` in `src/version.ts` to match (the root, `./core`, and `./react` entries re-export it). Refresh lockfile metadata with `pnpm install --lockfile-only` if needed. Update `README.md` and `CHANGELOG.md` for the release. Commit as `chore: release vX.Y.Z`.
2. Open a PR to `main`. CI must pass coverage tests, lint, build, `check:size`, `check:package`, `check:publint`, `check:types`, `check:consumer`, example checks, bundle guard, framework typecheck/build, framework + dev + production E2E on the main React 19 leg, the cross-browser production smoke job, and the React 19.2 minimum-peer job. Merge.
3. On GitHub, create **Releases → Draft a new release**:
   - **Tag**: `vX.Y.Z` (matching the `package.json` version, created on publish)
   - **Target**: `main`
   - **Title**: `vX.Y.Z`
   - **Notes**: use "Generate release notes" and edit as needed
4. Click **Publish release**. The `Publish Package to npmjs` workflow runs automatically and publishes via trusted publishing.
5. Verify the release:

   ```bash
   pnpm view @gomodb/cedar-monaco-editor version dist-tags
   ```

   Confirm the expected version and `latest` dist-tag, the npm provenance attestation, and the tarball contents (`dist`, `README.md`, `CHANGELOG.md`, `LICENSE`, `NOTICE`).

## Tag convention

Tags are `v`-prefixed semver: `v0.5.0`, `v0.5.1`, `v0.6.0`, `v0.7.0`, `v1.0.0-beta.1`, etc. The tag name is informational; the published version is whatever is in `package.json` at the commit the release points to. `pnpm check:package` fails if `VERSION` in the built ESM entry does not match `package.json`.

## Rolling back

Published versions cannot be overwritten. To fix a bad release, bump the patch version and publish again through the release workflow. Use `pnpm deprecate @gomodb/cedar-monaco-editor@X.Y.Z "reason"` to mark the bad version as deprecated and direct users to the replacement version. If a trusted-publisher or token issue prevents publishing, fix the npm access/trusted-publisher configuration first, then re-run the release workflow. Never commit tokens or secrets.
