import {
  type CedarSchemaModel,
  normalizeCedarSchema,
  schemaInputKey,
} from '../languages/schema-model.js';
import type { CedarSchemaLinkIssue, CedarSchemaLinkResult, SchemaInput } from '../types.js';

export type SchemaLinker = (schemas: SchemaInput[]) => Promise<CedarSchemaLinkResult>;

export interface SchemaRegistryEntry {
  id: string;
  input: SchemaInput;
  key: string;
}

export interface ResolvedSchemaSet {
  /** Content key for this ordered schema set. */
  key: string;
  /** Normalized model from the linked Cedar JSON schema. */
  model: CedarSchemaModel | null;
  /** Linked Cedar JSON schema returned by Cedar, when linking succeeded. */
  schema: Record<string, unknown> | null;
  complete?: boolean;
  externalEntityTypes: string[];
  externalActions: string[];
  errors: string[];
  issues: CedarSchemaLinkIssue[];
}

export type SchemaDescriber = (schema: SchemaInput) => Promise<Record<string, unknown> | null>;

export interface SchemaRegistryOptions {
  link: SchemaLinker;
  /**
   * Converts a single schema without linking. Linking resolves/inlines common
   * types, so single-schema resolution should prefer this conversion path to
   * preserve common-type definitions for hover/completion.
   */
  describe?: SchemaDescriber;
  /** Maximum number of resolved schema sets to cache (LRU). Default 32. */
  maxCache?: number;
}

