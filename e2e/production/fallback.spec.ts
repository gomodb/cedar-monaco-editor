import { test, expect } from '../fixtures';
import {
  expectErrorDiagnostic,
  expectMonacoReady,
  expectNoDiagnostics,
  expectWorkerLoaded,
  replaceEditorContent,
} from '../helpers';

const INVALID_POLICY = 'this is not valid cedar';

test.describe('production tree-shaken fallback page', () => {
  test('loads bundled Monaco dynamically with no monaco configured and reports Cedar diagnostics', async ({
    page,
    pageWorkers,
  }) => {
    await page.goto('/fallback.html');
    await expect(page.getByRole('heading', { name: /Fallback Demo/ })).toBeVisible();

    // This page never imports or passes a Monaco instance; the production
    // bundle must still contain and dynamically load the tree-shaken Monaco
    // entries plus the Cedar workers.
    const mode = page.getByTestId('fallback-mode');
    await expect(mode).toHaveAttribute('data-monaco-configured', 'false');

    const wrapper = await expectMonacoReady(page);
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('permit(');
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('App::Action::"read"');
    await expectNoDiagnostics(page);

    // Production worker URLs are hashed assets (`/assets/editor.worker-*.js`).
    await expectWorkerLoaded(pageWorkers, /\/editor\.worker/, 'bundled Monaco editor worker');
    await expectWorkerLoaded(pageWorkers, /\/cedar-policy\.worker/, 'bundled Cedar policy worker');
    expect(
      pageWorkers.filter((url) => /\/(?:ts|css|html)\.worker/.test(url)),
      'fallback page must not load root-Monaco ts/css/html language workers',
    ).toEqual([]);

    await replaceEditorContent(page, wrapper, INVALID_POLICY);

    // Must be the real Cedar WASM parse error from the bundled worker (the
    // worker returns "Cedar wasm not initialized" if WASM fails to initialize).
    await expect(page.locator('.diagnostics')).toContainText('failed to parse policies');
    await expect(page.locator('.diagnostics')).not.toContainText('Cedar wasm not initialized');
    await expectErrorDiagnostic(page);
  });
});
