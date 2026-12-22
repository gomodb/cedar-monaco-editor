#!/usr/bin/env node
/**
 * Guard the example's production bundle against regressing to Monaco's root
 * entry point or growing past the agreed budget.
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
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const distDir = fileURLToPath(new URL('../examples/basic/dist/', import.meta.url));
const assetsDir = join(distDir, 'assets');
const requiredWorkers = ['editor', 'json', 'cedar-policy', 'cedar-schema', 'cedar-json'];
const forbiddenWorkers = ['ts', 'css', 'html'];
const MAX_RAW_BYTES = 12 * 1024 * 1024;
const MAX_GZIP_BYTES = 3.2 * 1024 * 1024;

if (!existsSync(assetsDir)) {
  console.error('Example build not found. Run `npm run build` in examples/basic first.');
  process.exit(1);
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

const files = readdirSync(assetsDir);
const workerFiles = files.filter((file) => /\.worker-[^/]+\.js$/.test(file));

const hasWorker = (name) => workerFiles.some((file) => file.startsWith(`${name}.worker-`));
const missing = requiredWorkers.filter((name) => !hasWorker(name));
const unexpected = workerFiles.filter((file) => {
  const name = file.split('.worker-')[0];
  return forbiddenWorkers.includes(name) || !requiredWorkers.includes(name);
});

let failed = false;

if (missing.length > 0 || unexpected.length > 0) {
  failed = true;
  if (missing.length > 0) {
    console.error(`Missing expected Monaco/Cedar worker bundles: ${missing.join(', ')}`);
  }
  if (unexpected.length > 0) {
    console.error(`Unexpected worker bundles (tree-shaking regressed?): ${unexpected.join(', ')}`);
  }
  console.error('Expected only the editor, json, and Cedar workers.');
  console.error('Check that the example imports `monaco-editor/editor` and features instead of the root `monaco-editor` entry.');
}

const allFiles = listFiles(distDir);
let rawBytes = 0;
let gzipBytes = 0;
for (const path of allFiles) {
  rawBytes += statSync(path).size;
  gzipBytes += gzipSync(readFileSync(path)).length;
}

const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
console.log(`Example bundle: ${allFiles.length} files, ${mib(rawBytes)} raw, ${mib(gzipBytes)} gzip.`);

if (rawBytes > MAX_RAW_BYTES || gzipBytes > MAX_GZIP_BYTES) {
  failed = true;
  console.error(
    `Bundle budget exceeded: raw ${mib(rawBytes)} (max ${mib(MAX_RAW_BYTES)}), gzip ${mib(gzipBytes)} (max ${mib(MAX_GZIP_BYTES)}).`,
  );
  console.error('Check for new Monaco language features, workers, or large dependencies.');
}

if (failed) process.exit(1);

console.log(
  `Example bundle OK: expected workers present (${requiredWorkers.join(', ')}); no ts/css/html workers; within budget.`,
);
