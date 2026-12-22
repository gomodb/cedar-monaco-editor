import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import {
  CedarJsonEditor,
  CedarPolicyEditor,
  CedarSchemaEditor,
  configureCedarEditors,
} from '../index';

// If SSR ever calls a worker factory, fail loudly: worker creation must be
// confined to effects that only run in the browser.
const fail = (name: string) => () => {
  throw new Error(`${name} worker factory was called during SSR`);
};

describe('SSR smoke', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    configureCedarEditors({
      policyWorkerFactory: fail('policy'),
      schemaWorkerFactory: fail('schema'),
      jsonWorkerFactory: fail('json'),
    });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('renders CedarPolicyEditor as a placeholder without loading Monaco or workers', () => {
    const html = renderToString(
      <CedarPolicyEditor value="permit(principal, action, resource);" />,
    );
    expect(html).toContain('cedar-monaco-editor');
    expect(html).toContain('400px');
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading editor');
  });

  it('renders CedarSchemaEditor as a placeholder', () => {
    const html = renderToString(<CedarSchemaEditor value="entity User;" />);
    expect(html).toContain('cedar-monaco-editor');
    expect(html).toContain('400px');
  });

  it('renders CedarJsonEditor as a placeholder', () => {
    const html = renderToString(<CedarJsonEditor value="{}" mode={{ type: 'json' }} />);
    expect(html).toContain('cedar-monaco-editor');
    expect(html).toContain('400px');
  });

  it('supports a numeric height', () => {
    const html = renderToString(
      <CedarPolicyEditor value="permit(principal, action, resource);" height={240} />,
    );
    expect(html).toContain('240px');
  });
});
