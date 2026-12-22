import { describe, expect, it } from 'vitest';

import * as pkg from '../index';

describe('package entry', () => {
  it('exports expected public API', () => {
    expect(pkg.VERSION).toBeTypeOf('string');
    expect(pkg.CedarProvider).toBeTypeOf('function');
    expect(pkg.CedarPolicyEditor).toBeTypeOf('function');
    expect(pkg.CedarSchemaEditor).toBeTypeOf('function');
    expect(pkg.CedarJsonEditor).toBeTypeOf('function');
    expect(pkg.useCedar).toBeTypeOf('function');
    expect(pkg.registerCedarLanguages).toBeTypeOf('function');
  });

  it('no longer exports the removed configureCedarEditors/fallback setup', () => {
    expect('configureCedarEditors' in pkg).toBe(false);
  });
});
