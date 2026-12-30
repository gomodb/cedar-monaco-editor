/**
 * Linked-schema resolution for schema-mode JSON hover.
 *
 * In schema mode the edited JSON text is the primary schema and the `schema`
 * prop is usually undefined. A primary schema can reference a linked definition
 * only through a local `external` declaration, so hover resolves the registry
 * model for the current editor text plus `linkedSchemas` and passes it to
 * `buildSchemaJsonHover`. Schema-mode completion deliberately keeps
 * current-document names only: a successful link can still include linked-only
 * declarations, which would become invalid suggestions if accepted.
 *
 * Resolution uses the same bounded wait and Monaco cancellation as Cedar-format
 * schema hover and falls back to the existing model/document inference when it
 * is unavailable or times out. Cancellation or a document change while the
 * request is pending aborts the hover instead of returning stale data.
 */

import type { CancellationToken, editor } from 'monaco-editor';

import type { CedarJsonEditorMode } from '../types.js';
import { resolveLinkedSchemaModel } from './linked-schema-resolution.js';
import { getSchemaModelForBinding, type SchemaIntelligenceBinding } from './schema-binding.js';
import type { CedarSchemaModel } from './schema-model.js';

export interface JsonSchemaModelRequest {
  binding: SchemaIntelligenceBinding;
  mode: CedarJsonEditorMode;
  /** Editor model snapshot used to detect edits during the bounded wait. */
  model: editor.ITextModel;
  text: string;
  token?: CancellationToken;
}

export interface JsonSchemaHoverModelResult {
  model: CedarSchemaModel | null;
  /**
   * True when the request was cancelled or the document changed while linked
   * resolution was pending. The provider must discard the stale result instead
   * of rendering a hover from the old snapshot.
   */
  aborted: boolean;
}

/**
 * Resolves the schema model for a JSON hover request.
 *
 * Non-schema modes and schema mode without linked schemas or a registry keep
 * using `getSchemaModelForBinding` exactly as before. Schema mode with linked
 * schemas resolves the model for the current editor text and falls back to the
 * binding/model-derived result when linked resolution fails or times out.
 * Cancellation or a document change aborts the request; a hover built from the
 * old snapshot is never returned.
 */
export async function resolveJsonHoverSchemaModel(
  request: JsonSchemaModelRequest,
): Promise<JsonSchemaHoverModelResult> {
  const fallback = getSchemaModelForBinding(request.binding);
  if (request.mode.type !== 'schema') return { model: fallback, aborted: false };
  const registry = request.binding.getSchemaRegistry?.();
  const linkedSchemas = request.binding.getLinkedSchemas?.() ?? [];
  if (!registry || linkedSchemas.length === 0) {
    return { model: fallback, aborted: false };
  }

  const versionId = request.model.getVersionId();
  const isStale = () =>
    request.model.isDisposed() ||
    request.model.getVersionId() !== versionId ||
    request.model.getValue() !== request.text;
  const resolution = await resolveLinkedSchemaModel(
    registry,
    { type: 'cedarJson', value: request.text },
    linkedSchemas,
    { token: request.token },
  );
  const cancelled = resolution.cancelled || request.token?.isCancellationRequested === true;
  const stale = !cancelled && isStale();
  if (cancelled || stale) return { model: null, aborted: true };
  return { model: resolution.model ?? fallback, aborted: false };
}
