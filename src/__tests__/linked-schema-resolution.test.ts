import type { CancellationToken } from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';

import { SchemaRegistry } from '../core/schema-registry.js';
import { ensureCedarSchemaIntelligenceRegistered } from '../languages/cedar-schema-intelligence.js';
import {
  DEFAULT_LINKED_SCHEMA_TIMEOUT_MS,
  resolveLinkedSchemaModel,
  resolveSchemaModelForInteractive,
} from '../languages/linked-schema-resolution.js';
import { bindSchemaIntelligence } from '../languages/schema-binding.js';
import { normalizeCedarSchema } from '../languages/schema-model.js';
import type { CedarSchemaLinkResult } from '../types.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function linkedModel() {
  return normalizeCedarSchema({
    App: {
      entityTypes: { Folder: { shape: { type: 'Record', attributes: {} } } },
      actions: {},
    },
  });
}

function fakeToken() {
  let cancelled = false;
  let listener: (() => void) | undefined;
  const dispose = vi.fn();
  const token = {
    get isCancellationRequested() {
      return cancelled;
    },
    onCancellationRequested: (callback: () => void) => {
      listener = callback;
      return { dispose };
    },
  } as unknown as CancellationToken;
  return {
    token,
    cancel: () => {
      cancelled = true;
      listener?.();
    },
    dispose,
  };
}

function createCompletionModel(text: string) {
  const model = {
    value: text,
    version: 1,
    disposed: false,
    getValue: () => model.value,
    getVersionId: () => model.version,
    isDisposed: () => model.disposed,
    getOffsetAt: (position: { column: number }) => position.column - 1,
    getWordUntilPosition: (position: { column: number }) => ({
      word: '',
      startColumn: position.column,
      endColumn: position.column,
    }),
    getWordAtPosition: (position: { lineNumber: number; column: number }) => {
      const line = model.value.split('\n')[position.lineNumber - 1] ?? '';
      let start = position.column - 1;
      while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1] ?? '')) start -= 1;
      let end = position.column - 1;
      while (end < line.length && /[A-Za-z0-9_]/.test(line[end] ?? '')) end += 1;
      return { word: line.slice(start, end), startColumn: start + 1, endColumn: end + 1 };
    },
  };
  return model;
}

interface TestCompletionProvider {
  provideCompletionItems: (
    model: never,
    position: { lineNumber: number; column: number },
    context: never,
    token?: CancellationToken,
  ) => PromiseLike<{ suggestions: Array<{ label: string | { label: string } }> }>;
}

interface TestHoverProvider {
  provideHover: (
    model: never,
    position: { lineNumber: number; column: number },
    token?: CancellationToken,
  ) => PromiseLike<unknown>;
}

function createSchemaProviders(
  registry: SchemaRegistry,
  model: ReturnType<typeof createCompletionModel>,
) {
  let completion: TestCompletionProvider | undefined;
  let hover: TestHoverProvider | undefined;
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
      registerCompletionItemProvider: (language: string, itemProvider: unknown) => {
        if (language === 'cedarschema') completion = itemProvider as TestCompletionProvider;
        return { dispose: () => {} };
      },
      registerHoverProvider: (language: string, hoverProvider: unknown) => {
        if (language === 'cedarschema') hover = hoverProvider as TestHoverProvider;
        return { dispose: () => {} };
      },
    },
  };
  ensureCedarSchemaIntelligenceRegistered(monaco as never);
  bindSchemaIntelligence(model as never, {
    getSchema: () => undefined,
    getLinkedSchemas: () => [{ type: 'cedarJson', value: '{}' }],
    getService: () => null,
    getSchemaRegistry: () => registry,
    isEnabled: () => true,
  });
  expect(completion).toBeDefined();
  expect(hover).toBeDefined();
  return { completion: completion!, hover: hover! };
}

