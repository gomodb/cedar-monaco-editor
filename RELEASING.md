# Releasing

This package is published as [`@gomodb/cedar-monaco-editor`](https://www.npmjs.com/package/@gomodb/cedar-monaco-editor) from the [gomodb/cedar-monaco-editor](https://github.com/gomodb/cedar-monaco-editor) repository. Publishing runs automatically when a GitHub Release is published.

This repository is a community fork of [`cedar-policy/cedar-monaco-editor`](https://github.com/cedar-policy/cedar-monaco-editor); see [NOTICE](./NOTICE) and [README.md](./README.md) for attribution and fork details. The release process below applies only to this fork's `@gomodb` package, not to the upstream package.

## How publishing is wired up

- The package is published under the `@gomodb` npm org as `@gomodb/cedar-monaco-editor`.
- Authentication uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers): the `@gomodb/cedar-monaco-editor` package on npmjs.com must be configured to trust this repository's `.github/workflows/publish.yml` workflow via GitHub's OIDC. No `NPM_TOKEN` secret is used or supported.
  - Trusted publisher settings: **GitHub Actions**, organization `gomodb`, repository `cedar-monaco-editor`, workflow `publish.yml`.
- Trusted publishing requires **npm CLI >= 11.5.1 on Node >= 22.14**. The workflow uses Node 24; verify `npm --version` locally before any manual command.
- `publishConfig` in `package.json` pins `access: public` and `provenance: true`, so every workflow publish is public and carries an [npm provenance attestation](https://docs.npmjs.com/generating-provenance-statements) linking the tarball back to the exact workflow run that built it.
- The workflow triggers on GitHub Release `published` events only — pushing a tag alone does not publish. A job-level guard (`github.repository == 'gomodb/cedar-monaco-editor'`) prevents forks from publishing, and the job has a 15-minute timeout.
- The publish job runs `npm ci`, `npm test`, `npm run lint`, `npm run build`, `npm run check:package`, and then `npm publish`. The package `files` list includes `dist`, `README.md`, `LICENSE`, and `NOTICE`.

## First publish bootstrap

`@gomodb/cedar-monaco-editor` is a new package, and npm trusted publishing cannot authenticate a first publish until the package exists on npmjs.com and a trusted publisher is configured. Prefer a pending trusted publisher if your npm account/org exposes it:

1. On npmjs.com, add a pending trusted publisher for `@gomodb/cedar-monaco-editor` with **GitHub Actions**, org `gomodb`, repo `cedar-monaco-editor`, workflow `publish.yml`.
2. Publish the first release through the GitHub Release workflow so it uses OIDC and provenance from the start.

If a pending trusted publisher is not available, use a one-time manual bootstrap publish:

1. In a clean checkout at the release commit, verify the build: `npm ci`, `npm test`, `npm run lint`, `npm run build`, and `npm run check:package`.
2. Log in to npm with a granular token that can publish `@gomodb/cedar-monaco-editor` (npm CLI >= 11.5.1, Node >= 22.14), then publish **once** with provenance disabled:

   ```bash
   npm publish --provenance=false
   ```

   `publishConfig` still applies `access: public`. A manual publish from a workstation cannot produce a GitHub OIDC provenance attestation, so provenance is expected to be absent on this first version only.

3. Verify the package page and tarball at https://www.npmjs.com/package/@gomodb/cedar-monaco-editor (the tarball must include `NOTICE`, `LICENSE`, `README.md`, and `dist`).
4. Configure the trusted publisher on npmjs.com: **GitHub Actions**, organization `gomodb`, repository `cedar-monaco-editor`, workflow `publish.yml`.
5. Revoke/delete the bootstrap token and remove any CI secret holding it, so later releases rely only on OIDC trusted publishing. Restrict any remaining account/org token access appropriately.
6. Subsequent releases must go through the GitHub Release workflow.

## Cutting a release

1. On a branch, bump `version` in `package.json` to the new semver (for example, `0.5.1`) **and** update `VERSION` in `src/index.ts` to match. Refresh lockfile metadata if needed (`npm install --package-lock-only`). Commit as `chore: release vX.Y.Z`.
2. Open a PR to `main`. CI must pass (tests, lint, build, `check:package`, example checks, bundle guard, and E2E). Merge.
3. On GitHub, go to **Releases → Draft a new release**:
   - **Tag**: `vX.Y.Z` (matching the `package.json` version, create on publish)
   - **Target**: `main`
   - **Title**: `vX.Y.Z`
   - **Notes**: use "Generate release notes" and edit as needed
4. Click **Publish release**.
5. The `Publish Package to npmjs` workflow runs automatically: install, test, lint, build, `check:package`, and `npm publish` via trusted publishing. The `gomodb/cedar-monaco-editor` guard and provenance settings are enforced by the workflow/`publishConfig`.
6. Verify the release:
   - `npm view @gomodb/cedar-monaco-editor version dist-tags` reports the expected version.
   - The npm page and provenance attestation are present at https://www.npmjs.com/package/@gomodb/cedar-monaco-editor.
   - `NOTICE`, `LICENSE`, `README.md`, and `dist` are present in the published tarball.

## Tag convention

Tags are `v`-prefixed semver: `v0.5.0`, `v0.5.1`, `v1.0.0-beta.1`, etc. The tag name is informational only — the version that gets published is whatever is in `package.json` at the commit the release points to. `check:package` fails if `VERSION` in the built ESM entry does not match `package.json`.

## Rolling back

Published versions cannot be overwritten. To fix a bad release, bump the patch version and publish again. Use `npm deprecate @gomodb/cedar-monaco-editor@X.Y.Z "reason"` to mark the bad version as deprecated, and direct users to the replacement version. If a trusted-publisher or token issue prevents publishing, fix the npm access/trusted-publisher configuration first and re-run the release workflow; do not commit tokens or secrets.
