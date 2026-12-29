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
  // Re-baselined after the schema-intelligence follow-up and review rounds,
  // then re-measured after the Cedar lexer leaf-import cleanup. Measured:
  // root 289.86 kB / 70.20 kB gzip, react 289.55 kB / 70.01 kB gzip, core
  // 51.29 kB / 13.61 kB gzip, worker 37.56 kB / 11.63 kB gzip. The budgets
  // keep a small margin (~3-4 % raw, ~2.5-3.5 % gzip) so the guard catches
  // meaningful regressions rather than a few bytes of churn. Root/react share
  // the editor chunks; the core graph stays lean (imports the Cedar lexer leaf
  // directly and pulls no parser) but includes verified validation/transport
  // handling in CedarClient/SchemaRegistry.
  root: { raw: 300_000, gzip: 72_000 },
  core: { raw: 53_000, gzip: 14_000 },
  react: { raw: 300_000, gzip: 72_000 },
  // The worker includes the tolerant JSON AST for precise JSON content
  // positions, duplicate-key locating, and JSON schema semantic diagnostics,
  // plus the review-round scanners (UTF-8 JSON columns, specific-error
  // selection, escape-aware name/semantic locating, target matching). The
  // Cedar parser is not in the emitted worker/core graphs: link target matching
  // and external-declaration indexing import the tolerant Cedar lexer leaf
  // directly, so the worker build transforms 20 modules instead of 32.
  // Measured 37.56 kB / 11.63 kB gzip at re-baseline (39/12 kB budgets carry
  // ~3.8 % raw and ~3.2 % gzip headroom).
  worker: { raw: 39_000, gzip: 12_000 },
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
