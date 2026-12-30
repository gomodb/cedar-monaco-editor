import { expect, test } from './fixtures';
import {
  expectMonacoReady,
  expectNoDiagnostics,
  goToPosition,
  pasteEditorContent,
  readEditorText,
} from './helpers';

/**
 * Returns the 1-based line/column of `token` inside the single occurrence of
 * `needle` in `text`, so tests can place the caret without counting lines or
 * columns by hand.
 */
function positionOfToken(
  text: string,
  needle: string,
  token: string,
): { line: number; column: number } {
  const needleIndex = text.indexOf(needle);
  if (needleIndex < 0 || text.indexOf(needle, needleIndex + 1) >= 0) {
    throw new Error(`expected exactly one occurrence of ${JSON.stringify(needle)}`);
  }
  const offset = needleIndex + needle.lastIndexOf(token);
  if (offset < needleIndex) {
    throw new Error(`expected ${JSON.stringify(needle)} to contain ${JSON.stringify(token)}`);
  }
  const prefix = text.slice(0, offset);
  return { line: prefix.split('\n').length, column: offset - prefix.lastIndexOf('\n') };
}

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

  test('documents JSON entity attributes and values on hover', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Entities', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await pasteEditorContent(
      page,
      wrapper,
      '[{"attrs":{"department":"Engineering","address":{"city":"Seattle"}},"uid":{"type":"App::User","id":"alice"},"parents":[]}]',
    );
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await wrapper.locator('.monaco-editor .view-lines').click();
    await page.keyboard.press('Control+Home');
    for (let index = 0; index < 12; index += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+I');

    const hover = page.locator('.monaco-hover').filter({ hasText: 'Attribute' });
    await expect(hover).toBeVisible();
    await expect(hover).toContainText('department');
    await expect(hover).toContainText('String');
  });

  test('documents Cedar JSON schema structural keys on hover', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expect(page.locator('.diagnostics')).toContainText('No issues found.');

    await wrapper.locator('.monaco-editor .view-lines').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    for (let index = 0; index < 5; index += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+K');
    await page.keyboard.press('Control+I');

    const hover = page.locator('.monaco-hover').filter({ hasText: 'Cedar JSON schema key' });
    await expect(hover).toBeVisible();
    await expect(hover).toContainText('Action definitions');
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

  test('closes an unterminated schema type string without losing trailing closers', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);

    // The value string is unterminated at the caret, with the four closing
    // braces still after it; accepting `String` must quote the literal and keep
    // those closers outside the inserted replacement.
    const unterminated =
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"Str}}}}';
    const validSchema =
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"String"}}}}';
    const caretColumn = unterminated.indexOf('"Str') + '"Str'.length + 1;

    await pasteEditorContent(page, wrapper, unterminated);
    await expect(page.locator('.diagnostics')).toContainText(/error/i);

    await goToPosition(page, 1, caretColumn);
    await page.keyboard.press('Control+Space');
    const stringSuggestion = page
      .locator('.suggest-widget .monaco-list-row')
      .filter({ hasText: 'String' })
      .first();
    await expect(stringSuggestion).toBeVisible();
    await stringSuggestion.click();

    await expect
      .poll(() => readEditorText(wrapper), {
        message:
          'the quoted literal should replace the unterminated string and keep trailing closers',
      })
      .toBe(validSchema);
    await expectNoDiagnostics(page);
  });

  test('prefers declared common types over built-ins and entities in schema hover', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    const wrapper = await expectMonacoReady(page);

    // Schema mode infers names from the edited document. `ipaddr` shadows the
    // built-in extension type, while `X` is declared as both a common type and
    // an entity type, so the `name` position must prefer the common type. The
    // document stays on one line so the whole model is rendered in `.view-lines`
    // (Monaco virtualizes lines outside the 400px editor viewport).
    const schema = JSON.stringify({
      App: {
        actions: {},
        commonTypes: {
          ipaddr: { type: 'Set', element: { type: 'Long' } },
          X: { type: 'Record', attributes: {} },
        },
        entityTypes: {
          X: { shape: { type: 'Record', attributes: {} } },
          User: {
            shape: {
              type: 'Record',
              attributes: {
                ip: { type: 'ipaddr' },
                both: { type: 'EntityOrCommon', name: 'X' },
              },
            },
          },
        },
      },
    });

    await pasteEditorContent(page, wrapper, schema);
    await expectNoDiagnostics(page);

    const hover = page.locator('.monaco-hover:visible');
    const hoverToken = async (needle: string, token: string): Promise<void> => {
      const { line, column } = positionOfToken(schema, needle, token);
      await goToPosition(page, line, column);
      await page.keyboard.press('Control+K');
      await page.keyboard.press('Control+I');
      await expect(hover).toHaveCount(1);
    };

    // The direct `type` value documents the declared common type, not the
    // built-in `ipaddr` extension.
    await hoverToken('"type":"ipaddr"', 'ipaddr');
    await expect(hover).toContainText('Cedar JSON schema type');
    await expect(hover).toContainText('ipaddr');
    await expect(hover).toContainText('Common type declared in this schema.');
    await expect(hover).not.toContainText('Cedar IP address extension type');

    await page.keyboard.press('Escape');
    await expect(page.locator('.monaco-hover:visible')).toHaveCount(0);

    // `name: "X"` resolves to the common type even though an entity type named
    // `X` also exists.
    await hoverToken('"name":"X"', 'X');
    await expect(hover).toContainText('Cedar JSON schema type');
    await expect(hover).toContainText('X');
    await expect(hover).toContainText('Common type declared in this schema.');
    await expect(hover).not.toContainText('entity type', { ignoreCase: true });
  });
});
