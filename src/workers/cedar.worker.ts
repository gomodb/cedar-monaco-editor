import { mapLinkDiagnostics } from '../core/link-issues.js';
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
  resolveJsonSchemas,
  resolvePolicySchemas,
  setSchemaLinkingWasm,
} from './schema-linking.js';

type CedarWasm = typeof import('@cedar-policy/cedar-wasm/web');

// Worker global scope — postMessage and onmessage are available globally.
const ctx = self as unknown as {
  onmessage: ((event: MessageEvent<CedarWorkerRequest>) => void) | null;
  postMessage(message: unknown): void;
};

let cedarWasm: CedarWasm | null = null;

function offsetToPosition(text: string, offset: number): { lineNumber: number; column: number } {
  let line = 1;
  let col = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { lineNumber: line, column: col };
}

function convertErrors(
  errors: Array<{ message: string; sourceLocations?: Array<{ start: number; end: number }> }>,
  content: string,
): CedarEditorDiagnostic[] {
  return errors.map((err) => {
    const loc = err.sourceLocations?.[0];
    if (loc) {
      const start = offsetToPosition(content, loc.start);
      const end = offsetToPosition(content, loc.end);
      return {
        message: err.message,
        severity: 'error',
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      };
    }
    return {
      message: err.message,
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    };
  });
}

function firstLineError(message: string): CedarEditorDiagnostic[] {
  return [
    {
      message,
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    },
  ];
}

function parseJsonDiagnostic(error: unknown): CedarEditorDiagnostic[] {
  return firstLineError(error instanceof Error ? error.message : String(error));
}

function notInitializedDiagnostics(): CedarEditorDiagnostic[] {
  return firstLineError('Cedar wasm not initialized');
}

function handlePolicyValidate(msg: ValidatePolicyRequest): ValidatePolicyResponse {
  if (!cedarWasm) {
    return {
      type: 'validate-policy-response',
      id: msg.id,
      diagnostics: notInitializedDiagnostics(),
    };
  }
  try {
    const parseResult = cedarWasm.checkParsePolicySet({ staticPolicies: msg.content });
    if (parseResult.type === 'failure') {
      return {
        type: 'validate-policy-response',
        id: msg.id,
        diagnostics: convertErrors(parseResult.errors, msg.content),
      };
    }

    if (msg.schema || (msg.linkedSchemas && msg.linkedSchemas.length > 0)) {
      const resolved = resolvePolicySchemas(msg.schema, msg.linkedSchemas);
      if (resolved.diagnostics) {
        return {
          type: 'validate-policy-response',
          id: msg.id,
          diagnostics: mapLinkDiagnostics(resolved.diagnostics, resolved.issues, msg.content),
        };
      }
      if (!resolved.schema) {
        return { type: 'validate-policy-response', id: msg.id, diagnostics: [] };
      }
      const valResult = cedarWasm.validate({
        schema: resolved.schema,
        policies: { staticPolicies: msg.content },
      });
      if (valResult.type === 'failure') {
        return {
          type: 'validate-policy-response',
          id: msg.id,
          diagnostics: convertErrors(valResult.errors, msg.content),
        };
      }
      if (valResult.validationErrors.length > 0) {
        const diagnostics = valResult.validationErrors.map((ve) => {
          const loc = ve.error.sourceLocations?.[0];
          const help = ve.error.help ? `, ${ve.error.help}` : '';
          const message = ve.error.message + help;
          if (loc) {
            const start = offsetToPosition(msg.content, loc.start);
            const end = offsetToPosition(msg.content, loc.end);
            return {
              message,
              severity: 'error' as const,
              startLineNumber: start.lineNumber,
              startColumn: start.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            };
          }
          return {
            message,
            severity: 'error' as const,
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 1,
          };
        });
        return { type: 'validate-policy-response', id: msg.id, diagnostics };
      }
    }

    return { type: 'validate-policy-response', id: msg.id, diagnostics: [] };
  } catch (error) {
    return {
      type: 'validate-policy-response',
      id: msg.id,
      diagnostics: firstLineError(String(error)),
    };
  }
}

