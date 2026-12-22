import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // The example links the local package via file:../../, which can resolve a
    // second copy of monaco-editor/React from the repo root. Deduplicate them.
    dedupe: ['monaco-editor', 'react', 'react-dom'],
  },
  optimizeDeps: {
    // Pre-bundle only the tree-shaken Monaco entries. Listing root
    // `monaco-editor` here would drag every language definition and the
    // TypeScript/CSS/HTML services back into dev pre-bundling.
    include: [
      'monaco-editor/editor',
      'monaco-editor/features/register.all',
      'monaco-editor/languages/features/json/register',
    ],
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
