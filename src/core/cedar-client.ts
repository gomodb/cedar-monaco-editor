import type {
  CedarEditorDiagnostic,
  CedarJsonEditorMode,
  CedarSchemaCompletenessResult,
  CedarSchemaLinkResult,
  SchemaInput,
  WorkerFactory,
} from '../types.js';
import { CedarWorkerService } from '../workers/cedar-service.js';
import { linkIssuesToDiagnostics, mapSchemaLinkDiagnostics } from './link-issues.js';
import { type ResolvedSchemaSet, SchemaRegistry } from './schema-registry.js';

export interface CedarClientOptions {
  workerFactory: WorkerFactory;
  initTimeoutMs?: number;
  /** Maximum resolved schema sets cached by the registry. Default 32. */
  schemaCacheSize?: number;
}

const notReadyMessage = (error: Error | null) => error?.message ?? 'Cedar WASM not initialized';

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
    });
    this.schemas = new SchemaRegistry({
      link: (inputs) => this.service.linkSchemas(inputs),
      describe: (schema) => this.service.describeSchema(schema),
      maxCache: options.schemaCacheSize,
    });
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

  retry(): void {
    this.service.retry();
  }

  dispose(): void {
    this.service.dispose();
  }

  /** Resolves/link-caches transient schema inputs. */
  resolveSchema(primary: SchemaInput, linked: SchemaInput[] = []): Promise<ResolvedSchemaSet> {
    return this.schemas.resolve(primary, linked);
  }

  /** Resolves/link-caches schemas registered in this client's registry by id. */
  resolveSchemaById(primaryId: string, linkedIds: string[] = []): Promise<ResolvedSchemaSet> {
    return this.schemas.resolveById(primaryId, linkedIds);
  }

  /**
   * Links schemas through the shared worker and caches the resolved set in the
   * schema registry. Single-schema sets are converted via `describeSchema` to
   * preserve common types; multi-schema sets merge source `commonTypes` back
   * best-effort and share the cache with linked validation/completion.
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
      // Single-schema resolution converts through describeSchema, whose
      // failure message is generic; use the linker for Cedar's error/issues.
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

  private async resolveSchemaCompleteness(
    schema: SchemaInput,
  ): Promise<CedarSchemaCompletenessResult> {
    const resolved = await this.schemas.resolve(schema);
    if (!resolved.schema) {
      // describeSchema collapses failures to null; ask the worker's dedicated
      // operation so Cedar's errors/issues survive.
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
   * linked set through the registry and sends the merged linked JSON schema to
   * the worker once, avoiding repeated schema linking on every validation.
   */
  async validatePolicy(
    policy: string,
    schema?: SchemaInput,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    if (!schema || !linkedSchemas || linkedSchemas.length === 0) {
      return this.service.validatePolicy(policy, schema, linkedSchemas);
    }
    const resolved = await this.schemas.resolve(schema, linkedSchemas);
    if (!resolved.schema) {
      return linkIssuesToDiagnostics(resolved.issues, resolved.errors, policy);
    }
    return this.service.validatePolicy(policy, {
      type: 'cedarJson',
      value: JSON.stringify(resolved.schema),
    });
  }

  formatPolicy(policy: string) {
    return this.service.formatPolicy(policy);
  }

  /**
   * Validates schema text. When linked schemas are supplied, resolves/caches the
   * linked set and reports link failures and unresolved externals in schema
   * coordinates instead of only parse-checking the current document.
   */
  async validateSchema(
    schemaText: string,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    if (!linkedSchemas || linkedSchemas.length === 0) {
      return this.service.validateSchema(schemaText);
    }
    const current = { type: 'cedarFormat' as const, value: schemaText };
    const resolved = await this.schemas.resolve(current, linkedSchemas);
    if (!resolved.schema) {
      return mapSchemaLinkDiagnostics(resolved.issues, resolved.errors, schemaText);
    }
    const diagnostics: CedarEditorDiagnostic[] = [];
    if (resolved.complete === false) {
      for (const entity of resolved.externalEntityTypes) {
        diagnostics.push({
          message: `Schema is incomplete: external entity type \`${entity}\` is not defined by a linked schema.`,
          severity: 'warning',
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        });
      }
      for (const action of resolved.externalActions) {
        diagnostics.push({
          message: `Schema is incomplete: external action \`${action}\` is not defined by a linked schema.`,
          severity: 'warning',
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        });
      }
    }
    return diagnostics;
  }

  async validateJson(
    mode: CedarJsonEditorMode,
    content: string,
    schema?: SchemaInput,
    linkedSchemas?: SchemaInput[],
  ): Promise<CedarEditorDiagnostic[]> {
    if (mode.type === 'schema' || !schema || !linkedSchemas || linkedSchemas.length === 0) {
      return this.service.validateJson(mode, content, schema, linkedSchemas);
    }
    const resolved = await this.schemas.resolve(schema, linkedSchemas);
    if (!resolved.schema) {
      return linkIssuesToDiagnostics(resolved.issues, resolved.errors, content);
    }
    return this.service.validateJson(mode, content, {
      type: 'cedarJson',
      value: JSON.stringify(resolved.schema),
    });
  }
}
