import { schemaInputKey } from '../languages/schema-model.js';
import type {
  CedarEditorDiagnostic,
  CedarJsonEditorMode,
  CedarSchemaCompletenessResult,
  CedarSchemaLinkResult,
  SchemaInput,
} from '../types.js';
import type {
  CedarServiceSnapshot,
  CedarWorkerRequest,
  CedarWorkerResponse,
  CedarWorkerServiceOptions,
  DescribeSchemaResponse,
  FormatPolicyResponse,
  InitRequest,
  InitResponse,
  LinkSchemasResponse,
  SchemaCompletenessResponse,
  ValidateJsonResponse,
  ValidatePolicyResponse,
  ValidateSchemaResponse,
} from './cedar.protocol.js';
import { type PendingWorkerRequest, sendWorkerRequest } from './worker-request.js';

export type { CedarServiceSnapshot, CedarWorkerServiceOptions } from './cedar.protocol.js';

type InitState = 'idle' | 'initializing' | 'ready' | 'failed';
type ReadyWaiter = (ready: boolean) => void;

const DEFAULT_INIT_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_RESET_THRESHOLD = 2;

/**
 * Owns the single shared Cedar worker/WASM instance used by a provider.
 *
 * One worker handles policy validation/formatting, schema validation, and JSON
 * validation for every editor and `useCedar` hook below the provider. The
 * worker is created lazily on the first connect/request; requests wait for the
 * init-response handshake and fail open (empty diagnostics / null format) if
 * initialization times out, reports `ready: false`, errors, or is disposed.
 * Each post-init request is separately bounded by `requestTimeoutMs`; timed-out
 * requests fail open and ignore late responses.
 */
export class CedarWorkerService {
  private readonly workerFactory: () => Worker;
  private readonly initTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly onWorkerRestart?: () => void;

  private worker: Worker | null = null;
  private initState: InitState = 'idle';
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly readyWaiters = new Set<ReadyWaiter>();
  private readonly pending = new Map<number, PendingWorkerRequest>();
  private readonly schemaCache = new Map<string, Promise<Record<string, unknown> | null>>();
  private readonly listeners = new Set<(snapshot: CedarServiceSnapshot) => void>();
  private nextId = 0;
  private consecutiveRequestTimeouts = 0;
  private disposed = false;

  private isReady = false;
  private error: Error | null = null;
  private cedarVersion = '';
  private snapshot: CedarServiceSnapshot = { isReady: false, error: null, cedarVersion: '' };

  constructor(options: CedarWorkerServiceOptions) {
    this.workerFactory = options.workerFactory;
    this.initTimeoutMs = options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
    this.requestTimeoutMs = Math.max(0, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    this.onWorkerRestart = options.onWorkerRestart;
  }

  /** Stable snapshot for React's useSyncExternalStore. */
  readonly getSnapshot = (): CedarServiceSnapshot => this.snapshot;

  readonly subscribe = (listener: (snapshot: CedarServiceSnapshot) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Creates the shared worker if needed and resolves once it has initialized.
   * Resolves false when the service is disposed or initialization failed.
   */
  connect(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (this.initState === 'ready' && this.worker) return Promise.resolve(true);
    if (this.initState === 'failed') return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      this.readyWaiters.add(resolve);
      if (this.initState === 'idle') this.startWorker();
    });
  }

  async validatePolicy(
    content: string,
    schema?: SchemaInput,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    return this.request<ValidatePolicyResponse, CedarEditorDiagnostic[]>(
      (id) => ({
        type: 'validate-policy',
        id,
        content,
        schema,
        ...(linkedSchemas && linkedSchemas.length > 0 ? { linkedSchemas } : {}),
      }),
      'validate-policy-response',
      (response) => response.diagnostics,
      [],
    );
  }

  async formatPolicy(content: string): Promise<string | null> {
    return this.request<FormatPolicyResponse, string | null>(
      (id) => ({ type: 'format-policy', id, content }),
      'format-policy-response',
      (response) => response.formatted,
      null,
    );
  }

  async validateSchema(content: string): Promise<CedarEditorDiagnostic[]> {
    return this.request<ValidateSchemaResponse, CedarEditorDiagnostic[]>(
      (id) => ({ type: 'validate-schema', id, content }),
      'validate-schema-response',
      (response) => response.diagnostics,
      [],
    );
  }

