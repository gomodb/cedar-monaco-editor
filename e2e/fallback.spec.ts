import { test, expect } from './fixtures';
import {
  expectErrorDiagnostic,
  expectMonacoReady,
  expectNoDiagnostics,
  expectWorkerLoaded,
  replaceEditorContent,
} from './helpers';

const INVALID_POLICY = 'this is not valid cedar';

test.describe('tree-shaken fallback page', () => {
  test('loads Monaco dynamically with no monaco configured and reports Cedar diagnostics', async ({
    page,
    pageWorkers,
  }) => {
    await page.goto('/fallback.html');
    await expect(page.getByRole('heading', { name: /Fallback Demo/ })).toBeVisible();

    // This page never imports or passes a Monaco instance; the package's
    // fallback loader must discover the tree-shaken Monaco entries itself.
    const mode = page.getByTestId('fallback-mode');
    await expect(mode).toHaveAttribute('data-monaco-configured', 'false');

    const wrapper = await expectMonacoReady(page);
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('permit(');
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('App::Action::"read"');
    await expectNoDiagnostics(page);

    // The dynamically loaded editor core must start its workers.
    await expectWorkerLoaded(pageWorkers, /\/editor\.worker/, 'Monaco editor worker (fallback loader)');
    await expectWorkerLoaded(pageWorkers, /\/cedar-policy\.worker/, 'Cedar policy worker');
    expect(
      pageWorkers.filter((url) => /\/(?:ts|css|html)\.worker/.test(url)),
      'fallback page must not load root-Monaco ts/css/html language workers',
    ).toEqual([]);

    await replaceEditorContent(page, wrapper, INVALID_POLICY);

    await expect(page.locator('.diagnostics')).toContainText('failed to parse policies');
    await expect(page.locator('.diagnostics')).not.toContainText('Cedar wasm not initialized');
    await expectErrorDiagnostic(page);
  });
});
