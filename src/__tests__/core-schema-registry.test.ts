import cedarWasmNode from '@cedar-policy/cedar-wasm/nodejs';
import { describe, expect, it, vi } from 'vitest';

import { quoteCedarString } from '../core/cedar/strings';
import { CedarClient, clientForService } from '../core/cedar-client';
import { DUPLICATE_JSON_KEY_MESSAGE } from '../core/schema-json-diagnostics';
import {
  DESCRIBE_NO_RESULT_ERROR,
  DESCRIBE_TIMEOUT_ERROR,
  GENERIC_DESCRIBE_FAILURE,
  isWorkerTransportError,
  type SchemaLinker,
  SchemaRegistry,
} from '../core/schema-registry';
import {
  findAction,
  findEntityType,
  findNestedAttributes,
  recordAttributes,
} from '../languages/schema-model';
import type { CedarSchemaLinkResult, SchemaInput } from '../types';
import {
  CedarWorkerService,
  DESCRIBE_NO_RESULT_ERROR as SERVICE_DESCRIBE_NO_RESULT_ERROR,
} from '../workers/cedar-service';
import { handleLinkSchemas, validateJsonSchemaContent } from '../workers/schema-linking';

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

const rawLinkedCommon = {
  App: {
    entityTypes: {
      Doc: {
        shape: { type: 'Record', attributes: { ctx: { type: 'Ctx' } } },
      },
      User: {
        shape: {
          type: 'Record',
          attributes: {
            ctx: {
              type: 'Record',
              attributes: {
                photo: { type: 'Record', attributes: { file_size: { type: 'Long' } } },
              },
            },
          },
        },
      },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['App::User'],
          resourceTypes: ['App::User'],
          context: {
            type: 'Record',
            attributes: {
              photo: { type: 'Record', attributes: { file_size: { type: 'Long' } } },
            },
          },
        },
      },
    },
  },
};

const describedCommonSource = {
  App: {
    commonTypes: {
      Ctx: {
        type: 'Record',
        attributes: { photo: { type: 'Record', attributes: { file_size: { type: 'Long' } } } },
        annotations: { doc: 'Context shape' },
      },
    },
    entityTypes: {
      Doc: { shape: { type: 'Record', attributes: { ctx: { type: 'Ctx' } } } },
      User: { shape: { type: 'Record', attributes: { ctx: { type: 'Ctx' } } } },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['User'],
          context: { type: 'Ctx' },
        },
      },
    },
  },
};

// Raw `linkSchemas` output: common types are inlined and annotations stripped.
const annotationLinkedSchema = {
  App: {
    entityTypes: {
      Group: {},
      User: {
        memberOfTypes: ['App::Group'],
        shape: {
          type: 'Record',
          attributes: {
            name: { type: 'String' },
            nested: {
              type: 'Record',
              attributes: { inner: { type: 'Long' } },
            },
          },
        },
      },
    },
    actions: {
      read: {
        appliesTo: {
          resourceTypes: ['App::User'],
          principalTypes: ['App::User'],
          context: { type: 'Record', attributes: { y: { type: 'String' } } },
        },
      },
      write: { external: true },
    },
  },
};

const annotationSourceA = {
  App: {
    annotations: { doc: 'App namespace' },
    commonTypes: {
      Ctx: {
        type: 'Record',
        attributes: { c: { type: 'Long', annotations: { doc: 'c doc' } } },
        annotations: { doc: 'Ctx doc' },
      },
    },
    entityTypes: {
      Group: { shape: { type: 'Record', attributes: {} }, annotations: { doc: 'Group doc' } },
      User: {
        shape: {
          type: 'Record',
          attributes: {
            name: { type: 'String', annotations: { doc: 'name doc' } },
            nested: {
              type: 'Record',
              attributes: { inner: { type: 'Long', annotations: { doc: 'inner doc' } } },
              annotations: { doc: 'nested doc' },
            },
          },
        },
        annotations: { doc: 'User doc' },
        memberOfTypes: ['Group'],
      },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['User'],
          context: {
            type: 'Record',
            attributes: { y: { type: 'String', annotations: { doc: 'y doc' } } },
          },
        },
        annotations: { doc: 'read doc' },
      },
    },
  },
};

const annotationSourceB = {
  App: {
    entityTypes: { Group: { external: true } },
    actions: { write: { external: true, annotations: { doc: 'write doc' } } },
  },
};

// Multi-schema fixtures for describe transport-failure tests: linking strips
// annotations, so each source contributes a distinct entity annotation that
// only a successful describe can restore.
const describeLinkedBoth = {
  App: {
    entityTypes: {
      User: { shape: { type: 'Record', attributes: {} } },
      Team: { shape: { type: 'Record', attributes: {} } },
    },
    actions: {},
  },
};

const describeUserSource = {
  App: {
    entityTypes: {
      User: { shape: { type: 'Record', attributes: {} }, annotations: { doc: 'user doc' } },
    },
  },
};

const describeTeamSource = {
  App: {
    entityTypes: {
      Team: { shape: { type: 'Record', attributes: {} }, annotations: { doc: 'team doc' } },
    },
  },
};

const annotatedValidationSchema = {
  App: {
    annotations: { doc: 'App namespace' },
    entityTypes: {
      Group: { annotations: { doc: 'Group doc' } },
      User: {
        memberOfTypes: ['App::Group'],
        annotations: { doc: 'User doc' },
        shape: {
          type: 'Record',
          attributes: {
            name: { type: 'String', annotations: { doc: 'name doc' } },
            nested: {
              type: 'Record',
              annotations: { doc: 'nested doc' },
              attributes: { inner: { type: 'Long', annotations: { doc: 'inner doc' } } },
            },
          },
        },
      },
    },
    actions: {
      read: {
        annotations: { doc: 'read doc' },
        appliesTo: {
          resourceTypes: ['App::User'],
          principalTypes: ['App::User'],
          context: {
            type: 'Record',
            attributes: { y: { type: 'String', annotations: { doc: 'y doc' } } },
          },
        },
      },
      write: { external: true, annotations: { doc: 'write doc' } },
    },
  },
};

const schemaValue = (schema: SchemaInput | undefined): string | undefined => {
  if (schema === undefined) return undefined;
  return typeof schema === 'string' ? schema : schema.value;
};

// Real cedar-wasm handlers for the fake worker rig, so JSON schema-mode tests
// exercise Cedar's actual base validation messages and link results.
const nodeWasm = cedarWasmNode as unknown as Parameters<typeof validateJsonSchemaContent>[1];

