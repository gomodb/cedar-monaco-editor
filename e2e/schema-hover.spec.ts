import { expect, test } from './fixtures';
import { expectMonacoReady, pasteEditorContent } from './helpers';

test.describe('Cedar schema editor hover', () => {
  test('documents schema symbols and common types from the current document', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Full Sample with Cedar Schema' }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'entity User { department: String };\ntype Ctx = { photo: { file_size: Long } };\naction "read" appliesTo { principal: User, resource: User, context: Ctx };\naction "write" in [Action::"read"];',
    );
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await wrapper.locator('.monaco-editor .view-lines').click();
    await page.keyboard.press('Control+Home');
    for (let index = 0; index < 7; index += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+I');

    const hover = page.locator('.monaco-hover').filter({ hasText: 'Entity type' });
    await expect(hover).toBeVisible();
    await expect(hover).toContainText('User');
    await expect(hover).toContainText('department');

    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    for (let index = 0; index < 5; index += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+I');

    const commonHover = page.locator('.monaco-hover').filter({ hasText: 'Common type' });
    await expect(commonHover).toBeVisible();
    await expect(commonHover).toContainText('Ctx');
    await expect(commonHover).toContainText('Record');

    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    for (let index = 0; index < 8; index += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+I');

    const actionHover = page.locator('.monaco-hover').filter({ hasText: 'Action' });
    await expect(actionHover).toBeVisible();
    await expect(actionHover).toContainText('read');
    await expect(actionHover).toContainText('principal');
  });
});
