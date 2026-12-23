import { defineConfig, devices } from '@playwright/test';

const PORT = 5199;
const BASE_URL = `http://127.0.0.1:${PORT}`;

/**
 * Real-browser E2E coverage for the example app.
 *
 * Prerequisites (the webServer runs Vite in dev mode from examples/basic):
 *   pnpm install && pnpm build                    # root dist consumed by the example
 *   (cd examples/basic && pnpm typecheck)         # workspace example
 *
 * Locally, bundled Chromium is used by default. If bundled browsers are not
 * installed, point at a system Chrome with PLAYWRIGHT_CHANNEL=chrome.
 * CI installs bundled Chromium (`pnpm exec playwright install --with-deps chromium`)
 * and runs these tests only on the React 19.x matrix leg.
 */
export default defineConfig({
  testDir: './e2e',
  // Production-build specs live under e2e/production and are run by
  // playwright.prod.config.ts (`pnpm test:e2e:prod`) against `vite preview`.
  // Framework fixture smoke tests live under e2e/frameworks and run via
  // playwright.frameworks.config.ts (`pnpm test:e2e:frameworks`).
  testIgnore: ['production/**', 'frameworks/**'],
  outputDir: 'test-results',
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // One worker keeps the dev-server/worker initialization deterministic; the
  // suite only has a handful of browser tests.
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Browsers are not downloaded locally; CI installs bundled Chromium.
        // Set PLAYWRIGHT_CHANNEL=chrome to exercise an installed system Chrome.
        channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
      },
    },
  ],
  webServer: {
    // Serves both the main example (`/`) and the Activity demo
    // (`/activity.html`) from a single Vite dev server.
    command: `pnpm run dev --host 127.0.0.1 --port ${PORT} --strictPort`,
    // Relative to this config file, as documented by Playwright.
    cwd: 'examples/basic',
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
