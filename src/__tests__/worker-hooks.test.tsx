// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { linkSchemas, schemaCompleteness } from '../api';
import { CedarClient } from '../core/cedar-client';
import type { CedarEditorDiagnostic, CedarJsonEditorMode } from '../types';
import type { CedarServiceSnapshot, CedarWorkerServiceOptions } from '../workers/cedar-service';
import { CedarWorkerService } from '../workers/cedar-service';

const CEDAR_VERSION = '4.16.0';
const INIT_TIMEOUT_MS = 60;
const INIT_TIMEOUT_SETTLE_MS = 140;

function diag(message: string, startLineNumber = 1, startColumn = 1): CedarEditorDiagnostic {
  return {
    message,
    severity: 'error',
    startLineNumber,
    startColumn,
    endLineNumber: startLineNumber,
    endColumn: startColumn + 1,
  };
}

type PostedMessage = {
  type?: string;
  id?: number;
  content?: string;
  schema?: unknown;
  mode?: unknown;
  [key: string]: unknown;
};

/**
 * Minimal unified-worker stand-in. It records everything the service posts and
 * lets tests control the delayed init handshake and every response.
 */
class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly posted: PostedMessage[] = [];
  terminated = false;

  postMessage(message: PostedMessage): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }

  emitError(message = 'worker failed'): void {
    this.onerror?.({ message } as ErrorEvent);
  }

  completeInit(version = CEDAR_VERSION): void {
    this.emit({ type: 'init-response', ready: true, version });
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
  const factory = () => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  };
  return { workers, factory };
}

const services: CedarWorkerService[] = [];

function createService(options: CedarWorkerServiceOptions): CedarWorkerService {
  const service = new CedarWorkerService(options);
  services.push(service);
  return service;
}

function flushMicrotasks(): Promise<void> {
  return (async () => {
    for (let i = 0; i < 4; i += 1) {
      await Promise.resolve();
    }
  })();
}

function waitForMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function trackSettlement<T>(promise: Promise<T>) {
  const state: { settled: boolean; value: T | undefined } = { settled: false, value: undefined };
  void promise.then((value) => {
    state.settled = true;
    state.value = value;
  });
  return state;
}

afterEach(() => {
  for (const service of services.splice(0)) {
    service.dispose();
  }
  vi.restoreAllMocks();
});

