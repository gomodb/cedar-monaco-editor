import type { MonacoApi } from '../types.js';
import { buildJsonQuickFixes } from './json-quick-fixes.js';
import { registerVerifiedQuickFixProvider } from './quick-fix-shared.js';

const jsonQuickFixProvidersRegistered = new WeakSet<MonacoApi>();

/** Registers worker-verified structural quick fixes for Cedar JSON editors. */
export function ensureJsonQuickFixesRegistered(monaco: MonacoApi): void {
  if (jsonQuickFixProvidersRegistered.has(monaco)) return;
  jsonQuickFixProvidersRegistered.add(monaco);

  registerVerifiedQuickFixProvider(monaco, 'json', {
    buildCandidates: buildJsonQuickFixes,
    validateCandidate: async ({ binding, service, candidateText, schema, linkedSchemas }) => {
      const mode = binding.getJsonMode?.();
      if (!mode) return [];
      return service.validateJson(mode, candidateText, schema, linkedSchemas);
    },
  });
}
