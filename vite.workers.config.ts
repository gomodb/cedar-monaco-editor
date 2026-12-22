import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  build: {
    emptyOutDir: false,
    outDir: 'dist/workers',
    target: 'es2020',
    rolldownOptions: {
      input: {
        'cedar-policy.worker': resolve(import.meta.dirname, 'src/workers/cedar-policy.worker.ts'),
        'cedar-schema.worker': resolve(import.meta.dirname, 'src/workers/cedar-schema.worker.ts'),
        'cedar-json.worker':   resolve(import.meta.dirname, 'src/workers/cedar-json.worker.ts'),
      },
      external: ['@cedar-policy/cedar-wasm', '@cedar-policy/cedar-wasm/web'],
      output: { entryFileNames: '[name].js', format: 'es' },
    },
  },
});
