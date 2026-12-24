import { expect, test } from './fixtures';
import { expectMonacoReady, pasteEditorContent } from './helpers';

test.describe('linked schemas', () => {
  test('links external declarations for validation and completion', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal, action == App::Action::"read", resource) when { resource.',
    );
    await expect(page.locator('.diagnostics')).toContainText('error');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'name' }).first(),
    ).toBeVisible();
  });
});
