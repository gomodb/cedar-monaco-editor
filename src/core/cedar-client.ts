import type {
  CedarEditorDiagnostic,
  CedarJsonEditorMode,
  CedarSchemaCompletenessResult,
  CedarSchemaLinkResult,
  SchemaInput,
  WorkerFactory,
} from '../types.js';
import { CedarWorkerService } from '../workers/cedar-service.js';
import { mapIncompleteExternalWarnings } from './incomplete-external-warnings.js';
import { linkIssuesToDiagnostics, mapSchemaLinkDiagnostics } from './link-diagnostics.js';
import {
  GENERIC_DESCRIBE_FAILURE,
  isWorkerTransportError,
  type ResolvedSchemaSet,
  SchemaRegistry,
} from './schema-registry.js';

export interface CedarClientOptions {
  workerFactory: WorkerFactory;
  initTimeoutMs?: number;
  /** Maximum time to wait for a single worker request after initialization. */
  requestTimeoutMs?: number;
  /** Maximum resolved schema sets cached by the registry. Default 32. */
  schemaCacheSize?: number;
  /**
   * How long a partial linked resolution (usable linked schema/model with a
   * failed source description) may be reused before resolving again. Default
   * 1000ms; 0 disables reuse so every resolve retries.
   */
  schemaPartialCacheTtlMs?: number;
  /**
   * Clock used for partial-resolution cache expiry, in milliseconds. Defaults
   * to `performance.now()`; injectable so TTL behavior can be tested
   * deterministically.
   */
  now?: () => number;
}

const notReadyMessage = (error: Error | null) => error?.message ?? 'Cedar WASM not initialized';

/** Result of a fail-closed validation used by quick-fix candidate verification. */
export interface VerifiedValidationDiagnostics {
  diagnostics: CedarEditorDiagnostic[];
  /**
   * False when the worker could not actually run validation (unavailable or the
   * request failed open), so the candidate must not be trusted as verified.
   */
  verified: boolean;
}

/**
 * Runs one validation request fail-closed against the shared service. Empty
 * diagnostics are only trusted when the worker stayed ready, no request
 * transport failure (postMessage/response-select throw) happened during the
 * call, and no request timeout fired. Timeouts are reported by the service's
 * monotonic timeout counter, so a slow response that still completed before
 * the deadline stays trusted. Used by `CedarClient` and by quick-fix
 * verification when only a standalone service is available.
 */
export async function runVerifiedValidation(
  service: CedarWorkerService,
  run: () => Promise<CedarEditorDiagnostic[]>,
): Promise<VerifiedValidationDiagnostics> {
  if (!(await service.connect())) return { diagnostics: [], verified: false };
  const transportFailuresBefore = service.requestTransportFailureCount;
  const timeoutFailuresBefore = service.requestTimeoutFailureCount;
  const diagnostics = await run();
  const latest = service.getSnapshot();
  // The worker may have been reset/restarted or disposed after returning this
  // response, or the request may have settled with its empty fallback because
  // it could not be posted, its response could not be read, or it actually
  // timed out. Non-empty diagnostics can only come from a real worker response,
  // so keep them and only clear the verification guarantee.
  if (
    !latest.isReady ||
    service.requestTransportFailureCount !== transportFailuresBefore ||
    service.requestTimeoutFailureCount !== timeoutFailuresBefore
  ) {
    return { diagnostics, verified: false };
  }
  return { diagnostics, verified: true };
}

/** Maps each client's worker service back to the client that owns it. */
const clientByService = new WeakMap<CedarWorkerService, CedarClient>();

/**
 * Returns the `CedarClient` that owns a shared worker service, when there is
 * one. Quick-fix providers receive only the service in some editor bindings and
 * use this to reach the fail-closed validation/link cache.
 */
export function clientForService(service: CedarWorkerService): CedarClient | undefined {
  return clientByService.get(service);
}

/**
 * Framework-neutral Cedar runtime: one shared worker/service plus the schema
 * registry and linked-schema cache. `CedarProvider`, `useCedar`, editors and
 * standalone consumers should share a client instead of creating ad-hoc
 * workers; editor adapters remain responsible for Monaco registration.
 */
export class CedarClient {
  readonly service: CedarWorkerService;
  readonly schemas: SchemaRegistry;

