#!/usr/bin/env node
/**
 * Smoke-test the published dist artifacts: import the ESM build and require
 * the CommonJS build, then server-render each editor. This catches broken
 * exports, CJS interop regressions, and accidental browser-only top-level code
 * without starting a browser.
 *
 * Run the package build first:
 *   npm run build
 *   npm run check:package
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import * as esm from '../dist/cedar-monaco-editor.js';

const require = createRequire(import.meta.url);
const packageJson = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
);
const cjs = require('../dist/cedar-monaco-editor.cjs');

const expectedExports = [
  'CedarJsonEditor',
  'CedarPolicyEditor',
  'CedarSchemaEditor',
  'configureCedarEditors',
  'registerCedarLanguages',
  'useCedar',
];

for (const [format, pkg] of [
  ['ESM', esm],
  ['CJS', cjs],
]) {
  for (const name of expectedExports) {
    assert.equal(typeof pkg[name], 'function', `${format} should export ${name}`);
  }
  assert.equal(typeof pkg.VERSION, 'string', `${format} should export VERSION`);
  assert.equal(pkg.VERSION, packageJson.version, `${format} VERSION should match package.json`);

  const rendered = [
    renderToString(React.createElement(pkg.CedarPolicyEditor, { value: 'permit(principal, action, resource);' })),
    renderToString(React.createElement(pkg.CedarSchemaEditor, { value: 'entity User;' })),
    renderToString(React.createElement(pkg.CedarJsonEditor, { value: '{}', mode: { type: 'json' } })),
  ];
  for (const html of rendered) {
    assert.match(html, /cedar-monaco-editor/);
    assert.match(html, /Loading editor…/);
  }
}

console.log(`Package SSR OK: ESM + CJS exports/render match version ${packageJson.version}.`);
