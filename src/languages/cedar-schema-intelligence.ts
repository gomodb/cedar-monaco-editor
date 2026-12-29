import type { CancellationToken, editor, languages } from 'monaco-editor';

import {
  type CedarDocument,
  type CedarNode,
  nodePathAtOffset,
  parseSchema,
  tokenAtOffset,
} from '../core/cedar/index.js';
import type { MonacoApi, SchemaInput } from '../types.js';
import { buildSchemaCompletions } from './cedar-schema-completion.js';
import { collectDeclaredNames, type DeclaredNames } from './cedar-schema-context.js';
import {
  classifySchemaReferenceScope,
  deepestNodeOfKind,
  namespaceFromPath,
  nodeEndsWithTrailingScope,
  resolveSchemaTypeName,
  type SchemaReferenceScope,
  type SchemaTypeNameLookup,
  schemaTypeNameLookupFromModel,
} from './cedar-schema-cst.js';
import { BUILTIN_NAMESPACE, KEYWORD_DOCS, SCHEMA_TYPE_KEYWORDS } from './cedar-schema-data.js';
import { classifySchemaHoverTarget } from './cedar-schema-hover-cst.js';
import { buildSchemaSymbolHover } from './cedar-schema-symbol-hover.js';
import {
  resolveLinkedSchemaModel,
  resolveSchemaModelForInteractive,
} from './linked-schema-resolution.js';
import { getModelBinding, type SchemaIntelligenceBinding } from './schema-binding.js';
import { type CedarSchemaModel, normalizeCedarSchema } from './schema-model.js';

export { buildSchemaCompletions };

/**
 * Builds static hover documentation for Cedar schema keywords and type names.
 * Callers that already parsed `text` may pass `parsedDocument` to avoid a
 * second parse for comment/string suppression.
 */
export function buildSchemaHover(
  word: string,
  lineNumber: number,
  startColumn: number,
  endColumn: number,
  text?: string,
  offset?: number,
  parsedDocument?: CedarDocument,
): languages.Hover | null {
  if (text !== undefined && offset !== undefined) {
    const token = tokenAtOffset((parsedDocument ?? parseSchema(text)).tokens, offset);
    if (token?.kind === 'comment' || token?.kind === 'string') return null;
  }
  const docs = KEYWORD_DOCS.get(word);
  if (!docs) return null;
  return {
    contents: [{ value: docs }],
    range: {
      startLineNumber: lineNumber,
      startColumn,
      endLineNumber: lineNumber,
      endColumn,
    },
  };
}

function completionRange(
  model: editor.ITextModel,
  position: { lineNumber: number; column: number },
): languages.CompletionItem['range'] {
  const word = model.getWordUntilPosition(position);
  return {
    startLineNumber: position.lineNumber,
    startColumn: word.startColumn,
    endLineNumber: position.lineNumber,
    endColumn: word.endColumn,
  };
}

/**
 * True when `model` is no longer the snapshot an async schema resolution
 * started from: disposed, edited to another version, or mutated in place
 * without a version bump.
 */
function isStaleModel(model: editor.ITextModel, versionId: number, text: string): boolean {
  return model.isDisposed() || model.getVersionId() !== versionId || model.getValue() !== text;
}

type HoverModelResolution =
  | { status: 'ok'; model: CedarSchemaModel }
  | { status: 'unavailable' }
  | { status: 'stale' }
  | { status: 'cancelled' };

/**
 * Loads the current schema model for hover. Cancellation and stale models
 * suppress the hover, while an unavailable/no-schema result (e.g. an
 * unparsable schema) still allows static keyword/type fallback.
 */
