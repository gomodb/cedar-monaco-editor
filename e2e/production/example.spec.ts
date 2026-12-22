import { expect, test } from '../fixtures';
import {
  expectErrorDiagnostic,
  expectMonacoReady,
  expectNoDiagnostics,
  expectUnifiedCedarWorker,
  replaceEditorContent,
} from '../helpers';

const INVALID_POLICY = 'this is not valid cedar';

test.describe('production example build', () => {
  test('real Monaco reports Cedar parse errors from the bundled worker', async ({
    page,
    pageWorkers,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Cedar Monaco Editor' })).toBeVisible();

    const wrapper = await expectMonacoReady(page);
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('permit(');
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText(
      'App::Action::"read"',
    );
    await expectNoDiagnostics(page);

    await replaceEditorContent(page, wrapper, INVALID_POLICY);

    // This must be the real Cedar WASM parse error (the worker returns
    // "Cedar wasm not initialized" when its WASM fails to initialize). If the
    // production bundle tree-shakes or mis-bundles cedar-wasm, this assertion,
    // the Monaco marker, or the console-error fixture will fail.
    await expect(page.locator('.diagnostics')).toContainText('failed to parse policies');
    await expect(page.locator('.diagnostics')).not.toContainText('Cedar wasm not initialized');
    await expectErrorDiagnostic(page);
    // The production bundle contains only the single unified Cedar worker.
    await expectUnifiedCedarWorker(pageWorkers);
  });
});
