import type { editor } from 'monaco-editor';

import type { SchemaRegistry } from '../core/schema-registry.js';
import type { CedarJsonEditorMode, SchemaInput } from '../types.js';
import type { CedarWorkerService } from '../workers/cedar-service.js';
import {
  type CedarSchemaModel,
  normalizeCedarSchema,
  parseJsonSchemaInput,
  schemaInputKey,
} from './schema-model.js';

export interface SchemaIntelligenceBinding {
  getSchema: () => SchemaInput | undefined;
  /** Additional schemas linked with `getSchema` before conversion. */
  getLinkedSchemas?: () => SchemaInput[] | undefined;
  getService: () => CedarWorkerService | null;
  /** Shared schema registry/cache; preferred over ad-hoc describeSchema loads. */
  getSchemaRegistry?: () => SchemaRegistry | null;
  isEnabled: () => boolean;
  /** Present for JSON editor bindings: which Cedar JSON mode is active. */
  getMode?: () => CedarJsonEditorMode | null;
}

const modelBindings = new WeakMap<editor.ITextModel, SchemaIntelligenceBinding>();
const resolvedSchemas = new Map<string, CedarSchemaModel>();
const loadingSchemas = new Map<string, Promise<CedarSchemaModel | null>>();

const MAX_SCHEMA_CACHE = 8;

function cacheSchema(key: string, model: CedarSchemaModel): void {
  resolvedSchemas.delete(key);
  resolvedSchemas.set(key, model);
  while (resolvedSchemas.size > MAX_SCHEMA_CACHE) {
    const oldest = resolvedSchemas.keys().next().value;
    if (oldest === undefined) break;
    resolvedSchemas.delete(oldest);
  }
}

function schemaInputsKey(schemas: SchemaInput[]): string {
  return schemas.length === 1 ? schemaInputKey(schemas[0]) : JSON.stringify(schemas);
}

function startSchemaLoad(schemas: SchemaInput[], service: CedarWorkerService | null): void {
  const key = schemaInputsKey(schemas);
  if (loadingSchemas.has(key) || resolvedSchemas.has(key)) return;

  const promise = (async () => {
    try {
      if (schemas.length === 1) {
        const local = parseJsonSchemaInput(schemas[0]);
        if (local) {
          cacheSchema(key, local);
          return local;
        }
      }
      if (!service) return null;
      const [primary, ...linkedSchemas] = schemas;
      const json = await service.describeSchema(
        primary,
        linkedSchemas.length > 0 ? linkedSchemas : undefined,
      );
      if (!json) return null;
      const model = normalizeCedarSchema(json);
      cacheSchema(key, model);
      return model;
    } catch {
      return null;
    } finally {
      loadingSchemas.delete(key);
    }
  })();

  loadingSchemas.set(key, promise);
}

/**
 * Returns the normalized schema for a model if it is already cached, while
 * starting a background conversion (worker for Cedar text) on a cache miss.
 * Completion/hover therefore never block on worker initialization.
 */
export function getSchemaModelForBinding(
  binding: SchemaIntelligenceBinding,
): CedarSchemaModel | null {
  if (!binding.isEnabled()) return null;
  const schema = binding.getSchema();
  if (!schema) return null;
  const schemas = [schema, ...(binding.getLinkedSchemas?.() ?? [])];

  const key = schemaInputsKey(schemas);
  const cached = resolvedSchemas.get(key);
  if (cached) return cached;

  if (schemas.length === 1) {
    const local = parseJsonSchemaInput(schemas[0]);
    if (local) {
      cacheSchema(key, local);
      return local;
    }
  }

  const registry = binding.getSchemaRegistry?.();
  if (registry) {
    const linked = binding.getLinkedSchemas?.() ?? [];
    const resolved = registry.peek(schema, linked);
    if (resolved) return resolved.model;
    void registry.resolve(schema, linked);
    return null;
  }

  startSchemaLoad(schemas, binding.getService());
  return null;
}

export function bindSchemaIntelligence(
  model: editor.ITextModel,
  binding: SchemaIntelligenceBinding,
): () => void {
  modelBindings.set(model, binding);
  return () => {
    if (modelBindings.get(model) === binding) modelBindings.delete(model);
  };
}

export function getModelBinding(model: editor.ITextModel): SchemaIntelligenceBinding | undefined {
  return modelBindings.get(model);
}

/** Starts schema conversion for a model without waiting for the result. */
export function primeSchemaIntelligence(model: editor.ITextModel): void {
  const binding = modelBindings.get(model);
  if (binding) getSchemaModelForBinding(binding);
}