  constructor(options: CedarClientOptions) {
    this.service = new CedarWorkerService({
      workerFactory: options.workerFactory,
      initTimeoutMs: options.initTimeoutMs,
      requestTimeoutMs: options.requestTimeoutMs,
      onWorkerRestart: () => this.schemas.invalidate(),
    });
    this.schemas = new SchemaRegistry({
      link: (inputs) => this.service.linkSchemas(inputs),
      describe: (schema) => this.describeSchemaForRegistry(schema),
      isTransportFailure: (resolved) => this.linkedResolveShouldFailOpen(resolved),
      maxCache: options.schemaCacheSize,
      partialCacheTtlMs: options.schemaPartialCacheTtlMs,
      now: options.now,
    });
    clientByService.set(this.service, this);
  }

  connect(): Promise<boolean> {
    return this.service.connect();
  }

  getSnapshot() {
    return this.service.getSnapshot();
  }

  subscribe(
    listener: (snapshot: ReturnType<CedarWorkerService['getSnapshot']>) => void,
  ): () => void {
    return this.service.subscribe(listener);
  }

  /**
   * Retries a failed worker and discards cached schema resolutions so linked
   * validation/completion can re-link through the fresh worker. No-op when the
   * worker is already healthy. Transport failures are never cached, and partial
   * resolutions expire after a short bounded TTL, so there is no failure ledger
   * to clear; a worker restart invalidates the registry.
   */
  retry(): Promise<boolean> {
    if (!this.service.getSnapshot().isReady) this.schemas.invalidate();
    return this.service.retry();
  }

  dispose(): void {
    clientByService.delete(this.service);
    this.service.dispose();
  }

  /**
   * Resolves/link-caches transient schema inputs. The registry never caches
   * worker transport failures, and partial resolutions (usable linked schema
   * with failed source descriptions) are reused only for a short bounded TTL
   * (`schemaPartialCacheTtlMs`), so repeated requests do not re-link and time
   * out on every call while the worker is degraded. After the TTL, invalidation,
   * or a worker restart a later call retries; a healthy resolve is cached, and
   * real Cedar link failures stay cached.
   */
  async resolveSchema(
    primary: SchemaInput,
    linked: SchemaInput[] = [],
  ): Promise<ResolvedSchemaSet> {
    return this.schemas.resolve(primary, linked);
  }

  /** Resolves/link-caches schemas registered in this client's registry by id. */
  async resolveSchemaById(primaryId: string, linkedIds: string[] = []): Promise<ResolvedSchemaSet> {
    return this.schemas.resolveById(primaryId, linkedIds);
  }

  /**
   * Links schemas through the shared worker and caches the resolved set in the
   * schema registry. Single-schema sets are converted via `describeSchema` to
   * preserve common types. Multi-schema sets return Cedar's linked schema with
   * common types inlined and annotations restored, sharing the cache with
   * linked validation/completion.
   */
  linkSchemas(schemas: SchemaInput[]): Promise<CedarSchemaLinkResult> {
    return this.runWithReady(
      () => this.linkSchemasWithRegistry(schemas),
      (errors) => ({ success: false, errors }),
    );
  }

  /**
   * Reports schema completeness through the shared worker and registry cache,
   * preserving detailed Cedar diagnostics when conversion fails.
   */
  schemaCompleteness(schema: SchemaInput): Promise<CedarSchemaCompletenessResult> {
    return this.runWithReady(
      () => this.resolveSchemaCompleteness(schema),
      (errors) => ({ success: false, errors }),
    );
  }

  private async runWithReady<T>(
    run: () => Promise<T>,
    failOpen: (errors: string[]) => T,
  ): Promise<T> {
    if (!(await this.connect())) {
      return failOpen([notReadyMessage(this.getSnapshot().error)]);
    }
    const result = await run();
    const latest = this.getSnapshot();
    if (!latest.isReady) return failOpen([notReadyMessage(latest.error)]);
    return result;
  }

  private async linkSchemasWithRegistry(schemas: SchemaInput[]): Promise<CedarSchemaLinkResult> {
    if (schemas.length === 0) return this.service.linkSchemas(schemas);
    const resolved = await this.schemas.resolve(schemas[0], schemas.slice(1));
    if (!resolved.schema) {
      // Single-schema resolution converts through describeSchema, which has no
      // link issues; use the linker for Cedar's errors/issues.
      if (schemas.length === 1) return this.service.linkSchemas(schemas);
      return {
        success: false,
        errors: resolved.errors,
        ...(resolved.issues.length > 0 ? { issues: resolved.issues } : {}),
      };
    }
    return {
      success: true,
      schema: resolved.schema,
      ...(resolved.complete !== undefined ? { complete: resolved.complete } : {}),
      externalEntityTypes: resolved.externalEntityTypes,
      externalActions: resolved.externalActions,
      errors: resolved.errors,
    };
  }

