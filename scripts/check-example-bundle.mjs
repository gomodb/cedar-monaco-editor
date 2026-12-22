#!/usr/bin/env node
/**
 * Guard the example's production bundle against regressing to Monaco's root
 * entry point.
 *
 * The example intentionally imports `monaco-editor/editor` plus the editor and
 * JSON features only. Importing `monaco-editor` (or letting the library's
 * fallback pull in the root entry) makes Vite emit the unused TypeScript, CSS,
 * and HTML language workers and all language definitions.
 *
 * Run the example build first:
 *   (cd examples/basic && npm run build)
 *   npm run check:bundle
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const assetsDir = fileURLToPath(new URL('../examples/basic/dist/assets/', import.meta.url));
const requiredWorkers = ['editor', 'json', 'cedar-policy', 'cedar-schema', 'cedar-json'];
const forbiddenWorkers = ['ts', 'css', 'html'];

if (!existsSync(assetsDir)) {
  console.error('Example build not found. Run `npm run build` in examples/basic first.');
  process.exit(1);
}

const files = readdirSync(assetsDir);
const workerFiles = files.filter((file) => /\.worker-[^/]+\.js$/.test(file));

const hasWorker = (name) => workerFiles.some((file) => file.startsWith(`${name}.worker-`));
const missing = requiredWorkers.filter((name) => !hasWorker(name));
const unexpected = workerFiles.filter((file) => {
  const name = file.split('.worker-')[0];
  return forbiddenWorkers.includes(name) || !requiredWorkers.includes(name);
});

if (missing.length > 0 || unexpected.length > 0) {
  if (missing.length > 0) {
    console.error(`Missing expected Monaco/Cedar worker bundles: ${missing.join(', ')}`);
  }
  if (unexpected.length > 0) {
    console.error(`Unexpected worker bundles (tree-shaking regressed?): ${unexpected.join(', ')}`);
  }
  console.error('Expected only the editor, json, and Cedar workers.');
  console.error('Check that the example imports `monaco-editor/editor` and features instead of the root `monaco-editor` entry.');
  process.exit(1);
}

console.log(
  `Example bundle OK: expected workers present (${requiredWorkers.join(', ')}); no ts/css/html workers.`,
);
