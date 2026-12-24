#!/usr/bin/env node
/**
 * Tarball consumer smoke test.
 *
 * Packs the package exactly as it would be published, extracts the tarball into
 * a temporary consumer project, and verifies:
 *   - the expected files are shipped;
 *   - the public ESM entry imports and server-renders without Monaco;
 *   - the root, core, and react exports resolve and server-render;
 *   - the workers/* export resolves to a real file;
 *   - require() is rejected (the package is ESM-only).
 *
 * Peer dependencies are symlinked from the repository's node_modules so the
 * check stays offline and fast; the example E2E suite covers bundler output.
 *
 * Usage:
 *   pnpm build
 *   pnpm check:consumer
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'cedar-consumer-'));

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: root, stdio: 'pipe', ...options });
}

try {
  const packDir = join(temp, 'pack');
  mkdirSync(packDir, { recursive: true });
  run('pnpm', ['pack', '--pack-destination', packDir]);

  const tarball = readdirSync(packDir).find((name) => name.endsWith('.tgz'));
  assert.ok(tarball, 'pnpm pack did not produce a tarball');
  const tarballPath = join(packDir, tarball);
  const files = execFileSync('tar', ['-tzf', tarballPath], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  for (const required of [
    'package/LICENSE',
    'package/NOTICE',
    'package/CHANGELOG.md',
    'package/README.md',
    'package/package.json',
    'package/dist/cedar-monaco-editor.js',
    'package/dist/core.js',
    'package/dist/core.d.ts',
    'package/dist/react.js',
    'package/dist/react.d.ts',
    'package/dist/index.d.ts',
    'package/dist/workers/cedar.worker.js',
  ]) {
    assert.ok(files.includes(required), `tarball is missing ${required}`);
  }
  assert.ok(
    files.some((file) => /^package\/dist\/chunks\/.+\.js$/.test(file)),
    'tarball is missing shared library chunks under dist/chunks',
  );

  execFileSync('tar', ['-xzf', tarballPath, '-C', temp]);
  const consumerNodeModules = join(temp, 'node_modules');
  const scopeDir = join(consumerNodeModules, '@gomodb');
  mkdirSync(scopeDir, { recursive: true });
  renameSync(join(temp, 'package'), join(scopeDir, 'cedar-monaco-editor'));

  // Resolve peers from the repository's installed dependencies.
  for (const peer of ['react', 'react-dom', 'monaco-editor', '@cedar-policy']) {
    symlinkSync(join(root, 'node_modules', peer), join(consumerNodeModules, peer), 'dir');
  }
  writeFileSync(
    join(temp, 'package.json'),
    JSON.stringify({ name: 'cedar-consumer-smoke', private: true, type: 'module' }),
  );
  writeFileSync(
    join(temp, 'check.mjs'),
    `import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import * as pkg from '@gomodb/cedar-monaco-editor';
import * as core from '@gomodb/cedar-monaco-editor/core';
import * as reactEntry from '@gomodb/cedar-monaco-editor/react';

const meta = JSON.parse(readFileSync(new URL('./node_modules/@gomodb/cedar-monaco-editor/package.json', import.meta.url), 'utf8'));
assert.equal(meta.name, ${JSON.stringify(packageJson.name)});
assert.equal(meta.version, ${JSON.stringify(packageJson.version)});
assert.ok(meta.exports['./workers/*'], 'workers/* export is missing');
assert.ok(meta.exports['./core'], './core export is missing');
assert.ok(meta.exports['./react'], './react export is missing');

const html = [
  renderToString(React.createElement(pkg.CedarPolicyEditor, { value: 'permit(principal, action, resource);' })),
  renderToString(React.createElement(pkg.CedarSchemaEditor, { value: 'entity User;' })),
  renderToString(React.createElement(pkg.CedarJsonEditor, { value: '{}', mode: { type: 'json' } })),
].join('');
assert.match(html, /cedar-monaco-editor/);
assert.match(html, /Loading editor/);

assert.equal(typeof core.CedarClient, 'function');
assert.equal(typeof core.SchemaRegistry, 'function');
assert.equal(typeof core.linkSchemas, 'function');
assert.equal(typeof core.schemaCompleteness, 'function');
assert.equal(core.VERSION, meta.version);
assert.equal(typeof reactEntry.CedarProvider, 'function');
assert.equal(typeof reactEntry.CedarPolicyEditor, 'function');
assert.equal(typeof reactEntry.useCedar, 'function');
assert.equal(reactEntry.VERSION, meta.version);
const subpathHtml = renderToString(
  React.createElement(reactEntry.CedarPolicyEditor, {
    value: 'permit(principal, action, resource);',
  }),
);
assert.match(subpathHtml, /cedar-monaco-editor/);

const workerUrl = import.meta.resolve('@gomodb/cedar-monaco-editor/workers/cedar.worker');
assert.ok(workerUrl.endsWith('/dist/workers/cedar.worker.js'), workerUrl);
assert.ok(existsSync(fileURLToPath(workerUrl)), 'resolved worker file does not exist');

const require = createRequire(import.meta.url);
assert.throws(
  () => require('@gomodb/cedar-monaco-editor'),
  (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
);
assert.throws(
  () => require('@gomodb/cedar-monaco-editor/core'),
  (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
);
assert.throws(
  () => require('@gomodb/cedar-monaco-editor/react'),
  (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
);
console.log('Tarball consumer OK:', meta.name + '@' + meta.version);
`,
  );
  execFileSync(process.execPath, [join(temp, 'check.mjs')], { cwd: temp, stdio: 'inherit' });
} finally {
  rmSync(temp, { recursive: true, force: true });
}
