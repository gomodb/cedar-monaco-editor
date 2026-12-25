import { describe, expect, it, vi } from 'vitest';

import { CedarClient } from '../core/cedar-client';
import { type SchemaLinker, SchemaRegistry } from '../core/schema-registry';
import type { CedarSchemaLinkResult } from '../types';

const linkedSchema = {
  App: {
    entityTypes: {
      User: { shape: { type: 'Record', attributes: { name: { type: 'String' } } } },
    },
    actions: { read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] } } },
  },
};

const success = (schema: Record<string, unknown> = linkedSchema): CedarSchemaLinkResult => ({
  success: true,
  schema,
  complete: true,
  externalEntityTypes: [],
  externalActions: [],
  errors: [],
  issues: [],
});

describe('SchemaRegistry', () => {
  it('links registered schemas once per content set and updates on input change', async () => {
    const link = vi.fn<SchemaLinker>(async () => success());
    const registry = new SchemaRegistry({ link });
    const primary = registry.register({ type: 'cedarFormat', value: 'entity User;' }, 'primary');
    const linked = registry.register(
      { type: 'cedarJson', value: '{"App":{"entityTypes":{},"actions":{}}}' },
      'linked',
    );

    const first = await registry.resolveById(primary, [linked]);
    expect(first.model?.entityTypes.map((entity) => entity.name)).toEqual(['App::User']);
    expect(first.complete).toBe(true);
    expect(link).toHaveBeenCalledTimes(1);

    const second = await registry.resolveById('primary', ['linked']);
    expect(second).toBe(first);
    expect(link).toHaveBeenCalledTimes(1);

    registry.update(linked, {
      type: 'cedarJson',
      value: '{"App":{"entityTypes":{"Team":{}},"actions":{}}}',
    });
    const updated = await registry.resolveById('primary', ['linked']);
    expect(updated).not.toBe(first);
    expect(updated.model?.entityTypes.map((entity) => entity.name)).toEqual(['App::User']);
    expect(link).toHaveBeenCalledTimes(2);
  });

  it('keeps link errors, issues and unknown-id failures structured', async () => {
    const link = vi.fn<SchemaLinker>(async () => ({
      success: false,
      errors: ['entity type `X` is defined twice'],
      issues: [{ message: 'entity type `X` is defined twice', target: 'X', schemaIndex: 1 }],
    }));
    const registry = new SchemaRegistry({ link });
    const primary = registry.register({ type: 'cedarFormat', value: 'entity X;' }, 'primary');
    const linked = registry.register({ type: 'cedarFormat', value: 'entity X;' }, 'linked');

    const failed = await registry.resolveById(primary, [linked]);
    expect(failed.model).toBeNull();
    expect(failed.schema).toBeNull();
    expect(failed.errors).toEqual(['entity type `X` is defined twice']);
    expect(failed.issues[0]).toMatchObject({ target: 'X', schemaIndex: 1 });

    const unknown = await registry.resolveById('missing');
    expect(unknown.errors).toEqual(['Unknown Cedar schema id: missing']);
    expect(link).toHaveBeenCalledTimes(1);
  });

  it('does not publish a resolution that was invalidated while pending', async () => {
    let resolveFirst!: (result: CedarSchemaLinkResult) => void;
    const link = vi
      .fn<SchemaLinker>()
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockImplementationOnce(async () => success());
    const registry = new SchemaRegistry({ link });
    const current = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];

    const resolving = registry.resolve(current, linked);
    registry.invalidate();
    resolveFirst(success());
    await resolving;
    expect(registry.peek(current, linked)).toBeUndefined();

    const retried = await registry.resolve(current, linked);
    expect(link).toHaveBeenCalledTimes(2);
    expect(registry.peek(current, linked)).toBe(retried);
  });

  it('merges common type definitions back into linked schema models', async () => {
    const schemaWithCommon = {
      App: {
        commonTypes: {
          Ctx: {
            type: 'Record',
            attributes: { photo: { type: 'Record', attributes: { file_size: { type: 'Long' } } } },
          },
        },
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    };
    const link = vi.fn<SchemaLinker>(async () => success(schemaWithCommon));
    const registry = new SchemaRegistry({
      link,
      describe: async () => schemaWithCommon,
    });
    const resolved = await registry.resolve(
      { type: 'cedarFormat', value: 'type Ctx = { photo: { file_size: Long } }; entity User;' },
      [{ type: 'cedarFormat', value: 'entity User;' }],
    );
    expect(resolved.model?.commonTypes.map((common) => common.name)).toEqual(['App::Ctx']);
    expect(resolved.model?.commonTypes[0]?.typeInfo?.kind).toBe('record');
  });

  it('computes completeness/external lists for single-schema conversion', async () => {
    const schema = {
      App: {
        entityTypes: {
          User: { shape: { type: 'Record', attributes: {} }, external: true },
        },
        actions: {},
      },
    };
    const registry = new SchemaRegistry({
      link: vi.fn<SchemaLinker>(async () => success(schema)),
      describe: async () => schema,
    });
    const resolved = await registry.resolve({
      type: 'cedarFormat',
      value: 'external entity App::User;',
    });
    expect(resolved.complete).toBe(false);
    expect(resolved.externalEntityTypes).toEqual(['App::User']);
    expect(resolved.externalActions).toEqual([]);
  });

  it('resolves direct transient inputs without registration', async () => {
    const link = vi.fn<SchemaLinker>(async () => success());
    const registry = new SchemaRegistry({ link });
    const resolved = await registry.resolve({ type: 'cedarFormat', value: 'entity User;' });
    expect(resolved.model?.entityTypes[0]?.name).toBe('App::User');
    expect(link).toHaveBeenCalledWith([{ type: 'cedarFormat', value: 'entity User;' }]);
  });
});

