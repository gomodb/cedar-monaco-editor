import { describe, expect, it } from 'vitest';

import * as core from '../core';
import * as pkg from '../index';
import * as reactEntry from '../react';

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

  it('splits the framework-neutral core and React entries', () => {
    expect(core.CedarClient).toBeTypeOf('function');
    expect(core.SchemaRegistry).toBeTypeOf('function');
    expect(core.linkSchemas).toBeTypeOf('function');
    expect(core.schemaCompleteness).toBeTypeOf('function');
    expect(core.VERSION).toBe(pkg.VERSION);
    expect('CedarProvider' in core).toBe(false);

    expect(reactEntry.CedarProvider).toBeTypeOf('function');
    expect(reactEntry.CedarPolicyEditor).toBeTypeOf('function');
    expect(reactEntry.CedarSchemaEditor).toBeTypeOf('function');
    expect(reactEntry.CedarJsonEditor).toBeTypeOf('function');
    expect(reactEntry.useCedar).toBeTypeOf('function');
    expect(reactEntry.registerCedarLanguages).toBeTypeOf('function');
    expect(reactEntry.VERSION).toBe(pkg.VERSION);
    expect('CedarClient' in reactEntry).toBe(false);
  });
});
