import { defineConfig, devices } from '@playwright/test';

const PORT = 5201;
const BASE_URL = `http://127.0.0.1:${PORT}`;

/**
 * Cross-browser production smoke coverage for the example build.
 *
 * The cross-browser matrix runs the production smoke tests
 * (`e2e/production`) in Firefox and WebKit against `vite preview` of
 * `examples/basic/dist`. Chromium runs the same production tests through
 * playwright.prod.config.ts, plus the full dev/framework suites.
 *
 * Prerequisites:
 *   pnpm build
 *   pnpm --dir examples/basic build
 *   pnpm exec playwright install firefox webkit
 */
export default defineConfig({
  testDir: './e2e/production',
  outputDir: 'test-results-cross-browser',
  timeout: 90_000,
  expect: {
    timeout: 20_000,
  },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: {
    command: `pnpm run preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    cwd: 'examples/basic',
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
