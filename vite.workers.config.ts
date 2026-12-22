import { resolve } from 'path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    emptyOutDir: false,
    outDir: 'dist/workers',
    target: 'es2020',
    rolldownOptions: {
      input: {
        'cedar.worker': resolve(import.meta.dirname, 'src/workers/cedar.worker.ts'),
      },
      external: ['@cedar-policy/cedar-wasm', '@cedar-policy/cedar-wasm/web'],
      output: { entryFileNames: '[name].js', format: 'es' },
    },
  },
});
