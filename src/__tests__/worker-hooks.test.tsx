// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook } from '@testing-library/react';
import { usePolicyWorker } from '../components/usePolicyWorker';
import { useSchemaWorker } from '../components/useSchemaWorker';
import { useJsonWorker } from '../components/useJsonWorker';
import type { CedarEditorDiagnostic } from '../types';
import type { WorkerFactory } from '../config';

const DEBOUNCE_SETTLE_MS = 350;
const INIT_TIMEOUT_MS = 80;
const INIT_TIMEOUT_SETTLE_MS = 140;
// Larger than the 300ms debounce so a validate request is already waiting on
// init when the timeout fires.
const VALIDATE_TIMEOUT_MS = 340;
const VALIDATE_TIMEOUT_SETTLE_MS = 460;

const diagnosticsFixture: CedarEditorDiagnostic[] = [
  {
    message: 'unexpected token',
    severity: 'error',
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 9,
  },
];

type PostedMessage = { type?: string; [key: string]: unknown };

/**
 * Minimal Worker stand-in. It only implements the surface the hooks use and
 * lets tests control when the (normally delayed) init-response arrives.
 *
 * Handler assignments are recorded so tests can invoke a handler that belonged
 * to a worker which has since been replaced, simulating a late message.
 */
class FakeWorker {
  private messageHandler: ((event: MessageEvent) => void) | null = null;
  private errorHandler: ((event: ErrorEvent) => void) | null = null;
  readonly messageHandlers: Array<(event: MessageEvent) => void> = [];
  readonly errorHandlers: Array<(event: ErrorEvent) => void> = [];
  readonly posted: unknown[] = [];
  terminated = false;
  throwOnType: string | null = null;

  get onmessage(): ((event: MessageEvent) => void) | null {
    return this.messageHandler;
  }

  set onmessage(handler: ((event: MessageEvent) => void) | null) {
    this.messageHandler = handler;
    if (handler) this.messageHandlers.push(handler);
  }

  get onerror(): ((event: ErrorEvent) => void) | null {
    return this.errorHandler;
  }

  set onerror(handler: ((event: ErrorEvent) => void) | null) {
    this.errorHandler = handler;
    if (handler) this.errorHandlers.push(handler);
  }

  postMessage(message: unknown): void {
    if (this.throwOnType !== null && (message as { type?: string } | null)?.type === this.throwOnType) {
      throw new Error(`postMessage failed for ${this.throwOnType}`);
    }
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: unknown): void {
    this.messageHandler?.({ data } as MessageEvent);
  }

  emitError(message = 'worker failed'): void {
    this.errorHandler?.({ message } as ErrorEvent);
  }

  messagesOfType<T extends PostedMessage = PostedMessage>(type: string): T[] {
    return this.posted.filter(
      (message): message is T =>
        typeof message === 'object' && message !== null && (message as PostedMessage).type === type,
    );
  }
}

function createWorkerFactory() {
  const workers: FakeWorker[] = [];
  const factory: WorkerFactory = () => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  };
  return { workers, factory };
}

function flushMicrotasks(): Promise<void> {
  return (async () => {
    for (let i = 0; i < 4; i += 1) {
      await Promise.resolve();
    }
  })();
}

/** Real-timer wait so a 300ms debounce has definitely fired. */
function waitForDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, DEBOUNCE_SETTLE_MS));
}

/** Real-timer wait so a short init timeout has definitely fired. */
function waitForInitTimeout(ms = INIT_TIMEOUT_SETTLE_MS): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Track whether a promise has settled without awaiting it. */
function trackSettlement<T>(promise: Promise<T>) {
  const state: { settled: boolean; value: T | undefined } = { settled: false, value: undefined };
  void promise.then((value) => {
    state.settled = true;
    state.value = value;
  });
  return state;
}

type PolicyHookApi = ReturnType<typeof usePolicyWorker>;

// `Activity` only exists on React 19. The cast keeps this file compiling
// against React 18 typings, and `activityIt` skips Activity coverage there.
interface ActivityProps {
  mode: 'visible' | 'hidden';
  children?: React.ReactNode;
}
const Activity = (React as unknown as { Activity?: React.ExoticComponent<ActivityProps> }).Activity;
const activityIt = Activity ? it : it.skip;

function PolicyActivityHarness({
  apiRef,
  factory,
}: {
  apiRef: { current: PolicyHookApi | null };
  factory: WorkerFactory;
}) {
  apiRef.current = usePolicyWorker(factory);
  return <div data-testid="policy-activity-harness" />;
}

