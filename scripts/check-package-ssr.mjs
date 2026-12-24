#!/usr/bin/env node
/**
 * Smoke-test the published dist artifact: import the ESM build, confirm the
 * package is ESM-only, and server-render each editor. This catches broken
 * exports, stale CJS output, or accidental browser-only top-level code without
 * starting a browser.
 *
 * Run the package build first:
 *   pnpm build
 *   pnpm check:package
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import React from 'react';
import { renderToString } from 'react-dom/server';

import * as pkg from '../dist/cedar-monaco-editor.js';
import * as core from '../dist/core.js';
import * as reactEntry from '../dist/react.js';

const packageJson = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
);
const cjsPath = fileURLToPath(new URL('../dist/cedar-monaco-editor.cjs', import.meta.url));

assert.equal(
  existsSync(cjsPath),
  false,
  'ESM-only package should not emit dist/cedar-monaco-editor.cjs',
);
assert.equal(packageJson.type, 'module', 'package should be ESM ("type": "module")');
assert.equal(
  packageJson.exports['.'].require,
  undefined,
  'package exports should not expose a require condition',
);
for (const subpath of ['./core', './react']) {
  assert.ok(packageJson.exports[subpath], `package exports should expose ${subpath}`);
  assert.equal(
    packageJson.exports[subpath].require,
    undefined,
    `package export ${subpath} should not expose a require condition`,
  );
}

const expectedExports = [
  'CedarJsonEditor',
  'CedarPolicyEditor',
  'CedarSchemaEditor',
  'CedarProvider',
  'registerCedarLanguages',
  'useCedar',
];

for (const name of expectedExports) {
  assert.equal(typeof pkg[name], 'function', `ESM should export ${name}`);
}
assert.equal(typeof pkg.VERSION, 'string', 'ESM should export VERSION');
assert.equal(pkg.VERSION, packageJson.version, 'ESM VERSION should match package.json');

for (const name of ['CedarClient', 'SchemaRegistry', 'linkSchemas', 'schemaCompleteness']) {
  assert.equal(typeof core[name], 'function', `core entry should export ${name}`);
}
assert.equal(core.VERSION, packageJson.version, 'core VERSION should match package.json');
assert.equal(
  'CedarProvider' in core,
  false,
  'core entry should not expose the React provider entry point',
);

for (const name of [
  'CedarJsonEditor',
  'CedarPolicyEditor',
  'CedarSchemaEditor',
  'CedarProvider',
  'registerCedarLanguages',
  'useCedar',
]) {
  assert.equal(typeof reactEntry[name], 'function', `react entry should export ${name}`);
}
assert.equal(reactEntry.VERSION, packageJson.version, 'react VERSION should match package.json');
assert.equal(
  'CedarClient' in reactEntry,
  false,
  'react entry should not re-export the framework-neutral core runtime',
);

// The core subpath is imported by non-React consumers, so its runtime import
// graph must stay free of React and Monaco. Traverse relative chunks from the
// entry and reject any browser/UI framework import.
const visited = new Set();
function assertCoreGraph(file) {
  if (visited.has(file)) return;
  visited.add(file);
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
    const specifier = match[1];
    if (specifier.startsWith('.')) {
      const resolved = fileURLToPath(new URL(specifier, pathToFileURL(file)));
      assertCoreGraph(resolved);
    } else {
      assert.ok(
        !/^(react|react-dom|monaco-editor)(\/|$)/.test(specifier),
        `core import graph must not depend on ${specifier} (via ${file})`,
      );
    }
  }
}
assertCoreGraph(fileURLToPath(new URL('../dist/core.js', import.meta.url)));

const chunkFiles = readdirSync(new URL('../dist/chunks/', import.meta.url));
assert.ok(
  chunkFiles.some((name) => name.endsWith('.js')),
  'shared library chunks should be emitted under dist/chunks',
);

const rendered = [
  renderToString(
    React.createElement(pkg.CedarPolicyEditor, { value: 'permit(principal, action, resource);' }),
  ),
  renderToString(React.createElement(pkg.CedarSchemaEditor, { value: 'entity User;' })),
  renderToString(React.createElement(pkg.CedarJsonEditor, { value: '{}', mode: { type: 'json' } })),
];
for (const html of rendered) {
  assert.match(html, /cedar-monaco-editor/);
  assert.match(html, /Loading editor…/);
}

const reactRendered = renderToString(
  React.createElement(reactEntry.CedarPolicyEditor, {
    value: 'permit(principal, action, resource);',
  }),
);
assert.match(reactRendered, /cedar-monaco-editor/);
assert.match(reactRendered, /Loading editor…/);

console.log(`Package SSR OK: ESM-only exports/render match version ${packageJson.version}.`);
