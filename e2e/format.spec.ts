import { test, expect } from './fixtures';
import {
  expectMonacoReady,
  expectNoDiagnostics,
  expectWorkerLoaded,
  pasteEditorContent,
  readEditorText,
} from './helpers';

const UNFORMATTED_POLICY = 'permit(principal,action==App::Action::"read",resource);';

// Output of cedar-wasm's `formatPolicies` (lineWidth 80, indentWidth 2) for
// UNFORMATTED_POLICY. Monaco renders the leading spaces as NBSP, which
// readEditorText() normalizes to regular spaces.
const FORMATTED_POLICY = [
  'permit (',
  '  principal,',
  '  action == App::Action::"read",',
  '  resource',
  ');',
].join('\n');

test.describe('policy formatting', () => {
  test('Format Document formats the policy and leaves diagnostics clean', async ({ page, pageWorkers }) => {
    await page.goto('/');
    const wrapper = await expectMonacoReady(page);
    await expectNoDiagnostics(page);

    await pasteEditorContent(page, wrapper, UNFORMATTED_POLICY);

    // Unformatted input is valid, so only the shape changes below.
    await expect(page.locator('.diagnostics')).toHaveText('No issues found.');
    await expect
      .poll(async () => (await readEditorText(wrapper)).split('\n').length, {
        message: 'unformatted policy should start on a single line',
      })
      .toBe(1);

    // Monaco's default "Format Document" binding is Shift+Alt+F on Windows
    // (the Desktop Chrome device descriptor sends a Windows user agent, which
    // is what Monaco detects here). On a real Linux browser the binding is
    // Ctrl+Shift+I; the command palette (F1 → Format Document) works on all
    // platforms if this ever needs adjusting.
    await wrapper.locator('.monaco-editor .view-lines').click();
    await page.keyboard.press('Shift+Alt+F');

    await expect
      .poll(async () => readEditorText(wrapper), {
        message: 'Format Document (Shift+Alt+F) should replace the policy with formatted output',
      })
      .toBe(FORMATTED_POLICY);

    const formatted = await readEditorText(wrapper);
    expect(formatted.split('\n'), 'formatted policy should have five lines').toHaveLength(5);
    expect(formatted).toContain('action ==');

    // Formatting must not introduce diagnostics or error markers.
    await expectNoDiagnostics(page);
    await expect(page.locator('.monaco-editor .squiggly-error')).toHaveCount(0);
    // The formatter runs in the Cedar policy worker.
    await expectWorkerLoaded(pageWorkers, /\/cedar-policy\.worker/, 'Cedar policy worker');
  });
});
