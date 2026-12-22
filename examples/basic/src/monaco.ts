// Monaco setup shared by the example pages.
//
// The package no longer imports or configures Monaco for you: the app owns its
// Monaco bundle, feature set, workers, and the single Cedar worker passed to
// <CedarProvider>. Only the tree-shaken editor core, editor features, and the
// JSON language feature are imported; the JSON editor uses Monaco's highlighter
// while the Cedar worker owns validation/diagnostics.
import 'monaco-editor/features/register.all';

import * as monaco from 'monaco-editor/editor';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register';

// Monaco's built-in JSON diagnostics duplicate the schema-aware diagnostics
// produced by CedarJsonEditor's worker and create a second marker/squiggle.
// Keep the JSON language feature for highlighting/completion/hover, but leave
// validation to the Cedar worker.
jsonDefaults.setDiagnosticsOptions({ validate: false });

// Monaco internal workers — load from local node_modules, not CDN.
// monaco-editor@0.58 exposes worker files through package subpath exports.
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new jsonWorker();
    return new editorWorker();
  },
};

// One shared Cedar worker for policy, schema, and JSON validation/formatting.
// Vite bundles the package worker entry because of the ?worker suffix.
import CedarWorker from '@cedar-policy/cedar-monaco-editor/workers/cedar.worker?worker';

export { CedarWorker, monaco };