describe('linked schema resolution for completion', () => {
  it('returns a cached linked model without starting resolution', async () => {
    const model = linkedModel();
    const registry = {
      peek: vi.fn(() => ({ model })),
      resolve: vi.fn(),
    } as unknown as SchemaRegistry;
    await expect(
      resolveLinkedSchemaModel(registry, { type: 'cedarFormat', value: 'entity User;' }, [
        { type: 'cedarFormat', value: 'entity Folder;' },
      ]),
    ).resolves.toEqual({ model, timedOut: false, cancelled: false });
    expect(registry.resolve).not.toHaveBeenCalled();
  });

  it('resolves a single schema for interactive hover through the registry describer', async () => {
    const describe = vi.fn(async () => ({
      App: {
        entityTypes: { Folder: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    }));
    const link = vi.fn();
    const registry = new SchemaRegistry({ link, describe });
    const result = await resolveSchemaModelForInteractive(
      registry,
      { type: 'cedarFormat', value: 'entity Folder;' },
      [],
    );
    expect(result).toMatchObject({ timedOut: false, cancelled: false });
    expect(result.model?.entityTypes.map((entity) => entity.name)).toEqual(['App::Folder']);
    expect(describe).toHaveBeenCalledTimes(1);
    expect(link).not.toHaveBeenCalled();
  });

  it('times out a slow link while the registry finishes and caches it in the background', async () => {
    const link = deferred<CedarSchemaLinkResult>();
    const registry = new SchemaRegistry({ link: () => link.promise });
    const current = { type: 'cedarFormat' as const, value: 'entity User;' };
    const linked = [{ type: 'cedarFormat' as const, value: 'entity Folder;' }];
    const result = await resolveLinkedSchemaModel(registry, current, linked, { timeoutMs: 10 });
    expect(result).toEqual({ model: null, timedOut: true, cancelled: false });
    expect(registry.peek(current, linked)).toBeUndefined();

    link.resolve({
      success: true,
      schema: {
        App: {
          entityTypes: { Folder: { shape: { type: 'Record', attributes: {} } } },
          actions: {},
        },
      },
      complete: true,
      externalEntityTypes: [],
      externalActions: [],
      errors: [],
    });
    await registry.resolve(current, linked);
    expect(registry.peek(current, linked)?.model?.entityTypes[0]?.name).toBe('App::Folder');
  });

  it('stops waiting when the Monaco cancellation token fires', async () => {
    const pending = deferred<never>();
    const registry = {
      peek: vi.fn(() => undefined),
      resolve: vi.fn(() => pending.promise),
    } as unknown as SchemaRegistry;
    const cancellation = fakeToken();
    const result = resolveLinkedSchemaModel(
      registry,
      { type: 'cedarFormat', value: 'entity User;' },
      [{ type: 'cedarFormat', value: 'entity Folder;' }],
      { token: cancellation.token, timeoutMs: 10_000 },
    );
    await Promise.resolve();
    cancellation.cancel();
    await expect(result).resolves.toEqual({ model: null, timedOut: false, cancelled: true });
    expect(cancellation.dispose).toHaveBeenCalled();
  });

  it('drops a completion result that becomes stale while linked resolution is pending', async () => {
    const pending = deferred<{ model: ReturnType<typeof linkedModel> }>();
    const registry = {
      peek: vi.fn(() => undefined),
      resolve: vi.fn(() => pending.promise),
    } as unknown as SchemaRegistry;
    const text = 'namespace App { entity User in [';
    const model = createCompletionModel(text);
    const { completion: provider } = createSchemaProviders(registry, model);
    const completion = provider.provideCompletionItems(
      model as never,
      { lineNumber: 1, column: text.length + 1 },
      {} as never,
    );
    await Promise.resolve();
    model.value = `${text}App::`;
    model.version += 1;
    pending.resolve({ model: linkedModel() });
    await expect(completion).resolves.toEqual({ suggestions: [] });
  });

  it('stops schema hover when the Monaco cancellation token fires', async () => {
    const pending = deferred<never>();
    const registry = {
      peek: vi.fn(() => undefined),
      resolve: vi.fn(() => pending.promise),
    } as unknown as SchemaRegistry;
    const model = createCompletionModel('entity User;');
    const { hover } = createSchemaProviders(registry, model);
    const cancellation = fakeToken();
    const result = hover.provideHover(
      model as never,
      { lineNumber: 1, column: 8 },
      cancellation.token,
    );
    await Promise.resolve();
    cancellation.cancel();
    await expect(result).resolves.toBeNull();
    expect(cancellation.dispose).toHaveBeenCalled();
  });

  it('falls back to current-document suggestions after the linked timeout', async () => {
    vi.useFakeTimers();
    try {
      const pending = deferred<never>();
      const registry = {
        peek: vi.fn(() => undefined),
        resolve: vi.fn(() => pending.promise),
      } as unknown as SchemaRegistry;
      const text = 'namespace App { entity User { name: ';
      const model = createCompletionModel(text);
      const { completion: provider } = createSchemaProviders(registry, model);
      const completion = provider.provideCompletionItems(
        model as never,
        { lineNumber: 1, column: text.length + 1 },
        {} as never,
      );
      await vi.advanceTimersByTimeAsync(DEFAULT_LINKED_SCHEMA_TIMEOUT_MS);
      const result = await completion;
      const labels = result.suggestions.map((item) =>
        typeof item.label === 'string' ? item.label : item.label.label,
      );
      expect(labels).toContain('String');
    } finally {
      vi.useRealTimers();
    }
  });
});
