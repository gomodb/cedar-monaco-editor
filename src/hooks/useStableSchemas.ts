import { useMemo } from 'react';

import type { SchemaInput } from '../types.js';

function canonicalSchema(schema: SchemaInput): SchemaInput {
  return typeof schema === 'string' ? schema : { type: schema.type, value: schema.value };
}

function isSchemaInput(value: unknown): value is SchemaInput {
  if (typeof value === 'string') return true;
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { type?: unknown; value?: unknown };
  return (
    (candidate.type === 'cedarJson' || candidate.type === 'cedarFormat') &&
    typeof candidate.value === 'string'
  );
}

/**
 * Returns an equivalent linked-schema array whose identity only changes when
 * the schemas' type/content change. Reconstructing from a serialized key avoids
 * revalidating when parents pass a fresh inline array on every render.
 */
export function useStableSchemas(schemas: SchemaInput[] | undefined): SchemaInput[] | undefined {
  const key = schemas === undefined ? '' : JSON.stringify(schemas.map(canonicalSchema));
  return useMemo(() => {
    if (!key) return undefined;
    try {
      const parsed: unknown = JSON.parse(key);
      if (!Array.isArray(parsed) || !parsed.every(isSchemaInput)) return undefined;
      return parsed.map(canonicalSchema);
    } catch {
      return undefined;
    }
  }, [key]);
}
