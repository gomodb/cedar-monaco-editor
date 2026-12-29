import {
  convertErrors,
  errorMessage,
  firstLineDiagnostics,
  notInitializedDiagnostics,
  prefixSchemaMessage,
  schemaErrorsToDiagnostics,
  schemaThrowDiagnostics,
} from '../core/schema-diagnostics.js';
import type { CedarEditorDiagnostic, SchemaInput } from '../types.js';
import type {
  CedarWorkerRequest,
  DescribeSchemaRequest,
  DescribeSchemaResponse,
  FormatPolicyRequest,
  FormatPolicyResponse,
  InitResponse,
  LinkSchemasRequest,
  SchemaCompletenessRequest,
  ValidateJsonRequest,
  ValidateJsonResponse,
  ValidatePolicyRequest,
  ValidatePolicyResponse,
  ValidateSchemaRequest,
  ValidateSchemaResponse,
} from './cedar.protocol.js';
import {
  handleLinkSchemas,
  handleSchemaCompleteness,
  hasSingleCedarInput,
  resolveAndCheckSchemas,
  resolvePolicySchemas,
  setSchemaLinkingWasm,
  validateJsonContent,
  validateJsonEntitiesContent,
  validateJsonSchemaContent,
} from './schema-linking.js';

type CedarWasm = typeof import('@cedar-policy/cedar-wasm/web');
type Context = import('@cedar-policy/cedar-wasm/web').Context;

export interface WorkerContext {
  onmessage: ((event: MessageEvent<CedarWorkerRequest>) => void) | null;
  postMessage(message: unknown): void;
}

/**
 * Resolves the worker global scope only when the module really runs inside a
 * worker. `typeof self` is also defined on windows and in jsdom, where
 * installing `self.onmessage` would clobber page-level listeners; a real worker
 * scope is an instance of `WorkerGlobalScope`. Importing this module outside a
 * worker (for example from unit tests) therefore leaves existing `self`
 * handlers untouched; `bindWorkerMessageHandler` remains available for explicit
 * binding.
 */
function resolveWorkerContext(): WorkerContext | undefined {
  const { WorkerGlobalScope: WorkerScope, self: candidate } = globalThis as unknown as {
    WorkerGlobalScope?: unknown;
    self?: unknown;
  };
  if (typeof WorkerScope !== 'function' || candidate === undefined || candidate === null) {
    return undefined;
  }
  return candidate instanceof WorkerScope ? (candidate as WorkerContext) : undefined;
}

const workerContext = resolveWorkerContext();

let cedarWasm: CedarWasm | null = null;

/**
 * Validates a policy. When a schema is supplied (including a single schema),
 * schema resolution and parsing run first: schema errors are reported at 1:1
 * with a `Schema:` prefix instead of being mapped onto policy coordinates, and
 * content parsing/validation is skipped. Linked-schema link failures still map
 * onto matching policy references through `mapLinkDiagnostics`.
 */
export function handlePolicyValidate(
  msg: ValidatePolicyRequest,
  wasm: CedarWasm | null = cedarWasm,
): ValidatePolicyResponse {
  if (!wasm) {
    return {
      type: 'validate-policy-response',
      id: msg.id,
      diagnostics: notInitializedDiagnostics(),
    };
  }
  try {
    const hasSchema = msg.schema !== undefined || (msg.linkedSchemas?.length ?? 0) > 0;
    let schema: import('@cedar-policy/cedar-wasm').Schema | undefined;
    if (hasSchema) {
      const checked = resolveAndCheckSchemas(msg.schema, msg.linkedSchemas, msg.content, wasm);
      if (checked.diagnostics) {
        return {
          type: 'validate-policy-response',
          id: msg.id,
          diagnostics: checked.diagnostics,
        };
      }
      schema = checked.schema;
    }

    const parseResult = wasm.checkParsePolicySet({ staticPolicies: msg.content });
    if (parseResult.type === 'failure') {
      return {
        type: 'validate-policy-response',
        id: msg.id,
        diagnostics: convertErrors(parseResult.errors, msg.content),
      };
    }

    if (schema !== undefined) {
      let valResult: ReturnType<CedarWasm['validate']>;
      try {
        valResult = wasm.validate({
          schema,
          policies: { staticPolicies: msg.content },
        });
      } catch (error) {
        return {
          type: 'validate-policy-response',
          id: msg.id,
          diagnostics: schemaThrowDiagnostics(error),
        };
      }
      if (valResult.type === 'failure') {
        // Schema was parse-checked first, so a validate failure is schema-side
        // rather than policy content; never map it onto policy coordinates.
        return {
          type: 'validate-policy-response',
          id: msg.id,
          diagnostics: schemaErrorsToDiagnostics(valResult.errors),
        };
      }
      if (valResult.validationErrors.length > 0) {
        return {
          type: 'validate-policy-response',
          id: msg.id,
          diagnostics: convertErrors(
            valResult.validationErrors.map((validationError) => validationError.error),
            msg.content,
          ),
        };
      }
    }

    return { type: 'validate-policy-response', id: msg.id, diagnostics: [] };
  } catch (error) {
    return {
      type: 'validate-policy-response',
      id: msg.id,
      diagnostics: firstLineDiagnostics(errorMessage(error)),
    };
  }
}