const failureSet = (key: string, error: string): ResolvedSchemaSet => ({
  key,
  model: null,
  schema: null,
  externalEntityTypes: [],
  externalActions: [],
  errors: [error],
  issues: [],
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * linkSchemas resolves common types into their use sites and drops the
 * `commonTypes` definitions. Merge the source common types back so hover and
 * semantic resolution still see named common types in linked schema sets.
 */
function mergeCommonTypes(
  linked: Record<string, unknown>,
  sources: Record<string, unknown>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...linked };
  for (const source of sources) {
    for (const [namespace, definition] of Object.entries(source)) {
      if (!isRecord(definition) || !isRecord(definition.commonTypes)) continue;
      const current = isRecord(merged[namespace]) ? merged[namespace] : {};
      const currentCommonTypes = isRecord(current.commonTypes) ? current.commonTypes : {};
      merged[namespace] = {
        ...current,
        commonTypes: { ...currentCommonTypes, ...definition.commonTypes },
      };
    }
  }
  return merged;
}

/**
 * Content-addressed registry for Cedar schemas and linked schema sets.
 *
 * Schemas can be registered by id (stable editor/workspace references) or
 * passed directly as transient inputs. Resolution links the ordered input set
 * through the injected linker, normalizes the linked JSON schema into a
 * `CedarSchemaModel`, and caches the result by schema content so repeated
 * validation/completion/hover requests do not re-link unchanged schemas.
 */
export class SchemaRegistry {
  private readonly linker: SchemaLinker;
  private readonly describer?: SchemaDescriber;
  private readonly maxCache: number;
  private readonly entries = new Map<string, SchemaRegistryEntry>();
  private readonly cache = new Map<string, Promise<ResolvedSchemaSet>>();
  private readonly resolved = new Map<string, ResolvedSchemaSet>();
  private nextId = 1;

  constructor(options: SchemaRegistryOptions) {
    this.linker = options.link;
    this.describer = options.describe;
    this.maxCache = Math.max(1, options.maxCache ?? 32);
  }

  register(input: SchemaInput, id?: string): string {
    const resolvedId = id ?? `schema-${this.nextId++}`;
    if (id && this.entries.has(id)) this.update(id, input);
    else this.entries.set(resolvedId, { id: resolvedId, input, key: schemaInputKey(input) });
    return resolvedId;
  }

  update(id: string, input: SchemaInput): void {
    this.entries.set(id, { id, input, key: schemaInputKey(input) });
  }

  unregister(id: string): void {
    this.entries.delete(id);
  }

  get(id: string): SchemaRegistryEntry | undefined {
    return this.entries.get(id);
  }

  clear(): void {
    this.entries.clear();
    this.cache.clear();
    this.resolved.clear();
  }

  invalidate(key?: string): void {
    if (key === undefined) {
      this.cache.clear();
      this.resolved.clear();
    } else {
      this.cache.delete(key);
      this.resolved.delete(key);
    }
  }

  private idEntry(id: string): SchemaRegistryEntry {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`Unknown Cedar schema id: ${id}`);
    return entry;
  }

  private cacheSet(key: string, value: Promise<ResolvedSchemaSet>): Promise<ResolvedSchemaSet> {
    this.cache.set(key, value);
    while (this.cache.size > this.maxCache) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
      this.resolved.delete(oldest);
    }
    return value;
  }

  private resolveEntries(entries: SchemaRegistryEntry[]): {
    refs: SchemaRegistryEntry[];
    key: string;
  } {
    return {
      refs: entries,
      key: entries.map((entry) => entry.key).join('\u0000'),
    };
  }

  private inputEntries(primary: SchemaInput, linked: SchemaInput[]): SchemaRegistryEntry[] {
    return [
      { id: '', input: primary, key: schemaInputKey(primary) },
      ...linked.map((input, index) => ({
        id: `linked-${index}`,
        input,
        key: schemaInputKey(input),
      })),
    ];
  }

  /**
   * Returns an already-resolved schema set synchronously, or undefined when the
   * set has not finished resolving yet. Call `resolve` to start/await work.
   */
  peek(primary: SchemaInput, linked: SchemaInput[] = []): ResolvedSchemaSet | undefined {
    const { key } = this.resolveEntries(this.inputEntries(primary, linked));
    return this.resolved.get(key);
  }

  /** Returns an already-resolved registered set, or undefined. */
  peekById(primaryId: string, linkedIds: string[] = []): ResolvedSchemaSet | undefined {
    try {
      const entries = [this.idEntry(primaryId), ...linkedIds.map((id) => this.idEntry(id))];
      return this.resolved.get(this.resolveEntries(entries).key);
    } catch {
      return undefined;
    }
  }

  /** Resolves and links transient schema inputs (not registry ids). */
  resolve(primary: SchemaInput, linked: SchemaInput[] = []): Promise<ResolvedSchemaSet> {
    return this.resolveEntriesAsync(this.inputEntries(primary, linked));
  }

  /** Resolves and links schemas registered by id. */
  resolveById(primaryId: string, linkedIds: string[] = []): Promise<ResolvedSchemaSet> {
    let entries: SchemaRegistryEntry[];
    try {
      entries = [this.idEntry(primaryId), ...linkedIds.map((id) => this.idEntry(id))];
    } catch (error) {
      return Promise.resolve(
        failureSet('', error instanceof Error ? error.message : String(error)),
      );
    }
    return this.resolveEntriesAsync(entries);
  }

  private resolveEntriesAsync(entries: SchemaRegistryEntry[]): Promise<ResolvedSchemaSet> {
    const { key } = this.resolveEntries(entries);
    const cached = this.cache.get(key);
    if (cached) {
      // Refresh LRU position.
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const inputs = entries.map((entry) => entry.input);
    const pending = this.resolveInputs(inputs, key).then((result) => {
      // Only publish a resolution if it is still the cache entry for this key.
      // `invalidate()` / `clear()` remove the cache entry, so an in-flight
      // resolution must not resurrect a stale result afterwards.
      if (this.cache.get(key) === pending) this.resolved.set(key, result);
      return result;
    });
    return this.cacheSet(key, pending);
  }

  private async resolveInputs(inputs: SchemaInput[], key: string): Promise<ResolvedSchemaSet> {
    if (inputs.length === 1 && this.describer) {
      try {
        const schema = await this.describer(inputs[0]);
        if (!schema) return failureSet(key, 'Failed to convert Cedar schema');
        let model: CedarSchemaModel | null;
        try {
          model = normalizeCedarSchema(schema);
        } catch {
          model = null;
        }
        const externalEntityTypes =
          model?.entityTypes.filter((entity) => entity.external).map((entity) => entity.name) ?? [];
        const externalActions =
          model?.actions.filter((action) => action.external).map((action) => action.fullName) ?? [];
        return {
          key,
          model,
          schema,
          complete: externalEntityTypes.length === 0 && externalActions.length === 0,
          externalEntityTypes,
          externalActions,
          errors: [],
          issues: [],
        };
      } catch (error) {
        return failureSet(key, error instanceof Error ? error.message : String(error));
      }
    }
    let result: CedarSchemaLinkResult;
    try {
      result = await this.linker(inputs);
    } catch (error) {
      return failureSet(key, error instanceof Error ? error.message : String(error));
    }
    const errors = result.errors ?? [];
    const issues = result.issues ?? [];
    if (!result.success || !result.schema) {
      return {
        key,
        model: null,
        schema: result.schema ?? null,
        complete: result.complete,
        externalEntityTypes: result.externalEntityTypes ?? [],
        externalActions: result.externalActions ?? [],
        errors,
        issues,
      };
    }
    let schema = result.schema;
    const describer = this.describer;
    if (inputs.length > 1 && describer) {
      const converted = await Promise.all(
        inputs.map(async (input) => {
          try {
            return await describer(input);
          } catch {
            return null;
          }
        }),
      );
      const sources = converted.filter(
        (source): source is Record<string, unknown> => source !== null,
      );
      if (sources.length > 0) schema = mergeCommonTypes(schema, sources);
    }
    let model: CedarSchemaModel | null;
    try {
      model = normalizeCedarSchema(schema);
    } catch {
      model = null;
    }
    return {
      key,
      model,
      schema,
      complete: result.complete,
      externalEntityTypes: result.externalEntityTypes ?? [],
      externalActions: result.externalActions ?? [],
      errors,
      issues,
    };
  }
}
