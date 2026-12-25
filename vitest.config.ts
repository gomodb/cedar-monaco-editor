import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
  },
  coverage: {
    provider: 'v8',
    reporter: ['text', 'json-summary'],
    thresholds: {
      statements: 82,
      branches: 72,
      functions: 87,
      lines: 84,
    },
  },
});
