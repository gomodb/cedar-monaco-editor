import type { CedarClient } from './core/cedar-client.js';
import type { CedarSchemaCompletenessResult, CedarSchemaLinkResult, SchemaInput } from './types.js';

export interface CedarStandaloneOptions {
  /**
   * Shared client that owns the worker and schema registry. Reuse one client
   * across calls so linking/completeness share the worker initialization and
   * registry cache with validation and completion.
   */
  client: CedarClient;
}

/**
 * Standalone schema-linking helper for non-React consumers. Delegates to the
 * supplied shared client's `linkSchemas` (worker + registry cache).
 */
export function linkSchemas(
  schemas: SchemaInput[],
  options: CedarStandaloneOptions,
): Promise<CedarSchemaLinkResult> {
  return options.client.linkSchemas(schemas);
}

/**
 * Standalone schema-completeness helper for non-React consumers. Delegates to
 * the supplied shared client's `schemaCompleteness` (worker + registry cache).
 */
export function schemaCompleteness(
  schema: SchemaInput,
  options: CedarStandaloneOptions,
): Promise<CedarSchemaCompletenessResult> {
  return options.client.schemaCompleteness(schema);
}
