// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CedarEditorDiagnostic } from '../index';
import { CedarProvider, useCedar } from '../index';
import type { CedarWorkerRequest, CedarWorkerResponse } from '../workers/cedar.protocol';

type InitMode = 'ready' | 'not-ready' | 'silent' | 'manual';

interface FakeWorkerConfig {
  init?: InitMode;
  initError?: string;
  version?: string;
  policyDiagnostics?: CedarEditorDiagnostic[];
  schemaDiagnostics?: CedarEditorDiagnostic[];
  jsonDiagnostics?: CedarEditorDiagnostic[];
  formatted?: string | null;
  /** Leave validate-policy requests pending so a worker failure can be injected. */
  holdValidateRequests?: boolean;
}

function errorDiagnostic(message: string): CedarEditorDiagnostic {
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 8,
  };
}

/** Unified-protocol shared Cedar worker stand-in used by the hook tests. */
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
        break;
      }
      case 'validate-policy': {
        if (this.config.holdValidateRequests) break;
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
      case 'describe-schema': {
        queueMicrotask(() => {
          this.emit({
            type: 'describe-schema-response',
            id: message.id,
            schema: { App: { entityTypes: {}, actions: {} } },
          });
        });
        break;
      }
      case 'link-schemas': {
        queueMicrotask(() => {
          this.emit({
            type: 'link-schemas-response',
            id: message.id,
            schema: { App: { entityTypes: {}, actions: {} } },
            complete: false,
            externalEntityTypes: ['App::Team'],
            externalActions: [],
          });
        });
        break;
      }
      case 'schema-completeness': {
        queueMicrotask(() => {
          this.emit({
            type: 'schema-completeness-response',
            id: message.id,
            complete: true,
            externalEntityTypes: [],
            externalActions: [],
          });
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

  private emit(message: CedarWorkerResponse): void {
    if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent);
  }
}

function createMinimalMonaco() {
  const registered = new Set<string>();
  return {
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
}

function renderUseCedar(config: FakeWorkerConfig, initTimeoutMs?: number) {
  const monaco = createMinimalMonaco();
  const workerFactory = vi.fn(() => new FakeWorker(config) as unknown as Worker);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CedarProvider
      monaco={monaco as never}
      workerFactory={workerFactory}
      initTimeoutMs={initTimeoutMs}
    >
      {children}
    </CedarProvider>
  );
  const rendered = renderHook(() => useCedar(), { wrapper });
  return { ...rendered, workerFactory, monaco };
}

let errorSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

describe('useCedar (worker-backed, provider-scoped)', () => {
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

  it('connects to the provider worker and exposes isReady, cedarVersion, and error', async () => {
    const { result } = renderUseCedar({ init: 'manual' });

    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1));
    const worker = FakeWorker.instances[0];
    expect(worker.messagesOfType('init')).toHaveLength(1);

    expect(result.current.isReady).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.cedarVersion).toBe('');

    act(() => {
      worker.respondInit(true, '4.16.0');
    });

    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.cedarVersion).toBe('4.16.0');
    expect(result.current.error).toBeNull();
    expect(FakeWorker.instances).toHaveLength(1);
  });

  it('runs validate, format, and parse asynchronously through the unified worker protocol', async () => {
    const config: FakeWorkerConfig = {
      formatted: 'permit(\n  principal,\n  action,\n  resource\n);',
    };
    const { result } = renderUseCedar(config);

    await waitFor(() => expect(result.current.isReady).toBe(true), { timeout: 2000 });
    const worker = FakeWorker.instances[0];
    expect(worker.messagesOfType('init')).toHaveLength(1);

    // All three methods are Promise-returning even after the worker is ready.
    const validation = result.current.validate('permit(principal, action, resource);');
    expect(validation).toBeInstanceOf(Promise);
    await expect(validation).resolves.toEqual({ success: true, errors: [] });

    const withSchema = result.current.validate('permit(principal, action, resource);', '{}');
    expect(withSchema).toBeInstanceOf(Promise);
    await expect(withSchema).resolves.toEqual({ success: true, errors: [] });

    const policyRequests = worker.messagesOfType('validate-policy');
    const schemaRequest = policyRequests[policyRequests.length - 1];
    expect(schemaRequest).toMatchObject({
      type: 'validate-policy',
      content: 'permit(principal, action, resource);',
      schema: '{}',
    });
    expect(schemaRequest.id).toBeTypeOf('number');

    // Concurrent format + parse requests correlate by id on the shared worker.
    const [formatResult, parseResult] = await Promise.all([
      result.current.format('permit(principal,action,resource);'),
      result.current.parse('permit(principal, action, resource);'),
    ]);
    expect(formatResult).toEqual({
      success: true,
      formatted: 'permit(\n  principal,\n  action,\n  resource\n);',
    });
    expect(parseResult).toEqual({ success: true, errors: [] });

    const formatRequests = worker.messagesOfType('format-policy');
    expect(formatRequests).toHaveLength(1);
    expect(formatRequests[0].content).toBe('permit(principal,action,resource);');

    const allPolicyRequests = worker.messagesOfType('validate-policy');
    const parseRequest = allPolicyRequests[allPolicyRequests.length - 1];
    expect(parseRequest.content).toBe('permit(principal, action, resource);');
    expect(parseRequest.schema).toBeUndefined();

    // Diagnostics are reduced to error message strings for validate and parse.
    config.policyDiagnostics = [
      errorDiagnostic('unexpected token'),
      errorDiagnostic('missing semicolon'),
    ];
    await expect(result.current.validate('bad', '{}')).resolves.toEqual({
      success: false,
      errors: ['unexpected token', 'missing semicolon'],
    });
    await expect(result.current.parse('bad')).resolves.toEqual({
      success: false,
      errors: ['unexpected token', 'missing semicolon'],
    });

    // Formatting failures (formatted: null) fail open with the original policy.
    config.formatted = null;
    await expect(result.current.format('bad')).resolves.toEqual({
      success: false,
      formatted: 'bad',
    });
  });

  it('supports linked validation, schema linking, and schema completeness', async () => {
    const { result } = renderUseCedar({});
    await waitFor(() => expect(result.current.isReady).toBe(true), { timeout: 2000 });
    const worker = FakeWorker.instances[0];

    const schemas = [
      { type: 'cedarJson' as const, value: '{}' },
      { type: 'cedarJson' as const, value: '{"App":{"entityTypes":{},"actions":{}}}' },
    ];
    const linked = await result.current.linkSchemas(schemas);
    expect(linked).toEqual({
      success: true,
      schema: { App: { entityTypes: {}, actions: {} } },
      complete: false,
      externalEntityTypes: ['App::Team'],
      externalActions: [],
      errors: [],
    });
    expect(worker.messagesOfType('link-schemas')[0]).toMatchObject({
      type: 'link-schemas',
      schemas,
    });

    const completeness = await result.current.schemaCompleteness('{}');
    expect(completeness).toEqual({
      success: true,
      complete: true,
      externalEntityTypes: [],
      externalActions: [],
      errors: [],
    });
    const describeRequests = worker.messagesOfType('describe-schema');
    expect(describeRequests[describeRequests.length - 1]).toMatchObject({
      type: 'describe-schema',
      schema: '{}',
    });

    await expect(
      result.current.validate('permit(principal, action, resource);', '{}', ['{}']),
    ).resolves.toEqual({ success: true, errors: [] });
    const validations = worker.messagesOfType('validate-policy');
    const validation = validations[validations.length - 1];
    expect(validation).toMatchObject({
      schema: {
        type: 'cedarJson',
        value: JSON.stringify({ App: { entityTypes: {}, actions: {} } }),
      },
    });
    expect(worker.messagesOfType('link-schemas')).toHaveLength(2);
  });

  it('forwards empty-string and raw Cedar schema inputs instead of dropping them', async () => {
    const { result } = renderUseCedar({});
    await waitFor(() => expect(result.current.isReady).toBe(true), { timeout: 2000 });
    const worker = FakeWorker.instances[0];

    await expect(
      result.current.validate('permit(principal, action, resource);', ''),
    ).resolves.toEqual({ success: true, errors: [] });
    const emptySchemaRequest = worker.messagesOfType('validate-policy')[0];
    expect(emptySchemaRequest).toMatchObject({
      type: 'validate-policy',
      schema: '',
    });

    await expect(
      result.current.validate(
        'permit(principal, action, resource);',
        'entity User { name: String };',
      ),
    ).resolves.toEqual({ success: true, errors: [] });
    const cedarSchemaRequest = worker.messagesOfType('validate-policy')[1];
    expect(cedarSchemaRequest).toMatchObject({
      type: 'validate-policy',
      schema: 'entity User { name: String };',
    });
  });

  it('surfaces worker init failure and fails open with the error message', async () => {
    const config: FakeWorkerConfig = { init: 'not-ready', initError: 'wasm init failed' };
    const { result } = renderUseCedar(config);

    await waitFor(() => expect(result.current.error?.message).toBe('wasm init failed'), {
      timeout: 2000,
    });
    expect(result.current.isReady).toBe(false);
    expect(result.current.cedarVersion).toBe('');

    const worker = FakeWorker.instances[0];
    expect(worker.terminated).toBe(true);
    expect(worker.messagesOfType('init')).toHaveLength(1);

    await expect(result.current.validate('permit(principal, action, resource);')).resolves.toEqual({
      success: false,
      errors: ['wasm init failed'],
    });
    await expect(result.current.parse('bad')).resolves.toEqual({
      success: false,
      errors: ['wasm init failed'],
    });
    await expect(result.current.format('bad')).resolves.toEqual({
      success: false,
      formatted: 'bad',
    });
    await expect(result.current.linkSchemas([{ type: 'cedarJson', value: '{}' }])).resolves.toEqual(
      {
        success: false,
        errors: ['wasm init failed'],
      },
    );
    await expect(result.current.schemaCompleteness('{}')).resolves.toEqual({
      success: false,
      errors: ['wasm init failed'],
    });

    // Failed init fails open: no validation/format requests are ever posted.
    expect(worker.messagesOfType('validate-policy')).toHaveLength(0);
    expect(worker.messagesOfType('format-policy')).toHaveLength(0);
    expect(worker.messagesOfType('link-schemas')).toHaveLength(0);
    expect(worker.messagesOfType('describe-schema')).toHaveLength(0);
  });

  it('reports a worker failure during a request instead of a false success', async () => {
    const { result } = renderUseCedar({ holdValidateRequests: true });
    await waitFor(() => expect(result.current.isReady).toBe(true), { timeout: 2000 });

    const worker = FakeWorker.instances[0];
    const validation = result.current.validate('permit(principal, action, resource);');
    await waitFor(() => expect(worker.messagesOfType('validate-policy')).toHaveLength(1));

    act(() => {
      worker.onerror?.({ type: 'error' } as ErrorEvent);
    });

    await expect(validation).resolves.toEqual({
      success: false,
      errors: ['Cedar worker error'],
    });
    expect(result.current.isReady).toBe(false);
    expect(result.current.error?.message).toBe('Cedar worker error');

    // This test intentionally triggers the service's worker-error log.
    errorSpy.mockClear();
  });

  it('recovers from a failed worker through retry() without remounting the provider', async () => {
    const config: FakeWorkerConfig = { init: 'not-ready', initError: 'wasm init failed' };
    const { result } = renderUseCedar(config);

    await waitFor(() => expect(result.current.error?.message).toBe('wasm init failed'), {
      timeout: 2000,
    });
    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0].terminated).toBe(true);

    config.init = 'ready';
    await act(async () => {
      await expect(result.current.retry()).resolves.toBe(true);
    });

    await waitFor(() => expect(result.current.isReady).toBe(true), { timeout: 2000 });
    expect(result.current.error).toBeNull();
    expect(result.current.cedarVersion).toBe('4.16.0');
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[0].terminated).toBe(true);
    await expect(result.current.validate('permit(principal, action, resource);')).resolves.toEqual({
      success: true,
      errors: [],
    });
  });

  it('times out a silent worker, exposes the timeout error, and fails open', async () => {
    const config: FakeWorkerConfig = { init: 'silent' };
    const { result } = renderUseCedar(config, 30);

    await waitFor(
      () => expect(result.current.error?.message).toBe('Cedar worker initialization timed out'),
      { timeout: 2000 },
    );
    expect(result.current.isReady).toBe(false);
    expect(result.current.cedarVersion).toBe('');

    const worker = FakeWorker.instances[0];
    expect(worker.terminated).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('did not respond to init within 30ms'),
    );

    await expect(result.current.validate('permit(principal, action, resource);')).resolves.toEqual({
      success: false,
      errors: ['Cedar worker initialization timed out'],
    });
    await expect(result.current.format('permit(principal, action, resource);')).resolves.toEqual({
      success: false,
      formatted: 'permit(principal, action, resource);',
    });

    expect(worker.messagesOfType('validate-policy')).toHaveLength(0);
    expect(worker.messagesOfType('format-policy')).toHaveLength(0);

    // This test intentionally triggers the timeout warning.
    warnSpy.mockClear();
  });

  it('throws a clear error when used outside CedarProvider', () => {
    expect(() => renderHook(() => useCedar())).toThrow(/CedarProvider is required/);
    // React logs the render error it rethrows; clear it for the shared assertion.
    errorSpy.mockClear();
    warnSpy.mockClear();
  });
});
