// @vitest-environment jsdom
import * as React from 'react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  CedarJsonEditor,
  CedarPolicyEditor,
  CedarSchemaEditor,
  configureCedarEditors,
} from '../index';
import type { CedarEditorDiagnostic } from '../index';

type WorkerMessage = { type: string; id?: number };

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  terminated = false;
  readonly terminate = vi.fn(() => {
    this.terminated = true;
  });
  readonly postMessage = vi.fn((msg: WorkerMessage) => {
    if (msg.type === 'init') {
      queueMicrotask(() => {
        if (!this.terminated) this.onmessage?.({ data: { type: 'init-response', ready: true } });
      });
    } else if (msg.type === 'validate') {
      queueMicrotask(() => {
        if (!this.terminated) {
          this.onmessage?.({
            data: { type: 'validate-response', id: msg.id, diagnostics: [] },
          });
        }
      });
    } else if (msg.type === 'format') {
      queueMicrotask(() => {
        if (!this.terminated) {
          this.onmessage?.({
            data: { type: 'format-response', id: msg.id, formatted: null },
          });
        }
      });
    }
  });
  constructor() {
    FakeWorker.instances.push(this);
  }
}

type Listener = () => void;

type FakeModel = {
  value: string;
  disposed: boolean;
  getValue: () => string;
  getFullModelRange: () => {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
  dispose: ReturnType<typeof vi.fn>;
};

type FakeEditor = {
  disposed: boolean;
  getModel: () => FakeModel | null;
  getValue: () => string;
  setValue: ReturnType<typeof vi.fn>;
  getOption: ReturnType<typeof vi.fn>;
  updateOptions: ReturnType<typeof vi.fn>;
  pushUndoStop: ReturnType<typeof vi.fn>;
  executeEdits: ReturnType<typeof vi.fn>;
  onDidChangeModelContent: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  layout: ReturnType<typeof vi.fn>;
  simulateChange: (value: string) => void;
};

function createFakeMonaco() {
  const models: FakeModel[] = [];
  const editors: FakeEditor[] = [];
  const registeredLanguages = new Set<string>();
  const listeners = new Set<Listener>();

  const monaco = {
    Uri: { parse: (s: string) => ({ path: s, toString: () => s }) },
    languages: {
      getLanguages: vi.fn(() => [...registeredLanguages].map((id) => ({ id }))),
      register: vi.fn(({ id }: { id: string }) => {
        registeredLanguages.add(id);
      }),
      setMonarchTokensProvider: vi.fn(),
      setLanguageConfiguration: vi.fn(),
      registerDocumentFormattingEditProvider: vi.fn(),
    },
    editor: {
      EditorOption: { readOnly: 1 },
      createModel: vi.fn((value: string) => {
        const model: FakeModel = {
          value,
          disposed: false,
          getValue: () => model.value,
          getFullModelRange: () => ({
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: Math.max(1, model.value.length + 1),
          }),
          dispose: vi.fn(() => {
            model.disposed = true;
          }),
        };
        models.push(model);
        return model;
      }),
      create: vi.fn((_container: HTMLElement, opts: { model: FakeModel }) => {
        const model = opts.model;
        const editor: FakeEditor = {
          disposed: false,
          getModel: () => model,
          getValue: () => model.value,
          setValue: vi.fn((next: string) => {
            model.value = next;
            listeners.forEach((listener) => listener());
          }),
          getOption: vi.fn(() => false),
          updateOptions: vi.fn(),
          pushUndoStop: vi.fn(),
          executeEdits: vi.fn((_source: string, edits: Array<{ text: string }>) => {
            model.value = edits[0].text;
            listeners.forEach((listener) => listener());
          }),
          onDidChangeModelContent: vi.fn((listener: Listener) => {
            listeners.add(listener);
            return { dispose: vi.fn(() => listeners.delete(listener)) };
          }),
          dispose: vi.fn(() => {
            editor.disposed = true;
          }),
          layout: vi.fn(),
          simulateChange: (next: string) => {
            model.value = next;
            listeners.forEach((listener) => listener());
          },
        };
        editors.push(editor);
        return editor;
      }),
      setTheme: vi.fn(),
      setModelLanguage: vi.fn(),
      setModelMarkers: vi.fn(),
    },
  };
  return { monaco, models, editors };
}

let fake: ReturnType<typeof createFakeMonaco>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

function configureWorkers(): void {
  configureCedarEditors({
    monaco: fake.monaco as never,
    policyWorkerFactory: () => new FakeWorker() as unknown as Worker,
    schemaWorkerFactory: () => new FakeWorker() as unknown as Worker,
    jsonWorkerFactory: () => new FakeWorker() as unknown as Worker,
  });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

// React 18 has no Activity export; compile-time type stays compatible with both.
const Activity = (
  React as unknown as {
    Activity?: React.ExoticComponent<{ mode: 'visible' | 'hidden'; children?: React.ReactNode }>;
  }
).Activity;
const activityIt = Activity ? it : it.skip;

describe('owned Monaco adapter', () => {
  beforeEach(() => {
    cleanup();
    FakeWorker.instances = [];
    fake = createFakeMonaco();
    configureWorkers();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('StrictMode creates one live editor per component and disposes the first pass', async () => {
    const policyValidate = vi.fn();
    const schemaValidate = vi.fn();
    const jsonValidate = vi.fn();

    const { unmount } = render(
      <StrictMode>
        <CedarPolicyEditor
          value="permit(principal, action, resource);"
          onValidate={policyValidate}
        />
        <CedarSchemaEditor value="entity User;" onValidate={schemaValidate} />
        <CedarJsonEditor value="{}" mode={{ type: 'json' }} onValidate={jsonValidate} />
      </StrictMode>,
    );

    // Configured monaco mounts synchronously; StrictMode leaves one live editor per component.
    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(3);
    expect(fake.editors).toHaveLength(6);
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(3);
    expect(FakeWorker.instances).toHaveLength(6);
    expect(FakeWorker.instances.filter((w) => w.terminated)).toHaveLength(3);

    expect(fake.monaco.languages.register).toHaveBeenCalledWith({ id: 'cedar' });
    expect(fake.monaco.languages.register).toHaveBeenCalledWith({ id: 'cedarschema' });

    await waitFor(
      () => {
        expect(policyValidate).toHaveBeenCalledWith([]);
        expect(schemaValidate).toHaveBeenCalledWith([]);
        expect(jsonValidate).toHaveBeenCalledWith([]);
      },
      { timeout: 3000 },
    );
    expect(fake.monaco.editor.setModelMarkers).toHaveBeenCalled();

    unmount();
    expect(fake.editors.every((e) => e.disposed)).toBe(true);
    expect(fake.models.every((m) => m.disposed)).toBe(true);
    expect(FakeWorker.instances.every((w) => w.terminated)).toBe(true);
  });

  it('syncs controlled value without echoing onChange, and reports user edits', () => {
    const onChange = vi.fn();
    const { rerender } = render(<CedarPolicyEditor value="one" onChange={onChange} />);

    const editor = fake.editors[fake.editors.length - 1];
    expect(editor.getValue()).toBe('one');

    rerender(<CedarPolicyEditor value="two" onChange={onChange} />);
    expect(editor.getValue()).toBe('two');
    expect(editor.executeEdits).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    editor.simulateChange('typed');
    expect(onChange).toHaveBeenCalledWith('typed');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('updates options and theme on the live editor', () => {
    const { rerender } = render(
      <CedarPolicyEditor value="permit(principal, action, resource);" theme="vs" options={{ readOnly: false }} />,
    );
    const editor = fake.editors[fake.editors.length - 1];

    rerender(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        theme="vs-dark"
        options={{ readOnly: true }}
      />,
    );

    expect(editor.updateOptions).toHaveBeenLastCalledWith({ readOnly: true });
    expect(fake.monaco.editor.setTheme).toHaveBeenLastCalledWith('vs-dark');
  });

  it('settles when onValidate is an inline callback', async () => {
    let calls = 0;
    function Parent() {
      const [, setDiagnostics] = useState<CedarEditorDiagnostic[]>([]);
      return (
        <CedarPolicyEditor
          value="permit(principal, action, resource);"
          onValidate={(diagnostics) => {
            calls += 1;
            setDiagnostics(diagnostics);
          }}
        />
      );
    }

    render(<Parent />);
    await waitFor(() => expect(calls).toBeGreaterThan(0), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const settled = calls;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls).toBe(settled);
  });

  it('shows an error state and reports initialization failures', () => {
    const onError = vi.fn();
    fake.monaco.editor.create.mockImplementationOnce(() => {
      throw new Error('monaco init failed');
    });

    const { getByRole } = render(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        onError={onError}
      />,
    );

    expect(getByRole('alert').textContent).toContain('Failed to load editor');
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'monaco init failed' }));
    expect(errorSpy).toHaveBeenCalled();
    expect(fake.models.every((model) => model.disposed)).toBe(true);
    // This test intentionally triggers the adapter's error logging.
    errorSpy.mockClear();
  });

  activityIt('recreates cleanly across React 19 Activity hide/show without leaking models', async () => {
    function Harness() {
      const [visible, setVisible] = useState(true);
      const [value, setValue] = useState('initial');
      return (
        <>
          <button onClick={() => setVisible((v) => !v)}>toggle</button>
          <span data-testid="value">{value}</span>
          {React.createElement(
            Activity!,
            { mode: visible ? 'visible' : 'hidden' },
            <CedarPolicyEditor value={value} onChange={setValue} />,
          )}
        </>
      );
    }

    const { getByText, getByTestId } = render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );

    // StrictMode leaves one live editor/model.
    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(1);
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(1);

    // User edit propagates to controlled state.
    fake.editors[fake.editors.length - 1].simulateChange('edited');
    await waitFor(() => expect(getByTestId('value').textContent).toBe('edited'));

    fireEvent.click(getByText('toggle'));
    await flush();
    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(0);
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(0);

    fireEvent.click(getByText('toggle'));
    await flush();
    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(1);
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(1);
    expect(fake.editors[fake.editors.length - 1].getValue()).toBe('edited');
  });
});
