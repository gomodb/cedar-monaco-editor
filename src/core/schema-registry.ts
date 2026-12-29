import {
  type CedarSchemaModel,
  normalizeCedarSchema,
  schemaInputKey,
} from '../languages/schema-model.js';
import {
  annotationsFrom,
  annotationTarget,
  type AnnotationTargetKind,
  type AnnotationTargets,
  applyAttributeAnnotationsToRawType,
  asRecord,
  cloneSchemaJson,
  collectNamedAttributeAnnotationTargets as collectAttrTargets,
  isRecord,
  qualifyName,
  sortSchemaSources,
} from '../languages/schema-types.js';
import type { CedarSchemaLinkIssue, CedarSchemaLinkResult, SchemaInput } from '../types.js';
import { quoteCedarString } from './cedar/strings.js';
import { DESCRIBE_NO_RESULT_ERROR, GENERIC_DESCRIBE_FAILURE } from './describe-errors.js';

export { DESCRIBE_NO_RESULT_ERROR, GENERIC_DESCRIBE_FAILURE } from './describe-errors.js';

export type SchemaLinker = (schemas: SchemaInput[]) => Promise<CedarSchemaLinkResult>;

export interface SchemaRegistryEntry {
  id: string;
  input: SchemaInput;
  key: string;
}

export interface ResolvedSchemaSet {
  /** Content key for this ordered schema set. */
  key: string;
  /**
   * Normalized model for hover/completion. Single-schema sets normalize the
   * described schema; multi-schema sets normalize a display-only schema that
   * adds merged source `commonTypes` on top of `schema` (never sent to
   * validation).
   */
  model: CedarSchemaModel | null;
  /**
   * Validation/public schema. Single-schema sets hold the `describeSchema`
   * output (preserving common types and annotations). Multi-schema sets hold
   * Cedar's raw `linkSchemas` output (no merged `commonTypes`) with annotations
   * restored from the source schemas.
   */
  schema: Record<string, unknown> | null;
  complete?: boolean;
  /**
   * True when a multi-schema resolution linked successfully but could not
   * describe one or more sources because of a worker/transport failure. The
   * linked `schema` is still validation-safe, but source annotations and the
   * display `commonTypes` may be incomplete. Partial sets are never cached
   * permanently: they are reused only for the short bounded
   * `partialCacheTtlMs` window (so repeated requests while the worker is
   * degraded do not re-link and time out on every keystroke) and are retried
   * once that window expires or the registry is invalidated. A later healthy
   * resolve is cached normally.
   */
  partial?: boolean;
  externalEntityTypes: string[];
  externalActions: string[];
  errors: string[];
  issues: CedarSchemaLinkIssue[];
}

export type SchemaDescriber = (schema: SchemaInput) => Promise<Record<string, unknown> | null>;

type ResolvedEntry = { result: ResolvedSchemaSet; expiresAt?: number };