async function resolveHoverModel(
  model: editor.ITextModel,
  binding: SchemaIntelligenceBinding | undefined,
  linkedSchemas: SchemaInput[],
  text: string,
  versionId: number,
  token: CancellationToken | undefined,
): Promise<HoverModelResolution> {
  if (!binding) return { status: 'unavailable' };
  const registry = binding.getSchemaRegistry?.();
  if (registry) {
    const resolution = await resolveSchemaModelForInteractive(
      registry,
      { type: 'cedarFormat', value: text },
      linkedSchemas,
      { token },
    );
    if (resolution.cancelled || token?.isCancellationRequested) {
      return { status: 'cancelled' };
    }
    if (isStaleModel(model, versionId, text)) return { status: 'stale' };
    return resolution.model ? { status: 'ok', model: resolution.model } : { status: 'unavailable' };
  }
  const service = binding.getService?.();
  if (!service || !service.getSnapshot().isReady) {
    return { status: 'unavailable' };
  }
  let schema: Record<string, unknown> | null;
  try {
    schema = await service.describeSchema(
      { type: 'cedarFormat', value: text },
      linkedSchemas.length > 0 ? linkedSchemas : undefined,
    );
  } catch {
    return token?.isCancellationRequested ? { status: 'cancelled' } : { status: 'unavailable' };
  }
  if (token?.isCancellationRequested) return { status: 'cancelled' };
  if (isStaleModel(model, versionId, text)) return { status: 'stale' };
  // A null describe result is a valid answer for an invalid schema; it is not
  // staleness, so static keyword/type fallback must still be allowed.
  if (!schema) return { status: 'unavailable' };
  try {
    return { status: 'ok', model: normalizeCedarSchema(schema) };
  } catch {
    return { status: 'unavailable' };
  }
}

const schemaProvidersRegistered = new WeakSet<MonacoApi>();

const BUILTIN_TYPE_LABELS = new Set(
  SCHEMA_TYPE_KEYWORDS.map((type) => type.label).filter((label) => !label.includes('::')),
);

/**
 * Declarations collected from a parsed document, so repeated shadow checks
 * share one CST walk per document instead of re-traversing it.
 */
const declaredNamesByDocument = new WeakMap<CedarDocument, DeclaredNames>();

function declaredNamesFor(text: string, document: CedarDocument): DeclaredNames {
  const cached = declaredNamesByDocument.get(document);
  if (cached) return cached;
  const declarations = collectDeclaredNames(text, document);
  declaredNamesByDocument.set(document, declarations);
  return declarations;
}

/**
 * True when the unqualified word resolves to an entity/common declaration in
 * the reference's scope, so built-in static docs must not answer. Delegates to
 * Cedar's position-dependent name resolution (current namespace before root,
 * per reference kind) over the edited document's and the resolved model's
 * declarations (the model includes linked schemas when supplied).
 */
function hasShadowingTypeDeclaration(
  text: string,
  document: CedarDocument,
  name: string,
  namespace: string,
  scope: SchemaReferenceScope,
  resolvedModel: CedarSchemaModel | null,
): boolean {
  const declared = declaredNamesFor(text, document);
  const linked = resolvedModel ? schemaTypeNameLookupFromModel(resolvedModel) : undefined;
  const lookup: SchemaTypeNameLookup = linked
    ? {
        entities: [...declared.entities, ...linked.entities],
        commonTypes: [...declared.commonTypes, ...linked.commonTypes],
      }
    : declared;
  // Direct `context:` types only accept common types, but Cedar's name
  // resolution priority (common > entity > primitive) means a same-named
  // entity declaration still shadows a built-in name there. Use type-scope
  // lookup for shadow detection so built-in docs are not shown for a name
  // that resolves to an entity (the schema is invalid in that position).
  const shadowScope: SchemaReferenceScope = scope === 'context' ? 'type' : scope;
  return resolveSchemaTypeName(lookup, name, namespace, shadowScope) !== undefined;
}

type WrittenReferenceQualification = 'unqualified' | 'builtin' | 'foreign';

interface ReferenceAtOffset {
  path: CedarNode[];
  reference: CedarNode | undefined;
}

