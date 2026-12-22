import { test, expect } from './fixtures';
import {
  expectActiveButton,
  expectErrorDiagnostic,
  expectMonacoReady,
  expectNoDiagnostics,
  expectWorkerLoaded,
  pasteEditorContent,
} from './helpers';

const INVALID_JSON = '{ "broken": }';
// V8's JSON.parse wording varies slightly across versions ("Unexpected token
// '}', ... is not valid JSON" vs "Expected property name or ... in JSON").
const JSON_PARSE_ERROR = /is not valid JSON|Unexpected token|Expected property name/i;

test.describe('Cedar JSON editor', () => {
  test('Entities tab reports a JSON parse error and loads the JSON worker', async ({ page, pageWorkers }) => {
    await page.goto('/');
    await expectMonacoReady(page);

    await page.getByRole('button', { name: 'Entities', exact: true }).click();
    await expectActiveButton(page, 'Entities');
    const wrapper = await expectMonacoReady(page);
    await expect(wrapper.locator('.monaco-editor .view-lines')).toContainText('App::User');
    await expectNoDiagnostics(page);

    await pasteEditorContent(page, wrapper, INVALID_JSON);

    // The diagnostics panel is fed only by CedarJsonEditor's onValidate, i.e.
    // the Cedar JSON worker — not by Monaco's built-in JSON language service.
    await expect(page.locator('.diagnostics')).toContainText(JSON_PARSE_ERROR);
    await expect(page.locator('.diagnostics')).not.toContainText('Cedar wasm not initialized');
    await expectErrorDiagnostic(page);

    // Monaco's JSON language feature loads its own `json.worker`; the editor
    // core and Cedar JSON validation load `editor.worker` / `cedar-json.worker`.
    // Regexes match both dev (`.../json.worker.js?worker_file`) and production
    // (`/assets/json.worker-<hash>.js`) URLs, without matching cedar-json.*.
    await expectWorkerLoaded(pageWorkers, /\/json\.worker/, 'Monaco JSON worker');
    await expectWorkerLoaded(pageWorkers, /\/editor\.worker/, 'Monaco editor worker');
    await expectWorkerLoaded(pageWorkers, /\/cedar-json\.worker/, 'Cedar JSON worker');
  });
});
