import { expect, type Locator, type Page } from '@playwright/test';

/** Outer element rendered by the library's MonacoEditor adapter. */
export const EDITOR_WRAPPER = '.cedar-monaco-editor';

/** Visible Monaco editor DOM. Activity unmounts it while the panel is hidden. */
export const MONACO_EDITOR = '.monaco-editor';

/**
 * Waits for the real Monaco editor (not the loading overlay) to be mounted and
 * painted, and asserts that exactly one editor is present. Does not use fixed
 * sleeps: every check is a Playwright auto-waiting assertion.
 */
export async function expectMonacoReady(page: Page): Promise<Locator> {
  const wrapper = page.locator(EDITOR_WRAPPER);
  await expect(wrapper, 'exactly one Cedar editor wrapper should be mounted').toHaveCount(1);
  await expect(wrapper.locator('.monaco-editor'), 'Monaco editor should be visible').toBeVisible();
  await expect(wrapper.locator('.monaco-editor .view-lines'), 'Monaco content should be painted').toBeVisible();
  await expect(wrapper.locator('.cedar-monaco-editor__status'), 'loading/error overlay should be gone').toHaveCount(0);
  return wrapper;
}

/** Asserts that a tab/sample button is the selected one. */
export async function expectActiveButton(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('button', { name, exact: true })).toHaveClass(/\bactive\b/);
}

/** Asserts that the diagnostics panel reports no issues. */
export async function expectNoDiagnostics(page: Page): Promise<void> {
  await expect(page.locator('.diagnostics')).toHaveText('No issues found.');
}

/**
 * Replaces the whole content of the focused Monaco editor via real keyboard
 * input (select-all, then type). The editor must already be ready.
 */
export async function replaceEditorContent(page: Page, wrapper: Locator, content: string): Promise<void> {
  await wrapper.locator('.monaco-editor .view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(content);
  await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText(content);
}

/** Asserts that the diagnostics panel shows at least one error diagnostic. */
export async function expectErrorDiagnostic(page: Page): Promise<void> {
  await expect(page.locator('.diagnostics')).toContainText(/error/i);
  await expect(page.locator('.diagnostics .error').first()).toBeVisible();
  await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeVisible();
}