const describeJsonSource = (message: RecordedWorkerMessage): Record<string, unknown> | null => {
  const value = schemaValue(message.schema);
  if (value === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const realLinkResponse = (message: RecordedWorkerMessage) => {
  const response = handleLinkSchemas(nodeWasm, {
    type: 'link-schemas',
    id: message.id ?? 0,
    schemas: message.schemas ?? [],
  });
  if (response.error) {
    return {
      error: response.error,
      ...(response.issues ? { issues: response.issues } : {}),
    };
  }
  return {
    schema: response.schema ?? {},
    complete: response.complete,
    externalEntityTypes: response.externalEntityTypes,
    externalActions: response.externalActions,
  };
};

const realJsonSchemaValidation = (message: RecordedWorkerMessage) =>
  validateJsonSchemaContent(message.content ?? '', nodeWasm);

interface RecordedWorkerMessage {
  type: string;
  id?: number;
  schema?: SchemaInput;
  linkedSchemas?: SchemaInput[];
  schemas?: SchemaInput[];
  content?: string;
  mode?: unknown;
}

interface FakeWorkerHandle {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminated: boolean;
  posted: RecordedWorkerMessage[];
  postMessage: (message: RecordedWorkerMessage) => void;
  terminate: () => void;
}

interface WorkerRigOptions {
  init?: 'ready' | 'fail' | 'silent';
  requestTimeoutMs?: number;
  /** Partial-resolution reuse TTL for the client's schema registry. */
  partialCacheTtlMs?: number;
  /** Clock injected into the client's schema registry for partial-TTL tests. */
  now?: () => number;
  describe?: (message: RecordedWorkerMessage) => Record<string, unknown> | null;
  /**
   * Error text sent with a schema-less describe response; an empty string
   * simulates a worker failure whose joined error list contains no messages.
   */
  describeError?: (message: RecordedWorkerMessage) => string | undefined;
  /** Runs after a describe response is delivered but before the caller resumes. */
  afterDescribeResponse?: () => void;
  /** Return `null` to leave the request unanswered (simulates a timeout). */
  linkSchemas?: (
    message: RecordedWorkerMessage,
    callIndex: number,
  ) =>
    | {
        schema: Record<string, unknown>;
        complete?: boolean;
        externalEntityTypes?: string[];
        externalActions?: string[];
      }
    | { error: string; issues?: unknown[] }
    | null;
  /**
   * Leave matching `describe-schema` requests unanswered (simulated timeout).
   * Runs before `describe`, so the predicate can count attempts itself.
   */
  dropDescribe?: (message: RecordedWorkerMessage) => boolean;
  validatePolicy?: (message: RecordedWorkerMessage) => unknown[];
  validateJson?: (message: RecordedWorkerMessage) => unknown[];
  /** Delay `validate-policy` response delivery by this many milliseconds. */
  validationResponseDelayMs?: number;
  /** Throw from `worker.postMessage` for matching requests (transport failure). */
  failPostMessage?: (message: RecordedWorkerMessage) => boolean;
  /**
   * Deliver matching validation responses with a `diagnostics` getter that
   * throws, simulating a response-selection failure.
   */
  unreadableDiagnostics?: (message: RecordedWorkerMessage) => boolean;
  /**
   * Runs after a `validate-policy` response is delivered but before the
   * caller's continuation, so tests can make the service unready while it still
   * returns real diagnostics.
   */
  afterValidateResponse?: () => void;
  /** Number of requests of each type to leave unanswered (simulated timeouts). */
  dropRequests?: Partial<
    Record<'describe-schema' | 'validate-policy' | 'validate-schema' | 'validate-json', number>
  >;
}

/** Builds a CedarClient backed by a scriptable fake worker. */
function createWorkerRig(options: WorkerRigOptions = {}) {
  const workers: FakeWorkerHandle[] = [];
  let linkCalls = 0;
  const remainingDrops: Record<string, number> = { ...(options.dropRequests ?? {}) };
  const withDiagnostics = (message: RecordedWorkerMessage, data: Record<string, unknown>) => {
    if (!options.unreadableDiagnostics?.(message)) return data;
    Object.defineProperty(data, 'diagnostics', {
      enumerable: true,
      get() {
        throw new Error(`unreadable diagnostics for ${message.type}`);
      },
    });
    return data;
  };
  const client = new CedarClient({
    initTimeoutMs: options.init === 'silent' ? 10 : 500,
    requestTimeoutMs: options.requestTimeoutMs,
    schemaPartialCacheTtlMs: options.partialCacheTtlMs,
    now: options.now,
    workerFactory: () => {
      const worker: FakeWorkerHandle = {
        onmessage: null,
        onerror: null,
        terminated: false,
        posted: [],
        postMessage(message) {
          worker.posted.push(message);
          if (options.failPostMessage?.(message)) {
            throw new Error(`postMessage failed for ${message.type}`);
          }
          const remaining = remainingDrops[message.type] ?? 0;
          if (remaining > 0) {
            remainingDrops[message.type] = remaining - 1;
            return;
          }
          if (message.type === 'init') {
            if (options.init === 'fail') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'init-response', ready: false, version: '', error: 'init failed' },
                } as MessageEvent),
              );
            } else if (options.init !== 'silent') {
              queueMicrotask(() =>
                worker.onmessage?.({
                  data: { type: 'init-response', ready: true, version: '4.16.0' },
                } as MessageEvent),
              );
            }
            return;
          }
          if (message.type === 'describe-schema') {
            if (options.dropDescribe?.(message)) return;
            const schema = options.describe?.(message) ?? undefined;
            const error = options.describeError?.(message);
            queueMicrotask(() => {
              worker.onmessage?.({
                data: {
                  type: 'describe-schema-response',
                  id: message.id,
                  schema,
                  ...(error !== undefined ? { error } : {}),
                },
              } as MessageEvent);
              options.afterDescribeResponse?.();
            });
            return;
          }
          if (message.type === 'link-schemas') {
            const callIndex = linkCalls;
            linkCalls += 1;
            const configured = options.linkSchemas?.(message, callIndex);
            if (configured === null) return;
            const result = configured ?? {
              schema: linkedSchema,
              complete: true,
              externalEntityTypes: [],
              externalActions: [],
            };
            queueMicrotask(() =>
              worker.onmessage?.({
                data:
                  'error' in result
                    ? {
                        type: 'link-schemas-response',
                        id: message.id,
                        error: result.error,
                        ...(result.issues ? { issues: result.issues } : {}),
                      }
                    : {
                        type: 'link-schemas-response',
                        id: message.id,
                        schema: result.schema,
                        complete: result.complete ?? true,
                        externalEntityTypes: result.externalEntityTypes ?? [],
                        externalActions: result.externalActions ?? [],
                      },
              } as MessageEvent),
            );
            return;
          }
          if (message.type === 'validate-policy') {
            const respond = () => {
              worker.onmessage?.({
                data: withDiagnostics(message, {
                  type: 'validate-policy-response',
                  id: message.id,
                  diagnostics: options.validatePolicy?.(message) ?? [],
                }),
              } as MessageEvent);
              options.afterValidateResponse?.();
            };
            if (options.validationResponseDelayMs) {
              setTimeout(respond, options.validationResponseDelayMs);
            } else {
              queueMicrotask(respond);
            }
            return;
          }
          if (message.type === 'validate-schema') {
            queueMicrotask(() =>
              worker.onmessage?.({
                data: withDiagnostics(message, {
                  type: 'validate-schema-response',
                  id: message.id,
                  diagnostics: [],
                }),
              } as MessageEvent),
            );
            return;
          }
          if (message.type === 'validate-json') {
            queueMicrotask(() =>
              worker.onmessage?.({
                data: withDiagnostics(message, {
                  type: 'validate-json-response',
                  id: message.id,
                  diagnostics: options.validateJson?.(message) ?? [],
                }),
              } as MessageEvent),
            );
            return;
          }
          if (message.type === 'format-policy') {
            queueMicrotask(() =>
              worker.onmessage?.({
                data: { type: 'format-policy-response', id: message.id, formatted: null },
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
  return { client, workers };
}

function lastRequest(
  posted: RecordedWorkerMessage[],
  type: string,
): RecordedWorkerMessage | undefined {
  const matching = posted.filter((message) => message.type === type);
  return matching[matching.length - 1];
}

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

  it('does not cache transport link failures, but still caches real Cedar link errors', async () => {
    const transport = vi.fn<SchemaLinker>(async () => ({
      success: false,
      errors: ['Cedar worker did not return a link result'],
    }));
    const transportRegistry = new SchemaRegistry({ link: transport });
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];
    const first = await transportRegistry.resolve(primary, linked);
    expect(first.schema).toBeNull();
    expect(transportRegistry.peek(primary, linked)).toBeUndefined();
    await transportRegistry.resolve(primary, linked);
    expect(transport).toHaveBeenCalledTimes(2);

    const realError = vi.fn<SchemaLinker>(async () => ({
      success: false,
      errors: ['entity type `X` is defined twice'],
    }));
    const realRegistry = new SchemaRegistry({ link: realError });
    const failed = await realRegistry.resolve(primary, linked);
    expect(failed.errors).toEqual(['entity type `X` is defined twice']);
    expect(realRegistry.peek(primary, linked)?.errors).toEqual([
      'entity type `X` is defined twice',
    ]);
    await realRegistry.resolve(primary, linked);
    expect(realError).toHaveBeenCalledTimes(1);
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

  it('does not reject or poison the cache when multi-schema metadata cannot be merged', async () => {
    const cyclicSchema: Record<string, unknown> = {
      App: {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    };
    (cyclicSchema.App as Record<string, unknown>).loop = cyclicSchema;
    const bigintSchema: Record<string, unknown> = {
      App: {
        entityTypes: { Team: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
        marker: 1n,
      },
    };
    const throwingSchema: Record<string, unknown> = {
      App: {
        entityTypes: { Group: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    };
    Object.defineProperty(throwingSchema.App as object, 'broken', {
      enumerable: true,
      get() {
        throw new Error('broken schema getter');
      },
    });
    const cases = [
      { schema: cyclicSchema, entity: 'App::User' },
      { schema: bigintSchema, entity: 'App::Team' },
      { schema: throwingSchema, entity: 'App::Group' },
    ];
    for (const [index, { schema, entity }] of cases.entries()) {
      const link = vi.fn<SchemaLinker>(async () => success(schema));
      const entityKey = entity.split('::')[1]!;
      const registry = new SchemaRegistry({
        link,
        describe: async () => ({
          App: {
            entityTypes: { [entityKey]: { shape: { type: 'Record', attributes: {} } } },
            actions: {},
          },
        }),
      });
      const primary = { type: 'cedarFormat' as const, value: `entity Primary${index};` };
      const linked = [{ type: 'cedarFormat' as const, value: `entity Linked${index};` }];
      const resolved = await registry.resolve(primary, linked);
      expect(resolved.schema).toBe(schema);
      expect(resolved.model?.entityTypes.map((item) => item.name)).toContain(entity);
      // The corrupt-but-resolved link result is cached normally; it must not
      // leave a rejected promise that would poison later resolves.
      expect(registry.peek(primary, linked)).toBe(resolved);
      await expect(registry.resolve(primary, linked)).resolves.toBe(resolved);
      expect(link).toHaveBeenCalledTimes(1);
    }
  });

  it('falls back to the linked schema when described source metadata cannot be sorted', async () => {
    const corruptSource: Record<string, unknown> = { App: { entityTypes: {} } };
    Object.defineProperty(corruptSource, 'broken', {
      enumerable: true,
      get() {
        throw new Error('broken source getter');
      },
    });
    const link = vi.fn<SchemaLinker>(async () => success());
    const registry = new SchemaRegistry({ link, describe: async () => corruptSource });
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];
    const resolved = await registry.resolve(primary, linked);
    expect(resolved.schema).toEqual(linkedSchema);
    expect(resolved.model?.entityTypes.map((entity) => entity.name)).toEqual(['App::User']);
    expect(registry.peek(primary, linked)).toBe(resolved);
  });

  it('evicts a rejected resolution so a later resolve can retry the linker', async () => {
    let calls = 0;
    const poisoned = {
      success: true,
      schema: linkedSchema,
      get errors(): string[] {
        throw new Error('broken link result');
      },
    } as unknown as CedarSchemaLinkResult;
    const link = vi.fn<SchemaLinker>(async () => {
      calls += 1;
      return calls === 1 ? poisoned : success();
    });
    const registry = new SchemaRegistry({ link });
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];
    await expect(registry.resolve(primary, linked)).rejects.toThrow('broken link result');
    // The rejected promise was evicted instead of being left cached for this
    // key, so the next resolve retries the linker and caches the healthy result.
    expect(registry.peek(primary, linked)).toBeUndefined();
    const recovered = await registry.resolve(primary, linked);
    expect(recovered.schema).toEqual(linkedSchema);
    expect(registry.peek(primary, linked)).toBe(recovered);
    expect(link).toHaveBeenCalledTimes(2);
  });

  it('keeps merged common types in the multi-schema model, not the validation schema', async () => {
    const link = vi.fn<SchemaLinker>(async () => success(rawLinkedCommon));
    const registry = new SchemaRegistry({
      link,
      describe: async () => describedCommonSource,
    });
    const resolved = await registry.resolve(
      {
        type: 'cedarFormat',
        value: 'type Ctx = { photo: { file_size: Long } }; entity User; entity Doc;',
      },
      [{ type: 'cedarFormat', value: 'entity User;' }],
    );

    // The validation/public schema is Cedar's raw link output: no common types.
    expect(resolved.schema).toEqual(rawLinkedCommon);
    expect(resolved.schema?.App).not.toHaveProperty('commonTypes');

    // The display model keeps common types so hover/completion still see them,
    // and attributes that reference a common type resolve through them.
    expect(resolved.model?.commonTypes.map((common) => common.name)).toEqual(['App::Ctx']);
    expect(resolved.model?.commonTypes[0]?.typeInfo?.kind).toBe('record');
    expect(resolved.model?.commonTypes[0]?.annotations).toEqual({ doc: 'Context shape' });
    expect(recordAttributes(resolved.model?.commonTypes[0]?.typeInfo)?.map((a) => a.name)).toEqual([
      'photo',
    ]);
    const model = resolved.model;
    expect(model).not.toBeNull();
    if (!model) return;
    const doc = findEntityType(model, 'App::Doc');
    expect(doc?.attributes[0]?.type).toBe('Ctx (Record { photo: Record { file_size: Long } })');
    expect(
      findNestedAttributes(doc?.attributes ?? [], ['ctx', 'photo'])?.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['file_size']);
    const user = findEntityType(model, 'App::User');
    expect(
      findNestedAttributes(user?.attributes ?? [], ['ctx', 'photo'])?.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['file_size']);
    const read = model.actions.find((action) => action.id === 'read');
    expect(
      findNestedAttributes(read?.contextAttributes ?? [], ['photo'])?.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['file_size']);
  });

  it('merges display common types without mutating the linked schema or source descriptions', async () => {
    const linked = {
      App: {
        entityTypes: {
          User: { shape: { type: 'Record', attributes: { ctx: { type: 'Ctx' } } } },
        },
        actions: {},
      },
    };
    const source = {
      App: {
        commonTypes: {
          Ctx: { type: 'Record', attributes: { x: { type: 'Long' } } },
        },
        entityTypes: {
          User: { shape: { type: 'Record', attributes: { ctx: { type: 'Ctx' } } } },
        },
        actions: {},
      },
    };
    const registry = new SchemaRegistry({
      link: async () => success(linked),
      describe: async () => source,
    });

    const resolved = await registry.resolve('A', ['B']);

    // The display-only common-type merge must not add keys to the validation
    // schema, the linked schema object returned by the linker, or the sources.
    expect(resolved.schema?.App).not.toHaveProperty('commonTypes');
    expect(linked.App).not.toHaveProperty('commonTypes');
    expect(source.App).not.toHaveProperty('annotations');
    expect(Object.keys(source.App).sort()).toEqual(['actions', 'commonTypes', 'entityTypes']);
    // The display model still receives the merged common type.
    expect(resolved.model?.commonTypes.map((common) => common.name)).toEqual(['App::Ctx']);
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

  it('keeps single-schema describe output, including common types and annotations', async () => {
    const linked = vi.fn<SchemaLinker>(async () => success());
    const registry = new SchemaRegistry({
      link: linked,
      describe: async () => annotationSourceA,
    });
    const resolved = await registry.resolve('single');
    expect(resolved.schema).toEqual(annotationSourceA);
    expect(resolved.schema?.App).toHaveProperty('commonTypes');
    expect(resolved.model?.commonTypes.map((common) => common.name)).toEqual(['App::Ctx']);
    const model = resolved.model;
    expect(model).not.toBeNull();
    if (!model) return;
    expect(findEntityType(model, 'App::User')?.annotations).toEqual({ doc: 'User doc' });
    expect(linked).not.toHaveBeenCalled();
  });

  it('restores annotations for multi-schema sets order independently', async () => {
    const byValue = new Map<string, Record<string, unknown>>([
      ['A', annotationSourceA],
      ['B', annotationSourceB],
    ]);
    const link = vi.fn<SchemaLinker>(async () => success(annotationLinkedSchema));
    const registry = new SchemaRegistry({
      link,
      describe: async (input) => byValue.get(schemaValue(input) ?? '') ?? null,
    });

    const forward = await registry.resolve({ type: 'cedarFormat', value: 'A' }, [
      { type: 'cedarFormat', value: 'B' },
    ]);
    expect(forward.schema).toEqual(annotatedValidationSchema);
    expect(forward.schema?.App).not.toHaveProperty('commonTypes');
    expect(forward.errors).toEqual([]);

    // Namespace, entity (primary + external), action (primary + external),
    // direct attribute, nested record attribute and context attribute annotations.
    expect(forward.schema).toMatchObject({
      App: {
        annotations: { doc: 'App namespace' },
        entityTypes: {
          Group: { annotations: { doc: 'Group doc' } },
          User: {
            annotations: { doc: 'User doc' },
            shape: {
              attributes: {
                name: { annotations: { doc: 'name doc' } },
                nested: {
                  annotations: { doc: 'nested doc' },
                  attributes: { inner: { annotations: { doc: 'inner doc' } } },
                },
              },
            },
          },
        },
        actions: {
          read: {
            annotations: { doc: 'read doc' },
            appliesTo: {
              context: { attributes: { y: { annotations: { doc: 'y doc' } } } },
            },
          },
          write: { external: true, annotations: { doc: 'write doc' } },
        },
      },
    });

    // The model has common types and annotations restored for hover/completion.
    const model = forward.model;
    expect(model).not.toBeNull();
    if (!model) return;
    expect(model.commonTypes.map((common) => common.name)).toEqual(['App::Ctx']);
    expect(
      recordAttributes(model.commonTypes[0]?.typeInfo)?.find((a) => a.name === 'c')?.annotations,
    ).toEqual({
      doc: 'c doc',
    });
    expect(findEntityType(model, 'App::User')?.annotations).toEqual({ doc: 'User doc' });
    expect(
      findEntityType(model, 'App::User')?.attributes.find((attribute) => attribute.name === 'name')
        ?.annotations,
    ).toEqual({ doc: 'name doc' });
    expect(model.actions.find((action) => action.id === 'read')?.annotations).toEqual({
      doc: 'read doc',
    });

    // Reversing input order produces the same validation schema and model.
    const reversed = await registry.resolve({ type: 'cedarFormat', value: 'B' }, [
      { type: 'cedarFormat', value: 'A' },
    ]);
    expect(reversed.schema).toEqual(forward.schema);
    expect(JSON.stringify(reversed.schema)).toBe(JSON.stringify(forward.schema));
    expect(reversed.model).toEqual(forward.model);
    expect(reversed.complete).toBe(forward.complete);
    expect(reversed.externalActions).toEqual(forward.externalActions);
  });

  it('merges conflicting annotations and common types deterministically', async () => {
    const sourceA = {
      App: {
        annotations: { doc: 'A ns' },
        commonTypes: {
          Ctx: { type: 'String', annotations: { doc: 'A ctx' } },
        },
        entityTypes: {
          User: { annotations: { doc: 'A user', note: 'A note' } },
        },
        actions: {},
      },
    };
    const sourceB = {
      App: {
        annotations: { doc: 'B ns' },
        commonTypes: {
          Ctx: { type: 'Long', annotations: { doc: 'B ctx' } },
        },
        entityTypes: {
          User: { annotations: { doc: 'B user' } },
        },
        actions: {},
      },
    };
    const rawLinked = {
      App: {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    };
    const byValue = new Map<string, Record<string, unknown>>([
      ['A', sourceA],
      ['B', sourceB],
    ]);
    const createRegistry = () =>
      new SchemaRegistry({
        link: async () => success(rawLinked),
        describe: async (input) => byValue.get(schemaValue(input) ?? '') ?? null,
      });

    const forward = await createRegistry().resolve('A', ['B']);
    const reverse = await createRegistry().resolve('B', ['A']);
    expect(forward.schema).toEqual(reverse.schema);
    expect(forward.model).toEqual(reverse.model);

    // Sources are merged in canonical-JSON order; later sorted sources win
    // per annotation key / common type name (B sorts after A here).
    expect(forward.schema).toMatchObject({
      App: {
        annotations: { doc: 'B ns' },
        entityTypes: {
          User: { annotations: { doc: 'B user', note: 'A note' } },
        },
      },
    });
    expect(forward.schema?.App).not.toHaveProperty('commonTypes');
    expect(forward.model?.commonTypes[0]).toMatchObject({
      name: 'App::Ctx',
      annotations: { doc: 'B ctx' },
      typeInfo: { kind: 'primitive', name: 'Long' },
    });
  });

  it('restores tags attribute annotations for a real Cedar schema + linked set', async () => {
    const primaryText =
      'entity User { @doc("Shape region") region: String } tags { @doc("Region tag") region: String };';
    const linkedText = 'entity Team;';
    const registry = new SchemaRegistry({
      link: async (inputs) => {
        const response = cedarWasmNode.linkSchemas({ schemas: inputs as never });
        if (response.type === 'failure') {
          return {
            success: false,
            errors: response.errors.map((error) => error.message),
          };
        }
        return {
          success: true,
          schema: response.json as Record<string, unknown>,
          complete: response.complete,
          externalEntityTypes: response.externalEntityTypes,
          externalActions: response.externalActions,
          errors: [],
        };
      },
      describe: async (input) => {
        if (typeof input !== 'string') return null;
        const response = cedarWasmNode.schemaToJsonWithResolvedTypes(input);
        return response.type === 'success' ? (response.json as Record<string, unknown>) : null;
      },
    });
    const resolved = await registry.resolve(primaryText, [linkedText]);

    // cedar-wasm's link output strips both annotations; the registry restores
    // shape and tags attributes independently (no target-kind collision).
    expect(resolved.schema).toMatchObject({
      '': {
        entityTypes: {
          User: {
            shape: { attributes: { region: { annotations: { doc: 'Shape region' } } } },
            tags: { attributes: { region: { annotations: { doc: 'Region tag' } } } },
          },
          Team: {},
        },
      },
    });
    const model = resolved.model;
    expect(model).not.toBeNull();
    if (!model) return;
    const user = findEntityType(model, 'User');
    expect(user?.attributes.find((attribute) => attribute.name === 'region')?.annotations).toEqual({
      doc: 'Shape region',
    });
    expect(
      recordAttributes(user?.tagsType)?.find((attribute) => attribute.name === 'region')
        ?.annotations,
    ).toEqual({ doc: 'Region tag' });
  });

  it('quotes escaped action ids for annotation targets and externalActions', async () => {
    const primarySource = {
      App: {
        entityTypes: {},
        actions: {
          'a"b': {
            annotations: { doc: 'quoted action' },
            appliesTo: {
              context: {
                type: 'Record',
                attributes: { y: { type: 'String', annotations: { doc: 'y doc' } } },
              },
            },
          },
          'c\\d': { annotations: { doc: 'backslash action' }, appliesTo: {} },
        },
      },
    };
    const linkedSource = { App: { entityTypes: { Group: {} }, actions: {} } };
    const rawLinked = {
      App: {
        entityTypes: { Group: {} },
        actions: {
          'a"b': {
            appliesTo: {
              context: { type: 'Record', attributes: { y: { type: 'String' } } },
            },
          },
          'c\\d': {},
        },
      },
    };
    const byValue = new Map<string, Record<string, unknown>>([
      ['A', primarySource],
      ['B', linkedSource],
    ]);
    const registry = new SchemaRegistry({
      link: async () => success(rawLinked),
      describe: async (input) => byValue.get(schemaValue(input) ?? '') ?? null,
    });
    const resolved = await registry.resolve({ type: 'cedarFormat', value: 'A' }, [
      { type: 'cedarFormat', value: 'B' },
    ]);
    expect(resolved.schema).toMatchObject({
      App: {
        actions: {
          'a"b': {
            annotations: { doc: 'quoted action' },
            appliesTo: {
              context: { attributes: { y: { annotations: { doc: 'y doc' } } } },
            },
          },
          'c\\d': { annotations: { doc: 'backslash action' } },
        },
      },
    });
    const model = resolved.model;
    expect(model).not.toBeNull();
    if (!model) return;
    expect(findAction(model, 'App::Action', 'a"b')?.annotations).toEqual({
      doc: 'quoted action',
    });
    expect(findAction(model, 'App::Action', 'c\\d')?.annotations).toEqual({
      doc: 'backslash action',
    });
    expect(findAction(model, 'App::Action', 'a"b')?.fullName).toBe('App::Action::"a\\"b"');
    expect(findAction(model, 'App::Action', 'c\\d')?.fullName).toBe('App::Action::"c\\\\d"');

    // Single-schema external action names use the same canonical quoting.
    const externalRegistry = new SchemaRegistry({
      link: vi.fn<SchemaLinker>(async () => success()),
      describe: async () => ({
        App: {
          entityTypes: {},
          actions: {
            'a"b': { external: true },
            'c\\d': { external: true },
          },
        },
      }),
    });
    const external = await externalRegistry.resolve({ type: 'cedarFormat', value: 'A' });
    expect(external.complete).toBe(false);
    expect(external.externalActions).toEqual(['App::Action::"a\\"b"', 'App::Action::"c\\\\d"']);
  });

  it('quotes control-character action ids as Cedar braced escapes that cedar-wasm parses', async () => {
    const ids = ['a\u0000b', 'a\u0001b', 'a\u000bb', 'a\u001fb'];
    const schemaText =
      'namespace App { action "a\\u{0}b"; action "a\\u{1}b"; action "a\\u{b}b"; action "a\\u{1f}b"; action "child" in [Action::"a\\u{0}b"]; }';
    const registry = new SchemaRegistry({
      link: async (inputs) => {
        const response = cedarWasmNode.linkSchemas({ schemas: inputs as never });
        if (response.type === 'failure') {
          return { success: false, errors: response.errors.map((error) => error.message) };
        }
        return {
          success: true,
          schema: response.json as Record<string, unknown>,
          complete: response.complete,
          externalEntityTypes: response.externalEntityTypes,
          externalActions: response.externalActions,
          errors: [],
        };
      },
      describe: async (input) => {
        if (typeof input !== 'string') return null;
        const response = cedarWasmNode.schemaToJsonWithResolvedTypes(input);
        return response.type === 'success' ? (response.json as Record<string, unknown>) : null;
      },
    });
    const resolved = await registry.resolve(schemaText);
    expect(resolved.errors).toEqual([]);
    const model = resolved.model;
    expect(model).not.toBeNull();
    if (!model) return;
    const fullNames = ids.map((id) => findAction(model, 'App::Action', id)?.fullName);
    expect(fullNames).toEqual([
      'App::Action::"a\\u{0}b"',
      'App::Action::"a\\u{1}b"',
      'App::Action::"a\\u{b}b"',
      'App::Action::"a\\u{1f}b"',
    ]);
    expect(findAction(model, 'App::Action', 'child')?.memberOf).toEqual([
      'App::Action::"a\\u{0}b"',
    ]);

    // The quoted literals are valid Cedar: each parses in a schema declaration
    // and round-trips to the same action id through cedar-wasm's JSON schema.
    for (const id of ids) {
      const literal = quoteCedarString(id);
      const roundTrip = cedarWasmNode.schemaToJson(`action ${literal};`);
      expect(roundTrip.type).toBe('success');
      if (roundTrip.type === 'success') {
        expect(Object.keys(roundTrip.json['']!.actions)).toEqual([id]);
      }
    }

    // Generated action UIDs from the model parse and resolve in a policy.
    const policy = `permit(principal, action in [${fullNames.join(', ')}], resource);`;
    const validation = cedarWasmNode.validate({
      schema: resolved.schema as never,
      policies: { staticPolicies: policy },
    });
    expect(validation.type).toBe('success');
    if (validation.type !== 'success') return;
    expect(validation.validationErrors).toEqual([]);

    // Single-schema external actions use the same canonical (braced) quoting.
    const external = await registry.resolve('namespace App { external action "a\\u{1}b"; }');
    expect(external.externalActions).toEqual(['App::Action::"a\\u{1}b"']);
  });

  it('handles a __proto__ namespace without prototype pollution or data loss', async () => {
    const protoLinked = JSON.parse(
      '{"__proto__":{"entityTypes":{"Doc":{"shape":{"type":"Record","attributes":{"ctx":{"type":"Ctx"}}}}},"actions":{}}}',
    ) as Record<string, unknown>;
    const protoSource = JSON.parse(
      '{"__proto__":{"annotations":{"doc":"proto ns"},"commonTypes":{"Ctx":{"type":"Record","attributes":{"x":{"type":"Long"}},"annotations":{"doc":"Ctx doc"}}},"entityTypes":{"Doc":{"shape":{"type":"Record","attributes":{"ctx":{"type":"Ctx"}}}}},"actions":{}}}',
    ) as Record<string, unknown>;
    const registry = new SchemaRegistry({
      link: async () => success(protoLinked),
      describe: async () => protoSource,
    });
    const resolved = await registry.resolve({ type: 'cedarFormat', value: 'A' }, [
      { type: 'cedarFormat', value: 'B' },
    ]);

    // No prototype mutation: the namespace stays an own enumerable key.
    expect(Object.prototype.hasOwnProperty.call(resolved.schema, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(resolved.schema)).toBe(Object.prototype);
    expect(resolved.schema?.['__proto__']).toMatchObject({
      annotations: { doc: 'proto ns' },
      entityTypes: { Doc: {} },
    });
    // The display merge kept both the entity types and the source common types.
    expect(resolved.model?.namespaces).toEqual(['__proto__']);
    expect(resolved.model?.commonTypes.map((common) => common.name)).toEqual(['__proto__::Ctx']);
    expect(resolved.model?.entityTypes.map((entity) => entity.name)).toEqual(['__proto__::Doc']);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'commonTypes')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'entityTypes')).toBe(false);
    expect(({} as Record<string, unknown>).commonTypes).toBeUndefined();
  });

  it('classifies per-source describe failures with the injected transport classifier', async () => {
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linkedInput = { type: 'cedarFormat' as const, value: 'entity Team;' };
    const link = async () => success(describeLinkedBoth);
    let clock = 0;
    let teamHealthy = false;
    const describe = async (input: SchemaInput) => {
      if (schemaValue(input) === linkedInput.value) {
        if (!teamHealthy) throw new Error('custom worker outage');
        return describeTeamSource;
      }
      return describeUserSource;
    };
    const custom = new SchemaRegistry({
      link,
      describe,
      isTransportFailure: (resolved) =>
        resolved.schema === null && resolved.errors.includes('custom worker outage'),
      partialCacheTtlMs: 1000,
      now: () => clock,
    });

    const first = await custom.resolve(primary, [linkedInput]);
    expect(first.partial).toBe(true);
    expect(first.errors).toEqual(['custom worker outage']);
    expect(findEntityType(first.model!, 'App::Team')?.annotations).toBeUndefined();
    // A custom transport classification also gets the short partial cache.
    expect(custom.peek(primary, [linkedInput])).toBe(first);

    teamHealthy = true;
    clock += 1000;
    const second = await custom.resolve(primary, [linkedInput]);
    expect(second.partial).toBeUndefined();
    expect(second.errors).toEqual([]);
    expect(findEntityType(second.model!, 'App::Team')?.annotations).toEqual({ doc: 'team doc' });
    expect(custom.peek(primary, [linkedInput])).toBe(second);

    // The default classifier only recognizes this package's worker wording, so
    // the same message is a cached best-effort resolution.
    const fallback = new SchemaRegistry({
      link,
      describe: async (input) => {
        if (schemaValue(input) === linkedInput.value) throw new Error('custom worker outage');
        return describeUserSource;
      },
    });
    const defaultClassified = await fallback.resolve(primary, [linkedInput]);
    expect(defaultClassified.partial).toBeUndefined();
    expect(fallback.peek(primary, [linkedInput])).toBe(defaultClassified);
  });

  it('bounds partial reuse with a zero TTL and drops partial entries on invalidate', async () => {
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linkedInput = { type: 'cedarFormat' as const, value: 'entity Team;' };
    let linkCalls = 0;
    const link = async () => {
      linkCalls += 1;
      return success(describeLinkedBoth);
    };
    let teamHealthy = false;
    const describe = async (input: SchemaInput) => {
      if (schemaValue(input) === linkedInput.value) {
        if (!teamHealthy) throw new Error(DESCRIBE_NO_RESULT_ERROR);
        return describeTeamSource;
      }
      return describeUserSource;
    };

    // TTL 0 disables partial reuse: the next resolve retries immediately.
    const noReuse = new SchemaRegistry({ link, describe, partialCacheTtlMs: 0 });
    const first = await noReuse.resolve(primary, [linkedInput]);
    expect(first.partial).toBe(true);
    expect(noReuse.peek(primary, [linkedInput])).toBeUndefined();
    teamHealthy = true;
    const second = await noReuse.resolve(primary, [linkedInput]);
    expect(second.partial).toBeUndefined();
    expect(linkCalls).toBe(2);

    // invalidate() drops a still-fresh partial entry so the next resolve retries.
    teamHealthy = false;
    const clock = 0;
    const invalidated = new SchemaRegistry({
      link,
      describe,
      partialCacheTtlMs: 1000,
      now: () => clock,
    });
    const partial = await invalidated.resolve(primary, [linkedInput]);
    expect(partial.partial).toBe(true);
    expect(invalidated.peek(primary, [linkedInput])).toBe(partial);
    invalidated.invalidate();
    expect(invalidated.peek(primary, [linkedInput])).toBeUndefined();
    teamHealthy = true;
    const recovered = await invalidated.resolve(primary, [linkedInput]);
    expect(recovered.partial).toBeUndefined();
    expect(linkCalls).toBe(4);
  });

  it('bounds partial entries by the registry cache size', async () => {
    const link = async () => success(describeLinkedBoth);
    const registry = new SchemaRegistry({
      link,
      describe: async (input) => {
        const value = schemaValue(input);
        if (value === 'entity TeamA;' || value === 'entity TeamB;') {
          throw new Error(DESCRIBE_NO_RESULT_ERROR);
        }
        return describeUserSource;
      },
      partialCacheTtlMs: 1000,
      now: () => 0,
      maxCache: 1,
    });
    const a = { type: 'cedarFormat' as const, value: 'entity A;' };
    const b = { type: 'cedarFormat' as const, value: 'entity B;' };
    const linkedA = [{ type: 'cedarFormat' as const, value: 'entity TeamA;' }];
    const linkedB = [{ type: 'cedarFormat' as const, value: 'entity TeamB;' }];

    const first = await registry.resolve(a, linkedA);
    expect(first.partial).toBe(true);
    expect(registry.peek(a, linkedA)).toBe(first);
    const second = await registry.resolve(b, linkedB);
    expect(second.partial).toBe(true);
    // The oldest partial entry is evicted at the cache-size bound.
    expect(registry.peek(a, linkedA)).toBeUndefined();
    expect(registry.peek(b, linkedB)).toBe(second);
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

  it('unregisters its service from clientForService when disposed', () => {
    const { client } = createWorkerRig();
    expect(clientForService(client.service)).toBe(client);

    client.dispose();
    expect(clientForService(client.service)).toBeUndefined();
    // Disposing twice stays safe and leaves no stale registration behind.
    client.dispose();
    expect(clientForService(client.service)).toBeUndefined();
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
      // A crashed worker is a transport failure, so linked validation fails
      // open instead of reporting a fake link diagnostic.
      expect(failed).toEqual([]);
      expect(client.getSnapshot().isReady).toBe(false);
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
      // A timed-out link request is a transport failure: fail open.
      expect(failed).toEqual([]);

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

  it('restores annotations in linkSchemas results and sends validation-safe schemas', async () => {
    const byValue = new Map<string, Record<string, unknown>>([
      ['A', annotationSourceA],
      ['B', annotationSourceB],
    ]);
    const { client, workers } = createWorkerRig({
      describe: (message) => byValue.get(schemaValue(message.schema) ?? '') ?? null,
      linkSchemas: () => ({
        schema: annotationLinkedSchema,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      }),
    });
    try {
      const linked = await client.linkSchemas(['A', 'B']);
      expect(linked).toMatchObject({
        success: true,
        complete: true,
        schema: annotatedValidationSchema,
        errors: [],
      });
      expect(linked.schema?.App).not.toHaveProperty('commonTypes');

      const policy =
        'permit(principal is App::User, action == App::Action::"read", resource is App::User);';
      await expect(client.validatePolicy(policy, 'A', ['B'])).resolves.toEqual([]);
      const policyRequest = lastRequest(workers[0].posted, 'validate-policy');
      expect(policyRequest?.schema).toMatchObject({ type: 'cedarJson' });
      const sentPolicySchema = JSON.parse(
        (policyRequest?.schema as { value: string }).value,
      ) as Record<string, unknown>;
      expect(sentPolicySchema).toEqual(annotatedValidationSchema);
      expect(sentPolicySchema.App).not.toHaveProperty('commonTypes');

      const contextMode = {
        type: 'context' as const,
        action: { actionType: 'App::Action', id: 'read' },
      };
      await expect(client.validateJson(contextMode, '{}', 'A', ['B'])).resolves.toEqual([]);
      const jsonRequest = lastRequest(workers[0].posted, 'validate-json');
      const sentJsonSchema = JSON.parse((jsonRequest?.schema as { value: string }).value) as Record<
        string,
        unknown
      >;
      expect(sentJsonSchema).toEqual(annotatedValidationSchema);
      expect(sentJsonSchema.App).not.toHaveProperty('commonTypes');

      // linkSchemas, policy validation and JSON validation share one cached link.
      expect(workers[0].posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
    } finally {
      client.dispose();
    }
  });

  it('maps real Cedar link errors to diagnostics instead of failing open', async () => {
    const { client } = createWorkerRig({
      describe: () => linkedSchema,
      linkSchemas: () => ({
        error: 'entity type `X` is defined twice',
        issues: [{ message: 'entity type `X` is defined twice', target: 'X', schemaIndex: 1 }],
      }),
    });
    try {
      const policyDiagnostics = await client.validatePolicy(
        'permit(principal is App::User, action, resource);',
        'entity X;',
        ['entity X;'],
      );
      expect(policyDiagnostics).toHaveLength(1);
      expect(policyDiagnostics[0]?.message).toContain('entity type `X` is defined twice');

      const schemaDiagnostics = await client.validateSchema('entity X;', ['entity X;']);
      expect(schemaDiagnostics[0]?.message).toContain('Linked schema #1 (linkedSchemas[0])');
      expect(schemaDiagnostics[0]?.message).toContain('defined twice');

      const jsonDiagnostics = await client.validateJson({ type: 'entities' }, '[]', 'entity X;', [
        'entity X;',
      ]);
      expect(jsonDiagnostics[0]?.message).toContain('defined twice');
    } finally {
      client.dispose();
    }
  });

  it('fails closed when a linked resolve returns no schema and no errors', async () => {
    const { client, workers } = createWorkerRig({
      linkSchemas: () => ({
        schema: undefined as unknown as Record<string, unknown>,
        complete: true,
      }),
    });
    const policy = 'permit(principal, action, resource);';
    const primary = 'entity User;';
    const linked = ['entity Team;'];
    try {
      await expect(client.validatePolicyVerified(policy, primary, linked)).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      await expect(client.validateSchemaVerified(primary, linked)).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      await expect(
        client.validateJsonVerified({ type: 'entities' }, '[]', primary, linked),
      ).resolves.toEqual({ diagnostics: [], verified: false });

      // A schema-less, errorless resolution is neither a clean result nor a
      // valid Cedar rejection, so it is never cached as a real resolution.
      expect(client.schemas.peek(primary, linked)).toBeUndefined();
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        3,
      );
      await expect(client.validatePolicy(policy, primary, linked)).resolves.toEqual([]);
    } finally {
      client.dispose();
    }
  });

  it('fails open for linked validation when the worker fails to initialize', async () => {
    const { client } = createWorkerRig({ init: 'fail' });
    try {
      await expect(
        client.validatePolicy('permit(principal, action, resource);', 'entity User;', [
          'entity Team;',
        ]),
      ).resolves.toEqual([]);
      await expect(client.validateSchema('entity User;', ['entity Team;'])).resolves.toEqual([]);
      await expect(
        client.validateJson({ type: 'entities' }, '[]', 'entity User;', ['entity Team;']),
      ).resolves.toEqual([]);
      expect(client.getSnapshot().isReady).toBe(false);
    } finally {
      client.dispose();
    }
  });

  it('fails open for linked validation when worker initialization times out', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client } = createWorkerRig({ init: 'silent' });
    try {
      await expect(
        client.validatePolicy('permit(principal, action, resource);', 'entity User;', [
          'entity Team;',
        ]),
      ).resolves.toEqual([]);
      expect(client.getSnapshot().isReady).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Worker did not respond to init'),
      );
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('validates JSON schema mode against current content linked with linkedSchemas', async () => {
    const current = JSON.stringify(
      {
        App: {
          entityTypes: {
            User: { shape: { type: 'Record', attributes: {} } },
            Folder: { external: true },
          },
          actions: {
            read: {
              appliesTo: { principalTypes: ['User'], resourceTypes: ['Folder'] },
            },
            publish: { external: true },
          },
        },
      },
      null,
      2,
    );
    const linked = JSON.stringify(
      {
        App: {
          entityTypes: {
            User: { external: true },
            Folder: {
              shape: { type: 'Record', attributes: { name: { type: 'String' } } },
            },
          },
          actions: {
            publish: {
              appliesTo: { principalTypes: ['User'], resourceTypes: ['Folder'] },
            },
          },
        },
      },
      null,
      2,
    );
    // In schema mode the `schema` prop is ignored: the edited content is the
    // primary schema, so an unrelated/invalid prop must not affect linking.
    const ignoredSchema = JSON.stringify({
      Ignored: { entityTypes: { Nope: { external: true } }, actions: {} },
    });
    const { client, workers } = createWorkerRig({
      describe: describeJsonSource,
      linkSchemas: realLinkResponse,
      validateJson: realJsonSchemaValidation,
    });
    try {
      await expect(
        client.validateJson({ type: 'schema' }, current, ignoredSchema, [linked]),
      ).resolves.toEqual([]);
      const linkRequest = lastRequest(workers[0]!.posted, 'link-schemas');
      expect(linkRequest?.schemas).toEqual([{ type: 'cedarJson', value: current }, linked]);
      const baseRequest = lastRequest(workers[0]!.posted, 'validate-json');
      expect(baseRequest?.content).toBe(current);
      expect(baseRequest?.mode).toEqual({ type: 'schema' });
      expect(baseRequest?.schema).toBeUndefined();
      expect(baseRequest?.linkedSchemas).toBeUndefined();

      await expect(
        client.validateJsonVerified({ type: 'schema' }, current, ignoredSchema, [linked]),
      ).resolves.toEqual({ diagnostics: [], verified: true });
      // The successful link is cached and shared by both validation calls.
      expect(workers[0]!.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
    } finally {
      client.dispose();
    }
  });

  it('keeps duplicate-key diagnostics from base validation when linked resolution succeeds', async () => {
    const current = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "User": { "shape": { "type": "Record", "attributes": {} } },',
      '      "User": { "shape": { "type": "Record", "attributes": { "name": { "type": "String" } } } }',
      '    },',
      '    "actions": {}',
      '  }',
      '}',
    ].join('\n');
    const linked = JSON.stringify({ App: { entityTypes: { Folder: {} }, actions: {} } });
    const { client } = createWorkerRig({
      describe: describeJsonSource,
      linkSchemas: realLinkResponse,
      validateJson: realJsonSchemaValidation,
    });
    try {
      const diagnostics = await client.validateJson({ type: 'schema' }, current, undefined, [
        linked,
      ]);
      // JSON.parse in the link path keeps only the last duplicate key, so the
      // link succeeds; base validation is the only duplicate-key source.
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        message: `Schema: ${DUPLICATE_JSON_KEY_MESSAGE}`,
        severity: 'error',
        startLineNumber: 5,
        startColumn: 7,
        endLineNumber: 5,
        endColumn: 13,
      });
      await expect(
        client.validateJsonVerified({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual({ diagnostics, verified: true });
    } finally {
      client.dispose();
    }
  });

  it('returns precise base JSON errors when a linked-only reference fails linking', async () => {
    const current = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "User": {',
      '        "shape": {',
      '          "type": "Record",',
      '          "attributes": {',
      '            "folder": { "type": "Entity", "name": "Folder" }',
      '          }',
      '        }',
      '      }',
      '    },',
      '    "actions": {',
      '      "read": {',
      '        "appliesTo": {',
      '          "principalTypes": ["User"],',
      '          "resourceTypes": ["Folder"]',
      '        }',
      '      }',
      '    }',
      '  }',
      '}',
    ].join('\n');
    const linked = JSON.stringify({ '': { entityTypes: { Folder: {} }, actions: {} } });
    const expected = validateJsonSchemaContent(current, nodeWasm);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected[0]?.message).toContain('failed to resolve type');
    const { client, workers } = createWorkerRig({
      describe: describeJsonSource,
      linkSchemas: realLinkResponse,
      validateJson: realJsonSchemaValidation,
    });
    try {
      const diagnostics = await client.validateJson({ type: 'schema' }, current, undefined, [
        linked,
      ]);
      expect(diagnostics).toEqual(expected);
      expect(
        diagnostics.every((diagnostic) => !diagnostic.message.includes('Linked schema #')),
      ).toBe(true);
      expect(lastRequest(workers[0]!.posted, 'link-schemas')?.schemas).toEqual([
        { type: 'cedarJson', value: current },
        linked,
      ]);
      await expect(
        client.validateJsonVerified({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual({ diagnostics: expected, verified: true });
      expect(workers[0]!.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
    } finally {
      client.dispose();
    }
  });

  it('maps clean-base JSON schema link conflicts to linked-schema diagnostics', async () => {
    const current = JSON.stringify({ '': { entityTypes: { User: {} }, actions: {} } });
    const linked = JSON.stringify({
      '': {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    });
    const { client, workers } = createWorkerRig({
      describe: describeJsonSource,
      linkSchemas: realLinkResponse,
      validateJson: realJsonSchemaValidation,
    });
    try {
      const diagnostics = await client.validateJson({ type: 'schema' }, current, undefined, [
        linked,
      ]);
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        message: 'Linked schema #1 (linkedSchemas[0]): entity type `User` is defined twice',
        severity: 'error',
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      });
      expect(workers[0]!.posted.filter((message) => message.type === 'validate-json')).toHaveLength(
        1,
      );
      await expect(
        client.validateJsonVerified({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual({ diagnostics, verified: true });
    } finally {
      client.dispose();
    }
  });

  it('accepts a linked JSON schema with unresolved externals at the core validation layer', async () => {
    const current = JSON.stringify(
      {
        '': {
          entityTypes: {
            Folder: { external: true },
            Missing: { external: true },
          },
          actions: {
            read: { external: true },
            ghost: { external: true },
          },
        },
      },
      null,
      2,
    );
    const linked = JSON.stringify(
      {
        '': {
          entityTypes: {
            Folder: { shape: { type: 'Record', attributes: {} } },
            LinkedOnly: { external: true },
          },
          actions: {
            read: {
              appliesTo: { principalTypes: ['Folder'], resourceTypes: ['Folder'] },
            },
          },
        },
      },
      null,
      2,
    );
    const { client, workers } = createWorkerRig({
      describe: describeJsonSource,
      linkSchemas: realLinkResponse,
      validateJson: realJsonSchemaValidation,
    });
    try {
      const diagnostics = await client.validateJsonVerified(
        { type: 'schema' },
        current,
        undefined,
        [linked],
      );
      expect(diagnostics.verified).toBe(true);
      // Incomplete-external warnings are editor diagnostics: the language
      // layer anchors them through the tolerant JSON AST while `./core` stays
      // free of the JSON parser. Core validation reports link/schema errors
      // only.
      expect(diagnostics.diagnostics).toEqual([]);
      expect(workers[0]!.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
    } finally {
      client.dispose();
    }
  });

  it('fails open and reports unverified for JSON schema mode linked worker/link failures', async () => {
    const current = JSON.stringify({ '': { entityTypes: { User: {} }, actions: {} } });
    const linked = JSON.stringify({ '': { entityTypes: { Team: {} }, actions: {} } });

    const failedInit = createWorkerRig({ init: 'fail' });
    try {
      await expect(
        failedInit.client.validateJson({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual([]);
      await expect(
        failedInit.client.validateJsonVerified({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual({ diagnostics: [], verified: false });
      expect(failedInit.client.getSnapshot().isReady).toBe(false);
      expect(
        failedInit.workers[0]?.posted.filter((message) => message.type === 'link-schemas'),
      ).toHaveLength(0);
    } finally {
      failedInit.client.dispose();
    }

    const failedLink = createWorkerRig({
      linkSchemas: () => ({ error: 'Cedar wasm not initialized' }),
    });
    try {
      await expect(
        failedLink.client.validateJson({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual([]);
      await expect(
        failedLink.client.validateJsonVerified({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual({ diagnostics: [], verified: false });
      // A link transport failure fails open before base validation is attempted.
      expect(
        failedLink.workers[0]?.posted.filter((message) => message.type === 'validate-json'),
      ).toHaveLength(0);
    } finally {
      failedLink.client.dispose();
    }
  });

  it('marks JSON schema mode linked results unverified when base validation times out after a cached link', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const current = JSON.stringify({ '': { entityTypes: { User: {} }, actions: {} } });
    const linked = JSON.stringify({ '': { entityTypes: { Team: {} }, actions: {} } });
    const { client } = createWorkerRig({
      requestTimeoutMs: 20,
      describe: () => ({}),
      linkSchemas: () => ({ schema: linkedSchema, complete: true }),
      dropRequests: { 'validate-json': 1 },
    });
    try {
      await expect(
        client.validateJsonVerified({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual({ diagnostics: [], verified: false });
      await expect(
        client.validateJsonVerified({ type: 'schema' }, current, undefined, [linked]),
      ).resolves.toEqual({ diagnostics: [], verified: true });
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('keeps schema-mode validation direct when no linked schemas are supplied', async () => {
    const current = JSON.stringify({ '': { entityTypes: { User: {} }, actions: {} } });
    const schemaProp = 'entity Ignored;';
    const { client, workers } = createWorkerRig({ validateJson: realJsonSchemaValidation });
    try {
      await expect(client.validateJson({ type: 'schema' }, current, schemaProp)).resolves.toEqual(
        [],
      );
      const request = lastRequest(workers[0]!.posted, 'validate-json');
      expect(request?.content).toBe(current);
      expect(request?.schema).toBe(schemaProp);
      expect(request?.linkedSchemas).toBeUndefined();
      await expect(client.validateJsonVerified({ type: 'schema' }, current)).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });
      expect(workers[0]!.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        0,
      );
    } finally {
      client.dispose();
    }
  });

  it('passes empty-string schemas through to the worker', async () => {
    const byValue = new Map<string, Record<string, unknown>>([
      ['', {}],
      ['entity Team;', linkedSchema],
    ]);
    const { client, workers } = createWorkerRig({
      describe: (message) => byValue.get(schemaValue(message.schema) ?? '') ?? null,
      linkSchemas: () => ({
        schema: {},
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      }),
    });
    try {
      const linked = await client.linkSchemas(['']);
      expect(linked).toMatchObject({ success: true, schema: {}, complete: true, errors: [] });
      expect(lastRequest(workers[0].posted, 'describe-schema')?.schema).toBe('');

      await expect(
        client.validatePolicy('permit(principal, action, resource);', ''),
      ).resolves.toEqual([]);
      expect(lastRequest(workers[0].posted, 'validate-policy')?.schema).toBe('');

      await expect(client.validateJson({ type: 'entities' }, '[]', '')).resolves.toEqual([]);
      expect(lastRequest(workers[0].posted, 'validate-json')?.schema).toBe('');

      // An empty primary schema is not filtered out of linked input lists.
      await expect(
        client.validatePolicy('permit(principal, action, resource);', '', ['entity Team;']),
      ).resolves.toEqual([]);
      expect(lastRequest(workers[0].posted, 'link-schemas')?.schemas).toEqual(['', 'entity Team;']);
    } finally {
      client.dispose();
    }
  });

  it('does not cache a timed-out link and re-links on the next validation', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, workers } = createWorkerRig({
      requestTimeoutMs: 20,
      linkSchemas: (_message, callIndex) =>
        callIndex === 0
          ? null
          : {
              schema: linkedSchema,
              complete: true,
              externalEntityTypes: [],
              externalActions: [],
            },
    });
    const policy = 'permit(principal is App::User, action, resource);';
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];
    try {
      const first = await client.validatePolicy(policy, primary, linked);
      expect(first).toEqual([]);
      // A single timeout leaves the worker ready, but the failure is not cached.
      expect(client.getSnapshot().isReady).toBe(true);
      expect(client.schemas.peek(primary, linked)).toBeUndefined();
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );

      // Transport failures are never cached, so retry() while healthy is a no-op
      // and the next validation simply links again.
      await expect(client.retry()).resolves.toBe(true);

      const second = await client.validatePolicy(policy, primary, linked);
      expect(second).toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
      expect(
        workers[0]?.posted.filter((message) => message.type === 'validate-policy'),
      ).toHaveLength(1);
      expect(client.schemas.peek(primary, linked)?.schema).toEqual(linkedSchema);

      // The healthy resolution is cached: a third validation reuses it.
      const third = await client.validatePolicy(policy, primary, linked);
      expect(third).toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('keeps transport failures uncached so retry() has no bookkeeping to clear', async () => {
    const { client, workers } = createWorkerRig({
      linkSchemas: () => ({ error: 'Cedar wasm not initialized' }),
    });
    const invalidate = vi.spyOn(client.schemas, 'invalidate');
    const policy = 'permit(principal, action, resource);';
    try {
      for (let index = 0; index < 70; index += 1) {
        await expect(
          client.validatePolicy(policy, `entity User${index};`, [`entity Team${index};`]),
        ).resolves.toEqual([]);
      }
      // The registry drops transport failures on its own: neither the client's
      // resolve path nor the first call needs invalidation, and no failure key is
      // retained for a later retry() cleanup.
      expect(invalidate).not.toHaveBeenCalled();
      expect(client.schemas.peek('entity User0;', ['entity Team0;'])).toBeUndefined();
      expect(client.schemas.peek('entity User69;', ['entity Team69;'])).toBeUndefined();

      // The registered-id resolve path relies on the same registry eviction.
      const primaryId = client.schemas.register({ type: 'cedarFormat', value: 'entity A;' });
      const linkedId = client.schemas.register({ type: 'cedarFormat', value: 'entity B;' });
      const byId = await client.resolveSchemaById(primaryId, [linkedId]);
      expect(byId.schema).toBeNull();
      expect(byId.errors).toEqual(['Cedar wasm not initialized']);
      expect(client.schemas.peekById(primaryId, [linkedId])).toBeUndefined();

      // retry() while the worker is healthy is a no-op and clears nothing.
      await expect(client.retry()).resolves.toBe(true);
      expect(invalidate).not.toHaveBeenCalled();

      // Every validation re-links; nothing was cached or evicted by bookkeeping.
      await expect(
        client.validatePolicy(policy, 'entity User0;', ['entity Team0;']),
      ).resolves.toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        72,
      );
    } finally {
      client.dispose();
      invalidate.mockRestore();
    }
  });

  it('re-links after a timed-out linkSchemas call', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, workers } = createWorkerRig({
      requestTimeoutMs: 20,
      linkSchemas: (_message, callIndex) =>
        callIndex === 0 ? null : { schema: linkedSchema, complete: true },
    });
    try {
      const first = await client.linkSchemas(['entity User;', 'entity Team;']);
      expect(first.success).toBe(false);
      expect(first.errors[0]).toContain('Cedar worker did not return a link result');

      const second = await client.linkSchemas(['entity User;', 'entity Team;']);
      expect(second).toMatchObject({ success: true, schema: linkedSchema });
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('does not treat a real link error containing "not initialized" as transport', async () => {
    const { client, workers } = createWorkerRig({
      describe: () => linkedSchema,
      linkSchemas: () => ({
        error: 'cycle in action hierarchy containing `Action::"not initialized"`',
      }),
    });
    const policy = 'permit(principal, action, resource);';
    const primary = {
      type: 'cedarFormat' as const,
      value: 'action "not initialized" in [Action::"not initialized"];',
    };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity User;' }];
    try {
      const first = await client.validatePolicy(policy, primary, linked);
      expect(first).toHaveLength(1);
      expect(first[0]?.message).toContain('not initialized');

      // Real Cedar link errors are cached and mapped, never invalidated as transport.
      const second = await client.validatePolicy(policy, primary, linked);
      expect(second).toEqual(first);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
      expect(client.schemas.peek(primary, linked)?.errors).toEqual([
        'cycle in action hierarchy containing `Action::"not initialized"`',
      ]);
    } finally {
      client.dispose();
    }
  });

  it('still fails open for anchored worker transport errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, workers } = createWorkerRig({
      describe: () => linkedSchema,
      linkSchemas: () => ({ error: 'Cedar wasm not initialized' }),
    });
    const policy = 'permit(principal, action, resource);';
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Team;' }];
    try {
      await expect(client.validatePolicy(policy, primary, linked)).resolves.toEqual([]);
      // Transport failures are not cached, so the next call tries linking again.
      await expect(client.validatePolicy(policy, primary, linked)).resolves.toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('treats null schemas like undefined while keeping empty-string schemas valid', async () => {
    const { client, workers } = createWorkerRig({
      linkSchemas: () => ({
        schema: linkedSchema,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      }),
    });
    const policy = 'permit(principal, action, resource);';
    const linked = ['entity Team;'];
    try {
      await expect(client.validatePolicy(policy, null, linked)).resolves.toEqual([]);
      const policyRequest = lastRequest(workers[0].posted, 'validate-policy');
      expect(policyRequest?.schema).toBeUndefined();
      expect(policyRequest?.linkedSchemas).toEqual(linked);

      await expect(client.validateJson({ type: 'entities' }, '[]', null, linked)).resolves.toEqual(
        [],
      );
      const jsonRequest = lastRequest(workers[0].posted, 'validate-json');
      expect(jsonRequest?.schema).toBeUndefined();
      expect(jsonRequest?.linkedSchemas).toEqual(linked);

      await expect(client.validatePolicy(policy, null)).resolves.toEqual([]);
      expect(lastRequest(workers[0].posted, 'validate-policy')?.schema).toBeUndefined();

      await expect(client.validatePolicy(policy, '')).resolves.toEqual([]);
      expect(lastRequest(workers[0].posted, 'validate-policy')?.schema).toBe('');

      await expect(client.validateJson({ type: 'entities' }, '[]', '')).resolves.toEqual([]);
      expect(lastRequest(workers[0].posted, 'validate-json')?.schema).toBe('');
    } finally {
      client.dispose();
    }
  });

  it('marks direct validations unverified when their worker request times out', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client } = createWorkerRig({
      requestTimeoutMs: 20,
      dropRequests: {
        'validate-policy': 1,
        'validate-schema': 1,
        'validate-json': 1,
      },
    });
    const policy = 'permit(principal, action, resource);';
    try {
      const timedOut = await client.validatePolicyVerified(policy);
      expect(timedOut).toEqual({ diagnostics: [], verified: false });
      const healthy = await client.validatePolicyVerified(policy);
      expect(healthy).toEqual({ diagnostics: [], verified: true });

      await expect(client.validateSchemaVerified('entity User;')).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      await expect(client.validateSchemaVerified('entity User;')).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });

      await expect(client.validateJsonVerified({ type: 'entities' }, '[]')).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      await expect(client.validateJsonVerified({ type: 'entities' }, '[]')).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });

      // Normal editor validation still fails open with no diagnostics.
      await expect(client.validatePolicy(policy)).resolves.toEqual([]);
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('keeps real diagnostics when the worker becomes unready while delivering them', async () => {
    const realDiagnostic = {
      message: 'for policy `policy0`, unexpected token',
      severity: 'error' as const,
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 2,
    };
    const holder: { client?: CedarClient } = {};
    const rig = createWorkerRig({
      validatePolicy: () => [realDiagnostic],
      // Dispose after the response is delivered: these diagnostics can only
      // come from a real worker response, so they must survive the readiness
      // reset even though the result is no longer verified.
      afterValidateResponse: () => holder.client?.dispose(),
    });
    holder.client = rig.client;
    try {
      await expect(
        rig.client.validatePolicyVerified('permit(principal, action, resource);'),
      ).resolves.toEqual({ diagnostics: [realDiagnostic], verified: false });
    } finally {
      rig.client.dispose();
    }
  });

  it('fails closed when a validation request cannot be posted, then recovers on a later request', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let failValidationPosts = true;
    const { client, workers } = createWorkerRig({
      failPostMessage: (message) => failValidationPosts && message.type === 'validate-policy',
    });
    const policy = 'permit(principal, action, resource);';
    try {
      // postMessage threw, so the request settled with its empty fallback even
      // though the worker never ran validation: it must not count as verified.
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      // Normal validation still fails open instead of throwing.
      await expect(client.validatePolicy(policy)).resolves.toEqual([]);
      expect(client.getSnapshot().isReady).toBe(true);

      // A one-off transport failure did not kill the worker; the next verified
      // request runs on it and is trusted again.
      failValidationPosts = false;
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });
      expect(workers).toHaveLength(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to post worker request'),
        expect.any(Error),
      );
    } finally {
      client.dispose();
      errorSpy.mockRestore();
    }
  });

  it('restarts a worker on retry() after a transport failure and recovers', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let failValidationPosts = true;
    const { client, workers } = createWorkerRig({
      failPostMessage: (message) => failValidationPosts && message.type === 'validate-policy',
    });
    const policy = 'permit(principal, action, resource);';
    try {
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      await expect(client.validatePolicy(policy)).resolves.toEqual([]);

      failValidationPosts = false;
      await expect(client.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(2);
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });
    } finally {
      client.dispose();
      errorSpy.mockRestore();
    }
  });

  it('replaces a transport-failed worker once and treats later retry() calls as no-ops', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let failValidationPosts = true;
    const { client, workers } = createWorkerRig({
      failPostMessage: (message) => failValidationPosts && message.type === 'validate-policy',
    });
    const invalidate = vi.spyOn(client.schemas, 'invalidate');
    const policy = 'permit(principal, action, resource);';
    try {
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      expect(client.getSnapshot().isReady).toBe(true);

      failValidationPosts = false;
      // The ready worker saw a transport failure, so retry() replaces it; the
      // restart notification invalidates the registry even though the client's
      // own !isReady check does not fire.
      await expect(client.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(2);
      expect(workers[0]?.terminated).toBe(true);
      expect(invalidate).toHaveBeenCalledTimes(1);

      // Once the replacement is ready, retry() is a no-op again instead of
      // restarting a healthy worker on every call.
      await expect(client.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(2);
      expect(invalidate).toHaveBeenCalledTimes(1);

      // The replacement worker serves requests normally.
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });
      await expect(client.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(2);
    } finally {
      invalidate.mockRestore();
      client.dispose();
      errorSpy.mockRestore();
    }
  });

  it('notifies onWorkerRestart only when retry() replaces an existing worker', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onWorkerRestart = vi.fn();
    const workers: FakeWorkerHandle[] = [];
    let failValidationPosts = true;
    const service = new CedarWorkerService({
      initTimeoutMs: 500,
      requestTimeoutMs: 50,
      onWorkerRestart,
      workerFactory: () => {
        const worker: FakeWorkerHandle = {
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
            if (message.type === 'validate-policy') {
              if (failValidationPosts) throw new Error('postMessage failed');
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
    const policy = 'permit(principal, action, resource);';
    try {
      await expect(service.connect()).resolves.toBe(true);
      // A healthy worker needs no restart.
      await expect(service.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(1);
      expect(onWorkerRestart).not.toHaveBeenCalled();

      // A transport failure leaves the worker ready, and retry() replaces it.
      await expect(service.validatePolicy(policy)).resolves.toEqual([]);
      expect(service.getSnapshot().isReady).toBe(true);
      expect(service.requestTransportFailureCount).toBe(1);
      expect(onWorkerRestart).not.toHaveBeenCalled();

      failValidationPosts = false;
      await expect(service.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(2);
      expect(workers[0]?.terminated).toBe(true);
      expect(service.requestTransportFailureCount).toBe(0);
      expect(onWorkerRestart).toHaveBeenCalledTimes(1);

      // The replacement is healthy: retry() is a no-op and does not notify again.
      await expect(service.retry()).resolves.toBe(true);
      expect(workers).toHaveLength(2);
      expect(onWorkerRestart).toHaveBeenCalledTimes(1);
    } finally {
      service.dispose();
      errorSpy.mockRestore();
    }
  });

  it('fails closed when a validation response cannot be read, then recovers on a later request', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let unreadable = true;
    const { client, workers } = createWorkerRig({
      unreadableDiagnostics: (message) => unreadable && message.type === 'validate-policy',
    });
    const policy = 'permit(principal, action, resource);';
    try {
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: false,
      });
      // An unreadable response still fails open for normal editor validation.
      await expect(client.validatePolicy(policy)).resolves.toEqual([]);
      expect(client.getSnapshot().isReady).toBe(true);

      unreadable = false;
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });
      expect(workers).toHaveLength(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to read worker response'),
        expect.any(Error),
      );
    } finally {
      client.dispose();
      errorSpy.mockRestore();
    }
  });

  it('does not cache a describeSchema timeout when resolving a single schema', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, workers } = createWorkerRig({
      requestTimeoutMs: 20,
      dropRequests: { 'describe-schema': 1 },
      describe: () => linkedSchema,
    });
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    try {
      const first = await client.resolveSchema(primary);
      expect(first.schema).toBeNull();
      expect(first.errors).toEqual([DESCRIBE_NO_RESULT_ERROR]);
      expect(client.schemas.peek(primary)).toBeUndefined();

      const second = await client.resolveSchema(primary);
      expect(second.schema).toEqual(linkedSchema);
      expect(second.model?.entityTypes[0]?.name).toBe('App::User');
      expect(
        workers[0]?.posted.filter((message) => message.type === 'describe-schema'),
      ).toHaveLength(2);
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('reports a descriptive failure when a describe response has no schema or error text', async () => {
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const { client } = createWorkerRig({
      describe: () => null,
      // A joined empty error list: the worker responded without a schema and
      // without any error text.
      describeError: () => '',
    });
    try {
      const failed = await client.resolveSchema(primary);
      expect(failed.schema).toBeNull();
      expect(failed.errors).toEqual([GENERIC_DESCRIBE_FAILURE]);
      expect(failed.errors[0]).not.toBe('');
      // A ready worker that responded with no schema and no error is a real
      // conversion failure, so it is cached until the schema changes.
      expect(isWorkerTransportError(failed.errors[0]!)).toBe(false);
      expect(client.schemas.peek(primary)).toBe(failed);
      // The strict service itself surfaces the descriptive shared message,
      // not an empty `Error('')`.
      await expect(client.service.describeSchemaStrict(primary)).rejects.toThrow(
        GENERIC_DESCRIBE_FAILURE,
      );
    } finally {
      client.dispose();
    }
  });

  it('keeps and caches a real describe conversion error instead of a generic failure', async () => {
    const primary = { type: 'cedarFormat' as const, value: 'entity User {' };
    const conversionError = 'failed to parse schema from string: unexpected end of input';
    const { client, workers } = createWorkerRig({
      describe: () => null,
      describeError: () => conversionError,
    });
    try {
      const failed = await client.resolveSchema(primary);
      expect(failed.schema).toBeNull();
      // The worker's real error text survives instead of collapsing to GENERIC.
      expect(failed.errors).toEqual([conversionError]);
      expect(failed.errors[0]).not.toBe(GENERIC_DESCRIBE_FAILURE);
      expect(isWorkerTransportError(conversionError)).toBe(false);
      // A real Cedar conversion failure is cached until the schema changes.
      expect(client.schemas.peek(primary)).toBe(failed);
      const again = await client.resolveSchema(primary);
      expect(again).toBe(failed);
      expect(
        workers[0]?.posted.filter((message) => message.type === 'describe-schema'),
      ).toHaveLength(1);
    } finally {
      client.dispose();
    }
  });

  it('normalizes a non-Error describe rejection and keeps its error text', async () => {
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const { client } = createWorkerRig();
    vi.spyOn(client.service, 'describeSchemaStrict').mockRejectedValueOnce('raw describe failure');
    try {
      const failed = await client.resolveSchema(primary);
      expect(failed.schema).toBeNull();
      expect(failed.errors).toEqual(['raw describe failure']);
      expect(isWorkerTransportError('raw describe failure')).toBe(false);
      expect(client.schemas.peek(primary)).toBe(failed);
    } finally {
      client.dispose();
    }
  });

  it('classifies an empty describe failure as transport when the worker becomes unready', async () => {
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const holder: { client?: CedarClient } = {};
    const { client } = createWorkerRig({
      describe: () => null,
      describeError: () => '',
      afterDescribeResponse: () => holder.client?.dispose(),
    });
    holder.client = client;
    try {
      const failed = await client.resolveSchema(primary);
      expect(failed.schema).toBeNull();
      expect(failed.errors).toEqual([DESCRIBE_NO_RESULT_ERROR]);
      expect(isWorkerTransportError(failed.errors[0]!)).toBe(true);
      expect(client.schemas.peek(primary)).toBeUndefined();
    } finally {
      client.dispose();
    }
  });

  it('keeps a newer describe attempt cached when an older evicted attempt times out', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target = { type: 'cedarFormat' as const, value: 'entity Target;' };
    const described = { App: { entityTypes: { X: { shape: { type: 'Record' } } }, actions: {} } };
    let targetAttempts = 0;
    const { client, workers } = createWorkerRig({
      requestTimeoutMs: 40,
      describe: () => described,
      dropDescribe: (message) => {
        if (schemaValue(message.schema) !== target.value) return false;
        targetAttempts += 1;
        return targetAttempts === 1;
      },
    });
    const service = client.service;
    try {
      // Start the first target attempt and let it be posted before filling the
      // cache. It is dropped and will time out after 40ms.
      const first = service.describeSchemaStrict(target).catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(targetAttempts).toBe(1);

      // Eight healthy describes fill the 8-entry cache and evict the pending
      // first target attempt.
      const fillers = Array.from({ length: 8 }, (_, index) =>
        service.describeSchemaStrict({ type: 'cedarFormat', value: `entity Filler${index};` }),
      );
      // A new target attempt replaces the evicted entry and succeeds. When the
      // older attempt later times out, its failure branch must not delete this
      // newer promise from the cache.
      const current = service.describeSchemaStrict(target);
      const [currentSchema, firstError] = await Promise.all([current, first, ...fillers]);
      expect(firstError).toBeInstanceOf(Error);
      expect((firstError as Error).message).toBe(DESCRIBE_NO_RESULT_ERROR);
      expect(currentSchema).toEqual(described);

      await expect(service.describeSchemaStrict(target)).resolves.toEqual(currentSchema);
      expect(targetAttempts).toBe(2);
      const targetRequests = workers[0]?.posted.filter(
        (message) =>
          message.type === 'describe-schema' && schemaValue(message.schema) === target.value,
      );
      expect(targetRequests).toHaveLength(2);
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('reuses a timed-out multi-schema resolution briefly, then retries and caches it', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linkedInput = { type: 'cedarFormat' as const, value: 'entity Team;' };
    let teamDescribeAttempts = 0;
    let clock = 0;
    const { client, workers } = createWorkerRig({
      requestTimeoutMs: 30,
      partialCacheTtlMs: 1000,
      now: () => clock,
      describe: (message) =>
        schemaValue(message.schema) === primary.value ? describeUserSource : describeTeamSource,
      dropDescribe: (message) => {
        if (schemaValue(message.schema) !== linkedInput.value) return false;
        teamDescribeAttempts += 1;
        return teamDescribeAttempts === 1;
      },
      linkSchemas: () => ({
        schema: describeLinkedBoth,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      }),
    });
    const linked = [linkedInput];
    try {
      const first = await client.resolveSchema(primary, linked);
      // The linked schema is still usable, but the timed-out source's
      // annotation is missing. The partial set is cached only for the short
      // partial TTL (it is never a permanent cache entry).
      expect(first.schema).not.toBeNull();
      expect(first.partial).toBe(true);
      expect(first.errors).toEqual([DESCRIBE_NO_RESULT_ERROR]);
      expect(findEntityType(first.model!, 'App::User')?.annotations).toEqual({ doc: 'user doc' });
      expect(findEntityType(first.model!, 'App::Team')?.annotations).toBeUndefined();
      expect(client.schemas.peek(primary, linked)).toBe(first);

      // A repeated request inside the partial TTL reuses the linked schema/model
      // instead of re-linking and timing out on the missing source again.
      const reused = await client.resolveSchema(primary, linked);
      expect(reused).toBe(first);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
      expect(teamDescribeAttempts).toBe(1);

      // After the short TTL expires, the next resolve retries the missing source
      // description and caches the healthy result.
      clock += 1000;
      expect(client.schemas.peek(primary, linked)).toBeUndefined();
      const second = await client.resolveSchema(primary, linked);
      expect(second.partial).toBeUndefined();
      expect(second.errors).toEqual([]);
      expect(findEntityType(second.model!, 'App::Team')?.annotations).toEqual({ doc: 'team doc' });
      expect(client.schemas.peek(primary, linked)).toBe(second);

      // The healthy resolution is cached: no additional link or Team describe.
      const third = await client.resolveSchema(primary, linked);
      expect(third).toBe(second);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
      expect(teamDescribeAttempts).toBe(2);
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('still caches a multi-schema resolution when a source description fails without a transport error', async () => {
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linkedInput = { type: 'cedarFormat' as const, value: 'entity Team;' };
    const { client, workers } = createWorkerRig({
      // No worker error and no schema: treated as a non-transport describe
      // failure, so the partial set keeps the existing best-effort behavior.
      describe: (message) =>
        schemaValue(message.schema) === primary.value ? describeUserSource : null,
      linkSchemas: () => ({
        schema: describeLinkedBoth,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      }),
    });
    const linked = [linkedInput];
    try {
      const first = await client.resolveSchema(primary, linked);
      expect(first.partial).toBeUndefined();
      expect(first.errors).toEqual([]);
      expect(findEntityType(first.model!, 'App::User')?.annotations).toEqual({ doc: 'user doc' });
      expect(findEntityType(first.model!, 'App::Team')?.annotations).toBeUndefined();
      expect(client.schemas.peek(primary, linked)).toBe(first);

      const second = await client.resolveSchema(primary, linked);
      expect(second).toBe(first);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
    } finally {
      client.dispose();
    }
  });

  it('classifies a shared describe timeout as transport for a late-joining multi-schema resolve', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const primary = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linkedInput = { type: 'cedarFormat' as const, value: 'entity Team;' };
    let clock = 0;
    const { client, workers } = createWorkerRig({
      requestTimeoutMs: 60,
      partialCacheTtlMs: 1000,
      now: () => clock,
      dropRequests: { 'describe-schema': 1 },
      describe: (message) =>
        schemaValue(message.schema) === primary.value ? describeUserSource : describeTeamSource,
      linkSchemas: () => ({
        schema: describeLinkedBoth,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      }),
    });
    const linked = [linkedInput];
    try {
      // First caller starts the shared describe request for the primary schema.
      const single = client.resolveSchema(primary);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(
        workers[0]?.posted.filter((message) => message.type === 'describe-schema'),
      ).toHaveLength(1);
      // Second caller joins the still-pending describe after part of the timeout
      // elapsed, so it measures only the remainder of the wait.
      await new Promise((resolve) => setTimeout(resolve, 25));
      const multi = client.resolveSchema(primary, linked);
      const [singleResult, multiResult] = await Promise.all([single, multi]);

      expect(singleResult.errors).toEqual([DESCRIBE_NO_RESULT_ERROR]);
      expect(multiResult.schema).not.toBeNull();
      expect(multiResult.partial).toBe(true);
      expect(multiResult.errors).toEqual([DESCRIBE_NO_RESULT_ERROR]);
      // The timed-out shared describe is never cached as a real Cedar failure,
      // while the usable partial resolution is reused for the short TTL.
      expect(client.schemas.peek(primary)).toBeUndefined();
      expect(client.schemas.peek(primary, linked)).toBe(multiResult);

      // A retry after the TTL gets a real response and caches the complete resolution.
      clock += 1000;
      const retried = await client.resolveSchema(primary, linked);
      expect(retried.partial).toBeUndefined();
      expect(retried.errors).toEqual([]);
      expect(findEntityType(retried.model!, 'App::User')?.annotations).toEqual({ doc: 'user doc' });
      expect(findEntityType(retried.model!, 'App::Team')?.annotations).toEqual({ doc: 'team doc' });
      expect(client.schemas.peek(primary, linked)?.schema).toEqual(retried.schema);
    } finally {
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('keeps invalid describe failures non-transport and maps worker unavailability to transport', async () => {
    // A registry describer that returns null (invalid schema) maps to the shared
    // generic failure message, which is not a transport error on its own.
    const registry = new SchemaRegistry({
      link: async () => success(),
      describe: async () => null,
    });
    const generic = await registry.resolve({ type: 'cedarFormat', value: 'entity User;' });
    expect(generic.errors).toEqual([GENERIC_DESCRIBE_FAILURE]);
    expect(isWorkerTransportError(GENERIC_DESCRIBE_FAILURE)).toBe(false);

    // An unavailable worker cannot provide a describe result, so it is reported
    // as transport and never cached as a real Cedar failure.
    const { client } = createWorkerRig({ init: 'fail' });
    try {
      const failed = await client.resolveSchema({ type: 'cedarFormat', value: 'entity User;' });
      expect(failed.errors).toEqual([DESCRIBE_NO_RESULT_ERROR]);
      expect(isWorkerTransportError(failed.errors[0]!)).toBe(true);
      expect(client.schemas.peek({ type: 'cedarFormat', value: 'entity User;' })).toBeUndefined();
    } finally {
      client.dispose();
    }

    // The describe-timeout message is derived into the transport classifier, so
    // rewording the constant cannot silently turn timeouts into real failures.
    expect(isWorkerTransportError(DESCRIBE_NO_RESULT_ERROR)).toBe(true);
  });

  it('pins the shared describe no-result wording across producer and classifier', () => {
    // The worker service and the registry classifier import the same shared
    // constant; this pins the producer's actual wording to the classifier.
    expect(SERVICE_DESCRIBE_NO_RESULT_ERROR).toBe(DESCRIBE_NO_RESULT_ERROR);
    expect(DESCRIBE_TIMEOUT_ERROR).toBe(DESCRIBE_NO_RESULT_ERROR);
    expect(isWorkerTransportError(SERVICE_DESCRIBE_NO_RESULT_ERROR)).toBe(true);
    expect(isWorkerTransportError(GENERIC_DESCRIBE_FAILURE)).toBe(false);
  });

  it('keeps a slow clean validation verified until the request timeout actually fires', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    // The response arrives at 95ms with a 100ms timeout. An elapsed-time
    // heuristic (10% tolerance, capped at 25ms) would mark this slow clean
    // response unverified; only a real timeout may clear the guarantee.
    const { client } = createWorkerRig({
      requestTimeoutMs: 100,
      validationResponseDelayMs: 95,
    });
    try {
      const pending = client.validatePolicyVerified('permit(principal, action, resource);');
      await vi.advanceTimersByTimeAsync(95);
      await expect(pending).resolves.toEqual({ diagnostics: [], verified: true });
      expect(client.service.requestTimeoutFailureCount).toBe(0);
    } finally {
      client.dispose();
      vi.useRealTimers();
      warnSpy.mockRestore();
    }
  });

  it('marks a validation unverified when its request actually times out, then recovers', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    const { client } = createWorkerRig({
      requestTimeoutMs: 100,
      dropRequests: { 'validate-policy': 1 },
    });
    const policy = 'permit(principal, action, resource);';
    try {
      const timedOut = client.validatePolicyVerified(policy);
      await vi.advanceTimersByTimeAsync(100);
      await expect(timedOut).resolves.toEqual({ diagnostics: [], verified: false });
      expect(client.service.requestTimeoutFailureCount).toBe(1);
      // A single timeout leaves the worker ready.
      expect(client.getSnapshot().isReady).toBe(true);

      // Normal validation still fails open, and a later verified request is
      // trusted again once the worker actually responds.
      await expect(client.validatePolicy(policy)).resolves.toEqual([]);
      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });
      expect(client.service.requestTimeoutFailureCount).toBe(1);
    } finally {
      client.dispose();
      vi.useRealTimers();
      warnSpy.mockRestore();
    }
  });

  it('keeps timeout failures monotonic across a worker restart', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    const { client, workers } = createWorkerRig({
      requestTimeoutMs: 100,
      dropRequests: { 'validate-policy': 2 },
    });
    const policy = 'permit(principal, action, resource);';
    try {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const timedOut = client.validatePolicyVerified(policy);
        await vi.advanceTimersByTimeAsync(100);
        await expect(timedOut).resolves.toEqual({ diagnostics: [], verified: false });
      }
      // Two consecutive timeouts restarted the worker. The counter is not
      // reset by the replacement, so a ready replacement cannot hide the
      // timeout that triggered the restart.
      expect(client.service.requestTimeoutFailureCount).toBe(2);
      expect(workers).toHaveLength(2);
      expect(client.getSnapshot().isReady).toBe(true);

      await expect(client.validatePolicyVerified(policy)).resolves.toEqual({
        diagnostics: [],
        verified: true,
      });
      expect(client.service.requestTimeoutFailureCount).toBe(2);
    } finally {
      client.dispose();
      vi.useRealTimers();
      warnSpy.mockRestore();
    }
  });
});
