import type { CancellationToken } from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';

import type { SchemaRegistry } from '../core/schema-registry.js';
import { ensureJsonIntelligenceRegistered } from '../languages/json-intelligence.js';
import { DEFAULT_LINKED_SCHEMA_TIMEOUT_MS } from '../languages/linked-schema-resolution.js';
import { bindSchemaIntelligence } from '../languages/schema-binding.js';
import { type CedarSchemaModel, normalizeCedarSchema } from '../languages/schema-model.js';
import type { CedarJsonEditorMode, SchemaInput } from '../types.js';

const MARKER = '‸';

const linkedSchemas: SchemaInput[] = [
  {
    type: 'cedarJson',
    value: JSON.stringify({
      App: {
        entityTypes: {
          Folder: {
            shape: { type: 'Record', attributes: { name: { type: 'String' } } },
          },
          Extra: {
            shape: { type: 'Record', attributes: { extraAttr: { type: 'String' } } },
          },
        },
        actions: {
          manage: {
            appliesTo: { principalTypes: ['Folder'], resourceTypes: ['Folder'] },
          },
        },
      },
    }),
  },
];

const linkedModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      Folder: {
        shape: { type: 'Record', attributes: { name: { type: 'String' } } },
      },
      Extra: {
        shape: { type: 'Record', attributes: { extraAttr: { type: 'String' } } },
      },
    },
    actions: {
      manage: {
        appliesTo: { principalTypes: ['Folder'], resourceTypes: ['Folder'] },
      },
    },
  },
});

/** Primary schema that references the linked `Folder` through a local external. */
const PRIMARY_SCHEMA =
  '{"App":{"entityTypes":{"Folder":{"external":true},"User":{"shape":{"type":"Record","attributes":{}}}},"actions":{"read":{"appliesTo":{"principalTypes":["User"],"resourceTypes":["Folder"]}}}}}';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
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

function createModel(text: string) {
  const model = {
    value: text,
    version: 1,
    disposed: false,
    getValue: () => model.value,
    getVersionId: () => model.version,
    isDisposed: () => model.disposed,
    getOffsetAt: (position: { lineNumber: number; column: number }) => position.column - 1,
    getWordUntilPosition: (position: { lineNumber: number; column: number }) => {
      const line = model.value.split('\n')[position.lineNumber - 1] ?? '';
      let start = position.column - 1;
      while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1] ?? '')) start -= 1;
      return {
        word: line.slice(start, position.column - 1),
        startColumn: start + 1,
        endColumn: position.column,
      };
    },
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

/** Builds single-line text/position from a marker at the caret. */
function cursorAt(textWithMarker: string) {
  const offset = textWithMarker.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  return {
    text: textWithMarker.replace(MARKER, ''),
    position: { lineNumber: 1, column: offset + 1 },
  };
}

/** Position at the start of the last occurrence of `needle` in `text`. */
function positionAtLast(text: string, needle: string) {
  const index = text.lastIndexOf(needle);
  expect(index).toBeGreaterThanOrEqual(0);
  return { lineNumber: 1, column: index + 1 };
}

interface TestCompletionProvider {
  provideCompletionItems: (
    model: never,
    position: { lineNumber: number; column: number },
    context: never,
    token?: CancellationToken,
  ) =>
    | PromiseLike<{ suggestions: Array<{ label: string | { label: string } }> }>
    | { suggestions: Array<{ label: string | { label: string } }> };
}

interface TestHoverProvider {
  provideHover: (
    model: never,
    position: { lineNumber: number; column: number },
    token?: CancellationToken,
  ) => PromiseLike<unknown>;
}