function renderPolicyActivity(
  factory: WorkerFactory,
  apiRef: { current: PolicyHookApi | null },
  mode: 'visible' | 'hidden',
) {
  if (!Activity) throw new Error('React.Activity is unavailable in this React version');
  return React.createElement(
    Activity,
    { mode },
    React.createElement(PolicyActivityHarness, { apiRef, factory }),
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('usePolicyWorker', () => {
  it('waits for init-response before posting a debounced validate request', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];
    expect(worker.messagesOfType('init')).toHaveLength(1);

    const pending = result.current.validate('permit(principal, action, resource);');
    const settlement = trackSettlement(pending);

    // Let the 300ms debounce fire; the worker still has not completed init, so
    // the request must be held back rather than resolving [] early.
    await waitForDebounce();
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    await flushMicrotasks();
    expect(settlement.settled).toBe(false);

    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const validations = worker.messagesOfType('validate');
    expect(validations).toHaveLength(1);
    expect(validations[0]).toMatchObject({ content: 'permit(principal, action, resource);' });

    worker.emit({ type: 'validate-response', id: validations[0].id, diagnostics: diagnosticsFixture });
    await expect(pending).resolves.toEqual(diagnosticsFixture);
  });

  it('waits for init-response before posting format', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];

    const pending = result.current.format('permit(principal,action,resource);');
    const settlement = trackSettlement(pending);
    await flushMicrotasks();
    expect(worker.messagesOfType('format')).toHaveLength(0);
    expect(settlement.settled).toBe(false);

    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const formats = worker.messagesOfType('format');
    expect(formats).toHaveLength(1);
    expect(formats[0]).toMatchObject({ content: 'permit(principal,action,resource);' });

    worker.emit({ type: 'format-response', id: formats[0].id, formatted: 'permit(principal, action, resource);' });
    await expect(pending).resolves.toBe('permit(principal, action, resource);');
  });

  it('resolves waiting requests with empty/negative results when init reports not ready', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];

    const pendingFormat = result.current.format('permit(principal,action,resource);');
    const pendingValidate = result.current.validate('permit(principal, action, resource);');
    await waitForDebounce();

    worker.emit({ type: 'init-response', ready: false });

    await expect(pendingValidate).resolves.toEqual([]);
    await expect(pendingFormat).resolves.toBeNull();
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    expect(worker.messagesOfType('format')).toHaveLength(0);

    // A not-ready worker is treated like a failed init for subsequent calls.
    await expect(result.current.format('permit(principal,action,resource);')).resolves.toBeNull();
    const lateValidate = result.current.validate('permit(principal, action, resource);');
    await waitForDebounce();
    await expect(lateValidate).resolves.toEqual([]);
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    expect(worker.messagesOfType('format')).toHaveLength(0);
  });

  it('resolves requests waiting for init when the worker reports an error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];

    const pendingFormat = result.current.format('permit(principal,action,resource);');
    const pendingValidate = result.current.validate('permit(principal, action, resource);');
    await waitForDebounce();
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    expect(worker.messagesOfType('format')).toHaveLength(0);

    worker.emitError('init failed');

    await expect(pendingValidate).resolves.toEqual([]);
    await expect(pendingFormat).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalled();

    // The failed worker must not receive later requests either.
    await expect(result.current.format('permit(principal,action,resource);')).resolves.toBeNull();
    const lateValidate = result.current.validate('permit(principal, action, resource);');
    await waitForDebounce();
    await expect(lateValidate).resolves.toEqual([]);
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    expect(worker.messagesOfType('format')).toHaveLength(0);
  });

  it('resolves posted validate/format requests when the worker reports an error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];

    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const pendingFormat = result.current.format('permit(principal,action,resource);');
    const pendingValidate = result.current.validate('permit(principal, action, resource);');
    await waitForDebounce();
    expect(worker.messagesOfType('validate')).toHaveLength(1);
    expect(worker.messagesOfType('format')).toHaveLength(1);

    worker.emitError('crashed');

    await expect(pendingValidate).resolves.toEqual([]);
    await expect(pendingFormat).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalled();

    await expect(result.current.format('permit(principal,action,resource);')).resolves.toBeNull();
    expect(worker.messagesOfType('format')).toHaveLength(1);
  });

  it('fails open and clears the pending entry when postMessage throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];

    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    worker.throwOnType = 'format';
    await expect(result.current.format('permit(principal,action,resource);')).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to post worker request'),
      expect.any(Error),
    );
    expect(worker.messagesOfType('format')).toHaveLength(0);

    // The failed request must not leave a stale pending entry behind.
    worker.throwOnType = null;
    const pending = result.current.format('permit(principal,action,resource);');
    const formats = worker.messagesOfType('format');
    expect(formats).toHaveLength(1);
    worker.emit({ type: 'format-response', id: formats[0].id, formatted: 'ok' });
    await expect(pending).resolves.toBe('ok');
  });
});

