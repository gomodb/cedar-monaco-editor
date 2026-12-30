import { expect, test } from './fixtures';
import {
  expectActiveButton,
  expectErrorDiagnostic,
  expectMonacoReady,
  expectNoDiagnostics,
  expectUnifiedCedarWorker,
  expectWorkerLoaded,
  pasteEditorContent,
} from './helpers';

const INVALID_JSON = '{ "broken": }';
// V8's JSON.parse wording varies slightly across versions ("Unexpected token
// '}', ... is not valid JSON" vs "Expected property name or ... in JSON").
const JSON_PARSE_ERROR = /is not valid JSON|Unexpected token|Expected property name/i;

test.describe('Cedar JSON editor', () => {
  test('Entities tab reports a Cedar JSON parse error with a single marker', async ({
    page,
    pageWorkers,
  }) => {
    await page.goto('/');
    await expectMonacoReady(page);

    await page.getByRole('button', { name: 'Entities', exact: true }).click();
    await expectActiveButton(page, 'Entities');
    const wrapper = await expectMonacoReady(page);
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('App::User');
    await expectNoDiagnostics(page);

    await pasteEditorContent(page, wrapper, INVALID_JSON);

    // The diagnostics panel is fed only by CedarJsonEditor's onValidate, i.e.
    // the shared Cedar worker. Monaco's built-in JSON diagnostics are disabled
    // in examples/basic/src/monaco.ts, so a single marker/squiggle remains.
    await expect(page.locator('.diagnostics')).toContainText(JSON_PARSE_ERROR);
    await expect(page.locator('.diagnostics')).not.toContainText('Cedar wasm not initialized');
    await expectErrorDiagnostic(page);
    await expect(
      page.locator('.monaco-editor .squiggly-error'),
      'only the Cedar worker marker should be rendered (Monaco JSON diagnostics are disabled)',
    ).toHaveCount(1);

    // The editor core starts editor.worker; Monaco's JSON language feature
    // still starts json.worker for its non-diagnostic features even though
    // validation is disabled. JSON validation uses the single unified Cedar
    // worker; none of the old per-editor Cedar workers may load.
    await expectWorkerLoaded(pageWorkers, /\/editor\.worker/, 'Monaco editor worker');
    await expectWorkerLoaded(pageWorkers, /\/json\.worker/, 'Monaco JSON worker');
    await expectUnifiedCedarWorker(pageWorkers);
  });

  test('Context tab completes primitive literal templates', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Context', exact: true }).click();
    const wrapper = await expectMonacoReady(page);
    await expectNoDiagnostics(page);

    await pasteEditorContent(page, wrapper, '{"attrLong":');
    await page.keyboard.press('Control+Space');
    await expect(
      page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'long literal' }).first(),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await pasteEditorContent(page, wrapper, '{"attrString":');
    await page.keyboard.press('Control+Space');
    await expect(
      page
        .locator('.suggest-widget .monaco-list-row')
        .filter({ hasText: 'string literal' })
        .first(),
    ).toBeVisible();
  });
});
