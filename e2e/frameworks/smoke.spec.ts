import { expect, test } from '../fixtures';
import { expectMonacoReady, pasteEditorContent } from '../helpers';

test.describe('framework smoke', () => {
  test('renders Monaco and validates Cedar policies through the bundled worker', async ({
    page,
    pageWorkers,
  }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
    await expect
      .poll(() => pageWorkers.length, { message: 'framework bundle should start a Web Worker' })
      .toBeGreaterThan(0);

    await pasteEditorContent(page, wrapper, 'permit(principal, action, resource)');
    await expect(page.locator('.diagnostics')).toContainText('unexpected end of input');
    await expect(wrapper.locator('.monaco-editor .squiggly-error').first()).toBeVisible();
  });
});