function createJsonProviders(options: {
  model: ReturnType<typeof createModel>;
  registry: SchemaRegistry;
  linked?: SchemaInput[];
  schema?: SchemaInput;
  mode?: CedarJsonEditorMode;
}) {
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
      registerCompletionItemProvider: (language: string, provider: unknown) => {
        if (language === 'json') completion = provider as TestCompletionProvider;
        return { dispose: () => {} };
      },
      registerHoverProvider: (language: string, provider: unknown) => {
        if (language === 'json') hover = provider as TestHoverProvider;
        return { dispose: () => {} };
      },
    },
  };
  ensureJsonIntelligenceRegistered(monaco as never);
  bindSchemaIntelligence(options.model as never, {
    getSchema: () => options.schema,
    getLinkedSchemas: () => options.linked ?? [],
    getService: () => null,
    getSchemaRegistry: () => options.registry,
    isEnabled: () => true,
    getMode: () => options.mode ?? { type: 'schema' },
  });
  expect(completion).toBeDefined();
  expect(hover).toBeDefined();
  return { completion: completion!, hover: hover! };
}

function suggestionLabels(result: {
  suggestions: Array<{ label: string | { label: string } }>;
}): string[] {
  return result.suggestions.map((item) =>
    typeof item.label === 'string' ? item.label : item.label.label,
  );
}

function hoverMarkdown(result: unknown): string {
  const contents = (result as { contents?: Array<{ value?: string }> } | null)?.contents;
  return String(contents?.[0]?.value ?? '');
}

function linkedRegistry(model: CedarSchemaModel) {
  return {
    peek: vi.fn(() => undefined),
    resolve: vi.fn(async () => ({ model })),
  } as unknown as SchemaRegistry;
}

