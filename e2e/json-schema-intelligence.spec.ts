import { expect, test } from './fixtures';
import { expectMonacoReady, pasteEditorContent } from './helpers';

test.describe('schema-aware JSON and Cedar schema editing', () => {
  test('completes context keys from the selected action', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Context', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, '{ "');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'attrLong' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(page, wrapper, '{"meta":{"photo":{"');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'file_size' }).first(),
    ).toBeVisible();
  });

  test('completes entity attribute keys from uid.type', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Entities', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, '[{"uid":{"type":"App::User"},"attrs":{"');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'department' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(page, wrapper, '[{"uid":{"type":"App::User"},"attrs":{"address":{');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'city' }).first(),
    ).toBeVisible();
  });

  test('completes Cedar JSON schema namespace keys', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, '{"App":{');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'entityTypes' }).first(),
    ).toBeVisible();
  });

  test('infers schema entity types and action ids from the edited schema', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      '{"App":{"entityTypes":{"User":{},"Photo":{}},"actions":{"read":{"appliesTo":{"principalTypes":["',
    );
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'User' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(
      page,
      wrapper,
      '{"App":{"entityTypes":{"User":{},"Photo":{}},"actions":{"read":{},"write":{},"admin":{"memberOf":[{"type":"',
    );
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'App::Action' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(
      page,
      wrapper,
      '{"App":{"entityTypes":{"User":{},"Photo":{}},"actions":{"read":{},"write":{},"admin":{"memberOf":[{"type":"App::Action","id":"',
    );
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'read' }).first(),
    ).toBeVisible();
  });

  test('completes Cedar schema built-in types after a colon', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Full Sample with Cedar Schema' }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, 'entity User { department: ');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'String' }).first(),
    ).toBeVisible();
  });
});
