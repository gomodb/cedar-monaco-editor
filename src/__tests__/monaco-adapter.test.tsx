// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { Activity, StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CedarEditorDiagnostic, CedarEditorHandle } from '../index';
import {
  CedarJsonEditor,
  CedarPolicyEditor,
  CedarProvider,
  CedarSchemaEditor,
  useCedar,
} from '../index';
import type { CedarWorkerRequest, CedarWorkerResponse } from '../workers/cedar.protocol';

type InitMode = 'ready' | 'not-ready' | 'silent' | 'manual';

interface FakeWorkerConfig {
  init?: InitMode;
  initError?: string;
  version?: string;
  holdPolicyValidations?: boolean;
  policyDiagnostics?: CedarEditorDiagnostic[];
  schemaDiagnostics?: CedarEditorDiagnostic[];
  jsonDiagnostics?: CedarEditorDiagnostic[];
  formatted?: string | null;
}

/**
 * Unified-protocol worker stand-in. It implements the single shared worker
 * contract: init / validate-policy / format-policy / validate-schema /
 * validate-json requests and their *-response messages.
 */
class FakeWorker {
  static instances: FakeWorker[] = [];

  readonly config: FakeWorkerConfig;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  readonly posted: CedarWorkerRequest[] = [];
  readonly terminate = vi.fn(() => {
    this.terminated = true;
  });

  readonly postMessage = vi.fn((message: CedarWorkerRequest) => {
    this.posted.push(message);

    switch (message.type) {
      case 'init': {
        const mode = this.config.init ?? 'ready';
        if (mode === 'ready') queueMicrotask(() => this.respondInit(true));
        else if (mode === 'not-ready') queueMicrotask(() => this.respondInit(false));
        // 'silent' and 'manual' leave init pending until the test decides.
        break;
      }
      case 'validate-policy': {
        if (this.config.holdPolicyValidations) break;
        const diagnostics = this.config.policyDiagnostics ?? [];
        queueMicrotask(() => {
          this.emit({ type: 'validate-policy-response', id: message.id, diagnostics });
        });
        break;
      }
      case 'format-policy': {
        const formatted =
          this.config.formatted === undefined ? 'formatted policy' : this.config.formatted;
        queueMicrotask(() => {
          this.emit({ type: 'format-policy-response', id: message.id, formatted });
        });
        break;
      }
      case 'validate-schema': {
        const diagnostics = this.config.schemaDiagnostics ?? [];
        queueMicrotask(() => {
          this.emit({ type: 'validate-schema-response', id: message.id, diagnostics });
        });
        break;
      }
      case 'validate-json': {
        const diagnostics = this.config.jsonDiagnostics ?? [];
        queueMicrotask(() => {
          this.emit({ type: 'validate-json-response', id: message.id, diagnostics });
        });
        break;
      }
    }
  });

  constructor(config: FakeWorkerConfig = {}) {
    this.config = config;
    FakeWorker.instances.push(this);
  }

  respondInit(ready = true, version = this.config.version ?? '4.16.0'): void {
    const response: CedarWorkerResponse = ready
      ? { type: 'init-response', ready: true, version }
      : {
          type: 'init-response',
          ready: false,
          version: '',
          ...(this.config.initError ? { error: this.config.initError } : {}),
        };
    this.emit(response);
  }

  messagesOfType<T extends CedarWorkerRequest['type']>(
    type: T,
  ): Array<Extract<CedarWorkerRequest, { type: T }>> {
    return this.posted.filter(
      (message): message is Extract<CedarWorkerRequest, { type: T }> => message.type === type,
    );
  }

  emit(message: CedarWorkerResponse): void {
    if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent);
  }
}

type Listener = () => void;

type FakeModel = {
  value: string;
  disposed: boolean;
  getValue: () => string;
  getLineContent: (lineNumber: number) => string;
  getOffsetAt: (position: { lineNumber: number; column: number }) => number;
  getWordUntilPosition: (position: { lineNumber: number; column: number }) => {
    word: string;
    startColumn: number;
    endColumn: number;
  };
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
  focus: ReturnType<typeof vi.fn>;
  formatRun: ReturnType<typeof vi.fn>;
  getAction: ReturnType<typeof vi.fn>;
  layout: ReturnType<typeof vi.fn>;
  simulateChange: (value: string) => void;
};