export function handlePolicyFormat(
  msg: FormatPolicyRequest,
  wasm: CedarWasm | null = cedarWasm,
): FormatPolicyResponse {
  if (!wasm) {
    return { type: 'format-policy-response', id: msg.id, formatted: null };
  }
  try {
    const result = wasm.formatPolicies({
      policyText: msg.content,
      lineWidth: 80,
      indentWidth: 2,
    });
    return {
      type: 'format-policy-response',
      id: msg.id,
      formatted: result.type === 'success' ? result.formatted_policy : null,
    };
  } catch {
    return { type: 'format-policy-response', id: msg.id, formatted: null };
  }
}

export function handleSchemaValidate(
  msg: ValidateSchemaRequest,
  wasm: CedarWasm | null = cedarWasm,
): ValidateSchemaResponse {
  if (!wasm) {
    return {
      type: 'validate-schema-response',
      id: msg.id,
      diagnostics: notInitializedDiagnostics(),
    };
  }
  try {
    const result = wasm.checkParseSchema(msg.content);
    return {
      type: 'validate-schema-response',
      id: msg.id,
      diagnostics: result.type === 'failure' ? convertErrors(result.errors, msg.content) : [],
    };
  } catch (error) {
    return {
      type: 'validate-schema-response',
      id: msg.id,
      diagnostics: firstLineDiagnostics(errorMessage(error)),
    };
  }
}

/**
 * JSON context validation. Shares the schema/parse/check/convert scaffold with
 * JSON entities validation; schema errors gate content validation and never
 * land on context coordinates.
 */
function validateJsonContext(
  content: string,
  schemaInput: SchemaInput | undefined,
  action: { type: string; id: string } | undefined,
  linkedSchemas: SchemaInput[] | undefined,
  wasm: CedarWasm,
): CedarEditorDiagnostic[] {
  const actionUid = action ? { __entity: action } : undefined;
  return validateJsonContent(content, schemaInput, linkedSchemas, wasm, (context, schema) =>
    wasm.checkParseContext({
      context: context as Context,
      schema,
      action: actionUid,
    }),
  );
}

export function handleJsonValidate(
  msg: ValidateJsonRequest,
  wasm: CedarWasm | null = cedarWasm,
): ValidateJsonResponse {
  if (!wasm) {
    return {
      type: 'validate-json-response',
      id: msg.id,
      diagnostics: notInitializedDiagnostics(),
    };
  }
  try {
    let diagnostics: CedarEditorDiagnostic[] = [];
    switch (msg.mode.type) {
      case 'json':
        diagnostics = [];
        break;
      case 'schema':
        diagnostics = validateJsonSchemaContent(msg.content, wasm);
        break;
      case 'entities':
        diagnostics = validateJsonEntitiesContent(msg.content, msg.schema, msg.linkedSchemas, wasm);
        break;
      case 'context': {
        const action =
          'actionType' in msg.mode.action
            ? { type: msg.mode.action.actionType, id: msg.mode.action.id }
            : msg.mode.action;
        diagnostics = validateJsonContext(msg.content, msg.schema, action, msg.linkedSchemas, wasm);
        break;
      }
    }
    return { type: 'validate-json-response', id: msg.id, diagnostics };
  } catch (error) {
    return {
      type: 'validate-json-response',
      id: msg.id,
      diagnostics: firstLineDiagnostics(errorMessage(error)),
    };
  }
}