function handlePolicyFormat(msg: FormatPolicyRequest): FormatPolicyResponse {
  if (!cedarWasm) {
    return { type: 'format-policy-response', id: msg.id, formatted: null };
  }
  try {
    const result = cedarWasm.formatPolicies({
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

function handleSchemaValidate(msg: ValidateSchemaRequest): ValidateSchemaResponse {
  if (!cedarWasm) {
    return {
      type: 'validate-schema-response',
      id: msg.id,
      diagnostics: notInitializedDiagnostics(),
    };
  }
  try {
    const result = cedarWasm.checkParseSchema(msg.content);
    return {
      type: 'validate-schema-response',
      id: msg.id,
      diagnostics: result.type === 'failure' ? convertErrors(result.errors, msg.content) : [],
    };
  } catch (error) {
    return {
      type: 'validate-schema-response',
      id: msg.id,
      diagnostics: firstLineError(String(error)),
    };
  }
}

function validateJsonSchema(content: string): CedarEditorDiagnostic[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    return parseJsonDiagnostic(error);
  }
  const result = cedarWasm!.checkParseSchema(
    parsed as import('@cedar-policy/cedar-wasm').SchemaJson<string>,
  );
  return result.type === 'success' ? [] : convertErrors(result.errors, content);
}

function validateJsonEntities(
  content: string,
  schema?: SchemaInput,
  linkedSchemas?: SchemaInput[],
): CedarEditorDiagnostic[] {
  const entities = JSON.parse(content);
  const resolved = resolveJsonSchemas(schema, linkedSchemas);
  if (resolved.diagnostics) {
    return mapLinkDiagnostics(resolved.diagnostics, resolved.issues, content);
  }
  const result = cedarWasm!.checkParseEntities({ entities, schema: resolved.schema });
  return result.type === 'success' ? [] : convertErrors(result.errors, content);
}

function validateJsonContext(
  content: string,
  schema?: SchemaInput,
  action?: { type: string; id: string },
  linkedSchemas?: SchemaInput[],
): CedarEditorDiagnostic[] {
  const context = JSON.parse(content);
  const actionUid = action ? { __entity: action } : undefined;
  const resolved = resolveJsonSchemas(schema, linkedSchemas);
  if (resolved.diagnostics) {
    return mapLinkDiagnostics(resolved.diagnostics, resolved.issues, content);
  }
  const result = cedarWasm!.checkParseContext({
    context,
    schema: resolved.schema,
    action: actionUid,
  });
  return result.type === 'success' ? [] : convertErrors(result.errors, content);
}

function handleJsonValidate(msg: ValidateJsonRequest): ValidateJsonResponse {
  if (!cedarWasm) {
    return { type: 'validate-json-response', id: msg.id, diagnostics: notInitializedDiagnostics() };
  }
  try {
    let diagnostics: CedarEditorDiagnostic[] = [];
    switch (msg.mode.type) {
      case 'json':
        diagnostics = [];
        break;
      case 'schema':
        diagnostics = validateJsonSchema(msg.content);
        break;
      case 'entities':
        diagnostics = validateJsonEntities(msg.content, msg.schema, msg.linkedSchemas);
        break;
      case 'context':
        {
          const action =
            'actionType' in msg.mode.action
              ? { type: msg.mode.action.actionType, id: msg.mode.action.id }
              : msg.mode.action;
          diagnostics = validateJsonContext(msg.content, msg.schema, action, msg.linkedSchemas);
        }
        break;
    }
    return { type: 'validate-json-response', id: msg.id, diagnostics };
  } catch (error) {
    return { type: 'validate-json-response', id: msg.id, diagnostics: parseJsonDiagnostic(error) };
  }
}

function handleDescribeSchema(msg: DescribeSchemaRequest): DescribeSchemaResponse {
  if (!cedarWasm) {
    return {
      type: 'describe-schema-response',
      id: msg.id,
      error: 'Cedar wasm not initialized',
    };
  }
  try {
    const resolved = resolvePolicySchemas(msg.schema, msg.linkedSchemas);
    if (resolved.diagnostics) {
      return {
        type: 'describe-schema-response',
        id: msg.id,
        error: resolved.diagnostics.map((diagnostic) => diagnostic.message).join('; '),
      };
    }
    if (!resolved.schema) {
      return {
        type: 'describe-schema-response',
        id: msg.id,
        error: 'No schema provided',
      };
    }
    const result = cedarWasm.schemaToJson(resolved.schema);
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
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

ctx.onmessage = async (event: MessageEvent<CedarWorkerRequest>) => {
  const msg = event.data;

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
      ctx.postMessage(response);
    } catch (error) {
      const response: InitResponse = {
        type: 'init-response',
        ready: false,
        version: '',
        error: error instanceof Error ? error.message : String(error),
      };
      ctx.postMessage(response);
    }
    return;
  }

  if (msg.type === 'validate-policy') {
    ctx.postMessage(handlePolicyValidate(msg));
  } else if (msg.type === 'format-policy') {
    ctx.postMessage(handlePolicyFormat(msg));
  } else if (msg.type === 'validate-schema') {
    ctx.postMessage(handleSchemaValidate(msg));
  } else if (msg.type === 'validate-json') {
    ctx.postMessage(handleJsonValidate(msg));
  } else if (msg.type === 'describe-schema') {
    ctx.postMessage(handleDescribeSchema(msg));
  } else if (msg.type === 'link-schemas') {
    ctx.postMessage(handleLinkSchemas(cedarWasm, msg as LinkSchemasRequest));
  } else if (msg.type === 'schema-completeness') {
    ctx.postMessage(handleSchemaCompleteness(cedarWasm, msg as SchemaCompletenessRequest));
  }
};
