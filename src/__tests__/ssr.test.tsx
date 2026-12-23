import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CedarJsonEditor, CedarPolicyEditor, CedarProvider, CedarSchemaEditor } from '../index';

// If SSR ever calls a worker factory, fail loudly: worker creation must be
// confined to effects that only run in the browser.
const failWorkerFactory = () => {
  throw new Error('worker factory must not be called during SSR');
};

function createSsrMonaco() {
  const registered = new Set<string>();
  const monaco = {
    languages: {
      getLanguages: vi.fn(() => [...registered].map((id) => ({ id }))),
      register: vi.fn(({ id }: { id: string }) => {
        registered.add(id);
      }),
      setMonarchTokensProvider: vi.fn(),
      setLanguageConfiguration: vi.fn(),
      registerDocumentFormattingEditProvider: vi.fn(),
    },
    editor: {
      create: vi.fn(),
      createModel: vi.fn(),
      setTheme: vi.fn(),
      setModelLanguage: vi.fn(),
      setModelMarkers: vi.fn(),
    },
  };
  return { monaco, registered };
}

describe('SSR smoke', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('renders all three editors as loading placeholders without a Provider or Monaco', () => {
    const html = renderToString(
      <>
        <CedarPolicyEditor value="permit(principal, action, resource);" />
        <CedarSchemaEditor value="entity User;" />
        <CedarJsonEditor value="{}" mode={{ type: 'json' }} />
      </>,
    );

    expect(html.match(/role="status"/g) ?? []).toHaveLength(3);
    expect(html.match(/Loading editor/g) ?? []).toHaveLength(3);
    expect(html.match(/class="cedar-monaco-editor"/g) ?? []).toHaveLength(3);
    expect(html).toContain('height:400px');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('Failed to load editor');
  });

  it('supports a numeric height on the SSR placeholder', () => {
    const html = renderToString(
      <CedarPolicyEditor value="permit(principal, action, resource);" height={240} />,
    );
    expect(html).toContain('cedar-monaco-editor');
    expect(html).toContain('240px');
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading editor');
  });

  it('forwards className, aria labels, busy state, and custom loading text', () => {
    const html = renderToString(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        className="custom-editor"
        ariaLabel="Policy editor"
        loadingText="Preparing editor"
      />,
    );
    expect(html).toContain('cedar-monaco-editor custom-editor');
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Policy editor"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Preparing editor');
  });

  it('does not register languages, create an editor, or start a worker under CedarProvider during SSR', () => {
    const { monaco } = createSsrMonaco();
    const workerFactory = vi.fn(failWorkerFactory);

    const html = renderToString(
      <CedarProvider monaco={monaco as never} workerFactory={workerFactory}>
        <CedarPolicyEditor value="permit(principal, action, resource);" onValidate={vi.fn()} />
        <CedarSchemaEditor value="entity User;" onValidate={vi.fn()} />
        <CedarJsonEditor value="{}" mode={{ type: 'json' }} onValidate={vi.fn()} />
      </CedarProvider>,
    );

    // Language/format registration, editor creation, and worker startup are
    // effect-only and must not run on the server (the provider has no
    // render-time side effects).
    expect(workerFactory).not.toHaveBeenCalled();
    expect(monaco.editor.create).not.toHaveBeenCalled();
    expect(monaco.editor.createModel).not.toHaveBeenCalled();
    expect(monaco.languages.register).not.toHaveBeenCalled();

    expect(html.match(/role="status"/g) ?? []).toHaveLength(3);
    expect(html.match(/Loading editor/g) ?? []).toHaveLength(3);
    expect(html).not.toContain('role="alert"');
  });
});
