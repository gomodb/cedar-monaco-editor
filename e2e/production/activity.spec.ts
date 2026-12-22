import { expect, test } from '../fixtures';
import { EDITOR_WRAPPER, expectMonacoReady, expectUnifiedCedarWorker } from '../helpers';

const INVALID_POLICY_SNIPPET = 'App::Action::"write"';
const ACTIVITY_DIAGNOSTIC = /unrecognized action/;

test.describe('production Activity demo', () => {
  test('hide disposes Monaco; show recreates it and restores bundled-worker diagnostics', async ({
    page,
    pageWorkers,
  }) => {
    await page.goto('/activity.html');
    await expect(page.getByRole('heading', { name: /Activity Demo/ })).toBeVisible();

    const support = page.getByTestId('activity-support');
    await expect(support).toBeVisible();
    test.skip(
      (await support.getAttribute('data-activity-supported')) !== 'true',
      'React 19 Activity is not available in the installed React version',
    );

    // Initial state: real Monaco + production Cedar worker diagnostics for an
    // invalid policy. The specific schema-validation message proves cedar-wasm
    // actually ran in the production bundle.
    const wrapper = await expectMonacoReady(page);
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText(
      INVALID_POLICY_SNIPPET,
    );
    await expect(page.locator('.diagnostics')).toContainText(ACTIVITY_DIAGNOSTIC);
    await expect(page.locator('.diagnostics')).not.toContainText('Cedar wasm not initialized');
    await expect(page.locator('.diagnostics .error').first()).toBeVisible();
    await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeVisible();

    // Tag the current Monaco DOM so we can prove the editor is recreated, not
    // merely re-shown with the same nodes.
    await page.evaluate(() => {
      const editor = document.querySelector('.cedar-monaco-editor .monaco-editor');
      if (!editor) throw new Error('Monaco editor DOM missing before hiding');
      (editor as unknown as { __e2eInjected?: boolean }).__e2eInjected = true;
    });

    // Hide: React 19 runs effect cleanups, so Monaco's DOM is disposed.
    await page.getByTestId('activity-toggle').click();
    await expect(page.getByTestId('activity-toggle')).toHaveText('Show editor');
    await expect(page.getByTestId('activity-state')).toContainText('hidden');
    await expect(page.locator('.cedar-monaco-editor .monaco-editor')).toHaveCount(0);
    await expect(page.locator('.diagnostics')).toBeHidden();
    // The wrapper stays in the DOM (hidden by Activity); the editor inside it is gone.
    await expect(page.locator(EDITOR_WRAPPER)).toHaveCount(1);

    // Show: effects reconnect and a brand-new Monaco instance is created.
    await page.getByTestId('activity-toggle').click();
    await expect(page.getByTestId('activity-toggle')).toHaveText('Hide editor');
    await expect(page.getByTestId('activity-state')).toContainText('visible');

    const recreated = await expectMonacoReady(page);
    await expect(recreated.locator('.monaco-editor .view-lines')).toContainText(
      INVALID_POLICY_SNIPPET,
    );
    // Diagnostics are re-computed by the production Cedar worker for the
    // restored invalid policy.
    await expect(page.locator('.diagnostics')).toContainText(ACTIVITY_DIAGNOSTIC);
    await expect(page.locator('.diagnostics')).not.toContainText('Cedar wasm not initialized');
    await expect(page.locator('.diagnostics .error').first()).toBeVisible();
    await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeVisible();

    const injectedSurvived = await page.evaluate(() => {
      const editor = document.querySelector('.cedar-monaco-editor .monaco-editor');
      return (editor as unknown as { __e2eInjected?: boolean } | null)?.__e2eInjected === true;
    });
    expect(injectedSurvived, 'Monaco DOM should be recreated on show, not reattached').toBe(false);

    // The production bundle runs only the unified Cedar worker, not the old
    // per-editor cedar-policy/cedar-schema/cedar-json workers.
    await expectUnifiedCedarWorker(pageWorkers);
  });
});