/** The CST path and type/entity reference node under the cursor, if any. */
function referenceAtOffset(document: CedarDocument, offset: number): ReferenceAtOffset {
  const path = nodePathAtOffset(document.root, offset);
  return { path, reference: deepestNodeOfKind(path, ['entityRef', 'typeRef']) };
}

/**
 * Classifies a reference by its written namespace qualification: bare
 * (`String`), explicitly built-in (`__cedar::String`), or under any other
 * (foreign) namespace (`App::String`). Non-reference positions are bare.
 */
function writtenReferenceQualification(
  reference: CedarNode | undefined,
): WrittenReferenceQualification {
  const writtenName = reference?.attrs?.name ?? reference?.attrs?.entityType;
  if (typeof writtenName !== 'string' || !writtenName.includes('::')) return 'unqualified';
  return writtenName.startsWith(`${BUILTIN_NAMESPACE}::`) ? 'builtin' : 'foreign';
}

/**
 * True when static built-in/keyword docs may answer a type-reference hover.
 * Entity-only positions (`appliesTo` principal/resource, entity `in`) never
 * resolve built-in or extension types; foreign-qualified references must not
 * fall back to docs for their bare final segment; declarations in the edited
 * document or in linked schemas can shadow built-in types, and unresolved
 * linked schemas suppress static docs because they cannot be ruled out. An
 * explicit `__cedar::` reference always names the built-in type.
 */