describe('CedarClient', () => {
  it('shares its service with the schema registry', async () => {
    const workers: Array<{
      onmessage: ((event: MessageEvent) => void) | null;
      postMessage: (message: { type: string; id?: number; schema?: unknown }) => void;
      terminate: () => void;
      terminated: boolean;
      posted: Array<{ type: string; id?: number; schema?: unknown }>;
    }> = [];
    const client = new CedarClient({
      workerFactory: () => {
        const worker = {
          onmessage: null as ((event: MessageEvent) => void) | null,
          terminated: false,
          posted: [] as Array<{ type: string; id?: number; schema?: unknown }>,
          postMessage(message: { type: string; id?: number; schema?: unknown }) {
            worker.posted.push(message);
            if (message.type === 'init') {
              queueMicrotask(() => {
                worker.onmessage?.({
                  data: { type: 'init-response', ready: true, version: '4.16.0' },
                } as MessageEvent);
              });
            } else if (message.type === 'link-schemas') {
              queueMicrotask(() => {
                worker.onmessage?.({
                  data: {
                    type: 'link-schemas-response',
                    id: message.id,
                    schema: linkedSchema,
                    complete: true,
                    externalEntityTypes: [],
                    externalActions: [],
                  },
                } as MessageEvent);
              });
            } else if (message.type === 'describe-schema') {
              queueMicrotask(() => {
                worker.onmessage?.({
                  data: {
                    type: 'describe-schema-response',
                    id: message.id,
                    schema: linkedSchema,
                  },
                } as MessageEvent);
              });
            } else if (message.type === 'validate-policy') {
              queueMicrotask(() => {
                worker.onmessage?.({
                  data: { type: 'validate-policy-response', id: message.id, diagnostics: [] },
                } as MessageEvent);
              });
            }
          },
          terminate() {
            worker.terminated = true;
          },
        };
        workers.push(worker);
        return worker as unknown as Worker;
      },
    });

    const resolved = await client.resolveSchema({ type: 'cedarFormat', value: 'entity User;' });
    expect(resolved.model?.entityTypes[0]?.name).toBe('App::User');
    expect(workers).toHaveLength(1);

    const policy = 'permit(principal is App::User, action, resource);';
    await expect(client.validatePolicy(policy, 'entity User;', ['entity Team;'])).resolves.toEqual(
      [],
    );
    await expect(client.validatePolicy(policy, 'entity User;', ['entity Team;'])).resolves.toEqual(
      [],
    );
    const linkRequests = workers[0].posted.filter((message) => message.type === 'link-schemas');
    expect(linkRequests).toHaveLength(1);
    expect(workers[0].posted.filter((message) => message.type === 'describe-schema')).toHaveLength(
      3,
    );
    const validations = workers[0].posted.filter((message) => message.type === 'validate-policy');
    expect(validations).toHaveLength(2);
    expect(validations[0].schema).toMatchObject({ type: 'cedarJson' });

    // Linking and completeness reuse the same registry cache/worker as validation.
    await expect(client.linkSchemas(['entity User;', 'entity Team;'])).resolves.toEqual({
      success: true,
      schema: linkedSchema,
      complete: true,
      externalEntityTypes: [],
      externalActions: [],
      errors: [],
    });
    await expect(client.schemaCompleteness('entity User;')).resolves.toEqual({
      success: true,
      complete: true,
      externalEntityTypes: [],
      externalActions: [],
      errors: [],
    });
    expect(workers[0].posted.filter((message) => message.type === 'link-schemas')).toHaveLength(1);
    expect(workers[0].posted.filter((message) => message.type === 'describe-schema')).toHaveLength(
      3,
    );

    client.dispose();
    expect(workers[0].terminated).toBe(true);
  });

  it('invalidates cached link failures when retried after a worker error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    interface FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null;
      onerror: ((event: ErrorEvent) => void) | null;
      terminated: boolean;
      posted: Array<{ type: string; id?: number }>;
      postMessage: (message: { type: string; id?: number }) => void;
      terminate: () => void;
    }
    const workers: FakeWorker[] = [];
    const client = new CedarClient({
      workerFactory: () => {
        const worker: FakeWorker = {
          onmessage: null,
          onerror: null,
          terminated: false,
          posted: [],
          postMessage(message) {
            worker.posted.push(message);
            if (message.type === 'init') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'init-response', ready: true, version: '4.16.0' },
                } as MessageEvent),
              );
            } else if (message.type === 'link-schemas') {
              if (workers.length === 1) {
                queueMicrotask(() => worker.onerror?.({ type: 'error' } as ErrorEvent));
              } else {
                queueMicrotask(() =>
                  worker.onmessage?.({
                    data: {
                      type: 'link-schemas-response',
                      id: message.id,
                      schema: linkedSchema,
                      complete: true,
                      externalEntityTypes: [],
                      externalActions: [],
                    },
                  } as MessageEvent),
                );
              }
            } else if (message.type === 'describe-schema') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'describe-schema-response', id: message.id, schema: linkedSchema },
                } as MessageEvent),
              );
            } else if (message.type === 'validate-policy') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'validate-policy-response', id: message.id, diagnostics: [] },
                } as MessageEvent),
              );
            }
          },
          terminate() {
            worker.terminated = true;
          },
        };
        workers.push(worker);
        return worker as unknown as Worker;
      },
    });
    const policy = 'permit(principal is App::User, action, resource);';
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];
    try {
      const failed = await client.validatePolicy(policy, primary, linked);
      expect(failed[0]?.message).toContain('Cedar worker did not return a link result');
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );

      await expect(client.retry()).resolves.toBe(true);
      await expect(client.validatePolicy(policy, primary, linked)).resolves.toEqual([]);
      expect(workers[1]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
    } finally {
      client.dispose();
      errorSpy.mockRestore();
    }
  });

  it('invalidates cached link failures when repeated timeouts auto-restart the worker', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    interface FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null;
      onerror: ((event: ErrorEvent) => void) | null;
      terminated: boolean;
      posted: Array<{ type: string; id?: number }>;
      postMessage: (message: { type: string; id?: number }) => void;
      terminate: () => void;
    }
    const workers: FakeWorker[] = [];
    const client = new CedarClient({
      requestTimeoutMs: 20,
      workerFactory: () => {
        const firstWorker = workers.length === 0;
        const worker: FakeWorker = {
          onmessage: null,
          onerror: null,
          terminated: false,
          posted: [],
          postMessage(message) {
            worker.posted.push(message);
            if (message.type === 'init') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'init-response', ready: true, version: '4.16.0' },
                } as MessageEvent),
              );
              return;
            }
            if (firstWorker) return;
            if (message.type === 'link-schemas') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: {
                    type: 'link-schemas-response',
                    id: message.id,
                    schema: linkedSchema,
                    complete: true,
                    externalEntityTypes: [],
                    externalActions: [],
                  },
                } as MessageEvent),
              );
            } else if (message.type === 'describe-schema') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'describe-schema-response', id: message.id, schema: linkedSchema },
                } as MessageEvent),
              );
            } else if (message.type === 'validate-policy') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'validate-policy-response', id: message.id, diagnostics: [] },
                } as MessageEvent),
              );
            }
          },
          terminate() {
            worker.terminated = true;
          },
        };
        workers.push(worker);
        return worker as unknown as Worker;
      },
    });
    const policy = 'permit(principal is App::User, action, resource);';
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];
    try {
      const failed = await client.validatePolicy(policy, primary, linked);
      expect(failed[0]?.message).toContain('Cedar worker did not return a link result');

      // The second consecutive timeout restarts the worker and invalidates the cached failure.
      await expect(client.formatPolicy('permit(principal, action, resource);')).resolves.toBeNull();
      expect(workers).toHaveLength(2);
      await vi.waitFor(() => expect(client.getSnapshot().isReady).toBe(true));
      await expect(client.validatePolicy(policy, primary, linked)).resolves.toEqual([]);
      expect(workers[1]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Repeated worker request timeouts; restarting the worker'),
      );
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });
});
