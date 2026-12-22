#!/usr/bin/env node
/**
 * Smoke-test the published dist artifact: import the ESM build, confirm the
 * package is ESM-only, and server-render each editor. This catches broken
 * exports, stale CJS output, or accidental browser-only top-level code without
 * starting a browser.
 *
 * Run the package build first:
 *   npm run build
 *   npm run check:package
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import React from 'react';
import { renderToString } from 'react-dom/server';

import * as pkg from '../dist/cedar-monaco-editor.js';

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

console.log(`Package SSR OK: ESM-only exports/render match version ${packageJson.version}.`);