  /**
   * True when a linked resolve failed without a schema because the worker was
   * unavailable (init failed/timed out, crashed, or a request timed out) rather
   * than because Cedar rejected the schemas. A schema-less result with no
   * errors is not a valid Cedar rejection either, so it is unverifiable and
   * must fail closed through the verified APIs.
   */
  private linkedResolveShouldFailOpen(resolved: ResolvedSchemaSet): boolean {
    if (resolved.schema) return false;
    const ready = this.service.getSnapshot().isReady;
    if (resolved.errors.length === 0) return true;
    if (resolved.errors.every(isWorkerTransportError)) return true;
    // A describe failure can still be the generic conversion message when a
    // ready worker responded without error text; if the worker has since
    // become unavailable, treat it as transport so the failure is retried
    // instead of cached as a real Cedar failure.
    return !ready && resolved.errors.every((error) => error === GENERIC_DESCRIBE_FAILURE);
  }

  private async resolveSchemaCompleteness(
    schema: SchemaInput,
  ): Promise<CedarSchemaCompletenessResult> {
    const resolved = await this.schemas.resolve(schema, []);
    if (!resolved.schema) {
      // Only the worker's dedicated operation returns completeness issues;
      // ask it directly rather than reconstructing them from describe errors.
      return this.service.schemaCompleteness(schema);
    }
    return {
      success: true,
      ...(resolved.complete !== undefined ? { complete: resolved.complete } : {}),
      externalEntityTypes: resolved.externalEntityTypes,
      externalActions: resolved.externalActions,
      errors: resolved.errors,
    };
  }

  /**
   * Validates a policy. When linked schemas are present, resolves/caches the
   * linked set through the registry and sends the resolved validation schema
   * (raw linked output with common types inlined) to the worker once, avoiding
   * repeated schema linking on every validation. Worker/transport failures fail
   * open with no diagnostics.
   */
  async validatePolicy(
    policy: string,
    schema?: SchemaInput | null,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    return (await this.validatePolicyVerified(policy, schema, linkedSchemas)).diagnostics;
  }

  /**
   * Fail-closed policy validation for quick-fix candidate verification. Like
   * `validatePolicy`, but reports `verified: false` instead of pretending an
   * unavailable worker (or a linked resolve that failed open) produced a clean
   * document.
   */
  async validatePolicyVerified(
    policy: string,
    schema?: SchemaInput | null,
    linkedSchemas?: SchemaInput[],
  ): Promise<VerifiedValidationDiagnostics> {
    if (schema === null || schema === undefined || !linkedSchemas || linkedSchemas.length === 0) {
      return this.validateVerified(() =>
        this.service.validatePolicy(policy, schema ?? undefined, linkedSchemas),
      );
    }
    const resolved = await this.schemas.resolve(schema, linkedSchemas);
    if (!resolved.schema) {
      return this.resolvedVerification(resolved, () =>
        linkIssuesToDiagnostics(resolved.issues, resolved.errors, policy),
      );
    }
    return this.validateVerified(() =>
      this.service.validatePolicy(policy, {
        type: 'cedarJson',
        value: JSON.stringify(resolved.schema),
      }),
    );
  }

  formatPolicy(policy: string) {
    return this.service.formatPolicy(policy);
  }

  /**
   * Validates schema text. When linked schemas are supplied, resolves/caches the
   * linked set and reports link failures and unresolved externals in schema
   * coordinates instead of only parse-checking the current document. Worker
   * transport failures fail open with no diagnostics.
   */
  async validateSchema(
    schemaText: string,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    return (await this.validateSchemaVerified(schemaText, linkedSchemas)).diagnostics;
  }

  /**
   * Fail-closed schema validation for quick-fix candidate verification: a
   * linked resolve that fails open due to transport yields `verified: false`
   * rather than an empty (apparently clean) result.
   */
  async validateSchemaVerified(
    schemaText: string,
    linkedSchemas?: SchemaInput[],
  ): Promise<VerifiedValidationDiagnostics> {
    if (!linkedSchemas || linkedSchemas.length === 0) {
      return this.validateVerified(() => this.service.validateSchema(schemaText));
    }
    const current = { type: 'cedarFormat' as const, value: schemaText };
    const resolved = await this.schemas.resolve(current, linkedSchemas);
    if (!resolved.schema) {
      return this.resolvedVerification(resolved, () =>
        mapSchemaLinkDiagnostics(resolved.issues, resolved.errors, schemaText),
      );
    }
    if (resolved.complete === false) {
      return {
        diagnostics: mapIncompleteExternalWarnings(
          schemaText,
          resolved.externalEntityTypes,
          resolved.externalActions,
        ),
        verified: true,
      };
    }
    return { diagnostics: [], verified: true };
  }