describe('linked schema resolution for JSON schema mode', () => {
  it('resolves the linked model for schema-mode hover on a local external entity', async () => {
    const registry = linkedRegistry(linkedModel);
    const model = createModel(PRIMARY_SCHEMA);
    const { hover } = createJsonProviders({ model, registry, linked: linkedSchemas });
    const result = await hover.provideHover(
      model as never,
      positionAtLast(PRIMARY_SCHEMA, 'Folder'),
    );
    const markdown = hoverMarkdown(result);
    expect(markdown).toContain('**Entity type** `App::Folder`');
    expect(markdown).toContain('Attributes:');
    expect(markdown).toContain('name');
    expect(registry.resolve).toHaveBeenCalledWith(
      { type: 'cedarJson', value: PRIMARY_SCHEMA },
      linkedSchemas,
    );
  });

  it('aborts the hover when linked resolution is cancelled', async () => {
    const pending = deferred<{ model: CedarSchemaModel }>();
    const registry = {
      peek: vi.fn(() => undefined),
      resolve: vi.fn(() => pending.promise),
    } as unknown as SchemaRegistry;
    const model = createModel(PRIMARY_SCHEMA);
    const { hover } = createJsonProviders({ model, registry, linked: linkedSchemas });
    const cancellation = fakeToken();
    const resultPromise = hover.provideHover(
      model as never,
      positionAtLast(PRIMARY_SCHEMA, 'Folder'),
      cancellation.token,
    );
    expect(registry.resolve).toHaveBeenCalledTimes(1);
    cancellation.cancel();
    await expect(resultPromise).resolves.toBeNull();
    expect(cancellation.dispose).toHaveBeenCalled();
  });

  it('aborts the hover when the model changes while resolving', async () => {
    const pending = deferred<{ model: CedarSchemaModel }>();
    const registry = {
      peek: vi.fn(() => undefined),
      resolve: vi.fn(() => pending.promise),
    } as unknown as SchemaRegistry;
    const model = createModel(PRIMARY_SCHEMA);
    const { hover } = createJsonProviders({ model, registry, linked: linkedSchemas });
    const resultPromise = hover.provideHover(
      model as never,
      positionAtLast(PRIMARY_SCHEMA, 'Folder'),
    );
    expect(registry.resolve).toHaveBeenCalledTimes(1);
    model.value = `${PRIMARY_SCHEMA} `;
    model.version += 1;
    pending.resolve({ model: linkedModel });
    await expect(resultPromise).resolves.toBeNull();
  });

  it('falls back to current-document hover after the linked timeout', async () => {
    vi.useFakeTimers();
    try {
      const pending = deferred<{ model: CedarSchemaModel }>();
      const registry = {
        peek: vi.fn(() => undefined),
        resolve: vi.fn(() => pending.promise),
      } as unknown as SchemaRegistry;
      const model = createModel(PRIMARY_SCHEMA);
      const { hover } = createJsonProviders({ model, registry, linked: linkedSchemas });
      const resultPromise = hover.provideHover(
        model as never,
        positionAtLast(PRIMARY_SCHEMA, 'Folder'),
      );
      expect(registry.resolve).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(DEFAULT_LINKED_SCHEMA_TIMEOUT_MS);
      const markdown = hoverMarkdown(await resultPromise);
      expect(markdown).toContain('Cedar JSON schema entity type');
      expect(markdown).toContain('Folder');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps schema-mode completion on current-document names without linked resolution', async () => {
    const registry = linkedRegistry(linkedModel);
    const complete = async (textWithMarker: string) => {
      const cursor = cursorAt(textWithMarker);
      const model = createModel(cursor.text);
      const { completion } = createJsonProviders({ model, registry, linked: linkedSchemas });
      return suggestionLabels(
        await completion.provideCompletionItems(model as never, cursor.position, {} as never),
      );
    };

    // Entity list: linked-only `Extra` is absent; local external `Folder` is
    // present because the current document declares it.
    expect(
      await complete(
        '{"App":{"entityTypes":{"Folder":{"external":true},"User":{"shape":{"type":"Record","attributes":{}}}},"actions":{"read":{"appliesTo":{"principalTypes":["User"],"resourceTypes":["‸"]}}}}}',
      ),
    ).toEqual(['Folder', 'User']);

    // EntityOrCommon `name`: linked-only `FolderInfo` and `Extra` are absent.
    const nameLabels = await complete(
      '{"App":{"entityTypes":{"Folder":{"external":true},"User":{"shape":{"type":"Record","attributes":{"x":{"type":"EntityOrCommon","name":"‸"}}}}}}',
    );
    expect(nameLabels).toContain('Folder');
    expect(nameLabels).toContain('User');
    expect(nameLabels).not.toContain('FolderInfo');
    expect(nameLabels).not.toContain('Extra');

    // memberOf: linked-only action `manage` is absent from type/id lists.
    expect(await complete('{"App":{"actions":{"read":{},"admin":{"memberOf":[{"type":"‸')).toEqual([
      'App::Action',
    ]);
    expect(await complete('{"App":{"actions":{"read":{},"admin":{"memberOf":[{"id":"‸')).toEqual([
      'read',
    ]);

    expect(registry.peek).not.toHaveBeenCalled();
    expect(registry.resolve).not.toHaveBeenCalled();
  });

  it('keeps non-schema hover on the schema-prop binding path', async () => {
    const propSchema = {
      App: {
        entityTypes: {
          PropEntity: {
            shape: { type: 'Record', attributes: { title: { type: 'String' } } },
          },
        },
        actions: {},
      },
    };
    const schemaInput: SchemaInput = { type: 'cedarJson', value: JSON.stringify(propSchema) };
    const propModel = normalizeCedarSchema(propSchema);
    const registry = {
      peek: vi.fn((current: SchemaInput) =>
        current === schemaInput ? { model: propModel } : undefined,
      ),
      resolve: vi.fn(),
    } as unknown as SchemaRegistry;
    const cursor = cursorAt(
      '[{"uid":{"type":"App::PropEntity","id":"1"},"attrs":{"‸title":"x"},"parents":[]}]',
    );
    const model = createModel(cursor.text);
    const { hover } = createJsonProviders({
      model,
      registry,
      linked: linkedSchemas,
      schema: schemaInput,
      mode: { type: 'entities' },
    });
    const result = await hover.provideHover(model as never, cursor.position);
    expect(hoverMarkdown(result)).toContain('**Attribute** `title`');
    expect(registry.peek).toHaveBeenCalledWith(schemaInput, linkedSchemas);
    expect(registry.resolve).not.toHaveBeenCalled();
  });
});