  async linkSchemas(schemas: SchemaInput[]): Promise<CedarSchemaLinkResult> {
    const response = await this.request<LinkSchemasResponse, LinkSchemasResponse | null>(
      (id) => ({ type: 'link-schemas', id, schemas }),
      'link-schemas-response',
      (result) => result,
      null,
    );
    if (!response) {
      return { success: false, errors: ['Cedar worker did not return a link result'] };
    }
    if (response.error) {
      return {
        success: false,
        errors: [response.error],
        ...(response.issues ? { issues: response.issues } : {}),
      };
    }
    return {
      success: true,
      schema: response.schema,
      complete: response.complete,
      externalEntityTypes: response.externalEntityTypes,
      externalActions: response.externalActions,
      errors: [],
    };
  }

  async schemaCompleteness(schema: SchemaInput): Promise<CedarSchemaCompletenessResult> {
    const response = await this.request<
      SchemaCompletenessResponse,
      SchemaCompletenessResponse | null
    >(
      (id) => ({ type: 'schema-completeness', id, schema }),
      'schema-completeness-response',
      (result) => result,
      null,
    );
    if (!response) {
      return { success: false, errors: ['Cedar worker did not return a completeness result'] };
    }
    if (response.error) {
      return {
        success: false,
        errors: [response.error],
        ...(response.issues ? { issues: response.issues } : {}),
      };
    }
    return {
      success: true,
      complete: response.complete,
      externalEntityTypes: response.externalEntityTypes,
      externalActions: response.externalActions,
      errors: [],
    };
  }

  async validateJson(
    mode: CedarJsonEditorMode,
    content: string,
    schema?: SchemaInput,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    return this.request<ValidateJsonResponse, CedarEditorDiagnostic[]>(
      (id) => ({
        type: 'validate-json',
        id,
        mode,
        content,
        schema,
        ...(linkedSchemas && linkedSchemas.length > 0 ? { linkedSchemas } : {}),
      }),
      'validate-json-response',
      (response) => response.diagnostics,
      [],
    );
  }

  /**
   * Converts a policy schema to Cedar JSON (normalizing Cedar text schemas via
   * the worker) and caches the result by schema content. Returns null when the
   * schema is invalid or the worker cannot provide it; schema intelligence
   * degrades to keyword-only suggestions in that case.
   */
  async describeSchema(
    schema: SchemaInput,
    linkedSchemas?: SchemaInput[],
  ): Promise<Record<string, unknown> | null> {
    if (this.disposed) return null;
    const key =
      linkedSchemas && linkedSchemas.length > 0
        ? JSON.stringify([schema, ...linkedSchemas])
        : schemaInputKey(schema);
    const cached = this.schemaCache.get(key);
    if (cached) {
      this.schemaCache.delete(key);
      this.schemaCache.set(key, cached);
      return cached;
    }

    const promise = this.request<DescribeSchemaResponse, Record<string, unknown> | null>(
      (id) => ({
        type: 'describe-schema',
        id,
        schema,
        ...(linkedSchemas && linkedSchemas.length > 0 ? { linkedSchemas } : {}),
      }),
      'describe-schema-response',
      (response) => response.schema ?? null,
      null,
    ).then((json) => {
      if (!json) this.schemaCache.delete(key);
      return json;
    });
    this.schemaCache.set(key, promise);
    while (this.schemaCache.size > 8) {
      const oldest = this.schemaCache.keys().next().value;
      if (oldest === undefined) break;
      this.schemaCache.delete(oldest);
    }
    return promise;
  }

