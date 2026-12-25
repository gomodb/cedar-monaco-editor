import type { MonacoApi } from '../types.js';
import { cedarLanguageConfig, cedarMonarchLanguage } from './cedar.monarch.js';
import { cedarSchemaLanguageConfig, cedarSchemaMonarchLanguage } from './cedarschema.monarch.js';

export function registerCedarPolicyLanguage(monaco: MonacoApi): void {
  const existing = monaco.languages.getLanguages().map((l) => l.id);

  if (!existing.includes('cedar')) {
    monaco.languages.register({ id: 'cedar' });
    monaco.languages.setMonarchTokensProvider('cedar', cedarMonarchLanguage);
    monaco.languages.setLanguageConfiguration('cedar', cedarLanguageConfig);
  }
}

export function registerCedarSchemaLanguage(monaco: MonacoApi): void {
  const existing = monaco.languages.getLanguages().map((l) => l.id);
  if (!existing.includes('cedarschema')) {
    monaco.languages.register({ id: 'cedarschema' });
    monaco.languages.setMonarchTokensProvider('cedarschema', cedarSchemaMonarchLanguage);
    monaco.languages.setLanguageConfiguration('cedarschema', cedarSchemaLanguageConfig);
  }
}

export function registerCedarLanguages(monaco: MonacoApi): void {
  registerCedarPolicyLanguage(monaco);
  registerCedarSchemaLanguage(monaco);
}