function rangeFor(value: string) {
  const lines = value.split('\n');
  return {
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: lines.length,
    endColumn: lines[lines.length - 1].length + 1,
  };
}

function createFakeMonaco() {
  const models: FakeModel[] = [];
  const editors: FakeEditor[] = [];
  const registeredLanguages = new Set<string>();

  const monaco = {
    languages: {
      CompletionItemKind: {
        Keyword: 17,
        Class: 5,
        Function: 3,
        Property: 9,
        Variable: 4,
        Value: 12,
        TypeParameter: 25,
      },
      CodeActionKind: { QuickFix: 'quickfix' },
      getLanguages: vi.fn(() => [...registeredLanguages].map((id) => ({ id }))),
      register: vi.fn(({ id }: { id: string }) => {
        registeredLanguages.add(id);
      }),
      setMonarchTokensProvider: vi.fn(),
      setLanguageConfiguration: vi.fn(),
      registerDocumentFormattingEditProvider: vi.fn(),
      registerCompletionItemProvider: vi.fn((_language: string, _provider: unknown) => ({
        dispose: vi.fn(),
      })),
      registerHoverProvider: vi.fn((_language: string, _provider: unknown) => ({
        dispose: vi.fn(),
      })),
      registerCodeActionProvider: vi.fn((_language: string, _provider: unknown) => ({
        dispose: vi.fn(),
      })),
    },
    editor: {
      EditorOption: { readOnly: 1 },
      createModel: vi.fn((value: string) => {
        const model: FakeModel = {
          value,
          disposed: false,
          getValue: () => model.value,
          getLineContent: (lineNumber) => model.value.split('\n')[lineNumber - 1] ?? '',
          getOffsetAt: (position) => {
            const lines = model.value.split('\n');
            let offset = 0;
            for (let index = 0; index < position.lineNumber - 1; index += 1) {
              offset += (lines[index]?.length ?? 0) + 1;
            }
            return offset + position.column - 1;
          },
          getWordUntilPosition: (position) => {
            const line = model.value.split('\n')[position.lineNumber - 1] ?? '';
            const before = line.slice(0, position.column - 1);
            const word = /[A-Za-z0-9_]*$/.exec(before)?.[0] ?? '';
            return {
              word,
              startColumn: position.column - word.length,
              endColumn: position.column,
            };
          },
          getFullModelRange: () => rangeFor(model.value),
          dispose: vi.fn(() => {
            model.disposed = true;
          }),
        };
        models.push(model);
        return model;
      }),
      create: vi.fn(
        (_container: HTMLElement, opts: { model: FakeModel } & Record<string, unknown>) => {
          const model = opts.model;
          const listeners = new Set<Listener>();
          const notify = () => {
            for (const listener of [...listeners]) listener();
          };
          const formatRun = vi.fn(async () => {});

          const editor: FakeEditor = {
            disposed: false,
            getModel: () => model,
            getValue: () => model.value,
            setValue: vi.fn((next: string) => {
              model.value = next;
              notify();
            }),
            getOption: vi.fn(() => false),
            updateOptions: vi.fn(),
            pushUndoStop: vi.fn(),
            executeEdits: vi.fn((_source: string, edits: Array<{ text: string }>) => {
              model.value = edits[0]?.text ?? '';
              notify();
            }),
            onDidChangeModelContent: vi.fn((listener: Listener) => {
              listeners.add(listener);
              return {
                dispose: vi.fn(() => {
                  listeners.delete(listener);
                }),
              };
            }),
            dispose: vi.fn(() => {
              editor.disposed = true;
            }),
            focus: vi.fn(),
            formatRun,
            getAction: vi.fn((id: string) =>
              id === 'editor.action.formatDocument' ? { run: formatRun } : null,
            ),
            layout: vi.fn(),
            simulateChange: (next: string) => {
              model.value = next;
              notify();
            },
          };
          editors.push(editor);
          return editor;
        },
      ),
      setTheme: vi.fn((_theme: string) => {}),
      setModelLanguage: vi.fn((_model: FakeModel, _language: string) => {}),
      setModelMarkers: vi.fn((_model: FakeModel, _owner: string, _markers: unknown[]) => {}),
    },
  };

  return { monaco, models, editors };
}