export interface SchemaRegistryOptions {
  link: SchemaLinker;
  /**
   * Converts a single schema without linking. Linking resolves/inlines common
   * types, so single-schema resolution should prefer this conversion path to
   * preserve common-type definitions for hover/completion. For linked sets it
   * is also used to restore annotations and to build a display-only schema
   * with merged common types for the model.
   */
  describe?: SchemaDescriber;
  /**
   * Classifies a failed resolution as a worker/transport failure. Such failures
   * are returned to the caller but never cached, so the next call retries the
   * link once the worker is healthy again. Defaults to recognizing this
   * package's worker/transport error wording.
   */
  isTransportFailure?: (resolved: ResolvedSchemaSet) => boolean;
  /**
   * How long a partial resolution may be reused before a later resolve retries
   * the missing source descriptions. Default 1000ms. Set to 0 to disable
   * partial reuse (every resolve retries). Per-source describe failures are
   * classified through `isTransportFailure` (with a synthetic failure set
   * containing only that source's error message), so custom classifiers are
   * honored here; for the default classifier this is exactly
   * `isWorkerTransportError(message)`.
   */
  partialCacheTtlMs?: number;
  /**
   * Clock used for partial-resolution expiry, in milliseconds. Defaults to
   * `performance.now()`; injectable so TTL behavior can be tested
   * deterministically.
   */
  now?: () => number;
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

/**
 * @deprecated Use `DESCRIBE_NO_RESULT_ERROR`; both names refer to the one shared
 * constant produced by `CedarWorkerService` and matched by the classifier below.
 */
export const DESCRIBE_TIMEOUT_ERROR = DESCRIBE_NO_RESULT_ERROR;

/** Default reuse window for a partial linked resolution while the worker is degraded. */
export const DEFAULT_PARTIAL_CACHE_TTL_MS = 1_000;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Transport failures generated by this package's worker/service layer. Match
 * exact wording so a real Cedar link error containing e.g. an action id like
 * `"not initialized"` is still mapped/cached as a real link failure.
 */
const WORKER_TRANSPORT_ERROR = new RegExp(
  `^(?:${escapeRegExp(DESCRIBE_NO_RESULT_ERROR)}|Cedar worker (?:did not return\\b|initialization timed out$|error$|failed to initialize$)|Cedar wasm not initialized$|Failed to (?:create|initialize) Cedar worker\\b)`,
  'i',
);

export function isWorkerTransportError(message: string): boolean {
  return WORKER_TRANSPORT_ERROR.test(message);
}

const defaultTransportFailure = (resolved: ResolvedSchemaSet): boolean =>
  !resolved.schema && resolved.errors.length > 0 && resolved.errors.every(isWorkerTransportError);

function collectSourceAnnotations(source: Record<string, unknown>): AnnotationTargets {
  const targets: AnnotationTargets = new Map();
  try {
    for (const [namespace, definition] of Object.entries(source)) {
      if (!isRecord(definition)) continue;
      const annotations = annotationsFrom(definition.annotations);
      if (annotations) targets.set(annotationTarget('ns', namespace), annotations);
    }
    const model = normalizeCedarSchema(source);
    for (const entity of model.entityTypes) {
      if (entity.annotations)
        targets.set(annotationTarget('entity', entity.name), entity.annotations);
      collectAttrTargets(
        'entityAttr',
        entity.name,
        { kind: 'record', attributes: entity.attributes },
        targets,
      );
      collectAttrTargets('entityTagsAttr', entity.name, entity.tagsType, targets);
    }
    for (const action of model.actions) {
      if (action.annotations)
        targets.set(annotationTarget('action', action.fullName), action.annotations);
      collectAttrTargets(
        'contextAttr',
        action.fullName,
        { kind: 'record', attributes: action.contextAttributes },
        targets,
      );
    }
  } catch {
    // Annotation collection is best-effort; keep whatever targets were read.
  }
  return targets;
}

/**
 * Restores namespace/entity/action/shape-attribute/tags-attribute/
 * context-attribute annotations that cedar-wasm's `linkSchemas` output strips.
 * Targets are matched against the linked schema's namespace-local keys;
 * annotations for declarations absent from the linked output are ignored.
 */
function restoreAnnotationsFromSources(
  linked: Record<string, unknown>,
  sources: AnnotationTargets[],
): Record<string, unknown> {
  const restored = cloneSchemaJson(linked);
  // Later sorted sources overwrite the same annotation key on the same target
  // (best-effort for conflicting annotations, which linking itself does not
  // surface).
  const annotations: AnnotationTargets = new Map();
  for (const source of sources) {
    for (const [key, value] of source) {
      const existing = annotations.get(key);
      annotations.set(key, existing ? { ...existing, ...value } : { ...value });
    }
  }
  const applyAttrs = (kind: AnnotationTargetKind, name: string, value: unknown): void =>
    applyAttributeAnnotationsToRawType(value, annotations, annotationTarget(kind, name));
  for (const [namespace, definition] of Object.entries(restored)) {
    if (!isRecord(definition)) continue;
    const namespaceAnnotations = annotations.get(annotationTarget('ns', namespace));
    if (namespaceAnnotations) definition.annotations = { ...namespaceAnnotations };
    for (const [name, rawEntity] of Object.entries(asRecord(definition.entityTypes))) {
      if (!isRecord(rawEntity)) continue;
      const fullName = qualifyName(namespace, name);
      const entityAnnotations = annotations.get(annotationTarget('entity', fullName));
      if (entityAnnotations) rawEntity.annotations = { ...entityAnnotations };
      applyAttrs('entityAttr', fullName, rawEntity.shape);
      applyAttrs('entityTagsAttr', fullName, rawEntity.tags);
    }
    for (const [id, rawAction] of Object.entries(asRecord(definition.actions))) {
      if (!isRecord(rawAction)) continue;
      const fullName = `${qualifyName(namespace, 'Action')}::${quoteCedarString(id)}`;
      const actionAnnotations = annotations.get(annotationTarget('action', fullName));
      if (actionAnnotations) rawAction.annotations = { ...actionAnnotations };
      applyAttrs('contextAttr', fullName, asRecord(rawAction.appliesTo).context);
    }
  }
  return restored;
}

/**
 * Builds the display-only schema used to normalize the model for multi-schema
 * sets. It adds the sources' common-type definitions back on top of the linked
 * schema so hover/completion can still show named common types. The result is
 * never sent to validation: common types are inlined by the linker, and merging
 * them back can be order-sensitive or even invalid as a Cedar schema.
 */
function mergeCommonTypesForDisplay(
  schema: Record<string, unknown>,
  sources: Record<string, unknown>[],
): Record<string, unknown> {
  // Shallow copy is enough: each merge below replaces only a top-level
  // namespace key with a fresh `{ ...current, commonTypes }` record, so the
  // linked schema and its nested namespace definitions are never mutated.
  // Object spread copies own `__proto__` as a data property (CreateDataProperty),
  // preserving the own-property namespace tests without touching the prototype.
  const display = { ...schema };
  for (const source of sources) {
    for (const [namespace, definition] of Object.entries(source)) {
      if (!isRecord(definition) || !isRecord(definition.commonTypes)) continue;
      // Own-property checks + defineProperty so a `__proto__` namespace stays
      // data and cannot read or mutate the prototype chain.
      const existing = hasOwn(display, namespace) ? display[namespace] : undefined;
      const current = isRecord(existing) ? existing : {};
      const currentCommonTypes = hasOwn(current, 'commonTypes') ? current.commonTypes : undefined;
      const commonTypes = isRecord(currentCommonTypes) ? currentCommonTypes : {};
      Object.defineProperty(display, namespace, {
        value: { ...current, commonTypes: { ...commonTypes, ...definition.commonTypes } },
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return display;
}

const hasOwn = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

function normalizeOrNull(schema: Record<string, unknown>): CedarSchemaModel | null {
  try {
    return normalizeCedarSchema(schema);
  } catch {
    return null;
  }
}

/**
 * Content-addressed registry for Cedar schemas and linked schema sets.
 *
 * Schemas can be registered by id (stable editor/workspace references) or
 * passed directly as transient inputs. Resolution links the ordered input set
 * through the injected linker, normalizes the linked JSON schema into a
 * `CedarSchemaModel`, and caches the result by schema content so repeated
 * validation/completion/hover requests do not re-link unchanged schemas.
 * Transport failures are never cached; partial resolutions (a usable linked
 * schema with a failed source description) are reused only for a short bounded
 * TTL so a degraded worker does not re-link and time out on every request.
 */
export class SchemaRegistry {
  private readonly linker: SchemaLinker;
  private readonly describer?: SchemaDescriber;
  private readonly isTransportFailure: (resolved: ResolvedSchemaSet) => boolean;
  private readonly partialCacheTtlMs: number;
  private readonly now: () => number;
  private readonly maxCache: number;
  private readonly entries = new Map<string, SchemaRegistryEntry>();
  private readonly cache = new Map<string, Promise<ResolvedSchemaSet>>();
  private readonly resolved = new Map<string, ResolvedEntry>();
  private nextId = 1;

  constructor(options: SchemaRegistryOptions) {
    this.linker = options.link;
    this.describer = options.describe;
    this.isTransportFailure = options.isTransportFailure ?? defaultTransportFailure;
    this.maxCache = Math.max(1, options.maxCache ?? 32);
    this.partialCacheTtlMs = Math.max(0, options.partialCacheTtlMs ?? DEFAULT_PARTIAL_CACHE_TTL_MS);
    this.now = options.now ?? (() => performance.now());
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
    // A rejected resolution must not stay cached: later resolves would await
    // the same rejection until an explicit invalidate. Evict only when current.
    void value.catch(() => {
      if (this.cache.get(key) === value) this.invalidate(key);
    });
    while (this.cache.size > this.maxCache) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
      this.resolved.delete(oldest);
    }
    return value;
  }

  /** Drops an expired partial cache entry (and its resolved result), if any. */
  private expirePartial(key: string): boolean {
    const expiresAt = this.resolved.get(key)?.expiresAt;
    if (expiresAt === undefined || this.now() < expiresAt) return false;
    this.cache.delete(key);
    this.resolved.delete(key);
    return true;
  }

  private resolveKey(entries: SchemaRegistryEntry[]): string {
    return entries.map((entry) => entry.key).join('\u0000');
  }

  private inputEntries(primary: SchemaInput, linked: SchemaInput[]): SchemaRegistryEntry[] {
    return [primary, ...linked].map((input, index) => ({
      id: index === 0 ? '' : `linked-${index - 1}`,
      input,
      key: schemaInputKey(input),
    }));
  }

  /**
   * Returns an already-resolved schema set synchronously, or undefined when the
   * set has not finished resolving yet. Includes a still-fresh partial
   * resolution, which is what `resolve` would return during its reuse window.
   * Call `resolve` to start/await work.
   */
  peek(primary: SchemaInput, linked: SchemaInput[] = []): ResolvedSchemaSet | undefined {
    const key = this.resolveKey(this.inputEntries(primary, linked));
    this.expirePartial(key);
    return this.resolved.get(key)?.result;
  }

  /** Returns an already-resolved registered set (including a fresh partial), or undefined. */
  peekById(primaryId: string, linkedIds: string[] = []): ResolvedSchemaSet | undefined {
    try {
      const entries = [this.idEntry(primaryId), ...linkedIds.map((id) => this.idEntry(id))];
      const key = this.resolveKey(entries);
      this.expirePartial(key);
      return this.resolved.get(key)?.result;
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
    const key = this.resolveKey(entries);
    const cached = this.cache.get(key);
    if (cached && !this.expirePartial(key)) {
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
      if (this.cache.get(key) === pending) {
        if (result.partial) {
          // A partial resolution has a usable linked schema/model but a source
          // description failed at the transport layer. Keep it in the cache
          // only until the short partial TTL expires, then retry.
          this.resolved.set(key, { result, expiresAt: this.now() + this.partialCacheTtlMs });
        } else if (this.isTransportFailure(result)) {
          // Transport failures are not valid cache entries: never cache them,
          // so the next call retries once the worker recovers.
          this.cache.delete(key);
          this.resolved.delete(key);
        } else {
          this.resolved.set(key, { result });
        }
      }
      return result;
    });
    return this.cacheSet(key, pending);
  }

  private async resolveInputs(inputs: SchemaInput[], key: string): Promise<ResolvedSchemaSet> {
    if (inputs.length === 1 && this.describer) {
      try {
        const schema = await this.describer(inputs[0]);
        if (!schema) return failureSet(key, GENERIC_DESCRIBE_FAILURE);
        const model = normalizeOrNull(schema);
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
    let model: CedarSchemaModel | null;
    let transportErrors: string[] = [];
    const describer = this.describer;
    if (inputs.length > 1 && describer) {
      const described = await Promise.all(
        inputs.map(async (input) => {
          try {
            return { source: await describer(input), transportError: '' };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              source: null,
              transportError: this.isTransportFailure(failureSet(key, message)) ? message : '',
            };
          }
        }),
      );
      // Sources whose `describe` call failed are omitted from annotation/common
      // type merging (best effort, as before). A transport failure (timeout or
      // unavailable worker, as classified by the injected transport predicate)
      // is tracked separately: the linked schema is still usable, but the model
      // may be missing that source's annotations/common types, so the set is
      // marked partial and cached only for the short partial TTL; a later
      // resolve retries the missing descriptions once the worker recovers.
      transportErrors = [
        ...new Set(described.map((entry) => entry.transportError).filter((error) => error !== '')),
      ];
      try {
        const sources = sortSchemaSources(
          described.flatMap((entry) => (entry.source ? [entry.source] : [])),
        );
        const annotationSources = sources.map(collectSourceAnnotations);
        // Public/validation schema: raw link output (common types stay inlined)
        // with source annotations restored.
        schema = restoreAnnotationsFromSources(schema, annotationSources);
        // Display-only model schema: add merged source common types back so hover
        // and completion still see named common types. Never used for validation.
        model = normalizeOrNull(mergeCommonTypesForDisplay(schema, sources));
      } catch {
        // Corrupt or cyclic linker/source data must not reject the resolution:
        // fall back to the raw linked schema for the display model.
        model = normalizeOrNull(schema);
      }
    } else {
      model = normalizeOrNull(schema);
    }
    return {
      key,
      model,
      schema,
      ...(transportErrors.length > 0 ? { partial: true } : {}),
      complete: result.complete,
      externalEntityTypes: result.externalEntityTypes ?? [],
      externalActions: result.externalActions ?? [],
      errors: [...errors, ...transportErrors],
      issues,
    };
  }
}
