import { defineConfig, devices } from '@playwright/test';

/**
 * Framework integration smoke coverage for the bundled package.
 *
 * Prerequisites:
 *   pnpm build
 *   pnpm framework:build
 *
 * Each project owns its production server: `next start` for the Next.js App
 * Router fixture and a small static server for the Webpack 5 output.
 */
export default defineConfig({
  testDir: './e2e/frameworks',
  outputDir: 'test-results-frameworks',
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
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'nextjs',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://127.0.0.1:5301',
        channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
      },
      webServer: {
        command: 'pnpm start',
        cwd: 'examples/frameworks/nextjs',
        env: { PORT: '5301', NEXT_TELEMETRY_DISABLED: '1' },
        url: 'http://127.0.0.1:5301',
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
    },
    {
      name: 'webpack',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://127.0.0.1:5302',
        channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
      },
      webServer: {
        command: 'node ../../../scripts/serve-static.mjs . 5302',
        cwd: 'examples/frameworks/webpack',
        url: 'http://127.0.0.1:5302',
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      },
    },
  ],
});
