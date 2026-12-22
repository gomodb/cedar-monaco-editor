import { expect, type Page, test as base } from '@playwright/test';

export interface PageDiagnostics {
  /** Uncaught exceptions reported by the page (`pageerror`). */
  pageErrors: string[];
  /** Console messages of type `error` that are not explicitly ignored. */
  consoleErrors: string[];
  /** Console errors matched by the benign-404 allowlist, kept for reporting. */
  ignoredConsoleErrors: string[];
}

/**
 * Chromium requests `/favicon.ico` for pages that do not declare an icon. The
 * example ships no favicon, and Vite answers that request with 404, which
 * surfaces as a console error ("Failed to load resource: ... 404") whose
 * location is the favicon URL. It is unrelated to the editor under test, so it
 * is ignored (and reported as a test annotation) while any other console error
 * still fails the test.
 */
const FAVICON_404_PATTERN =
  /Failed to load resource: the server responded with a status of 404 \(Not Found\)/;
const FAVICON_URL_PATTERN = /\/favicon\.ico(?:$|[?#])/;

function isIgnoredConsoleError(text: string, url: string): boolean {
  return FAVICON_404_PATTERN.test(text) && FAVICON_URL_PATTERN.test(url);
}

export function collectPageDiagnostics(page: Page): PageDiagnostics {
  const diagnostics: PageDiagnostics = {
    pageErrors: [],
    consoleErrors: [],
    ignoredConsoleErrors: [],
  };

  page.on('pageerror', (error) => {
    diagnostics.pageErrors.push(error.stack || error.message || String(error));
  });

  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const url = message.location().url ?? '';
    if (isIgnoredConsoleError(text, url)) {
      diagnostics.ignoredConsoleErrors.push(`${text} (${url})`);
      return;
    }
    diagnostics.consoleErrors.push(`${text}${url ? ` (${url})` : ''}`);
  });

  return diagnostics;
}

/**
 * `pageDiagnostics` is an auto fixture: every test in this suite records page
 * errors and unexpected console errors and asserts they are empty after the
 * test body finishes. Tests do not need to opt in.
 *
 * `pageWorkers` records the URL of every Web Worker the page starts after the
 * fixture is set up (i.e. from the first navigation onward). Tests that care
 * about Monaco/Cedar worker loading request it as `pageWorkers`.
 */
export const test = base.extend<{ pageDiagnostics: PageDiagnostics; pageWorkers: string[] }>({
  pageDiagnostics: [
    async ({ page }, use, testInfo) => {
      const diagnostics = collectPageDiagnostics(page);
      await use(diagnostics);

      if (diagnostics.ignoredConsoleErrors.length > 0) {
        testInfo.annotations.push({
          type: 'ignored benign console 404',
          description: diagnostics.ignoredConsoleErrors.join('; '),
        });
      }

      expect(diagnostics.pageErrors, 'uncaught page errors').toEqual([]);
      expect(diagnostics.consoleErrors, 'unexpected console errors').toEqual([]);
    },
    { auto: true },
  ],
  pageWorkers: async ({ page }, provide) => {
    const workers: string[] = [];
    // Attach before the test navigates so lazily started workers are captured.
    page.on('worker', (worker) => {
      workers.push(worker.url());
    });
    await provide(workers);
  },
});

export { expect };