function staticTypeHoverAllowed(
  text: string,
  document: CedarDocument,
  word: string,
  target: ReferenceAtOffset,
  hasLinkedSchemas: boolean,
  resolvedModel: CedarSchemaModel | null,
): boolean {
  const { path, reference } = target;
  // Entity-only positions (`appliesTo` principal/resource, entity `in`) never
  // resolve built-in or extension types; only declared entity types.
  if (reference?.kind === 'entityRef') return false;
  // A dangling `::` makes the written word a namespace prefix (`String::`,
  // `__cedar::String::`), not a bare type reference, so built-in docs must not
  // answer. Symbol hover resolves the prefix against the schema model.
  if (reference && nodeEndsWithTrailingScope(document, reference)) return false;
  const qualification = writtenReferenceQualification(reference);
  if (qualification === 'foreign') return false;
  // An explicit `__cedar::` reference always names the built-in type.
  if (qualification === 'builtin') return true;
  // Linked schemas can declare names that shadow built-in types; when their
  // model could not be resolved we cannot rule that out, so static docs are
  // suppressed rather than showing misleading built-in documentation.
  if (hasLinkedSchemas && !resolvedModel) return false;
  if (
    hasShadowingTypeDeclaration(
      text,
      document,
      word,
      namespaceFromPath(path),
      classifySchemaReferenceScope(path),
      resolvedModel,
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Static built-in type hover that can answer without loading the schema model.
 * Returns `undefined` when the model must be consulted: not a built-in type
 * label, an entity-only reference, a reference into another namespace that a
 * symbol could resolve, a linked schema that could shadow the built-in type,
 * or a declaration that could shadow the built-in type. Returns `null` when
 * static docs should answer but none exist.
 */
function unshadowedBuiltinTypeHover(
  text: string,
  document: CedarDocument,
  word: string,
  target: ReferenceAtOffset,
  hasLinkedSchemas: boolean,
  staticHover: () => languages.Hover | null,
): languages.Hover | null | undefined {
  if (!BUILTIN_TYPE_LABELS.has(word)) return undefined;
  if (!staticTypeHoverAllowed(text, document, word, target, hasLinkedSchemas, null)) {
    return undefined;
  }
  return staticHover();
}

/**
 * Registers Cedar schema-language completion and hover. Editing a schema cannot
 * use the old schema as its own source of truth, so completion is syntactic
 * (keywords/types/declared names) and hover resolves CST symbols before static
 * keyword/type fallbacks.
 */
export function ensureCedarSchemaIntelligenceRegistered(monaco: MonacoApi): void {
  if (schemaProvidersRegistered.has(monaco)) return;
  schemaProvidersRegistered.add(monaco);

  monaco.languages.registerCompletionItemProvider('cedarschema', {
    triggerCharacters: [':', '[', '"', '@', '(', '=', '<', '{'],
    async provideCompletionItems(model, position, _context, token) {
      const binding = getModelBinding(model);
      if (binding && !binding.isEnabled()) return { suggestions: [] };
      if (token?.isCancellationRequested) return { suggestions: [] };
      const text = model.getValue();
      const versionId = model.getVersionId();
      const offset = model.getOffsetAt(position);
      const range = completionRange(model, position);
      const linkedSchemas = binding?.getLinkedSchemas?.() ?? [];
      let linkedModel: CedarSchemaModel | null = null;
      const registry = binding?.getSchemaRegistry?.();
      if (registry && linkedSchemas.length > 0) {
        const current = { type: 'cedarFormat' as const, value: text };
        const resolution = await resolveLinkedSchemaModel(registry, current, linkedSchemas, {
          token,
        });
        if (resolution.cancelled || token?.isCancellationRequested) return { suggestions: [] };
        linkedModel = resolution.model;
      }
      if (token?.isCancellationRequested || isStaleModel(model, versionId, text)) {
        return { suggestions: [] };
      }
      return {
        suggestions: buildSchemaCompletions(
          text,
          offset,
          range,
          monaco.languages.CompletionItemKind,
          linkedModel,
        ),
      };
    },
  });

  monaco.languages.registerHoverProvider('cedarschema', {
    async provideHover(model, position, token) {
      const binding = getModelBinding(model);
      if (binding && !binding.isEnabled()) return null;
      if (token?.isCancellationRequested) return null;
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      const text = model.getValue();
      const versionId = model.getVersionId();
      const offset = model.getOffsetAt(position);
      const linkedSchemas = binding?.getLinkedSchemas?.() ?? [];
      const document = parseSchema(text);
      const targetClass = classifySchemaHoverTarget(text, offset, word.word, document);
      if (targetClass === 'none') return null;

      const staticHover = (): languages.Hover | null =>
        buildSchemaHover(
          word.word,
          position.lineNumber,
          word.startColumn,
          word.endColumn,
          text,
          offset,
          document,
        );

      // Static docs answer real keyword/type positions; symbol targets always
      // get the CST-resolved hover first so keyword-named attributes and
      // shadowed primitive/extension names show the right target. Annotation
      // names are classified `none` above and never reach model resolution.
      if (targetClass === 'keyword') return staticHover();

      // Built-in type labels cannot resolve to a symbol unless a declaration
      // shadows them or the reference points at another namespace; avoid the
      // worker round-trip (and cancellation drop) in the common case.
      const referenceTarget =
        targetClass === 'type-reference' ? referenceAtOffset(document, offset) : undefined;
      if (referenceTarget) {
        const builtinHover = unshadowedBuiltinTypeHover(
          text,
          document,
          word.word,
          referenceTarget,
          linkedSchemas.length > 0,
          staticHover,
        );
        if (builtinHover !== undefined) return builtinHover;
      }

      const target = {
        offset,
        word: word.word,
        lineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };

      const resolution = await resolveHoverModel(
        model,
        binding,
        linkedSchemas,
        text,
        versionId,
        token,
      );
      if (resolution.status === 'cancelled' || resolution.status === 'stale') return null;
      const symbolHover =
        resolution.status === 'ok'
          ? buildSchemaSymbolHover(resolution.model, text, target, document)
          : null;
      if (symbolHover) return symbolHover;

      if (referenceTarget) {
        // Reuse the shadow-aware guard so an unavailable model cannot fall
        // through to built-in docs for a shadowed name.
        return staticTypeHoverAllowed(
          text,
          document,
          word.word,
          referenceTarget,
          linkedSchemas.length > 0,
          resolution.status === 'ok' ? resolution.model : null,
        )
          ? staticHover()
          : null;
      }
      return null;
    },
  });
}
