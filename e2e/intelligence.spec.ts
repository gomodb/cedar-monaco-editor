import { expect, test } from './fixtures';
import { expectMonacoReady, pasteEditorContent, replaceEditorContent } from './helpers';

test.describe('schema-aware policy editing', () => {
  test('completes schema entity types and principal attributes', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await replaceEditorContent(page, wrapper, 'permit(principal is ');
    await page.keyboard.press('Control+Space');
    const suggest = page.locator('.suggest-widget');
    await expect(suggest).toBeVisible();
    await expect(
      suggest.locator('.monaco-list-row').filter({ hasText: 'User' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await replaceEditorContent(
      page,
      wrapper,
      'permit(principal, action, resource) when { principal.',
    );
    await page.keyboard.press('Control+Space');
    await expect(
      suggest.locator('.monaco-list-row').filter({ hasText: 'department' }).first(),
    ).toBeVisible();
    await expect(
      suggest.locator('.monaco-list-row').filter({ hasText: 'hasTag' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::User, action == App::Action::"read", resource) when { principal.address.',
    );
    await page.keyboard.press('Control+Space');
    await expect(
      suggest.locator('.monaco-list-row').filter({ hasText: 'city' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(page, wrapper, 'permit(principal == App::Color::"');
    await page.keyboard.press('Control+Space');
    await expect(
      suggest.locator('.monaco-list-row').filter({ hasText: 'red' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(page, wrapper, 'permit(principal is App::Color::"');
    await page.keyboard.press('Control+Space');
    await expect(
      suggest.locator('.monaco-list-row').filter({ hasText: 'red' }),
      '`is` takes an entity type; enum EID completion is only valid for entity UIDs (`==`/`in`).',
    ).toHaveCount(0);
  });

  test('converts Cedar-format schemas in the worker for completions', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Full Sample with Cedar Schema' }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await replaceEditorContent(page, wrapper, 'permit(principal is ');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'App::User' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal, action == App::Action::"read", resource) when { context.meta.photo.',
    );
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'file_size' }).first(),
    ).toBeVisible();
  });
});
