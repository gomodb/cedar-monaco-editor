import { useMemo } from 'react';

import type { SchemaInput } from '../types.js';

/**
 * Returns an equivalent SchemaInput whose identity only changes when the
 * schema's type/content changes. Parents commonly pass an inline
 * `{ type: 'cedarJson', value }` object; depending on that object directly
 * would retrigger validation on every parent render (and, with `onValidate`
 * parent state, could loop). Reconstructing from primitive fields avoids both
 * that loop and an eslint-disable suppression that React Compiler rejects.
 */
export function useStableSchema(schema: SchemaInput | undefined): SchemaInput | undefined {
  const kind = typeof schema === 'string' ? 'legacy' : (schema?.type ?? '');
  const value = typeof schema === 'string' ? schema : (schema?.value ?? '');

  return useMemo<SchemaInput | undefined>(() => {
    if (kind === 'legacy') return value;
    if (kind === 'cedarFormat') return { type: 'cedarFormat', value };
    if (kind === 'cedarJson') return { type: 'cedarJson', value };
    return undefined;
  }, [kind, value]);
}