/**
 * Describes a schema for the editor model. Cedar-format text is converted with
 * `schemaToJsonWithResolvedTypes` so primitive/extension/`memberOf` references
 * keep their resolved types; JSON schema objects keep `schemaToJson`.
 */
export function handleDescribeSchema(
  msg: DescribeSchemaRequest,
  wasm: CedarWasm | null = cedarWasm,
): DescribeSchemaResponse {
  if (!wasm) {
    return {
      type: 'describe-schema-response',
      id: msg.id,
      error: 'Cedar wasm not initialized',
    };
  }
  try {
    // A resolution throw is handled by the outer catch with the same prefixed
    // error shape as every other describe failure.
    const resolved = resolvePolicySchemas(msg.schema, msg.linkedSchemas, wasm);
    if (resolved.diagnostics) {
      return {
        type: 'describe-schema-response',
        id: msg.id,
        error: resolved.diagnostics.map((diagnostic) => diagnostic.message).join('; '),
      };
    }
    if (resolved.schema === undefined) {
      return {
        type: 'describe-schema-response',
        id: msg.id,
        error: 'No schema provided',
      };
    }
    const result =
      hasSingleCedarInput(msg.schema, msg.linkedSchemas) && typeof resolved.schema === 'string'
        ? wasm.schemaToJsonWithResolvedTypes(resolved.schema)
        : wasm.schemaToJson(resolved.schema);
    if (result.type === 'success') {
      return {
        type: 'describe-schema-response',
        id: msg.id,
        schema: result.json as Record<string, unknown>,
      };
    }
    return {
      type: 'describe-schema-response',
      id: msg.id,
      error: result.errors.map((error) => error.message).join('; '),
    };
  } catch (error) {
    return {
      type: 'describe-schema-response',
      id: msg.id,
      error: prefixSchemaMessage(errorMessage(error)),
    };
  }
}

export async function handleWorkerMessage(
  event: MessageEvent<CedarWorkerRequest>,
  context: WorkerContext | undefined = workerContext,
): Promise<void> {
  const msg = event.data;
  const post = (response: unknown) => context?.postMessage(response);

  if (msg.type === 'init') {
    try {
      const cedar = await import('@cedar-policy/cedar-wasm/web');
      await cedar.default();
      cedarWasm = cedar;
      setSchemaLinkingWasm(cedar);
      const response: InitResponse = {
        type: 'init-response',
        ready: true,
        version: cedar.getCedarVersion(),
      };
      post(response);
    } catch (error) {
      const response: InitResponse = {
        type: 'init-response',
        ready: false,
        version: '',
        error: error instanceof Error ? error.message : String(error),
      };
      post(response);
    }
    return;
  }

  if (msg.type === 'validate-policy') {
    post(handlePolicyValidate(msg, cedarWasm));
  } else if (msg.type === 'format-policy') {
    post(handlePolicyFormat(msg, cedarWasm));
  } else if (msg.type === 'validate-schema') {
    post(handleSchemaValidate(msg, cedarWasm));
  } else if (msg.type === 'validate-json') {
    post(handleJsonValidate(msg, cedarWasm));
  } else if (msg.type === 'describe-schema') {
    post(handleDescribeSchema(msg, cedarWasm));
  } else if (msg.type === 'link-schemas') {
    post(handleLinkSchemas(cedarWasm, msg as LinkSchemasRequest));
  } else if (msg.type === 'schema-completeness') {
    post(handleSchemaCompleteness(cedarWasm, msg as SchemaCompletenessRequest));
  }
}

/**
 * Installs the worker message listener. The handler is async and may reject
 * outside its per-type branches (malformed message data, a `postMessage`
 * DataCloneError); logging with `errorMessage` keeps those failures observable
 * instead of surfacing as unhandled rejections while clients wait for timeout.
 */
export function bindWorkerMessageHandler(context: WorkerContext | undefined = workerContext): void {
  if (!context) return;
  context.onmessage = (event: MessageEvent<CedarWorkerRequest>) => {
    void handleWorkerMessage(event, context).catch((error) => {
      console.error('Cedar worker message handling failed:', errorMessage(error));
    });
  };
}

bindWorkerMessageHandler();
