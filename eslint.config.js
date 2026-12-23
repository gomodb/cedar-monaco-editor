import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import reactDoctor from 'eslint-plugin-react-doctor';
import reactHooks from 'eslint-plugin-react-hooks';
import { reactRefresh } from 'eslint-plugin-react-refresh';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores([
    'dist',
    'examples/basic/dist',
    'node_modules',
    'examples/basic/node_modules',
    'coverage',
    'playwright-report',
    'test-results',
    'test-results-prod',
    'test-results-frameworks',
    'test-results-cross-browser',
    '**/.next/**',
    'examples/frameworks/**/node_modules',
    'examples/frameworks/**/dist',
    '**/next-env.d.ts',
    '**/*.tsbuildinfo',
    '*.tgz',
  ]),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    plugins: {
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
      // Underscore-prefixed parameters/variables are intentional placeholders
      // (for example fake Monaco methods in tests).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      // 文件与函数的体积护栏：超阈值产生 warning；`pnpm lint` 以
      // --max-warnings 0 运行，因此新增 warning 会在 CI 中阻断合并。
      'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['warn', { max: 300, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    // Fast Refresh 只约束 example 这个 Vite 应用。库入口同时导出组件、
    // hooks、常量和类型，不是 HMR 边界，套用 only-export-components 会误报。
    files: ['examples/basic/src/**/*.{ts,tsx}'],
    extends: [reactRefresh.configs.vite()],
  },
  {
    files: ['**/*.{js,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: globals.node,
    },
    plugins: {
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
    },
  },
  {
    // Config files, scripts, E2E, and jsdom tests run in Node and/or a browser.
    files: [
      '*.config.{ts,js,mjs}',
      'scripts/**/*.{ts,js,mjs}',
      'e2e/**/*.ts',
      'src/__tests__/**/*.{ts,tsx}',
      'examples/basic/vite.config.ts',
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    // Tests and E2E are naturally long; keep the file/function size guards for
    // production source only.
    files: ['**/*.test.{ts,tsx}', 'e2e/**/*.ts'],
    rules: {
      'max-lines': 'off',
      'max-lines-per-function': 'off',
    },
  },
  reactDoctor.configs.recommended,
  eslintPluginPrettierRecommended,
]);