describe('useSchemaWorker', () => {
  it('waits for init-response before validating', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => useSchemaWorker(factory));
    const worker = workers[0];

    const pending = result.current.validate('entity User;');
    const settlement = trackSettlement(pending);
    await waitForDebounce();
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    await flushMicrotasks();
    expect(settlement.settled).toBe(false);

    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const validations = worker.messagesOfType('validate');
    expect(validations).toHaveLength(1);
    expect(validations[0]).toMatchObject({ content: 'entity User;' });

    worker.emit({ type: 'validate-response', id: validations[0].id, diagnostics: diagnosticsFixture });
    await expect(pending).resolves.toEqual(diagnosticsFixture);
  });

  it('resolves [] when init reports not ready', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => useSchemaWorker(factory));
    const worker = workers[0];

    const pending = result.current.validate('entity User;');
    await waitForDebounce();
    worker.emit({ type: 'init-response', ready: false });

    await expect(pending).resolves.toEqual([]);
    expect(worker.messagesOfType('validate')).toHaveLength(0);
  });
});

describe('useJsonWorker', () => {
  it('waits for init-response and preserves the json validate request fields', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => useJsonWorker(factory));
    const worker = workers[0];

    const mode = { type: 'json' } as const;
    const schema = { type: 'cedarJson' as const, value: '{}' };
    const pending = result.current.validate(mode, '{"a": 1}', schema);
    const settlement = trackSettlement(pending);
    await waitForDebounce();
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    await flushMicrotasks();
    expect(settlement.settled).toBe(false);

    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const validations = worker.messagesOfType('validate');
    expect(validations).toHaveLength(1);
    expect(validations[0]).toMatchObject({ mode, content: '{"a": 1}', schema });

    worker.emit({ type: 'validate-response', id: validations[0].id, diagnostics: diagnosticsFixture });
    await expect(pending).resolves.toEqual(diagnosticsFixture);
  });

  it('resolves [] when init reports not ready', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => useJsonWorker(factory));
    const worker = workers[0];

    const pending = result.current.validate({ type: 'json' }, '{"a": 1}');
    await waitForDebounce();
    worker.emit({ type: 'init-response', ready: false });

    await expect(pending).resolves.toEqual([]);
    expect(worker.messagesOfType('validate')).toHaveLength(0);
  });
});