type FakeMonaco = ReturnType<typeof createFakeMonaco>;

interface ProviderRenderOptions {
  strict?: boolean;
  fake?: FakeMonaco;
  workerConfig?: FakeWorkerConfig;
  initTimeoutMs?: number;
}

/**
 * Renders `ui` below a CedarProvider backed by the fake Monaco and fake
 * unified worker. `rerender` keeps the same Provider mounted so its shared
 * service/worker survive prop-driven updates.
 */
function renderWithProvider(ui: React.ReactNode, options: ProviderRenderOptions = {}) {
  const fake = options.fake ?? createFakeMonaco();
  const workerConfig = options.workerConfig ?? {};
  const workerFactory = vi.fn(() => new FakeWorker(workerConfig) as unknown as Worker);

  const tree = (children: React.ReactNode) => {
    const provider = (
      <CedarProvider
        monaco={fake.monaco as never}
        workerFactory={workerFactory}
        initTimeoutMs={options.initTimeoutMs}
      >
        {children}
      </CedarProvider>
    );
    return options.strict ? <StrictMode>{provider}</StrictMode> : provider;
  };

  const utils = render(tree(ui));
  return {
    ...utils,
    fake,
    workerConfig,
    workerFactory,
    rerender: (next: React.ReactNode) => utils.rerender(tree(next)),
  };
}

const flush = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

let errorSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

