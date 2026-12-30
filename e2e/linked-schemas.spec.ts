import { expect, test } from './fixtures';
import { expectMonacoReady, goToPosition, pasteEditorContent } from './helpers';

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

  test('documents linked definitions in the Cedar schema editor', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await wrapper.locator('.monaco-editor .view-lines').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    for (let index = 0; index < 18; index += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+I');

    const hover = page.locator('.monaco-hover').filter({ hasText: 'Entity type' });
    await expect(hover).toBeVisible();
    await expect(hover).toContainText('Folder');
    await expect(hover).toContainText('name');
  });

  test('fixes policy diagnostics using linked schemas', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      'permit(principal is App::User, action == App::Action::"read", resource is App::Folder) when { resource.name == "docs" }',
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

  test('validates, completes, and fixes linked JSON entities', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'Entities', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      '[{"uid":{"type":"App::Folder","id":"f1"},"parents":[],"attrs":{"',
    );
    await expect(page.locator('.diagnostics')).toContainText(/Expected|Unexpected|Unterminated/);
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'name' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(
      page,
      wrapper,
      '[{"uid":{"type":"App::Folder","id":"f1"},"parents":[],"attrs":{"name":"docs"}}',
    );
    await expect(page.locator('.diagnostics')).toContainText(/Expected ',' or ']'/);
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

  test('warns about incomplete external declarations in the schema editor', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      `namespace App {
  external entity Folder;
  external entity Missing;
  entity User {};
  action "read" appliesTo {
    principal: User,
    resource: Folder,
  };
}`,
    );
    await expect(page.locator('.diagnostics')).toContainText('Schema is incomplete');
    await expect(page.locator('.diagnostics')).toContainText('App::Missing');
    await expect(page.locator('.diagnostics .warning').first()).toBeVisible();
  });

  test('keeps local schema completion working when linked resolution fails', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(page, wrapper, 'namespace App { entity User { name: ');
    await expect(page.locator('.diagnostics')).toContainText(/error/i);
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'String' }).first(),
    ).toBeVisible();
  });

  test('fixes schema diagnostics using linked schemas', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      `namespace App {
  external entity Folder;
  entity User { name: String }
}`,
    );
    await expect(page.locator('.diagnostics')).toContainText('unexpected token');

    await page.keyboard.press('Control+.');
    const widget = page.locator('.action-widget').filter({ hasText: 'Quick Fix' });
    const action = widget.locator('.monaco-list-row').filter({ hasText: 'Add missing semicolon' });
    await expect(widget).toBeVisible();
    await expect(action.first()).toBeVisible();
    await action.first().click();

    await expect(page.locator('.diagnostics')).toContainText('No issues found.');
  });

  test('links external definitions for JSON schema validation and hover', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'JSON Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    const schema =
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}}},"Folder":{"external":true}},"actions":{"read":{"appliesTo":{"principalTypes":["User"],"resourceTypes":["Folder"]}}}}}';
    // First make the editor validate invalid content, so the subsequent
    // "No issues found." proves the linked JSON schema validation finished and
    // warmed the schema registry before the hover runs.
    await pasteEditorContent(page, wrapper, '{"App":');
    await expect(page.locator('.diagnostics')).toContainText(/error/i);
    await pasteEditorContent(page, wrapper, schema);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await goToPosition(page, 1, schema.lastIndexOf('Folder') + 1);
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+I');

    const hover = page.locator('.monaco-hover:visible');
    await expect(hover).toHaveCount(1);
    await expect(hover).toContainText('Entity type');
    await expect(hover).toContainText('Folder');
    await expect(hover).toContainText('name');
  });

  test('warns about unresolved external declarations in the JSON schema editor', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'JSON Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}}},"Folder":{"external":true},"Missing":{"external":true}},"actions":{"read":{"appliesTo":{"principalTypes":["User"],"resourceTypes":["Folder"]}}}}}',
    );

    await expect(page.locator('.diagnostics')).toContainText('Schema is incomplete');
    await expect(page.locator('.diagnostics')).toContainText('App::Missing');
    await expect(page.locator('.diagnostics .warning').first()).toBeVisible();
  });

  test('reports link conflicts in the JSON schema editor', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Linked Schemas', exact: true }).click();
    await page.getByRole('button', { name: 'JSON Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      '{"App":{"entityTypes":{"Folder":{"shape":{"type":"Record","attributes":{"name":{"type":"Long"}}}}},"actions":{"read":{"appliesTo":{"principalTypes":["Folder"],"resourceTypes":["Folder"]}}}}}',
    );

    await expect(page.locator('.diagnostics')).toContainText('defined twice');
    await expect(page.locator('.diagnostics .error').first()).toBeVisible();
  });
});