describe('init timeout', () => {
  it('format times out: resolves null, warns once, terminates the worker, and ignores later requests', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory, { initTimeoutMs: INIT_TIMEOUT_MS }));
    const worker = workers[0];
    const staleOnMessage = worker.messageHandlers[0];
    expect(staleOnMessage).toBeTypeOf('function');

    const pending = result.current.format('permit(principal,action,resource);');
    const settlement = trackSettlement(pending);
    await flushMicrotasks();
    expect(worker.messagesOfType('format')).toHaveLength(0);
    expect(settlement.settled).toBe(false);

    await waitForInitTimeout();

    await expect(pending).resolves.toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
    // The timed-out worker only ever received the init message.
    expect(worker.posted).toEqual([{ type: 'init' }]);

    // Late traffic from the timed-out worker is ignored, and later calls fail
    // open without posting anything else.
    staleOnMessage?.({ data: { type: 'init-response', ready: true } } as MessageEvent);
    await expect(result.current.format('permit(principal,action,resource);')).resolves.toBeNull();
    await flushMicrotasks();
    expect(worker.messagesOfType('format')).toHaveLength(0);
    expect(worker.posted).toEqual([{ type: 'init' }]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('validate times out: resolves [] and null fallbacks, warns once, and terminates the worker', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory, { initTimeoutMs: VALIDATE_TIMEOUT_MS }));
    const worker = workers[0];

    // The validate debounce fires at 300ms and starts waiting for init; the
    // 340ms timeout then has to flush both ready waiters.
    const pendingValidate = result.current.validate('permit(principal, action, resource);');
    const pendingFormat = result.current.format('permit(principal,action,resource);');

    await waitForInitTimeout(VALIDATE_TIMEOUT_SETTLE_MS);

    await expect(pendingValidate).resolves.toEqual([]);
    await expect(pendingFormat).resolves.toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    expect(worker.messagesOfType('format')).toHaveLength(0);
    expect(worker.posted).toEqual([{ type: 'init' }]);

    // Subsequent validate calls still fail open after their debounce, without
    // posting to the terminated worker.
    const lateValidate = result.current.validate('permit(principal, action, resource);');
    await waitForDebounce();
    await expect(lateValidate).resolves.toEqual([]);
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    expect(worker.posted).toEqual([{ type: 'init' }]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('clears the init timeout after a successful init-response', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory, { initTimeoutMs: INIT_TIMEOUT_MS }));
    const worker = workers[0];

    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    // Wait beyond the configured timeout: no warning and no termination.
    await waitForInitTimeout();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(worker.terminated).toBe(false);
    expect(worker.onmessage).not.toBeNull();

    const pending = result.current.format('permit(principal,action,resource);');
    const formats = worker.messagesOfType('format');
    expect(formats).toHaveLength(1);

    worker.emit({ type: 'format-response', id: formats[0].id, formatted: 'ok' });
    await expect(pending).resolves.toBe('ok');
    expect(worker.terminated).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('clears the init timeout when the worker reports an error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory, { initTimeoutMs: INIT_TIMEOUT_MS }));
    const worker = workers[0];

    worker.emitError('init failed');
    await waitForInitTimeout();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    // The timeout must not fire after the error handler already failed open.
    expect(warnSpy).not.toHaveBeenCalled();
    expect(worker.terminated).toBe(false);
    await expect(result.current.format('permit(principal,action,resource);')).resolves.toBeNull();
    expect(worker.messagesOfType('format')).toHaveLength(0);
  });

  it('clears the init timeout on unmount', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { workers, factory } = createWorkerFactory();
    const { unmount } = renderHook(() => usePolicyWorker(factory, { initTimeoutMs: INIT_TIMEOUT_MS }));
    const worker = workers[0];

    unmount();
    await waitForInitTimeout();

    expect(warnSpy).not.toHaveBeenCalled();
    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
  });
});

describe('cleanup on unmount', () => {
  it('resolves requests waiting for init with empty/negative results', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result, unmount } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];

    const pendingFormat = result.current.format('permit(principal,action,resource);');
    const pendingValidate = result.current.validate('permit(principal, action, resource);');
    await waitForDebounce();
    expect(worker.messagesOfType('validate')).toHaveLength(0);
    expect(worker.messagesOfType('format')).toHaveLength(0);

    unmount();

    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
    await expect(pendingValidate).resolves.toEqual([]);
    await expect(pendingFormat).resolves.toBeNull();
  });

  it('resolves posted validate/format requests and detaches the worker', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result, unmount } = renderHook(() => usePolicyWorker(factory));
    const worker = workers[0];
    worker.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const pendingValidate = result.current.validate('permit(principal, action, resource);');
    const pendingFormat = result.current.format('permit(principal,action,resource);');
    await waitForDebounce();
    expect(worker.messagesOfType('validate')).toHaveLength(1);
    expect(worker.messagesOfType('format')).toHaveLength(1);

    unmount();

    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
    await expect(pendingValidate).resolves.toEqual([]);
    await expect(pendingFormat).resolves.toBeNull();
  });
});

