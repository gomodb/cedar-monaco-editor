import { resolve } from 'path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // Keep the published library compatible with the same ES2020 baseline as
    // the TypeScript output; Vite 8's default browser target is newer.
    target: 'es2020',
    lib: {
      entry: {
        'cedar-monaco-editor': resolve(import.meta.dirname, 'src/index.ts'),
        core: resolve(import.meta.dirname, 'src/core.ts'),
        react: resolve(import.meta.dirname, 'src/react.ts'),
      },
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.js`,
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
      output: {
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
  },
  worker: {
    format: 'es',
  },
});
