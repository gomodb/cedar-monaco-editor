import { registerCedarLanguages } from './languages/register';
import { ensureCedarFormatProviderRegistered } from './languages/format-provider';
import type { MonacoApi } from './types';

export type WorkerFactory = () => Worker;

export interface CedarMonacoConfig {
  monaco?: MonacoApi;
  policyWorkerFactory?: WorkerFactory;
  schemaWorkerFactory?: WorkerFactory;
  jsonWorkerFactory?: WorkerFactory;
}

let config: CedarMonacoConfig = {};

export function configureCedarEditors(c: CedarMonacoConfig) {
  config = c;
  if (c.monaco) {
    registerCedarLanguages(c.monaco);
    ensureCedarFormatProviderRegistered(c.monaco);
  }
}

export function getConfig(): CedarMonacoConfig {
  return config;
}
