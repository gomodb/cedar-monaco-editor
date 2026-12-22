import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react(), wasm(), topLevelAwait()],
  resolve: {
    // The example links the local package via file:../../, which can resolve a
    // second copy of monaco-editor/React from the repo root. Deduplicate them.
    dedupe: ['monaco-editor', 'react', 'react-dom'],
  },
  optimizeDeps: {
    include: ['monaco-editor'],
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        activity: resolve(__dirname, 'activity.html'),
      },
    },
  },
  worker: {
    format: 'es',
    plugins: () => [wasm(), topLevelAwait()],
  },
  server: {
    fs: {
      allow: ['../..'],
    },
  },
});
