import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  build: {
    // Keep the published library compatible with the same ES2020 baseline as
    // the TypeScript output; Vite 8's default browser target is newer.
    target: 'es2020',
    lib: {
      entry: resolve(import.meta.dirname, 'src/index.ts'),
      formats: ['es', 'cjs'],
      fileName: (format) => `cedar-monaco-editor.${format === 'es' ? 'js' : 'cjs'}`,
    },
    rolldownOptions: {
      external: [
        'react',
        'react-dom',
        'react/jsx-runtime',
        'monaco-editor',
        'monaco-editor/editor',
        'monaco-editor/features/register.all',
        'monaco-editor/languages/features/json/register',
        '@cedar-policy/cedar-wasm',
        '@cedar-policy/cedar-wasm/web',
      ],
    },
  },
  worker: {
    format: 'es',
  },
});