describe('owned Monaco adapter with CedarProvider + shared Cedar worker', () => {
  beforeEach(() => {
    cleanup();
    FakeWorker.instances = [];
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

  it('StrictMode keeps one live editor/model per component and one shared worker, then disposes on unmount', async () => {
    const policyValidate = vi.fn();
    const schemaValidate = vi.fn();
    const jsonValidate = vi.fn();

    const { fake, unmount } = renderWithProvider(
      <>
        <CedarPolicyEditor
          value="permit(principal, action, resource);"
          onValidate={policyValidate}
        />
        <CedarSchemaEditor value="entity User;" onValidate={schemaValidate} />
        <CedarJsonEditor value="{}" mode={{ type: 'json' }} onValidate={jsonValidate} />
      </>,
      { strict: true },
    );

    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1), { timeout: 3000 });
    const worker = FakeWorker.instances[0];

    await waitFor(
      () => {
        expect(worker.messagesOfType('validate-policy').length).toBeGreaterThanOrEqual(1);
        expect(worker.messagesOfType('validate-schema').length).toBeGreaterThanOrEqual(1);
        expect(worker.messagesOfType('validate-json').length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 3000 },
    );
    await waitFor(
      () => {
        expect(policyValidate).toHaveBeenLastCalledWith([]);
        expect(schemaValidate).toHaveBeenLastCalledWith([]);
        expect(jsonValidate).toHaveBeenLastCalledWith([]);
      },
      { timeout: 3000 },
    );

    // Provider's deferred dispose keeps the shared worker alive across
    // StrictMode's setup -> cleanup -> setup cycle; one init only.
    expect(worker.messagesOfType('init')).toHaveLength(1);
    expect(worker.terminated).toBe(false);

    // StrictMode double-invokes editor effects: 6 created, 3 live.
    expect(fake.editors).toHaveLength(6);
    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(3);
    expect(fake.models).toHaveLength(6);
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(3);

    expect(fake.monaco.languages.register).toHaveBeenCalledWith({ id: 'cedar' });
    expect(fake.monaco.languages.register).toHaveBeenCalledWith({ id: 'cedarschema' });
    expect(fake.monaco.languages.registerDocumentFormattingEditProvider).toHaveBeenCalledTimes(1);
    expect(fake.monaco.editor.setModelMarkers).toHaveBeenCalled();

    unmount();
    await waitFor(() => expect(worker.terminated).toBe(true));
    expect(fake.editors.every((e) => e.disposed)).toBe(true);
    expect(fake.models.every((m) => m.disposed)).toBe(true);
  });

  it('creates the shared worker lazily on first request and reuses it for every editor', async () => {
    const policyValidate = vi.fn();
    const schemaValidate = vi.fn();
    const jsonValidate = vi.fn();

    const { fake, workerFactory, rerender } = renderWithProvider(<div data-testid="empty" />);

    // Provider alone must not create a worker.
    expect(workerFactory).not.toHaveBeenCalled();
    expect(FakeWorker.instances).toHaveLength(0);

    rerender(
      <>
        <CedarPolicyEditor
          value="permit(principal, action, resource);"
          onValidate={policyValidate}
        />
        <CedarSchemaEditor value="entity User;" onValidate={schemaValidate} />
        <CedarJsonEditor
          value="{}"
          mode={{ type: 'context', action: { actionType: 'read', id: 'photo-1' } }}
          onValidate={jsonValidate}
        />
      </>,
    );

    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1), { timeout: 3000 });
    const worker = FakeWorker.instances[0];

    await waitFor(
      () => {
        expect(worker.messagesOfType('validate-policy').length).toBeGreaterThanOrEqual(1);
        expect(worker.messagesOfType('validate-schema').length).toBeGreaterThanOrEqual(1);
        expect(worker.messagesOfType('validate-json').length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 3000 },
    );
    await waitFor(
      () => {
        expect(policyValidate).toHaveBeenLastCalledWith([]);
        expect(schemaValidate).toHaveBeenLastCalledWith([]);
        expect(jsonValidate).toHaveBeenLastCalledWith([]);
      },
      { timeout: 3000 },
    );

    expect(workerFactory).toHaveBeenCalledTimes(1);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker.messagesOfType('init')).toHaveLength(1);

    // Unified protocol: distinct request types on the same worker. The
    // editor-facing context actionType is forwarded as-is; the worker accepts
    // both actionType and the legacy action.type and normalizes them.
    const jsonRequest = worker.messagesOfType('validate-json')[0];
    expect(jsonRequest.mode).toEqual({
      type: 'context',
      action: { actionType: 'read', id: 'photo-1' },
    });
    expect(jsonRequest.content).toBe('{}');
    expect(jsonRequest.id).toBeTypeOf('number');

    expect(fake.editors).toHaveLength(3);
    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(3);
  });

  it('gives each CedarProvider its own shared worker', async () => {
    const first = renderWithProvider(
      <CedarPolicyEditor value="permit(principal, action, resource);" onValidate={vi.fn()} />,
    );
    const second = renderWithProvider(
      <CedarSchemaEditor value="entity User;" onValidate={vi.fn()} />,
    );

    await waitFor(
      () => {
        expect(FakeWorker.instances).toHaveLength(2);
        expect(
          FakeWorker.instances.filter(
            (worker) => worker.messagesOfType('validate-policy').length > 0,
          ),
        ).toHaveLength(1);
        expect(
          FakeWorker.instances.filter(
            (worker) => worker.messagesOfType('validate-schema').length > 0,
          ),
        ).toHaveLength(1);
      },
      { timeout: 3000 },
    );

    expect(first.workerFactory).toHaveBeenCalledTimes(1);
    expect(second.workerFactory).toHaveBeenCalledTimes(1);
    expect(first.fake.editors.filter((e) => !e.disposed)).toHaveLength(1);
    expect(second.fake.editors.filter((e) => !e.disposed)).toHaveLength(1);
  });

  it('shares the provider worker between useCedar and editors', async () => {
    const hookResult = vi.fn();

    function Harness() {
      const cedar = useCedar();
      return (
        <>
          <span data-testid="hook-ready">{String(cedar.isReady)}</span>
          <button
            type="button"
            onClick={async () => {
              const result = await cedar.validate('permit(principal, action, resource);');
              hookResult(result);
            }}
          >
            validate-through-hook
          </button>
          <CedarPolicyEditor value="permit(principal, action, resource);" />
        </>
      );
    }

    const { fake, getByTestId, getByText } = renderWithProvider(<Harness />);

    await waitFor(() => expect(getByTestId('hook-ready').textContent).toBe('true'), {
      timeout: 3000,
    });
    expect(FakeWorker.instances).toHaveLength(1);
    const worker = FakeWorker.instances[0];

    // The editor validation (after debounce) uses the hook's already-created worker.
    await waitFor(
      () => expect(worker.messagesOfType('validate-policy').length).toBeGreaterThanOrEqual(1),
      { timeout: 3000 },
    );

    fireEvent.click(getByText('validate-through-hook'));

    await waitFor(() => expect(hookResult).toHaveBeenCalledWith({ success: true, errors: [] }));
    await waitFor(
      () => expect(worker.messagesOfType('validate-policy').length).toBeGreaterThanOrEqual(2),
      { timeout: 3000 },
    );

    // Still one worker and one live editor: hook and editor share both.
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker.terminated).toBe(false);
    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(1);
  });

  it('syncs controlled value without echoing onChange and reports user edits', () => {
    const onChange = vi.fn();
    const { fake, rerender } = renderWithProvider(
      <CedarPolicyEditor value="one" onChange={onChange} />,
    );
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
    const { fake, rerender } = renderWithProvider(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        theme="vs"
        options={{ readOnly: false }}
      />,
    );
    const editor = fake.editors[fake.editors.length - 1];
    expect(fake.monaco.editor.setTheme).toHaveBeenLastCalledWith('vs');

    rerender(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        theme="vs-dark"
        options={{ readOnly: true }}
      />,
    );

    expect(editor.updateOptions).toHaveBeenLastCalledWith({
      readOnly: true,
      ariaLabel: 'Editor content',
    });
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

    renderWithProvider(<Parent />);

    await waitFor(() => expect(calls).toBeGreaterThan(0), { timeout: 3000 });
    await flush(450);
    const settled = calls;
    await flush(450);
    expect(calls).toBe(settled);
  });

  it('ignores superseded in-flight validation results and stops callbacks after unmount', async () => {
    const initialDiagnostic: CedarEditorDiagnostic = {
      message: 'initial error',
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 2,
    };
    const staleDiagnostic: CedarEditorDiagnostic = {
      message: 'stale error',
      severity: 'error',
      startLineNumber: 1,
      startColumn: 3,
      endLineNumber: 1,
      endColumn: 4,
    };
    const onValidate = vi.fn();
    const workerConfig: FakeWorkerConfig = { policyDiagnostics: [initialDiagnostic] };
    const { fake, unmount } = renderWithProvider(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        debounceMs={10}
        onValidate={onValidate}
      />,
      { workerConfig },
    );
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1), { timeout: 3000 });
    const worker = FakeWorker.instances[0];
    await waitFor(() => expect(onValidate).toHaveBeenLastCalledWith([initialDiagnostic]), {
      timeout: 3000,
    });
    const markerCalls = fake.monaco.editor.setModelMarkers.mock.calls.length;

    // Hold the next validation, then supersede it while it is in flight.
    workerConfig.holdPolicyValidations = true;
    const editor = fake.editors[0];
    editor.simulateChange('permit(principal, action, resource) when { true };');
    await waitFor(() => expect(worker.messagesOfType('validate-policy')).toHaveLength(2), {
      timeout: 3000,
    });
    const superseded = worker.messagesOfType('validate-policy')[1];
    editor.simulateChange('permit(principal, action, resource) when { false };');

    // A late response for the superseded request must not clear markers or win.
    worker.emit({
      type: 'validate-policy-response',
      id: superseded.id,
      diagnostics: [staleDiagnostic],
    });
    await flush(30);
    expect(onValidate).not.toHaveBeenCalledWith([staleDiagnostic]);
    expect(fake.monaco.editor.setModelMarkers.mock.calls.length).toBe(markerCalls);

    // The latest request resolves normally; unmounting emits nothing further.
    await waitFor(() => expect(worker.messagesOfType('validate-policy')).toHaveLength(3), {
      timeout: 3000,
    });
    const latest = worker.messagesOfType('validate-policy')[2];
    worker.emit({ type: 'validate-policy-response', id: latest.id, diagnostics: [] });
    await waitFor(() => expect(onValidate).toHaveBeenLastCalledWith([]), { timeout: 3000 });
    expect(fake.monaco.editor.setModelMarkers).toHaveBeenLastCalledWith(
      fake.models[0],
      'cedar',
      [],
    );
    const callsBeforeUnmount = onValidate.mock.calls.length;
    unmount();
    await flush(40);
    expect(onValidate.mock.calls.length).toBe(callsBeforeUnmount);
  });

  it('shows an error state and reports Monaco initialization failures', () => {
    const onError = vi.fn();
    const fake = createFakeMonaco();
    fake.monaco.editor.create.mockImplementationOnce(() => {
      throw new Error('monaco init failed');
    });

    const { getByRole } = renderWithProvider(
      <CedarPolicyEditor value="permit(principal, action, resource);" onError={onError} />,
      { fake },
    );

    expect(getByRole('alert').textContent).toContain('Failed to load editor');
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'monaco init failed' }),
    );
    expect(errorSpy).toHaveBeenCalled();
    expect(fake.models.every((model) => model.disposed)).toBe(true);
    // No validation request has been scheduled/fired yet, so no worker is
    // needed to render the error state.
    expect(FakeWorker.instances).toHaveLength(0);
    // This test intentionally triggers the adapter's error logging.
    errorSpy.mockClear();
  });

  it('shows an error alert on the client without CedarProvider and never creates a worker', async () => {
    const onError = vi.fn();
    const onValidate = vi.fn();

    const { getByRole } = render(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        onError={onError}
        onValidate={onValidate}
      />,
    );

    expect(getByRole('alert').textContent).toContain('Failed to load editor');
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('CedarProvider is required'),
      }),
    );
    expect(errorSpy).toHaveBeenCalled();

    // Give the would-be 300ms debounce time to fire: without a provider there
    // is no validation run and no worker fallback.
    await flush(350);
    expect(onValidate).not.toHaveBeenCalled();
    expect(FakeWorker.instances).toHaveLength(0);

    errorSpy.mockClear();
    warnSpy.mockClear();
  });

  it('uses custom error text on the client without CedarProvider', () => {
    render(
      <CedarPolicyEditor
        value="permit(principal, action, resource);"
        errorText="Cedar editor unavailable"
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain('Cedar editor unavailable');
    errorSpy.mockClear();
  });

  it('applies readOnly/ariaLabel/className/options and exposes the imperative handle', async () => {
    const handleRef = React.createRef<CedarEditorHandle>();
    const { fake, container, rerender } = renderWithProvider(
      <CedarPolicyEditor
        ref={handleRef}
        value="permit(principal, action, resource);"
        readOnly
        ariaLabel="Policy editor"
        className="policy-editor"
        options={{ fontSize: 14 }}
      />,
    );

    await waitFor(() => expect(fake.editors).toHaveLength(1));
    const wrapper = container.querySelector('.cedar-monaco-editor.policy-editor');
    expect(wrapper?.getAttribute('role')).toBe('group');
    expect(wrapper?.getAttribute('aria-label')).toBe('Policy editor');
    expect(fake.monaco.editor.create).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ readOnly: true, ariaLabel: 'Policy editor', fontSize: 14 }),
    );

    act(() => {
      handleRef.current?.focus();
      handleRef.current?.layout();
    });
    expect(fake.editors[0].focus).toHaveBeenCalled();
    expect(fake.editors[0].layout).toHaveBeenCalled();
    expect(handleRef.current?.getEditor()).toBe(fake.editors[0]);
    expect(handleRef.current?.getModel()).toBe(fake.models[0]);

    await act(async () => {
      await handleRef.current?.format();
    });
    expect(fake.editors[0].getAction).toHaveBeenCalledWith('editor.action.formatDocument');
    expect(fake.editors[0].formatRun).toHaveBeenCalled();

    rerender(
      <CedarPolicyEditor
        ref={handleRef}
        value="permit(principal, action, resource);"
        ariaLabel="Updated policy editor"
        readOnly={false}
      />,
    );
    await waitFor(() =>
      expect(fake.editors[0].updateOptions).toHaveBeenCalledWith(
        expect.objectContaining({ readOnly: false, ariaLabel: 'Updated policy editor' }),
      ),
    );

    rerender(<CedarPolicyEditor ref={handleRef} value="permit(principal, action, resource);" />);
    await waitFor(() =>
      expect(fake.editors[0].updateOptions).toHaveBeenLastCalledWith(
        expect.objectContaining({ readOnly: false, ariaLabel: 'Editor content' }),
      ),
    );
  });

  it('binds a Cedar JSON schema to schema-aware policy completions', async () => {
    const schema = {
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { department: { type: 'String' } },
            },
          },
          Photo: { shape: { type: 'Record', attributes: {} } },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['Photo'],
            },
          },
        },
      },
    };
    const policy = 'permit(principal is ';
    const { fake } = renderWithProvider(
      <CedarPolicyEditor
        value={policy}
        schema={{ type: 'cedarJson', value: JSON.stringify(schema) }}
      />,
    );

    await waitFor(() => expect(fake.editors).toHaveLength(1));
    const registration = fake.monaco.languages.registerCompletionItemProvider.mock.calls.find(
      (call) => call[0] === 'cedar',
    );
    const provider = registration?.[1] as unknown as {
      provideCompletionItems: (
        model: FakeModel,
        position: { lineNumber: number; column: number },
      ) => {
        suggestions: Array<{
          label: string | { label: string };
          range?: { startColumn: number; endColumn: number };
        }>;
      };
    };
    expect(provider).toBeDefined();
    const result = provider.provideCompletionItems(fake.models[0], {
      lineNumber: 1,
      column: policy.length + 1,
    });
    const labels = result.suggestions.map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label,
    );
    expect(labels).toEqual(expect.arrayContaining(['App::User', 'App::Photo']));

    const namespaced = 'permit(principal is App::';
    fake.models[0].value = namespaced;
    const namespacedResult = provider.provideCompletionItems(fake.models[0], {
      lineNumber: 1,
      column: namespaced.length + 1,
    });
    const user = namespacedResult.suggestions.find(
      (item) => (typeof item.label === 'string' ? item.label : item.label.label) === 'App::User',
    );
    expect(user?.range).toMatchObject({
      startColumn: namespaced.indexOf('App::') + 1,
      endColumn: namespaced.length + 1,
    });
  });

  it('registers only the language providers needed by the mounted editor', async () => {
    const { fake } = renderWithProvider(
      <CedarPolicyEditor value="permit(principal, action, resource);" onValidate={vi.fn()} />,
    );
    await waitFor(() => expect(fake.editors).toHaveLength(1));

    const completionLanguages = fake.monaco.languages.registerCompletionItemProvider.mock.calls.map(
      (call) => call[0],
    );
    expect(completionLanguages).toContain('cedar');
    expect(completionLanguages).not.toContain('json');
    expect(completionLanguages).not.toContain('cedarschema');

    const hoverLanguages = fake.monaco.languages.registerHoverProvider.mock.calls.map(
      (call) => call[0],
    );
    expect(hoverLanguages).toContain('cedar');
    expect(hoverLanguages).not.toContain('json');
    expect(hoverLanguages).not.toContain('cedarschema');

    expect(fake.monaco.languages.register.mock.calls.map((call) => call[0])).toEqual([
      { id: 'cedar' },
    ]);

    const codeActionLanguages = fake.monaco.languages.registerCodeActionProvider.mock.calls.map(
      (call) => call[0],
    );
    expect(codeActionLanguages).toEqual(expect.arrayContaining(['cedar', 'cedarschema']));
    expect(codeActionLanguages).not.toContain('json');
  });

  it('registers only schema-editor providers for a mounted schema editor', async () => {
    const { fake } = renderWithProvider(
      <CedarSchemaEditor value="entity User;" onValidate={vi.fn()} />,
    );
    await waitFor(() => expect(fake.editors).toHaveLength(1));

    expect(
      fake.monaco.languages.registerCompletionItemProvider.mock.calls.map((call) => call[0]),
    ).toEqual(['cedarschema']);
    expect(fake.monaco.languages.registerHoverProvider.mock.calls.map((call) => call[0])).toEqual([
      'cedarschema',
    ]);
    expect(fake.monaco.languages.register.mock.calls.map((call) => call[0])).toEqual([
      { id: 'cedarschema' },
    ]);
    const codeActionLanguages = fake.monaco.languages.registerCodeActionProvider.mock.calls.map(
      (call) => call[0],
    );
    expect(codeActionLanguages).toEqual(expect.arrayContaining(['cedar', 'cedarschema']));
    expect(codeActionLanguages).not.toContain('json');
  });

  it('registers only JSON providers for a mounted JSON editor', async () => {
    const { fake } = renderWithProvider(
      <CedarJsonEditor value="{}" mode={{ type: 'json' }} onValidate={vi.fn()} />,
    );
    await waitFor(() => expect(fake.editors).toHaveLength(1));

    expect(
      fake.monaco.languages.registerCompletionItemProvider.mock.calls.map((call) => call[0]),
    ).toEqual(['json']);
    expect(fake.monaco.languages.registerHoverProvider.mock.calls.map((call) => call[0])).toEqual([
      'json',
    ]);
    expect(fake.monaco.languages.register).not.toHaveBeenCalled();
    expect(
      fake.monaco.languages.registerCodeActionProvider.mock.calls.map((call) => call[0]),
    ).toEqual(['json']);
  });

  it('fails open when the shared worker reports init failure', async () => {
    const onValidate = vi.fn();

    const { queryByRole } = renderWithProvider(
      <CedarPolicyEditor value="permit(principal, action, resource);" onValidate={onValidate} />,
      { workerConfig: { init: 'not-ready' } },
    );

    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1), { timeout: 3000 });
    const worker = FakeWorker.instances[0];
    await waitFor(() => expect(worker.terminated).toBe(true), { timeout: 2000 });
    await waitFor(() => expect(onValidate).toHaveBeenLastCalledWith([]), { timeout: 2000 });

    // A failed worker must not break the editor or surface an alert; validation
    // simply fails open with no diagnostics.
    expect(queryByRole('alert')).toBeNull();
    expect(worker.messagesOfType('validate-policy')).toHaveLength(0);
  });

  it('recreates cleanly across React 19 Activity hide/show while keeping the shared worker', async () => {
    const validate = vi.fn();

    function Harness() {
      const [visible, setVisible] = useState(true);
      const [value, setValue] = useState('initial');
      return (
        <>
          <button type="button" onClick={() => setVisible((v) => !v)}>
            toggle
          </button>
          <span data-testid="value">{value}</span>
          <Activity mode={visible ? 'visible' : 'hidden'}>
            <CedarPolicyEditor value={value} onChange={setValue} onValidate={validate} />
          </Activity>
        </>
      );
    }

    const { fake, getByText, getByTestId } = renderWithProvider(<Harness />, {
      strict: true,
    });

    // Wait for the first real validation so the shared worker exists.
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1), { timeout: 3000 });
    const worker = FakeWorker.instances[0];
    await waitFor(
      () => expect(worker.messagesOfType('validate-policy').length).toBeGreaterThanOrEqual(1),
      { timeout: 3000 },
    );

    expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(1);
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(1);

    // User edit propagates to controlled state.
    fake.editors[fake.editors.length - 1].simulateChange('edited');
    await waitFor(() => expect(getByTestId('value').textContent).toBe('edited'));

    fireEvent.click(getByText('toggle'));
    await waitFor(() => expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(0), {
      timeout: 2000,
    });
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(0);
    // The shared worker belongs to the still-mounted Provider, so hiding the
    // editor must not terminate it.
    expect(worker.terminated).toBe(false);
    expect(FakeWorker.instances).toHaveLength(1);

    const callsBeforeShow = validate.mock.calls.length;

    fireEvent.click(getByText('toggle'));
    await waitFor(() => expect(fake.editors.filter((e) => !e.disposed)).toHaveLength(1), {
      timeout: 2000,
    });
    expect(fake.models.filter((m) => !m.disposed)).toHaveLength(1);
    expect(fake.editors[fake.editors.length - 1].getValue()).toBe('edited');
    expect(worker.terminated).toBe(false);
    expect(FakeWorker.instances).toHaveLength(1);

    // Showing the Activity re-runs validation on the same shared worker.
    await waitFor(() => expect(validate.mock.calls.length).toBeGreaterThan(callsBeforeShow), {
      timeout: 3000,
    });
    expect(worker.messagesOfType('init')).toHaveLength(1);
  });
});
