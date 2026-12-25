import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const DIST = 'dist';

/**
 * Library graph budgets. These guard the published ESM entries and shared
 * chunks against accidental growth; per-editor provider isolation is covered
 * by unit tests, while this script protects the published package graphs.
 */
const BUDGETS = {
  root: { raw: 220_000, gzip: 52_000 },
  core: { raw: 42_000, gzip: 11_000 },
  react: { raw: 220_000, gzip: 52_000 },
  worker: { raw: 13_000, gzip: 4_500 },
};

if (!existsSync(DIST)) {
  console.error('dist/ is missing; run `pnpm build` before `pnpm check:size`.');
  process.exit(1);
}

const chunks = readdirSync(join(DIST, 'chunks'))
  .filter((file) => file.endsWith('.js'))
  .map((file) => join('chunks', file));

const graphs = {
  root: ['cedar-monaco-editor.js', ...chunks],
  core: ['core.js', ...chunks.filter((file) => !file.includes('useCedar'))],
  react: ['react.js', ...chunks.filter((file) => !file.includes('api-'))],
  worker: ['workers/cedar.worker.js'],
};

let failed = false;
for (const [name, files] of Object.entries(graphs)) {
  let raw = 0;
  let gzip = 0;
  for (const file of files) {
    const content = readFileSync(join(DIST, file));
    raw += content.length;
    gzip += gzipSync(content).length;
  }
  const budget = BUDGETS[name];
  const rawLabel = `${(raw / 1000).toFixed(2)} kB`;
  const gzipLabel = `${(gzip / 1000).toFixed(2)} kB gzip`;
  const ok = raw <= budget.raw && gzip <= budget.gzip;
  console.log(
    `${ok ? 'OK' : 'FAIL'} ${name.padEnd(6)} ${rawLabel} / ${gzipLabel} (budget ${(budget.raw / 1000).toFixed(0)} kB / ${(budget.gzip / 1000).toFixed(1)} kB gzip)`,
  );
  if (!ok) failed = true;
}

if (failed) {
  console.error('Library size budget exceeded.');
  process.exit(1);
}
console.log('Library size budgets OK.');
