import { expect, test } from './fixtures';
import {
  expectActiveButton,
  expectErrorDiagnostic,
  expectMonacoReady,
  expectNoDiagnostics,
  expectUnifiedCedarWorker,
  replaceEditorContent,
} from './helpers';

const SAMPLES = [
  {
    name: 'Full Sample with JSON Schema',
    tabs: [
      { name: 'Policy', content: 'permit(' },
      { name: 'Schema', content: '"App"' },
      { name: 'Entities', content: 'App::User' },
      { name: 'Context', content: '"attrLong"' },
    ],
  },
  {
    name: 'Full Sample with Cedar Schema',
    tabs: [
      { name: 'Policy', content: 'permit(' },
      { name: 'Schema', content: 'namespace App' },
      { name: 'Entities', content: 'App::User' },
      { name: 'Context', content: '"attrLong"' },
    ],
  },
] as const;

const INVALID_POLICY = 'this is not valid cedar';

test.describe('example main page', () => {
  test('renders real Monaco with initial policy diagnostics', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Cedar Monaco Editor' })).toBeVisible();

    const wrapper = await expectMonacoReady(page);
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('permit(');
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText(
      'App::Action::"read"',
    );
    await expectNoDiagnostics(page);
  });

  test('switches Policy/Schema/Entities/Context tabs on both sample pages', async ({ page }) => {
    await page.goto('/');
    await expectMonacoReady(page);

    for (const sample of SAMPLES) {
      await page.getByRole('button', { name: sample.name, exact: true }).click();
      await expectActiveButton(page, sample.name);

      for (const tab of sample.tabs) {
        await page.getByRole('button', { name: tab.name, exact: true }).click();
        await expectActiveButton(page, tab.name);

        const wrapper = await expectMonacoReady(page);
        await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText(tab.content);
        // Initial content for every tab is valid against the sample schema.
        await expectNoDiagnostics(page);
      }
    }
  });

  test('editing the policy to invalid content reports an error diagnostic', async ({
    page,
    pageWorkers,
  }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expectNoDiagnostics(page);

    await replaceEditorContent(page, wrapper, INVALID_POLICY);

    // Real Cedar worker diagnostics: both the panel and Monaco markers update.
    await expect(page.locator('.diagnostics')).toContainText('failed to parse policies');
    await expectErrorDiagnostic(page);
    // Policy validation runs in the single unified Cedar worker.
    await expectUnifiedCedarWorker(pageWorkers);
  });

  test('invalid policy content and diagnostics survive a tab round trip', async ({ page }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await replaceEditorContent(page, wrapper, INVALID_POLICY);
    await expectErrorDiagnostic(page);

    await page.getByRole('button', { name: 'Schema', exact: true }).click();
    await expectActiveButton(page, 'Schema');
    await expectMonacoReady(page);
    await expectNoDiagnostics(page);

    await page.getByRole('button', { name: 'Policy', exact: true }).click();
    await expectActiveButton(page, 'Policy');
    const restored = await expectMonacoReady(page);
    await expect(restored.locator('.monaco-editor .view-lines')).toContainText(INVALID_POLICY);
    await expectErrorDiagnostic(page);
  });
});