  /**
   * `schema` may be `null` (treated like `undefined`); empty-string schemas stay
   * valid inputs and are passed through to the worker/linker.
   */
  async validateJson(
    mode: CedarJsonEditorMode,
    content: string,
    schema?: SchemaInput | null,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    return (await this.validateJsonVerified(mode, content, schema, linkedSchemas)).diagnostics;
  }

  /**
   * Fail-closed JSON validation for quick-fix candidate verification. Returns
   * `verified: false` when linked resolution or the worker request fails open.
   */
  async validateJsonVerified(
    mode: CedarJsonEditorMode,
    content: string,
    schema?: SchemaInput | null,
    linkedSchemas?: SchemaInput[],
  ): Promise<VerifiedValidationDiagnostics> {
    if (mode.type === 'schema') {
      if (!linkedSchemas || linkedSchemas.length === 0) {
        return this.validateVerified(() =>
          this.service.validateJson(mode, content, schema ?? undefined, linkedSchemas),
        );
      }
      return this.validateJsonSchemaLinked(content, linkedSchemas);
    }
    if (schema === null || schema === undefined || !linkedSchemas || linkedSchemas.length === 0) {
      return this.validateVerified(() =>
        this.service.validateJson(mode, content, schema ?? undefined, linkedSchemas),
      );
    }
    const resolved = await this.schemas.resolve(schema, linkedSchemas);
    if (!resolved.schema) {
      return this.resolvedVerification(resolved, () =>
        linkIssuesToDiagnostics(resolved.issues, resolved.errors, content),
      );
    }
    return this.validateVerified(() =>
      this.service.validateJson(mode, content, {
        type: 'cedarJson',
        value: JSON.stringify(resolved.schema),
      }),
    );
  }

  /**
   * Linked validation for JSON schema mode: the edited document is the primary
   * schema (the `schema` prop is ignored) linked with `linkedSchemas`. On link
   * success, base validation runs on the current content because the link path
   * parses JSON and loses duplicate keys, so base validation is the only source
   * for those errors. Incomplete-external warnings are emitted by the JSON
   * schema editor (the language layer owns the tolerant JSON AST, keeping
   * `./core` free of the JSON parser). On a real link failure, precise base
   * JSON diagnostics are preferred and link issues are mapped only when base
   * validation is clean. Worker/transport failures still fail open
   * (`verified: false`) for the verified API.
   */
  private async validateJsonSchemaLinked(
    content: string,
    linkedSchemas: SchemaInput[],
  ): Promise<VerifiedValidationDiagnostics> {
    const current = { type: 'cedarJson' as const, value: content };
    const resolved = await this.schemas.resolve(current, linkedSchemas);
    const validateBase = () =>
      this.validateVerified(() => this.service.validateJson({ type: 'schema' }, content));
    if (!resolved.schema) {
      if (this.linkedResolveShouldFailOpen(resolved)) {
        return { diagnostics: [], verified: false };
      }
      const base = await validateBase();
      if (base.diagnostics.length > 0) return base;
      return {
        diagnostics: mapSchemaLinkDiagnostics(resolved.issues, resolved.errors, content),
        verified: true,
      };
    }
    const base = await validateBase();
    return { diagnostics: base.diagnostics, verified: base.verified };
  }

  /**
   * Fail-closed result for a linked resolve that produced no schema: map real
   * Cedar link diagnostics only when the resolution is not a transport failure.
   */
  private resolvedVerification(
    resolved: ResolvedSchemaSet,
    mapFailure: () => CedarEditorDiagnostic[],
  ): VerifiedValidationDiagnostics {
    if (this.linkedResolveShouldFailOpen(resolved)) {
      return { diagnostics: [], verified: false };
    }
    return { diagnostics: mapFailure(), verified: true };
  }

  /** Runs a direct worker validation fail-closed through the shared helper. */
  private async validateVerified(
    run: () => Promise<CedarEditorDiagnostic[]>,
  ): Promise<VerifiedValidationDiagnostics> {
    return runVerifiedValidation(this.service, run);
  }

  /**
   * Describes a single schema for the registry. The service reports structured
   * failures through its strict variant: a missing response (timeout or
   * unavailable worker) throws the shared transport no-result error, while a
   * responded failure throws the worker's own error text. Every failure is
   * rethrown (non-Error values normalized) so the registry keeps Cedar's real
   * error message and classifies/caches it through its transport classifier;
   * the client does not second-guess that classification.
   */
  private async describeSchemaForRegistry(schema: SchemaInput): Promise<Record<string, unknown>> {
    try {
      return await this.service.describeSchemaStrict(schema);
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
  }
}