describe('StrictMode', () => {
  it('terminates the first worker and routes work to the second', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory), { reactStrictMode: true });

    expect(workers).toHaveLength(2);
    const [first, second] = workers;
    expect(first.terminated).toBe(true);
    expect(first.onmessage).toBeNull();
    expect(first.onerror).toBeNull();
    expect(second.terminated).toBe(false);
    expect(first.messagesOfType('init')).toHaveLength(1);
    expect(second.messagesOfType('init')).toHaveLength(1);

    const pending = result.current.format('permit(principal,action,resource);');
    expect(first.messagesOfType('format')).toHaveLength(0);
    expect(second.messagesOfType('format')).toHaveLength(0);

    second.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    expect(first.messagesOfType('format')).toHaveLength(0);
    const formats = second.messagesOfType('format');
    expect(formats).toHaveLength(1);

    second.emit({ type: 'format-response', id: formats[0].id, formatted: 'ok' });
    await expect(pending).resolves.toBe('ok');
  });

  it('ignores late messages and errors from the terminated first worker', async () => {
    const { workers, factory } = createWorkerFactory();
    const { result } = renderHook(() => usePolicyWorker(factory), { reactStrictMode: true });

    expect(workers).toHaveLength(2);
    const [first, second] = workers;
    expect(first.terminated).toBe(true);
    expect(second.terminated).toBe(false);

    // Handlers the first worker had while it was alive.
    const staleOnMessage = first.messageHandlers[0];
    const staleOnError = first.errorHandlers[0];
    expect(staleOnMessage).toBeTypeOf('function');
    expect(staleOnError).toBeTypeOf('function');

    // Late init/error traffic from the replaced worker must not mark the new
    // worker ready, fail it, or log an error.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    staleOnMessage?.({ data: { type: 'init-response', ready: true } } as MessageEvent);
    staleOnError?.({ message: 'stale failure' } as ErrorEvent);

    const pending = result.current.format('permit(principal,action,resource);');
    expect(second.messagesOfType('format')).toHaveLength(0);

    second.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const formats = second.messagesOfType('format');
    expect(formats).toHaveLength(1);
    expect(errorSpy).not.toHaveBeenCalled();

    // A late response from the replaced worker carrying the live request id
    // must not resolve the request posted to the current worker.
    const settlement = trackSettlement(pending);
    staleOnMessage?.({
      data: { type: 'validate-response', id: formats[0].id, diagnostics: diagnosticsFixture },
    } as MessageEvent);
    staleOnMessage?.({
      data: { type: 'format-response', id: formats[0].id, formatted: 'stale' },
    } as MessageEvent);
    await flushMicrotasks();
    expect(settlement.settled).toBe(false);

    second.emit({ type: 'format-response', id: formats[0].id, formatted: 'fresh' });
    await expect(pending).resolves.toBe('fresh');
  });
});

describe('Activity reconnect', () => {
  activityIt('hide resolves in-flight requests, resets ready, and reconnects with a delayed-init worker', async () => {
    const { workers, factory } = createWorkerFactory();
    const apiRef: { current: PolicyHookApi | null } = { current: null };

    const view = render(renderPolicyActivity(factory, apiRef, 'visible'));
    expect(workers).toHaveLength(1);
    const first = workers[0];
    expect(first.messagesOfType('init')).toHaveLength(1);

    first.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    // Both requests are in flight when the Activity hides.
    const inFlightValidate = apiRef.current!.validate('permit(principal, action, resource);');
    const inFlightFormat = apiRef.current!.format('permit(principal,action,resource);');
    await waitForDebounce();
    expect(first.messagesOfType('validate')).toHaveLength(1);
    expect(first.messagesOfType('format')).toHaveLength(1);

    view.rerender(renderPolicyActivity(factory, apiRef, 'hidden'));

    expect(first.terminated).toBe(true);
    expect(first.onmessage).toBeNull();
    expect(first.onerror).toBeNull();
    await expect(inFlightValidate).resolves.toEqual([]);
    await expect(inFlightFormat).resolves.toBeNull();

    // Becoming visible again creates a fresh worker with delayed init.
    view.rerender(renderPolicyActivity(factory, apiRef, 'visible'));
    expect(workers).toHaveLength(2);
    const second = workers[1];
    expect(second.terminated).toBe(false);
    expect(second.messagesOfType('init')).toHaveLength(1);

    const reconnectedValidate = apiRef.current!.validate('permit(principal, action, resource);');
    const reconnectedFormat = apiRef.current!.format('permit(principal,action,resource);');
    await waitForDebounce();

    // Ready state from the first worker must not leak into the new one.
    expect(second.messagesOfType('validate')).toHaveLength(0);
    expect(second.messagesOfType('format')).toHaveLength(0);

    second.emit({ type: 'init-response', ready: true });
    await flushMicrotasks();

    const validateMsgs = second.messagesOfType('validate');
    const formatMsgs = second.messagesOfType('format');
    expect(validateMsgs).toHaveLength(1);
    expect(formatMsgs).toHaveLength(1);

    second.emit({ type: 'validate-response', id: validateMsgs[0].id, diagnostics: diagnosticsFixture });
    second.emit({ type: 'format-response', id: formatMsgs[0].id, formatted: 'formatted' });
    await expect(reconnectedValidate).resolves.toEqual(diagnosticsFixture);
    await expect(reconnectedFormat).resolves.toBe('formatted');
  });
});
