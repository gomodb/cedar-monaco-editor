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
  await expect(
    wrapper.locator('.monaco-editor .view-lines'),
    'Monaco content should be painted',
  ).toBeVisible();
  await expect(
    wrapper.locator('.cedar-monaco-editor__status'),
    'loading/error overlay should be gone',
  ).toHaveCount(0);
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
export async function replaceEditorContent(
  page: Page,
  wrapper: Locator,
  content: string,
): Promise<void> {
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

/**
 * Monaco's rendered `.view-lines` text uses non-breaking spaces for layout
 * whitespace; normalize them so assertions can compare regular text.
 */
export function normalizeMonacoText(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

/** Reads the visible Monaco content with whitespace normalized. */
export async function readEditorText(wrapper: Locator): Promise<string> {
  return normalizeMonacoText(await wrapper.locator('.monaco-editor .view-lines').innerText());
}

/**
 * Replaces the whole editor content via the clipboard (Ctrl/Cmd+A, Ctrl/Cmd+V).
 *
 * Typing JSON or policy text key-by-key lets Monaco's auto-closing brackets and
 * quotes race with the synthetic keystrokes (e.g. `{ "broken": }` can end up as
 * `{ "broken": }}`), so special-character content is pasted verbatim instead.
 * Requires Chromium, whose clipboard API is exposed to Playwright.
 */
export async function pasteEditorContent(
  page: Page,
  wrapper: Locator,
  content: string,
): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(async (text) => {
    await navigator.clipboard.writeText(text);
  }, content);
  await wrapper.locator('.monaco-editor .view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+V');
  await expect
    .poll(async () => readEditorText(wrapper), {
      message: 'pasted editor content should match exactly',
    })
    .toBe(content);
}

/**
 * Moves the Monaco caret to a 1-based line/column using the `Go to
 * Line/Column` quick input (Ctrl/Cmd+G) and waits for focus to return to the
 * editor, so the next keyboard command (completion, hover) applies at that
 * position. The editor must already be focused (e.g. after a click or paste).
 */
export async function goToPosition(page: Page, line: number, column: number): Promise<void> {
  await page.keyboard.press('ControlOrMeta+G');
  const input = page.locator('.quick-input-widget input');
  await expect(input, 'Go to Line/Column input should open').toBeVisible();
  await expect(input, 'Go to Line/Column input should start with only its prefix').toHaveValue(':');
  await page.keyboard.type(`${line}:${column}`);
  await page.keyboard.press('Enter');
  await expect(page.locator('.quick-input-widget'), 'Go to Line/Column should close').toBeHidden();
  await expect(
    page.locator(`${EDITOR_WRAPPER} .monaco-editor :focus`),
    'focus should return to the Monaco editor',
  ).toHaveCount(1);
}

/**
 * Waits until a worker whose URL matches `pattern` has been started by the
 * page. `workers` is the live array from the `pageWorkers` fixture.
 */
export async function expectWorkerLoaded(
  workers: string[],
  pattern: RegExp,
  description: string,
): Promise<void> {
  await expect
    .poll(() => workers, {
      message: `${description} should start (expected a worker URL matching ${pattern})`,
    })
    .toContainEqual(expect.stringMatching(pattern));
}

/** The single shared Cedar worker: policy/schema/JSON validation + formatting. */
export const UNIFIED_CEDAR_WORKER_PATTERN = /\/cedar\.worker/;

/** Per-editor Cedar workers from the previous architecture; must not load. */
const LEGACY_CEDAR_WORKER_PATTERN = /\/(?:cedar-policy|cedar-schema|cedar-json)\.worker/;

/**
 * Asserts that the unified `cedar.worker` has started and that none of the
 * old per-editor Cedar workers (`cedar-policy.worker`, `cedar-schema.worker`,
 * `cedar-json.worker`) were requested.
 */
export async function expectUnifiedCedarWorker(workers: string[]): Promise<void> {
  await expectWorkerLoaded(workers, UNIFIED_CEDAR_WORKER_PATTERN, 'unified Cedar worker');
  expect(
    workers.filter((url) => LEGACY_CEDAR_WORKER_PATTERN.test(url)),
    'legacy per-editor Cedar workers must not load',
  ).toEqual([]);
}
