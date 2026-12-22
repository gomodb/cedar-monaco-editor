import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // The example links the local package via file:../../, which can resolve a
    // second copy of monaco-editor/React from the repo root. Deduplicate them.
    dedupe: ['monaco-editor', 'react', 'react-dom'],
  },
  optimizeDeps: {
    include: ['monaco-editor'],
  },
  build: {
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        activity: resolve(import.meta.dirname, 'activity.html'),
      },
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    fs: {
      allow: ['../..'],
    },
  },
});
