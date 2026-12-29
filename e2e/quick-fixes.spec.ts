import { expect, test } from './fixtures';
import { expectMonacoReady, pasteEditorContent } from './helpers';

test.describe('Cedar policy quick fixes', () => {
  test('adds a missing semicolon from the code action menu', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::User, action == App::Action::"read", resource)',
    );
    await expect(page.locator('.diagnostics')).toContainText('unexpected end of input');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget.locator('.monaco-list-row').filter({ hasText: 'Add missing semicolon' });
    await expect(widget).toBeVisible();
    await expect(action.first()).toBeVisible();
    await action.first().click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('replaces a schema-suggested typo from the code action menu', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::Usr, action == App::Action::"read", resource);',
    );
    await expect(page.locator('.diagnostics')).toContainText('unrecognized entity type');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget.locator('.monaco-list-row').filter({ hasText: 'App::User' });
    await expect(widget).toBeVisible();
    await expect(action.first()).toBeVisible();
    await action.first().click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('closes unfinished delimiters and adds a semicolon', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::User, action == App::Action::"read", resource',
    );
    await expect(page.locator('.diagnostics')).toContainText('unexpected end of input');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget
      .locator('.monaco-list-row')
      .filter({ hasText: 'Insert missing closing characters' });
    await expect(widget).toBeVisible();
    await expect(action.first()).toBeVisible();
    await action.first().click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('fixes a schema-suggested attribute typo using the accessed attribute only', async ({
    page,
  }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::User, action == App::Action::"read", resource) when { principal.departmnt == "x" };',
    );
    await expect(page.locator('.diagnostics')).toContainText('departmnt');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget.locator('.monaco-list-row').filter({ hasText: 'department' }).first();
    await expect(widget).toBeVisible();
    await expect(action).toBeVisible();
    await action.click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('replaces only the failing leaf of a nested attribute typo', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal, action == App::Action::"read", resource) when { context.meta.photo.file_sze == 1 };',
    );
    await expect(page.locator('.diagnostics')).toContainText('did you mean `file_size`');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget
      .locator('.monaco-list-row')
      .filter({ hasText: 'Replace `file_sze` with `file_size`' })
      .first();
    await expect(widget).toBeVisible();
    await expect(action).toBeVisible();
    await action.click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('closes an unterminated string and adds missing policy terminators', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::User, action == App::Action::"read", resource) when { principal.department == "foo',
    );
    await expect(page.locator('.diagnostics')).toContainText('invalid token');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget
      .locator('.monaco-list-row')
      .filter({ hasText: 'Insert missing closing characters' })
      .first();
    await expect(widget).toBeVisible();
    await expect(action).toBeVisible();
    await action.click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('adds a missing final semicolon before a trailing comment', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::User, action == App::Action::"read", resource) // trailing',
    );
    await expect(page.locator('.diagnostics')).toContainText('unexpected end of input');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget
      .locator('.monaco-list-row')
      .filter({ hasText: 'Add missing semicolon' })
      .first();
    await expect(widget).toBeVisible();
    await expect(action).toBeVisible();
    await action.click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });
});

test.describe('Cedar schema quick fixes', () => {
  test('adds a missing schema semicolon from the code action menu', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Full Sample with Cedar Schema' }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, 'entity User { department: String }');
    await expect(page.locator('.diagnostics')).toContainText('unexpected end of input');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget.locator('.monaco-list-row').filter({ hasText: 'Add missing semicolon' });
    await expect(widget).toBeVisible();
    await expect(action.first()).toBeVisible();
    await action.first().click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('adds a missing inner schema semicolon from the code action menu', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Full Sample with Cedar Schema' }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, 'namespace App { entity User { department: String } }');
    await expect(page.locator('.diagnostics')).toContainText('unexpected token');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget.locator('.monaco-list-row').filter({ hasText: 'Add missing semicolon' });
    await expect(widget).toBeVisible();
    await expect(action.first()).toBeVisible();
    await action.first().click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('closes unfinished schema braces from the code action menu', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Full Sample with Cedar Schema' }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, 'entity User { department: String');
    await expect(page.locator('.diagnostics')).toContainText('unexpected end of input');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget
      .locator('.monaco-list-row')
      .filter({ hasText: 'Insert missing closing characters' })
      .first();
    await expect(widget).toBeVisible();
    await expect(action).toBeVisible();
    await action.click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });
});

test.describe('Cedar JSON quick fixes', () => {
  test('inserts a missing JSON comma from the code action menu', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}}}} "actions":{}}}',
    );
    await expect(page.locator('.diagnostics')).toContainText(/Schema: expected/);

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget
      .locator('.monaco-list-row')
      .filter({ hasText: 'Insert missing comma' })
      .first();
    await expect(widget).toBeVisible();
    await expect(action).toBeVisible();
    await action.click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('closes a truncated JSON schema from the code action menu', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}}}},"actions":{}',
    );
    await expect(page.locator('.diagnostics')).toContainText(/Schema: (EOF|expected|Unexpected)/);

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget
      .locator('.monaco-list-row')
      .filter({ hasText: 'Insert missing closing characters' })
      .first();
    await expect(widget).toBeVisible();
    await expect(action).toBeVisible();
    await action.click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });
});