  /** Terminates the shared worker and fails open any outstanding requests. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.consecutiveRequestTimeouts = 0;
    this.clearInitTimer();
    this.failOpen();
    const worker = this.worker;
    this.worker = null;
    this.initState = 'failed';
    this.isReady = false;
    this.error = null;
    this.cedarVersion = '';
    this.notify();
    if (worker) {
      this.detachHandlers(worker);
      worker.terminate();
    }
    this.listeners.clear();
    this.schemaCache.clear();
  }

  /**
   * Retries a failed/new worker without remounting the provider. If the worker
   * is already ready this is a no-op; otherwise the previous worker (if any) is
   * terminated, failed requests fail open, and a fresh worker is initialized.
   */
  async retry(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.initState === 'ready' && this.worker) return true;
    this.reset();
    return this.connect();
  }

  private request<Response extends CedarWorkerResponse, Result>(
    createMessage: (id: number) => CedarWorkerRequest,
    responseType: Response['type'],
    select: (response: Response) => Result,
    fallback: Result,
  ): Promise<Result> {
    return this.connect().then((ready) => {
      if (!ready) return fallback;
      const worker = this.worker;
      if (!worker || this.disposed) return fallback;
      return sendWorkerRequest({
        pending: this.pending,
        worker,
        id: ++this.nextId,
        responseType,
        timeoutMs: this.requestTimeoutMs,
        createMessage,
        select,
        fallback,
        onTimeout: () => this.handleRequestTimeout(),
      });
    });
  }

  /**
   * A single timeout fails open; repeated consecutive timeouts mean the worker
   * is likely wedged, so restart it and let the next request initialize a fresh
   * worker instead of making every caller wait through its own timeout.
   */
  private handleRequestTimeout(): void {
    this.consecutiveRequestTimeouts += 1;
    if (this.consecutiveRequestTimeouts < REQUEST_TIMEOUT_RESET_THRESHOLD) return;
    this.consecutiveRequestTimeouts = 0;
    if (this.disposed || !this.worker) return;
    console.warn('[cedar-monaco-editor] Repeated worker request timeouts; restarting the worker.');
    this.reset();
    void this.connect();
    this.onWorkerRestart?.();
  }

  private startWorker(): void {
    let worker: Worker;
    try {
      worker = this.workerFactory();
    } catch (error) {
      this.fail(new Error(`Failed to create Cedar worker: ${String(error)}`), null);
      return;
    }

    this.worker = worker;
    this.initState = 'initializing';
    this.isReady = false;
    this.error = null;
    this.cedarVersion = '';

    worker.onmessage = (event: MessageEvent) => {
      if (this.worker !== worker) return;
      this.handleMessage(event.data as CedarWorkerResponse);
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      console.error('[cedar-monaco-editor] Worker error:', event);
      this.fail(new Error('Cedar worker error'), worker);
    };

    this.initTimer = setTimeout(() => {
      if (this.worker !== worker || this.initState !== 'initializing') return;
      this.initTimer = null;
      console.warn(
        `[cedar-monaco-editor] Worker did not respond to init within ${this.initTimeoutMs}ms; failing open.`,
      );
      this.fail(new Error('Cedar worker initialization timed out'), worker);
    }, this.initTimeoutMs);

    try {
      const initMessage: InitRequest = { type: 'init' };
      worker.postMessage(initMessage);
    } catch (error) {
      this.fail(new Error(`Failed to initialize Cedar worker: ${String(error)}`), worker);
    }
  }

  private reset(): void {
    this.clearInitTimer();
    this.failOpen();
    const worker = this.worker;
    this.worker = null;
    this.initState = 'idle';
    this.consecutiveRequestTimeouts = 0;
    this.isReady = false;
    this.error = null;
    this.cedarVersion = '';
    if (worker) {
      this.detachHandlers(worker);
      worker.terminate();
    }
    this.notify();
  }

  private handleMessage(message: CedarWorkerResponse): void {
    if (message.type === 'init-response') {
      this.clearInitTimer();
      const response = message as InitResponse;
      if (response.ready === true) {
        this.initState = 'ready';
        this.isReady = true;
        this.error = null;
        this.cedarVersion = response.version ?? '';
        this.flushReadyWaiters(true);
        this.notify();
        return;
      }
      this.fail(new Error(response.error ?? 'Cedar worker failed to initialize'), this.worker);
      return;
    }

    if (typeof message.id !== 'number') return;
    const entry = this.pending.get(message.id);
    if (!entry || entry.responseType !== message.type) return;
    this.pending.delete(message.id);
    this.consecutiveRequestTimeouts = 0;
    entry.onResponse(message);
  }

  private fail(error: Error, worker: Worker | null): void {
    this.clearInitTimer();
    this.initState = 'failed';
    this.isReady = false;
    this.error = error;
    this.flushReadyWaiters(false);
    this.flushPendingFailOpen();
    if (worker && this.worker === worker) {
      this.worker = null;
      this.detachHandlers(worker);
      worker.terminate();
    }
    this.notify();
  }

  private flushReadyWaiters(ready: boolean): void {
    const waiters = Array.from(this.readyWaiters);
    this.readyWaiters.clear();
    for (const resolve of waiters) resolve(ready);
  }

  private failOpen(): void {
    this.flushReadyWaiters(false);
    this.flushPendingFailOpen();
  }

  private flushPendingFailOpen(): void {
    const pending = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of pending) entry.onFailOpen();
  }

  private clearInitTimer(): void {
    if (this.initTimer !== null) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
  }

  private detachHandlers(worker: Worker): void {
    worker.onmessage = null;
    worker.onerror = null;
  }

  private notify(): void {
    this.snapshot = {
      isReady: this.isReady,
      error: this.error,
      cedarVersion: this.cedarVersion,
    };
    for (const listener of this.listeners) listener(this.snapshot);
  }
}
