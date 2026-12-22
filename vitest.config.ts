import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
  resolve: {
    alias: {
      // monaco-editor@0.52 has no `main`/`exports`; give Vitest an explicit ESM entry.
      'monaco-editor': resolve(import.meta.dirname, 'node_modules/monaco-editor/esm/vs/editor/editor.main.js'),
    },
  },
});