describe('CedarWorkerService', () => {
  describe('handshake and shared worker', () => {
    it('creates the worker lazily and resolves connect after init-response with the Cedar version', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const listener = vi.fn((_snapshot: CedarServiceSnapshot) => {});
      const unsubscribe = service.subscribe(listener);

      expect(workers).toHaveLength(0);
      expect(service.getSnapshot()).toEqual({ isReady: false, error: null, cedarVersion: '' });
      expect(listener).not.toHaveBeenCalled();

      const firstConnect = service.connect();
      const secondConnect = service.connect();

      // Concurrent connect() calls share one lazy worker and one init message.
      expect(workers).toHaveLength(1);
      const worker = workers[0];
      expect(worker.posted).toEqual([{ type: 'init' }]);
      expect(service.getSnapshot()).toEqual({ isReady: false, error: null, cedarVersion: '' });
      expect(listener).not.toHaveBeenCalled();

      worker.completeInit(CEDAR_VERSION);
      await expect(firstConnect).resolves.toBe(true);
      await expect(secondConnect).resolves.toBe(true);

      const readySnapshot = { isReady: true, error: null, cedarVersion: CEDAR_VERSION };
      expect(service.getSnapshot()).toEqual(readySnapshot);
      // Stable snapshot identity between notifications (required by useSyncExternalStore).
      expect(service.getSnapshot()).toBe(service.getSnapshot());
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenLastCalledWith(service.getSnapshot());

      // Further connect() calls reuse the worker without another init or notification.
      await expect(service.connect()).resolves.toBe(true);
      expect(workers).toHaveLength(1);
      expect(worker.messagesOfType('init')).toHaveLength(1);
      expect(listener).toHaveBeenCalledTimes(1);

      // Unsubscribing stops notifications (dispose would otherwise notify).
      unsubscribe();
      service.dispose();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('shares one worker across concurrent requests of all four types and routes responses by id', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const schema = { type: 'cedarJson' as const, value: '{}' };
      const contextMode: CedarJsonEditorMode = {
        type: 'context',
        action: { actionType: 'App::Action::read', id: 'read-1' },
      };

      // All four request kinds start before the init-response arrives.
      const pendingPolicy = service.validatePolicy('permit(principal, action, resource);', schema);
      const pendingFormat = service.formatPolicy('permit(principal,action,resource);');
      const pendingSchema = service.validateSchema('entity User;');
      const pendingJson = service.validateJson(contextMode, '{"a": 1}', schema);

      // One shared worker for all four requests; nothing but init was posted yet.
      expect(workers).toHaveLength(1);
      const worker = workers[0];
      expect(worker.posted).toEqual([{ type: 'init' }]);

      worker.completeInit();
      await flushMicrotasks();
      expect(service.getSnapshot()).toEqual({
        isReady: true,
        error: null,
        cedarVersion: CEDAR_VERSION,
      });

      const requests = worker.posted.filter((message) => message.type !== 'init');
      expect(requests.map((message) => message.type)).toEqual([
        'validate-policy',
        'format-policy',
        'validate-schema',
        'validate-json',
      ]);

      const policyRequest = worker.messagesOfType('validate-policy')[0];
      const formatRequest = worker.messagesOfType('format-policy')[0];
      const schemaRequest = worker.messagesOfType('validate-schema')[0];
      const jsonRequest = worker.messagesOfType('validate-json')[0];

      expect(policyRequest).toMatchObject({
        type: 'validate-policy',
        content: 'permit(principal, action, resource);',
        schema,
      });
      expect(formatRequest).toMatchObject({
        type: 'format-policy',
        content: 'permit(principal,action,resource);',
      });
      expect(schemaRequest).toMatchObject({ type: 'validate-schema', content: 'entity User;' });
      expect(jsonRequest).toMatchObject({
        type: 'validate-json',
        mode: contextMode,
        content: '{"a": 1}',
        schema,
      });

      const ids = requests.map((message) => message.id);
      expect(ids.every((id) => typeof id === 'number')).toBe(true);
      expect(new Set(ids).size).toBe(4);

      // Reply out of order; each request settles with its own response and fallback type.
      const policyDiagnostics = [diag('unexpected token', 2, 4)];
      const schemaDiagnostics = [diag('unknown entity type', 3, 1)];
      const jsonDiagnostics = [diag('unknown attribute', 1, 8)];
      worker.emit({
        type: 'validate-json-response',
        id: jsonRequest.id,
        diagnostics: jsonDiagnostics,
      });
      worker.emit({
        type: 'format-policy-response',
        id: formatRequest.id,
        formatted: 'permit(principal, action, resource);',
      });
      worker.emit({
        type: 'validate-schema-response',
        id: schemaRequest.id,
        diagnostics: schemaDiagnostics,
      });
      worker.emit({
        type: 'validate-policy-response',
        id: policyRequest.id,
        diagnostics: policyDiagnostics,
      });

      await expect(pendingPolicy).resolves.toEqual(policyDiagnostics);
      await expect(pendingFormat).resolves.toBe('permit(principal, action, resource);');
      await expect(pendingSchema).resolves.toEqual(schemaDiagnostics);
      await expect(pendingJson).resolves.toEqual(jsonDiagnostics);
    });

    it('forwards each JSON validation mode to the worker', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const ready = service.connect();
      const worker = workers[0];
      worker.completeInit();
      await expect(ready).resolves.toBe(true);

      const schema = { type: 'cedarJson' as const, value: '{"App":{}}' };
      const modes: CedarJsonEditorMode[] = [
        { type: 'json' },
        { type: 'schema' },
        { type: 'entities' },
        { type: 'context', action: { actionType: 'App::Action::read', id: 'read' } },
      ];

      const pending = modes.map((mode) => service.validateJson(mode, '{}', schema));
      await flushMicrotasks();

      const requests = worker.messagesOfType('validate-json');
      expect(requests).toHaveLength(4);
      expect(requests.map((request) => request.mode)).toEqual(modes);
      expect(
        requests.every((request) => request.content === '{}' && request.schema === schema),
      ).toBe(true);

      requests.forEach((request, index) => {
        worker.emit({
          type: 'validate-json-response',
          id: request.id,
          diagnostics: [diag(`mode-${index}`)],
        });
      });

      await expect(Promise.all(pending)).resolves.toEqual(
        modes.map((_, index) => [diag(`mode-${index}`)]),
      );
    });

    it('forwards empty-string schemas and raw Cedar schema strings unchanged', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const ready = service.connect();
      const worker = workers[0];
      worker.completeInit(CEDAR_VERSION);
      await expect(ready).resolves.toBe(true);

      const rawCedar = 'entity User { name: String };';
      const policyPending = service.validatePolicy('permit(principal, action, resource);', '', [
        '',
      ]);
      const entitiesPending = service.validateJson({ type: 'entities' }, '[]', rawCedar);
      const linkPending = service.linkSchemas(['']);
      const completenessPending = service.schemaCompleteness('');
      await flushMicrotasks();

      const policyRequest = worker.messagesOfType<{ id: number }>('validate-policy')[0];
      const entitiesRequest = worker.messagesOfType<{ id: number }>('validate-json')[0];
      const linkRequest = worker.messagesOfType<{ id: number }>('link-schemas')[0];
      const completenessRequest = worker.messagesOfType<{ id: number }>('schema-completeness')[0];
      expect(policyRequest).toMatchObject({ schema: '', linkedSchemas: [''] });
      expect(entitiesRequest).toMatchObject({ schema: rawCedar });
      expect(linkRequest).toMatchObject({ schemas: [''] });
      expect(completenessRequest).toMatchObject({ schema: '' });

      worker.emit({
        type: 'validate-policy-response',
        id: policyRequest.id,
        diagnostics: [],
      });
      worker.emit({
        type: 'validate-json-response',
        id: entitiesRequest.id,
        diagnostics: [],
      });
      worker.emit({
        type: 'link-schemas-response',
        id: linkRequest.id,
        schema: {},
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      });
      worker.emit({
        type: 'schema-completeness-response',
        id: completenessRequest.id,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      });

      await expect(policyPending).resolves.toEqual([]);
      await expect(entitiesPending).resolves.toEqual([]);
      await expect(linkPending).resolves.toMatchObject({
        success: true,
        schema: {},
        complete: true,
        errors: [],
      });
      await expect(completenessPending).resolves.toMatchObject({
        success: true,
        complete: true,
        errors: [],
      });
    });

    it('ignores unknown response ids and responses whose type does not match the request', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const ready = service.connect();
      const worker = workers[0];
      worker.completeInit();
      await expect(ready).resolves.toBe(true);

      const pending = service.validatePolicy('permit(principal, action, resource);');
      await flushMicrotasks();
      const request = worker.messagesOfType('validate-policy')[0];
      const settlement = trackSettlement(pending);

      worker.emit({
        type: 'validate-policy-response',
        id: 9999,
        diagnostics: [diag('unknown id')],
      });
      worker.emit({ type: 'format-policy-response', id: request.id, formatted: 'wrong type' });
      worker.emit({
        type: 'validate-schema-response',
        id: request.id,
        diagnostics: [diag('wrong type')],
      });
      await flushMicrotasks();
      expect(settlement.settled).toBe(false);

      worker.emit({
        type: 'validate-policy-response',
        id: request.id,
        diagnostics: [diag('real')],
      });
      await expect(pending).resolves.toEqual([diag('real')]);
      expect(settlement.settled).toBe(true);
    });

    it('times out an unanswered request, fails open, and ignores late responses', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory, requestTimeoutMs: 30 });
      const ready = service.connect();
      const worker = workers[0];
      worker.completeInit();
      await expect(ready).resolves.toBe(true);

      const pending = service.validateSchema('entity User;');
      await flushMicrotasks();
      const request = worker.messagesOfType<{ id: number }>('validate-schema')[0];
      await expect(pending).resolves.toEqual([]);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Worker request 'validate-schema-response' timed out"),
      );

      // A late response for the timed-out id is ignored, and a later request still works.
      worker.emit({
        type: 'validate-schema-response',
        id: request.id,
        diagnostics: [diag('late')],
      });
      const next = service.validateSchema('entity User;');
      await flushMicrotasks();
      const nextRequest = worker.messagesOfType<{ id: number }>('validate-schema')[1];
      worker.emit({
        type: 'validate-schema-response',
        id: nextRequest.id,
        diagnostics: [diag('fresh')],
      });
      await expect(next).resolves.toEqual([diag('fresh')]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it('restarts the worker after two consecutive request timeouts', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory, requestTimeoutMs: 20 });
      const ready = service.connect();
      const firstWorker = workers[0];
      firstWorker.completeInit();
      await expect(ready).resolves.toBe(true);

      await expect(service.validateSchema('entity User;')).resolves.toEqual([]);
      await expect(service.validateSchema('entity User;')).resolves.toEqual([]);
      expect(workers).toHaveLength(2);
      expect(firstWorker.terminated).toBe(true);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Repeated worker request timeouts; restarting the worker'),
      );

      // The fresh worker initializes and serves subsequent requests.
      workers[1].completeInit();
      await flushMicrotasks();
      const next = service.validateSchema('entity User;');
      await flushMicrotasks();
      const request = workers[1].messagesOfType<{ id: number }>('validate-schema')[0];
      workers[1].emit({
        type: 'validate-schema-response',
        id: request.id,
        diagnostics: [diag('fresh')],
      });
      await expect(next).resolves.toEqual([diag('fresh')]);
    });
  });

  describe('schema description', () => {
    it('links schemas and reports schema completeness through the worker', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const ready = service.connect();
      workers[0].completeInit(CEDAR_VERSION);
      await expect(ready).resolves.toBe(true);

      const schemas = [
        { type: 'cedarFormat' as const, value: 'entity User;' },
        { type: 'cedarFormat' as const, value: 'entity Team;' },
      ];
      const pendingLink = service.linkSchemas(schemas);
      await flushMicrotasks();
      const linkRequest = workers[0].messagesOfType<{ id: number; schemas?: unknown }>(
        'link-schemas',
      )[0];
      expect(linkRequest.schemas).toEqual(schemas);
      const linked = { App: { entityTypes: {}, actions: {} } };
      workers[0].emit({
        type: 'link-schemas-response',
        id: linkRequest.id,
        schema: linked,
        complete: false,
        externalEntityTypes: ['App::Team'],
        externalActions: [],
      });
      await expect(pendingLink).resolves.toEqual({
        success: true,
        schema: linked,
        complete: false,
        externalEntityTypes: ['App::Team'],
        externalActions: [],
        errors: [],
      });

      const pendingCompleteness = service.schemaCompleteness(schemas[0]);
      await flushMicrotasks();
      const completenessRequest = workers[0].messagesOfType<{ id: number }>(
        'schema-completeness',
      )[0];
      workers[0].emit({
        type: 'schema-completeness-response',
        id: completenessRequest.id,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      });
      await expect(pendingCompleteness).resolves.toEqual({
        success: true,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
        errors: [],
      });

      const failedLink = service.linkSchemas(schemas);
      await flushMicrotasks();
      const failedLinkRequest = workers[0].messagesOfType<{ id: number }>('link-schemas')[1];
      workers[0].emit({
        type: 'link-schemas-response',
        id: failedLinkRequest.id,
        error: 'conflicting definitions',
        issues: [
          {
            message: 'entity type `X` is defined twice',
            target: 'X',
            schemaIndex: 0,
            startLineNumber: 1,
            startColumn: 8,
          },
        ],
      });
      await expect(failedLink).resolves.toEqual({
        success: false,
        errors: ['conflicting definitions'],
        issues: [
          {
            message: 'entity type `X` is defined twice',
            target: 'X',
            schemaIndex: 0,
            startLineNumber: 1,
            startColumn: 8,
          },
        ],
      });
    });

    it('converts Cedar schemas, caches by content, and fails open on errors', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const ready = service.connect();
      workers[0].completeInit(CEDAR_VERSION);
      await expect(ready).resolves.toBe(true);

      const schema = { type: 'cedarFormat' as const, value: 'entity User;' };
      const pending = service.describeSchema(schema);
      await flushMicrotasks();
      const firstRequest = workers[0].messagesOfType<{
        type: string;
        id: number;
        schema?: unknown;
      }>('describe-schema')[0];
      expect(firstRequest.schema).toEqual(schema);

      const converted = { App: { entityTypes: { User: {} }, actions: {} } };
      workers[0].emit({
        type: 'describe-schema-response',
        id: firstRequest.id,
        schema: converted,
      });
      await expect(pending).resolves.toEqual(converted);

      // Cached by schema content: no second worker request.
      await expect(service.describeSchema(schema)).resolves.toEqual(converted);
      expect(workers[0].messagesOfType('describe-schema')).toHaveLength(1);

      // Failed conversions return null and are not cached, so a retry asks the
      // worker again instead of pinning a transient failure.
      const broken = { type: 'cedarFormat' as const, value: 'entity ;' };
      const failed = service.describeSchema(broken);
      await flushMicrotasks();
      const failedRequest = workers[0].messagesOfType<{ id: number }>('describe-schema')[1];
      workers[0].emit({
        type: 'describe-schema-response',
        id: failedRequest.id,
        error: 'invalid schema',
      });
      await expect(failed).resolves.toBeNull();
      const retry = service.describeSchema(broken);
      await flushMicrotasks();
      const retryRequest = workers[0].messagesOfType<{ id: number }>('describe-schema')[2];
      workers[0].emit({
        type: 'describe-schema-response',
        id: retryRequest.id,
        error: 'invalid schema',
      });
      await expect(retry).resolves.toBeNull();
      expect(workers[0].messagesOfType('describe-schema')).toHaveLength(3);
    });
  });

  describe('standalone API (shared client)', () => {
    it('reuses the supplied client worker and registry across linking/completeness', async () => {
      const { workers, factory } = createWorkerFactory();
      const client = new CedarClient({ workerFactory: factory });
      try {
        const linkPending = linkSchemas(
          [
            { type: 'cedarFormat', value: 'entity User;' },
            { type: 'cedarFormat', value: 'entity Team;' },
          ],
          { client },
        );
        await flushMicrotasks();
        expect(workers).toHaveLength(1);
        const worker = workers[0];
        worker.completeInit();
        await flushMicrotasks();
        const linkRequest = worker.messagesOfType<{ id: number }>('link-schemas')[0];
        expect(linkRequest).toBeDefined();
        worker.emit({
          type: 'link-schemas-response',
          id: linkRequest.id,
          schema: { App: { entityTypes: {}, actions: {} } },
          complete: true,
          externalEntityTypes: [],
          externalActions: [],
        });
        await flushMicrotasks();
        const describeRequests = worker.messagesOfType<{ id: number }>('describe-schema');
        expect(describeRequests).toHaveLength(2);
        for (const request of describeRequests) {
          worker.emit({
            type: 'describe-schema-response',
            id: request.id,
            schema: { App: { entityTypes: {}, actions: {} } },
          });
        }
        await expect(linkPending).resolves.toEqual({
          success: true,
          schema: { App: { entityTypes: {}, actions: {} } },
          complete: true,
          externalEntityTypes: [],
          externalActions: [],
          errors: [],
        });
        expect(worker.terminated).toBe(false);
        expect(workers).toHaveLength(1);

        // The registry/service conversion cache is reused for completeness.
        const completenessPending = schemaCompleteness(
          { type: 'cedarFormat', value: 'entity User;' },
          { client },
        );
        await expect(completenessPending).resolves.toEqual({
          success: true,
          complete: true,
          externalEntityTypes: [],
          externalActions: [],
          errors: [],
        });
        expect(workers).toHaveLength(1);
        expect(worker.messagesOfType('link-schemas')).toHaveLength(1);
        expect(worker.messagesOfType('describe-schema')).toHaveLength(2);
        expect(worker.terminated).toBe(false);
      } finally {
        client.dispose();
      }
      expect(workers[0].terminated).toBe(true);

      const timeoutWorker = new FakeWorker();
      const timeoutClient = new CedarClient({
        workerFactory: () => timeoutWorker as unknown as Worker,
        initTimeoutMs: INIT_TIMEOUT_MS,
      });
      try {
        await expect(
          linkSchemas([{ type: 'cedarFormat', value: 'entity User;' }], { client: timeoutClient }),
        ).resolves.toEqual({
          success: false,
          errors: ['Cedar worker initialization timed out'],
        });
        expect(timeoutWorker.terminated).toBe(true);
      } finally {
        timeoutClient.dispose();
      }
    });
  });

  describe('init failure and timeout', () => {
    it('fails open when the worker reports init ready:false', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const snapshots: CedarServiceSnapshot[] = [];
      service.subscribe((snapshot) => snapshots.push(snapshot));

      const ready = service.connect();
      const pending = service.validateSchema('entity User;');
      const worker = workers[0];

      worker.emit({
        type: 'init-response',
        ready: false,
        version: '',
        error: 'wasm failed to load',
      });

      await expect(ready).resolves.toBe(false);
      await expect(pending).resolves.toEqual([]);

      expect(worker.terminated).toBe(true);
      expect(worker.onmessage).toBeNull();
      expect(worker.onerror).toBeNull();
      const snapshot = service.getSnapshot();
      expect(snapshot.isReady).toBe(false);
      expect(snapshot.cedarVersion).toBe('');
      expect(snapshot.error?.message).toBe('wasm failed to load');
      expect(snapshots[snapshots.length - 1]).toEqual(snapshot);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();

      // Failure is sticky: later calls fail open without posting or creating a worker.
      await expect(service.formatPolicy('permit(principal,action,resource);')).resolves.toBeNull();
      await expect(service.validatePolicy('permit(principal, action, resource);')).resolves.toEqual(
        [],
      );
      await expect(service.connect()).resolves.toBe(false);
      expect(workers).toHaveLength(1);
      expect(worker.posted).toEqual([{ type: 'init' }]);
    });

    it('uses a default error message when ready:false carries no error', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const ready = service.connect();
      const worker = workers[0];

      worker.emit({ type: 'init-response', ready: false, version: '' });

      await expect(ready).resolves.toBe(false);
      expect(service.getSnapshot().error?.message).toBe('Cedar worker failed to initialize');
      expect(worker.terminated).toBe(true);
    });

    it('retries a failed worker with a fresh instance and clears the error', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const snapshots: CedarServiceSnapshot[] = [];
      service.subscribe((snapshot) => snapshots.push(snapshot));

      const ready = service.connect();
      workers[0].emit({
        type: 'init-response',
        ready: false,
        version: '',
        error: 'transient init failure',
      });
      await expect(ready).resolves.toBe(false);
      expect(service.getSnapshot().error?.message).toBe('transient init failure');

      const retryPromise = service.retry();
      expect(workers).toHaveLength(2);
      expect(workers[0].terminated).toBe(true);
      expect(service.getSnapshot()).toEqual({ isReady: false, error: null, cedarVersion: '' });
      expect(snapshots[snapshots.length - 1]).toEqual(service.getSnapshot());

      workers[1].completeInit(CEDAR_VERSION);
      await expect(retryPromise).resolves.toBe(true);
      expect(service.getSnapshot()).toEqual({
        isReady: true,
        error: null,
        cedarVersion: CEDAR_VERSION,
      });

      // Retrying a healthy service is a no-op.
      await expect(service.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(2);
    });

    it('retry restarts an initializing worker and fails open its old pending work', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });

      const ready = service.connect();
      const pending = service.validatePolicy('permit(principal, action, resource);');
      expect(workers).toHaveLength(1);
      expect(workers[0].posted).toEqual([{ type: 'init' }]);

      const retryPromise = service.retry();
      await expect(ready).resolves.toBe(false);
      await expect(pending).resolves.toEqual([]);
      expect(workers[0].terminated).toBe(true);
      expect(workers).toHaveLength(2);
      expect(workers[1].posted).toEqual([{ type: 'init' }]);

      workers[1].completeInit(CEDAR_VERSION);
      await expect(retryPromise).resolves.toBe(true);
      expect(service.getSnapshot().isReady).toBe(true);
    });

    it('times out init: fails open, warns once, terminates the worker, and stays failed', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory, initTimeoutMs: INIT_TIMEOUT_MS });

      const ready = service.connect();
      const pendingFormat = service.formatPolicy('permit(principal,action,resource);');
      const pendingValidate = service.validatePolicy('permit(principal, action, resource);');
      const worker = workers[0];
      const staleOnMessage = worker.onmessage;
      const staleOnError = worker.onerror;
      expect(worker.posted).toEqual([{ type: 'init' }]);

      await waitForMs(INIT_TIMEOUT_SETTLE_MS);

      await expect(ready).resolves.toBe(false);
      await expect(pendingFormat).resolves.toBeNull();
      await expect(pendingValidate).resolves.toEqual([]);

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0]?.[0])).toContain('did not respond to init');
      expect(errorSpy).not.toHaveBeenCalled();
      expect(worker.terminated).toBe(true);
      expect(worker.onmessage).toBeNull();
      expect(worker.onerror).toBeNull();
      expect(worker.posted).toEqual([{ type: 'init' }]);

      const snapshot = service.getSnapshot();
      expect(snapshot.isReady).toBe(false);
      expect(snapshot.cedarVersion).toBe('');
      expect(snapshot.error?.message).toBe('Cedar worker initialization timed out');

      // Late traffic from the timed-out worker is ignored (handlers were stale).
      staleOnMessage?.({
        data: { type: 'init-response', ready: true, version: CEDAR_VERSION },
      } as MessageEvent);
      staleOnError?.({ message: 'late error' } as ErrorEvent);
      await flushMicrotasks();
      expect(service.getSnapshot().error?.message).toBe('Cedar worker initialization timed out');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();

      // Later requests and connect() fail open without posting or creating a worker.
      await expect(service.formatPolicy('permit(principal,action,resource);')).resolves.toBeNull();
      await expect(service.validateSchema('entity User;')).resolves.toEqual([]);
      await expect(service.connect()).resolves.toBe(false);
      expect(workers).toHaveLength(1);
      expect(worker.posted).toEqual([{ type: 'init' }]);
    });

    it('clears the init timeout after a successful init-response', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory, initTimeoutMs: INIT_TIMEOUT_MS });

      const ready = service.connect();
      const worker = workers[0];
      worker.completeInit(CEDAR_VERSION);
      await expect(ready).resolves.toBe(true);

      // Wait past the configured timeout: no warning, no termination.
      await waitForMs(INIT_TIMEOUT_SETTLE_MS);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(worker.terminated).toBe(false);
      expect(worker.onmessage).not.toBeNull();
      expect(service.getSnapshot()).toEqual({
        isReady: true,
        error: null,
        cedarVersion: CEDAR_VERSION,
      });

      const pending = service.formatPolicy('permit(principal,action,resource);');
      await flushMicrotasks();
      const formatRequest = worker.messagesOfType('format-policy')[0];
      worker.emit({ type: 'format-policy-response', id: formatRequest.id, formatted: 'formatted' });
      await expect(pending).resolves.toBe('formatted');
      expect(service.getSnapshot().isReady).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('worker errors', () => {
    it('fails open a pending connect and request when the worker errors before init', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory, initTimeoutMs: INIT_TIMEOUT_MS });

      const ready = service.connect();
      const pending = service.formatPolicy('permit(principal,action,resource);');
      const worker = workers[0];

      worker.emitError('init crash');

      await expect(ready).resolves.toBe(false);
      await expect(pending).resolves.toBeNull();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(worker.terminated).toBe(true);
      expect(worker.onmessage).toBeNull();
      expect(worker.onerror).toBeNull();
      const snapshot = service.getSnapshot();
      expect(snapshot.isReady).toBe(false);
      expect(snapshot.cedarVersion).toBe('');
      expect(snapshot.error?.message).toBe('Cedar worker error');

      // The init timeout was cleared by the error path and must not fire later.
      await waitForMs(INIT_TIMEOUT_SETTLE_MS);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      await expect(service.connect()).resolves.toBe(false);
    });

    it('fails open in-flight requests when the worker errors after ready and terminates it', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });

      const ready = service.connect();
      const worker = workers[0];
      worker.completeInit();
      await expect(ready).resolves.toBe(true);

      const pendingPolicy = service.validatePolicy('permit(principal, action, resource);');
      const pendingFormat = service.formatPolicy('permit(principal,action,resource);');
      const pendingSchema = service.validateSchema('entity User;');
      const pendingJson = service.validateJson({ type: 'json' }, '{}');
      await flushMicrotasks();
      expect(worker.posted.filter((message) => message.type !== 'init')).toHaveLength(4);
      const staleOnMessage = worker.onmessage;

      worker.emitError('worker crashed');

      await expect(pendingPolicy).resolves.toEqual([]);
      await expect(pendingFormat).resolves.toBeNull();
      await expect(pendingSchema).resolves.toEqual([]);
      await expect(pendingJson).resolves.toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(worker.terminated).toBe(true);
      expect(worker.onmessage).toBeNull();
      expect(worker.onerror).toBeNull();

      const snapshot = service.getSnapshot();
      expect(snapshot.isReady).toBe(false);
      // The version learned during the init handshake is retained on a runtime
      // worker error; only dispose() resets it.
      expect(snapshot.cedarVersion).toBe(CEDAR_VERSION);
      expect(snapshot.error?.message).toBe('Cedar worker error');

      // Late responses from the failed worker cannot revive the service.
      staleOnMessage?.({
        data: { type: 'validate-policy-response', id: 1, diagnostics: [diag('stale')] },
      } as MessageEvent);
      await flushMicrotasks();
      expect(service.getSnapshot().isReady).toBe(false);

      // Later requests fail open and never post to the terminated worker.
      const postedBefore = worker.posted.length;
      await expect(service.validatePolicy('permit(principal, action, resource);')).resolves.toEqual(
        [],
      );
      await expect(service.formatPolicy('permit(principal,action,resource);')).resolves.toBeNull();
      await expect(service.connect()).resolves.toBe(false);
      expect(worker.posted).toHaveLength(postedBefore);
      expect(workers).toHaveLength(1);
    });
  });

  describe('dispose', () => {
    it('fails open pending requests, resets the snapshot, terminates/detaches, and ignores later work', async () => {
      const { workers, factory } = createWorkerFactory();
      const service = createService({ workerFactory: factory });
      const snapshots: CedarServiceSnapshot[] = [];
      const unsubscribe = service.subscribe((snapshot) => snapshots.push(snapshot));

      const ready = service.connect();
      const worker = workers[0];
      worker.completeInit(CEDAR_VERSION);
      await expect(ready).resolves.toBe(true);
      expect(snapshots).toHaveLength(1);

      const pendingPolicy = service.validatePolicy('permit(principal, action, resource);');
      const pendingFormat = service.formatPolicy('permit(principal,action,resource);');
      await flushMicrotasks();
      expect(worker.posted).toHaveLength(3);
      const staleOnMessage = worker.onmessage;

      service.dispose();

      await expect(pendingPolicy).resolves.toEqual([]);
      await expect(pendingFormat).resolves.toBeNull();
      expect(worker.terminated).toBe(true);
      expect(worker.onmessage).toBeNull();
      expect(worker.onerror).toBeNull();
      expect(service.getSnapshot()).toEqual({ isReady: false, error: null, cedarVersion: '' });
      expect(snapshots).toHaveLength(2);
      expect(snapshots[1]).toEqual({ isReady: false, error: null, cedarVersion: '' });

      // Late messages from the disposed worker are ignored.
      staleOnMessage?.({
        data: { type: 'init-response', ready: true, version: CEDAR_VERSION },
      } as MessageEvent);
      staleOnMessage?.({
        data: { type: 'format-policy-response', id: 1, formatted: 'stale' },
      } as MessageEvent);
      await flushMicrotasks();
      expect(service.getSnapshot()).toEqual({ isReady: false, error: null, cedarVersion: '' });

      // Later requests fail open without creating or posting to a worker.
      const postedBefore = worker.posted.length;
      await expect(service.validatePolicy('permit(principal, action, resource);')).resolves.toEqual(
        [],
      );
      await expect(service.formatPolicy('permit(principal,action,resource);')).resolves.toBeNull();
      await expect(service.connect()).resolves.toBe(false);
      await expect(service.retry()).resolves.toBe(false);
      expect(workers).toHaveLength(1);
      expect(worker.posted).toHaveLength(postedBefore);

      // Dispose is idempotent and listeners were released.
      service.dispose();
      expect(snapshots).toHaveLength(2);
      unsubscribe();
    });
  });
});

describe('worker module side effects', () => {
  it('does not clobber an existing window self.onmessage when imported in jsdom', async () => {
    const existing = vi.fn();
    const previous = window.onmessage;
    window.onmessage = existing as unknown as typeof window.onmessage;
    vi.resetModules();
    try {
      await import('../workers/cedar.worker');
      expect(window.onmessage).toBe(existing);
    } finally {
      window.onmessage = previous;
      vi.resetModules();
    }
  });
});
