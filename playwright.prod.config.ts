import { defineConfig, devices } from '@playwright/test';

const PORT = 5200;
const BASE_URL = `http://127.0.0.1:${PORT}`;

/**
 * Real-browser E2E coverage for the **production build** of the example app.
 *
 * This suite runs the same browser flows as the dev suite against `vite
 * preview` of `examples/basic/dist`. That output is what consumers and future
 * bundler versions (e.g. Vite 8 / Rolldown) actually ship, so it is where
 * Cedar WASM initialization, worker bundling, and tree-shaking regressions
 * show up.
 *
 * The example must be built before running this config; it is not built here:
 *   pnpm install && pnpm build                        # root dist consumed by the example
 *   (cd examples/basic && pnpm build)                 # workspace example
 *
 * Locally, bundled Chromium is used by default. If bundled browsers are not
 * installed, point at a system Chrome with PLAYWRIGHT_CHANNEL=chrome.
 * CI installs bundled Chromium and runs this suite only on the React 19.x leg,
 * after the example build and the dev E2E suite.
 */
export default defineConfig({
  testDir: './e2e/production',
  outputDir: 'test-results-prod',
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // One worker keeps the preview-server/worker initialization deterministic;
  // the production suite only has a couple of browser tests.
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
    // Serves the production build of the main example (`/`) and the Activity
    // demo (`/activity.html`) from one `vite preview` process.
    command: `pnpm run preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    // Relative to this config file, as documented by Playwright.
    cwd: 'examples/basic',
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
