import 'monaco-editor/features/register.all';

import * as monaco from 'monaco-editor/editor';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register';

jsonDefaults.setDiagnosticsOptions({ validate: false });

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'json') {
      return new Worker(
        new URL('monaco-editor/languages/features/json/json.worker.js', import.meta.url),
      );
    }
    return new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url));
  },
};

export function createCedarWorker(): Worker {
  return new Worker(new URL('@gomodb/cedar-monaco-editor/workers/cedar.worker', import.meta.url));
}

export { monaco };
