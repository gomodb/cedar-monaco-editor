import cedarWasmNode from '@cedar-policy/cedar-wasm/nodejs';
import type { editor } from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';

import { lexCedar } from '../core/cedar/index.js';
import { CedarClient, clientForService } from '../core/cedar-client.js';
import {
  applyQuickFixEdits,
  buildCedarQuickFixes,
  ensureCedarQuickFixesRegistered,
  type QuickFixTextEdit,
} from '../languages/cedar-quick-fixes.js';
import { buildJsonQuickFixes } from '../languages/json-quick-fixes.js';
import { ensureJsonQuickFixesRegistered } from '../languages/json-quick-fixes-provider.js';
import {
  bindQuickFixes,
  countBlockingQuickFixErrors,
  quickFixImprovesDiagnostics,
} from '../languages/quick-fix-shared.js';
import type {
  CedarEditorDiagnostic,
  CedarJsonEditorMode,
  MonacoApi,
  SchemaInput,
} from '../types.js';
import { handleJsonValidate, handlePolicyValidate } from '../workers/cedar.worker.js';
import { CedarWorkerService } from '../workers/cedar-service.js';

// Count lexer work in candidate generation while still delegating to the real lexer.
vi.mock('../core/cedar/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/cedar/index.js')>();
  return { ...actual, lexCedar: vi.fn(actual.lexCedar) };
});

function diagnostic(
  text: string,
  symbol: string,
  message: string,
  extra: Partial<CedarEditorDiagnostic> = {},
): CedarEditorDiagnostic {
  const start = text.indexOf(symbol);
  expect(start).toBeGreaterThanOrEqual(0);
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: start + 1,
    endLineNumber: 1,
    endColumn: start + symbol.length + 1,
    ...extra,
  };
}

function endDiagnostic(text: string, message: string): CedarEditorDiagnostic {
  const end = text.trimEnd().length;
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: end + 1,
    endLineNumber: 1,
    endColumn: end + 1,
  };
}

function offsetDiagnostic(text: string, offset: number, message: string): CedarEditorDiagnostic {
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: offset + 1,
    endLineNumber: 1,
    endColumn: offset + 1,
  };
}

function spanDiagnostic(start: number, length: number, message: string): CedarEditorDiagnostic {
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: start + 1,
    endLineNumber: 1,
    endColumn: start + length + 1,
  };
}

function applyFix(text: string, edits: QuickFixTextEdit[]): string {
  return applyQuickFixEdits(text, edits);
}

const oracleWasm = cedarWasmNode as unknown as NonNullable<
  Parameters<typeof handlePolicyValidate>[1]
>;

const ORACLE_META_ATTRIBUTES = {
  foo: { type: 'Long' },
  leaf: { type: 'Long' },
  items: { type: 'Long' },
  'x.y': { type: 'Record', attributes: { leaf: { type: 'Long' } } },
  'a"b': { type: 'Long' },
  'c\\d': { type: 'Long' },
};
const ORACLE_ENTITY_ATTRIBUTES = {
  foo: { type: 'Long' },
  meta: { type: 'Record', attributes: ORACLE_META_ATTRIBUTES },
  address: { type: 'Entity', name: 'App::Address' },
  srcIp: { type: 'ipaddr' },
  dt: { type: 'datetime' },
};

/** Cedar JSON schema used as the oracle for policy quick-fix candidates. */
const ORACLE_SCHEMA = {
  App: {
    entityTypes: {
      User: { shape: { type: 'Record', attributes: ORACLE_ENTITY_ATTRIBUTES } },
      Address: {
        shape: {
          type: 'Record',
          attributes: {
            // Record so replacing repeated `cty` segments can produce a valid chain.
            city: { type: 'Record', attributes: { city: { type: 'String' } } },
          },
        },
      },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['User'],
          context: { type: 'Record', attributes: ORACLE_ENTITY_ATTRIBUTES },
        },
      },
    },
  },
};

function oraclePolicyDiagnostics(
  text: string,
  schema: Record<string, unknown> = ORACLE_SCHEMA,
): CedarEditorDiagnostic[] {
  return handlePolicyValidate(
    {
      type: 'validate-policy',
      id: 1,
      content: text,
      schema: JSON.stringify(schema),
    },
    oracleWasm,
  ).diagnostics;
}

function validatesClean(policy: string, schema: Record<string, unknown> = ORACLE_SCHEMA): boolean {
  const result = cedarWasmNode.validate({
    schema: schema as never,
    policies: { staticPolicies: policy },
  });
  return result.type === 'success' && result.validationErrors.length === 0;
}

/**
 * Runs real cedar-wasm diagnostics through `buildCedarQuickFixes`, checks that
 * one candidate equals `expected`, and verifies that candidate with the oracle.
 */
function expectOracleFix(text: string, expected: string): string[] {
  return expectOracleFixForSchema(ORACLE_SCHEMA, text, expected);
}

/** Like `expectOracleFix`, but validates against a custom oracle schema. */
function expectOracleFixForSchema(
  schema: Record<string, unknown>,
  text: string,
  expected: string,
): string[] {
  const diagnostics = oraclePolicyDiagnostics(text, schema);
  expect(diagnostics).toHaveLength(1);
  const fixes = buildCedarQuickFixes(text, diagnostics);
  expect(fixes.length).toBeGreaterThan(0);
  const candidates = fixes.map((fix) => applyFix(text, fix.edits));
  expect(candidates).toContain(expected);
  expect(validatesClean(expected, schema)).toBe(true);
  return candidates;
}

const LINKED_ORACLE_SCHEMA = {
  App: {
    entityTypes: { User: {}, Team: {} },
    actions: {},
  },
};

type CapturedCodeActionProvider = {
  provideCodeActions: (model: editor.ITextModel) => Promise<{ actions: Array<{ title: string }> }>;
};

function createFakeMonaco(): {
  monaco: MonacoApi;
  providers: Map<string, CapturedCodeActionProvider>;
} {
  const providers = new Map<string, CapturedCodeActionProvider>();
  const monaco = {
    editor: {},
    languages: {
      registerCodeActionProvider: (language: string, provider: CapturedCodeActionProvider) => {
        providers.set(language, provider);
        return { dispose: () => {} };
      },
    },
  } as unknown as MonacoApi;
  return { monaco, providers };
}

function createFakeModel(text: string): editor.ITextModel {
  const lineStarts: number[] = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') lineStarts.push(index + 1);
  }
  return {
    uri: { toString: () => 'file:///quick-fix-test.cedar' },
    getVersionId: () => 1,
    getValue: () => text,
    getPositionAt: (offset: number) => {
      let line = 0;
      while (line + 1 < lineStarts.length && lineStarts[line + 1]! <= offset) line += 1;
      return { lineNumber: line + 1, column: offset - lineStarts[line]! + 1 };
    },
  } as unknown as editor.ITextModel;
}

interface QuickFixWorkerHandle {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminated: boolean;
  posted: Array<{ type: string; id?: number; schema?: unknown; linkedSchemas?: unknown }>;
  postMessage: (message: {
    type: string;
    id?: number;
    schema?: unknown;
    linkedSchemas?: unknown;
  }) => void;
  terminate: () => void;
}

/** Shared-client fake worker that can drop the first N link requests. */
function createQuickFixRig(
  options: { dropLinkRequests?: number; dropPolicyValidations?: number } = {},
) {
  let remainingLinkDrops = options.dropLinkRequests ?? 0;
  let remainingPolicyDrops = options.dropPolicyValidations ?? 0;
  const workers: QuickFixWorkerHandle[] = [];
  const client = new CedarClient({
    initTimeoutMs: 500,
    requestTimeoutMs: 25,
    workerFactory: () => {
      const worker: QuickFixWorkerHandle = {
        onmessage: null,
        onerror: null,
        terminated: false,
        posted: [],
        postMessage(message) {
          worker.posted.push(message);
          const reply = (data: unknown) =>
            queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent));
          if (message.type === 'init') {
            reply({ type: 'init-response', ready: true, version: '4.16.0' });
            return;
          }
          if (message.type === 'link-schemas') {
            if (remainingLinkDrops > 0) {
              remainingLinkDrops -= 1;
              return;
            }
            reply({
              type: 'link-schemas-response',
              id: message.id,
              schema: LINKED_ORACLE_SCHEMA,
              complete: true,
              externalEntityTypes: [],
              externalActions: [],
            });
            return;
          }
          if (message.type === 'describe-schema') {
            reply({ type: 'describe-schema-response', id: message.id, schema: {} });
            return;
          }
          if (message.type === 'validate-policy') {
            if (remainingPolicyDrops > 0) {
              remainingPolicyDrops -= 1;
              return;
            }
            reply({ type: 'validate-policy-response', id: message.id, diagnostics: [] });
            return;
          }
          if (message.type === 'validate-json') {
            reply({ type: 'validate-json-response', id: message.id, diagnostics: [] });
            return;
          }
          if (message.type === 'validate-schema') {
            reply({ type: 'validate-schema-response', id: message.id, diagnostics: [] });
          }
        },
        terminate() {
          worker.terminated = true;
        },
      };
      workers.push(worker);
      return worker as unknown as Worker;
    },
  });
  return { client, workers };
}

function bindQuickFixModel(options: {
  text: string;
  diagnostics: CedarEditorDiagnostic[];
  client: CedarClient;
  schema?: SchemaInput;
  linkedSchemas?: SchemaInput[];
  jsonMode?: CedarJsonEditorMode;
  /** Overrides the binding's `getJsonMode`; useful for counting lookups. */
  getJsonMode?: () => CedarJsonEditorMode | null;
  exposeClient?: boolean;
}): { model: editor.ITextModel; unbind: () => void } {
  const model = createFakeModel(options.text);
  const unbind = bindQuickFixes(model, {
    getState: () => ({ content: options.text, diagnostics: options.diagnostics }),
    getService: () => options.client.service,
    getSchema: () => options.schema,
    getLinkedSchemas: () => options.linkedSchemas,
    ...(options.exposeClient ? { getClient: () => options.client } : {}),
    isEnabled: () => true,
    getJsonMode: options.getJsonMode ?? (() => options.jsonMode ?? null),
  });
  return { model, unbind };
}

describe('Cedar quick fix candidates', () => {
  it('replaces schema-suggested entity and action typos', () => {
    const entityText = 'permit(principal is App::Usr, action, resource);';
    const entityFixes = buildCedarQuickFixes(entityText, [
      diagnostic(
        entityText,
        'App::Usr',
        'for policy `policy0`, unrecognized entity type `App::Usr`, did you mean `App::User`?',
      ),
    ]);
    expect(entityFixes).toHaveLength(1);
    expect(entityFixes[0].title).toBe('Replace `App::Usr` with `App::User`');
    expect(applyFix(entityText, entityFixes[0].edits)).toBe(
      'permit(principal is App::User, action, resource);',
    );

    const actionText = 'permit(principal, action == App::Action::"raed", resource);';
    const actionFixes = buildCedarQuickFixes(actionText, [
      diagnostic(
        actionText,
        'App::Action::"raed"',
        'for policy `policy0`, unrecognized action `App::Action::"raed"`, did you mean `App::Action::"read"`?',
      ),
    ]);
    expect(actionFixes).toHaveLength(1);
    expect(applyFix(actionText, actionFixes[0].edits)).toBe(
      'permit(principal, action == App::Action::"read", resource);',
    );
  });

  it('replaces only the attribute segment of a principal/context access', () => {
    const text = 'permit(principal, action, resource) when { principal.departmnt == "x" };';
    const fixes = buildCedarQuickFixes(text, [
      diagnostic(
        text,
        'principal.departmnt',
        'for policy `policy0`, attribute `departmnt` on entity type `App::User` not found, did you mean `department`?',
      ),
    ]);
    expect(fixes).toHaveLength(1);
    expect(fixes[0].title).toBe('Replace `departmnt` with `department`');
    expect(fixes[0].edits[0]).toEqual({
      start: text.indexOf('departmnt'),
      end: text.indexOf('departmnt') + 'departmnt'.length,
      text: 'department',
    });
    expect(applyFix(text, fixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.department == "x" };',
    );

    const contextText = 'permit(principal, action, resource) when { context.foo == "x" };';
    const contextFixes = buildCedarQuickFixes(contextText, [
      diagnostic(
        contextText,
        'context.foo',
        'for policy `policy0`, attribute `foo` in context for App::Action::"read" not found, did you mean `attrLong`?',
      ),
    ]);
    expect(applyFix(contextText, contextFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { context.attrLong == "x" };',
    );
  });

  it('fixes leaf-only attributes named like a root variable', () => {
    for (const root of ['principal', 'resource', 'action', 'context']) {
      const text = `permit(principal, action, resource) when { context.${root} == 1 };`;
      const leafStart = text.lastIndexOf(root);
      const suggestion = `${root}Name`;
      const fixes = buildCedarQuickFixes(text, [
        spanDiagnostic(
          leafStart,
          root.length,
          `for policy \`policy0\`, attribute \`${root}\` in context for App::Action::"read" not found, did you mean \`${suggestion}\`?`,
        ),
      ]);
      expect(fixes).toHaveLength(1);
      expect(fixes[0]!.title).toBe(`Replace \`${root}\` with \`${suggestion}\``);
      expect(applyFix(text, fixes[0]!.edits)).toBe(
        `permit(principal, action, resource) when { context.${suggestion} == 1 };`,
      );
    }

    // In a full path the leading root variable is still protected while the
    // leaf attribute of the same name is replaced.
    const nestedText =
      'permit(principal, action, resource) when { principal.address.principal == "x" };';
    const nestedPath = 'principal.address.principal';
    const nestedFixes = buildCedarQuickFixes(nestedText, [
      spanDiagnostic(
        nestedText.indexOf(nestedPath),
        nestedPath.length,
        'for policy `policy0`, attribute `principal` on entity type `App::Address` not found, did you mean `principalName`?',
      ),
    ]);
    expect(nestedFixes).toHaveLength(1);
    expect(applyFix(nestedText, nestedFixes[0]!.edits)).toBe(
      'permit(principal, action, resource) when { principal.address.principalName == "x" };',
    );
  });

  it('replaces only the leaf of a nested attribute path', () => {
    // Root `file_size` exists: the old behavior offered `context.file_size`,
    // which validates but silently changes which attribute the policy reads.
    const contextText =
      'permit(principal, action == App::Action::"read", resource) when { context.meta.photo.file_sizee == 1 };';
    const contextFixes = buildCedarQuickFixes(contextText, [
      diagnostic(
        contextText,
        'context.meta.photo.file_sizee',
        'for policy `policy0`, attribute `meta.photo.file_sizee` in context for App::Action::"read" not found, did you mean `file_size`?',
      ),
    ]);
    expect(contextFixes).toHaveLength(1);
    expect(contextFixes[0].title).toBe('Replace `file_sizee` with `file_size`');
    expect(applyFix(contextText, contextFixes[0].edits)).toBe(
      'permit(principal, action == App::Action::"read", resource) when { context.meta.photo.file_size == 1 };',
    );
    expect(applyFix(contextText, contextFixes[0].edits)).not.toContain('context.file_size');

    // If the diagnostic range covers only the leaf, replace the trailing leaf
    // at the end of the range without disturbing the path prefix.
    const leafRangeFixes = buildCedarQuickFixes(contextText, [
      diagnostic(
        contextText,
        'file_sizee',
        'for policy `policy0`, attribute `meta.photo.file_sizee` in context for App::Action::"read" not found, did you mean `file_size`?',
      ),
    ]);
    expect(leafRangeFixes).toHaveLength(1);
    expect(applyFix(contextText, leafRangeFixes[0].edits)).toBe(
      'permit(principal, action == App::Action::"read", resource) when { context.meta.photo.file_size == 1 };',
    );

    // Inline-record attribute path on an entity; root `name` exists too.
    const inlineText =
      'permit(principal, action, resource) when { principal.addr.street.namee == "x" };';
    const inlineFixes = buildCedarQuickFixes(inlineText, [
      diagnostic(
        inlineText,
        'principal.addr.street.namee',
        'for policy `policy0`, attribute `addr.street.namee` on entity type `App::User` not found, did you mean `name`?',
      ),
    ]);
    expect(inlineFixes).toHaveLength(1);
    expect(inlineFixes[0].title).toBe('Replace `namee` with `name`');
    expect(applyFix(inlineText, inlineFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.addr.street.name == "x" };',
    );

    // A typo in a middle segment reports only that prefix; replace the
    // failing segment, not the tail of the path.
    const middleText =
      'permit(principal, action, resource) when { context.meta.phoo.file_size == 1 };';
    const middleFixes = buildCedarQuickFixes(middleText, [
      diagnostic(
        middleText,
        'context.meta.phoo.file_size',
        'for policy `policy0`, attribute `meta.phoo` in context for App::Action::"read" not found, did you mean `photo`?',
      ),
    ]);
    expect(middleFixes).toHaveLength(1);
    expect(middleFixes[0].title).toBe('Replace `phoo` with `photo`');
    expect(applyFix(middleText, middleFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { context.meta.photo.file_size == 1 };',
    );

    // Entity-typed nested attributes report only the leaf.
    const typedText = 'permit(principal, action, resource) when { principal.address.cty == "x" };';
    const typedFixes = buildCedarQuickFixes(typedText, [
      diagnostic(
        typedText,
        'principal.address.cty',
        'for policy `policy0`, attribute `cty` on entity type `App::Address` not found, did you mean `city`?',
      ),
    ]);
    expect(typedFixes).toHaveLength(1);
    expect(typedFixes[0].title).toBe('Replace `cty` with `city`');
    expect(applyFix(typedText, typedFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.address.city == "x" };',
    );
  });

  it('replaces only the function or method name token in call typos', () => {
    const functionText = 'permit(principal, action, resource) when { ipp("127.0.0.1").isIpv4() };';
    const functionFixes = buildCedarQuickFixes(functionText, [
      diagnostic(
        functionText,
        'ipp("127.0.0.1").isIpv4()',
        'failed to parse policies from string: `ipp` is not a valid function, did you mean `ip`?',
      ),
    ]);
    expect(functionFixes).toHaveLength(1);
    expect(functionFixes[0].title).toBe('Replace `ipp` with `ip`');
    expect(functionFixes[0].edits[0]).toEqual({
      start: functionText.indexOf('ipp'),
      end: functionText.indexOf('ipp') + 'ipp'.length,
      text: 'ip',
    });
    expect(applyFix(functionText, functionFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { ip("127.0.0.1").isIpv4() };',
    );

    // The method name may sit in the middle of a longer chain.
    const methodText =
      'permit(principal, action, resource) when { principal.srcIp.isIPv4e().toDate() };';
    const methodFixes = buildCedarQuickFixes(methodText, [
      diagnostic(
        methodText,
        'principal.srcIp.isIPv4e().toDate()',
        'failed to parse policies from string: `isIPv4e` is not a valid method, did you mean `isIpv4`?',
      ),
    ]);
    expect(methodFixes).toHaveLength(1);
    expect(methodFixes[0].title).toBe('Replace `isIPv4e` with `isIpv4`');
    expect(applyFix(methodText, methodFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.srcIp.isIpv4().toDate() };',
    );

    // A call typo whose diagnostic range does not start with the reported
    // function name is not safely fixable by a simple replacement.
    const mismatchedText =
      'permit(principal, action, resource) when { principal.srcIp.isIpv4() && ipp("1.2.3.4") };';
    expect(
      buildCedarQuickFixes(mismatchedText, [
        diagnostic(
          mismatchedText,
          'principal.srcIp.isIpv4()',
          'failed to parse policies from string: `ipp` is not a valid function, did you mean `ip`?',
        ),
      ]),
    ).toEqual([]);
  });

  it('ignores method-name matches inside strings and comments in the diagnostic range', () => {
    const stringText =
      'permit(principal, action, resource) when { principal.srcIp.isIpv4e("x.isIpv4e()") };';
    const stringFixes = buildCedarQuickFixes(stringText, oraclePolicyDiagnostics(stringText));
    expect(stringFixes).toHaveLength(1);
    expect(stringFixes[0]?.title).toBe('Replace `isIpv4e` with `isIpv4`');
    expect(applyFix(stringText, stringFixes[0]!.edits)).toBe(
      'permit(principal, action, resource) when { principal.srcIp.isIpv4("x.isIpv4e()") };',
    );

    // A fake call in a line comment inside the call's diagnostic range is kept.
    const commentText =
      'permit(principal, action, resource) when { principal.srcIp.isIpv4e(\n  // .isIpv4e()\n) };';
    const commentFixes = buildCedarQuickFixes(commentText, oraclePolicyDiagnostics(commentText));
    expect(commentFixes).toHaveLength(1);
    expect(commentFixes[0]?.title).toBe('Replace `isIpv4e` with `isIpv4`');
    expect(applyFix(commentText, commentFixes[0]!.edits)).toBe(
      'permit(principal, action, resource) when { principal.srcIp.isIpv4(\n  // .isIpv4e()\n) };',
    );

    // A fake call in a block comment is skipped by the tolerant lexer too.
    const blockText =
      'permit(principal, action, resource) when { principal.srcIp /* .isIpv4e() */ .isIpv4e() };';
    const blockFixes = buildCedarQuickFixes(blockText, [
      diagnostic(
        blockText,
        'principal.srcIp /* .isIpv4e() */ .isIpv4e()',
        'failed to parse policies from string: `isIpv4e` is not a valid method, did you mean `isIpv4`?',
      ),
    ]);
    expect(blockFixes).toHaveLength(1);
    expect(applyFix(blockText, blockFixes[0]!.edits)).toBe(
      'permit(principal, action, resource) when { principal.srcIp /* .isIpv4e() */ .isIpv4() };',
    );
  });

  it('lexes the document once per candidate build for multiple method typos', () => {
    const lexSpy = vi.mocked(lexCedar);
    lexSpy.mockClear();
    const text =
      'permit(principal, action, resource) when { principal.srcIp.isIpv4e() && context.dt.toDatee() };';
    const fixes = buildCedarQuickFixes(text, [
      diagnostic(
        text,
        'principal.srcIp.isIpv4e()',
        'failed to parse policies from string: `isIpv4e` is not a valid method, did you mean `isIpv4`?',
      ),
      diagnostic(
        text,
        'context.dt.toDatee()',
        'failed to parse policies from string: `toDatee` is not a valid method, did you mean `toDate`?',
      ),
    ]);
    expect(fixes.map((fix) => fix.title)).toEqual([
      'Replace `isIpv4e` with `isIpv4`',
      'Replace `toDatee` with `toDate`',
    ]);
    expect(lexSpy).toHaveBeenCalledTimes(1);

    // Diagnostics that need no method-token safety check never lex the document.
    lexSpy.mockClear();
    const attributeText =
      'permit(principal, action, resource) when { principal.departmnt == "x" };';
    buildCedarQuickFixes(attributeText, [
      diagnostic(
        attributeText,
        'principal.departmnt',
        'for policy `policy0`, attribute `departmnt` on entity type `App::User` not found, did you mean `department`?',
      ),
    ]);
    expect(lexSpy).not.toHaveBeenCalled();
  });

  it('fixes leaf-only method typo ranges reported at the call site', () => {
    const text = 'permit(principal, action, resource) when { principal.srcIp.isIpv4e() };';
    const [oracle] = oraclePolicyDiagnostics(text);
    expect(oracle).toBeDefined();
    const leaf = 'isIpv4e()';
    const leafStart = text.indexOf(leaf);
    const rangeDiagnostic = (source: string, range: string): CedarEditorDiagnostic => {
      const offset = source.indexOf(range);
      return {
        ...oracle!,
        startLineNumber: 1,
        startColumn: offset + 1,
        endLineNumber: 1,
        endColumn: offset + range.length + 1,
      };
    };
    // cedar-wasm 4.16 reports the whole receiver chain for this parse error;
    // diagnostics can also narrow to the leaf call. Re-anchor the real oracle
    // diagnostic to `isIpv4e()` when its range is wider, keeping its message and
    // help, then verify the resulting candidate against the real oracle.
    const leafDiagnostic: CedarEditorDiagnostic =
      oracle!.startLineNumber === 1 && oracle!.startColumn === leafStart + 1
        ? oracle!
        : rangeDiagnostic(text, leaf);
    const leafFixes = buildCedarQuickFixes(text, [leafDiagnostic]);
    expect(leafFixes).toHaveLength(1);
    expect(leafFixes[0]?.title).toBe('Replace `isIpv4e` with `isIpv4`');
    expect(leafFixes[0]?.edits[0]).toEqual({
      start: leafStart,
      end: leafStart + 'isIpv4e'.length,
      text: 'isIpv4',
    });
    const leafCandidate = applyFix(text, leafFixes[0]!.edits);
    expect(leafCandidate).toBe(
      'permit(principal, action, resource) when { principal.srcIp.isIpv4() };',
    );
    expect(validatesClean(leafCandidate)).toBe(true);

    // Whitespace before the call parentheses is still a leaf-only method call.
    const spacedText = 'permit(principal, action, resource) when { principal.srcIp.isIpv4e () };';
    const spacedFixes = buildCedarQuickFixes(spacedText, [
      rangeDiagnostic(spacedText, 'isIpv4e ()'),
    ]);
    expect(spacedFixes.map((fix) => applyFix(spacedText, fix.edits))).toContain(
      'permit(principal, action, resource) when { principal.srcIp.isIpv4 () };',
    );

    // A range that starts with the method name but is not a call, or sits
    // inside a string literal, must not be rewritten.
    expect(buildCedarQuickFixes(text, [rangeDiagnostic(text, 'isIpv4e')])).toEqual([]);
    const stringText = 'permit(principal, action, resource) when { "isIpv4e()" == "x" };';
    expect(buildCedarQuickFixes(stringText, [rangeDiagnostic(stringText, leaf)])).toEqual([]);
  });

  it('counts only blocking errors when judging quick-fix improvements', () => {
    const error = (message: string): CedarEditorDiagnostic => ({
      message,
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 2,
    });
    const warning = (message: string): CedarEditorDiagnostic => ({
      ...error(message),
      severity: 'warning',
    });
    const incomplete = error(
      'Schema is incomplete: external entity type `App::Missing` is not defined by a linked schema.',
    );

    // Warnings never count toward the blocking total.
    expect(countBlockingQuickFixErrors([warning('w'), error('parse'), incomplete])).toBe(1);
    expect(countBlockingQuickFixErrors([warning('w')])).toBe(0);

    // A parse error plus an incomplete-schema error improves to just the
    // incomplete-schema error once the parse error is fixed.
    expect(quickFixImprovesDiagnostics([error('parse'), incomplete], [incomplete])).toBe(true);
    // Warnings on the candidate do not block the improvement.
    expect(
      quickFixImprovesDiagnostics([error('parse'), incomplete], [incomplete, warning('w')]),
    ).toBe(true);
    // Swapping one real error for another is not an improvement.
    expect(quickFixImprovesDiagnostics([error('parse')], [error('other')])).toBe(false);
    // An incomplete-schema notice is ignored when counting, so removing the
    // only real error still improves the document.
    expect(quickFixImprovesDiagnostics([error('parse')], [incomplete])).toBe(true);
    // Same blocking count (even with fewer warnings) is rejected.
    expect(quickFixImprovesDiagnostics([error('parse'), warning('w')], [error('parse')])).toBe(
      false,
    );
    expect(quickFixImprovesDiagnostics([warning('w')], [])).toBe(false);
  });

  it('adds a missing final semicolon and closes unfinished delimiters', () => {
    const semicolonText = 'permit(principal, action, resource)';
    const semicolonFixes = buildCedarQuickFixes(semicolonText, [
      endDiagnostic(semicolonText, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(semicolonFixes).toHaveLength(1);
    expect(semicolonFixes[0].title).toBe('Add missing semicolon');
    expect(applyFix(semicolonText, semicolonFixes[0].edits)).toBe(
      'permit(principal, action, resource);',
    );

    const parenText = 'permit(principal, action, resource';
    const parenFixes = buildCedarQuickFixes(parenText, [
      endDiagnostic(parenText, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(parenFixes).toHaveLength(1);
    expect(parenFixes[0].title).toBe('Insert missing closing characters (`);`)');
    expect(applyFix(parenText, parenFixes[0].edits)).toBe('permit(principal, action, resource);');

    const braceText = 'permit(principal, action, resource) when { true';
    const braceFixes = buildCedarQuickFixes(braceText, [
      endDiagnostic(braceText, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(applyFix(braceText, braceFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { true};',
    );

    const quotedText = 'permit(principal, action, resource) when { principal.name == "foo';
    const quotedFixes = buildCedarQuickFixes(quotedText, [
      offsetDiagnostic(
        quotedText,
        quotedText.lastIndexOf('"'),
        'failed to parse policies from string: invalid token',
      ),
    ]);
    expect(applyFix(quotedText, quotedFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.name == "foo"};',
    );

    const quotedNewline = 'permit(principal, action, resource) when { principal.name == "foo\n';
    const quotedNewlineFixes = buildCedarQuickFixes(quotedNewline, [
      offsetDiagnostic(
        quotedNewline,
        quotedNewline.lastIndexOf('"'),
        'failed to parse policies from string: invalid token',
      ),
    ]);
    expect(applyFix(quotedNewline, quotedNewlineFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.name == "foo"};\n',
    );
  });

  it('inserts before trailing whitespace/comments using the parser EOF offset', () => {
    const text = 'permit(principal, action, resource)\n';
    const fixes = buildCedarQuickFixes(text, [
      endDiagnostic(text, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(applyFix(text, fixes[0].edits)).toBe('permit(principal, action, resource);\n');

    const withComment = 'permit(principal, action, resource) // trailing\n';
    const commentFixes = buildCedarQuickFixes(withComment, [
      offsetDiagnostic(
        withComment,
        withComment.indexOf(')') + 1,
        'failed to parse policies from string: unexpected end of input',
      ),
    ]);
    expect(applyFix(withComment, commentFixes[0].edits)).toBe(
      'permit(principal, action, resource); // trailing\n',
    );
  });

  it('fixes Cedar schema missing semicolons and unclosed braces', () => {
    const semicolonText = 'entity User { department: String }';
    const semicolonFixes = buildCedarQuickFixes(semicolonText, [
      endDiagnostic(
        semicolonText,
        'failed to parse schema from string: error parsing schema: unexpected end of input',
      ),
    ]);
    expect(semicolonFixes).toHaveLength(1);
    expect(semicolonFixes[0].title).toBe('Add missing semicolon');
    expect(applyFix(semicolonText, semicolonFixes[0].edits)).toBe(`${semicolonText};`);

    const braceText = 'entity User { department: String';
    const braceFixes = buildCedarQuickFixes(braceText, [
      endDiagnostic(
        braceText,
        'failed to parse schema from string: error parsing schema: unexpected end of input',
      ),
    ]);
    expect(braceFixes).toHaveLength(1);
    expect(braceFixes[0].title).toContain('Insert missing closing characters');
    expect(applyFix(braceText, braceFixes[0].edits)).toBe('entity User { department: String};');
  });

  it('adds a missing semicolon before a following token or closing brace', () => {
    const schemaText = 'namespace App { entity User { name: String } }';
    const innerFixes = buildCedarQuickFixes(schemaText, [
      diagnostic(
        schemaText,
        '}',
        'failed to parse schema from string: error parsing schema: unexpected token `}`',
      ),
    ]);
    expect(innerFixes).toHaveLength(1);
    expect(innerFixes[0].title).toBe('Add missing semicolon');
    expect(applyFix(schemaText, innerFixes[0].edits)).toBe(
      'namespace App { entity User { name: String ;} }',
    );

    const externalText = 'entity User { name: String } external entity Team;';
    const externalFixes = buildCedarQuickFixes(externalText, [
      diagnostic(
        externalText,
        'external',
        'failed to parse schema from string: error parsing schema: unexpected token `external`',
      ),
    ]);
    expect(externalFixes).toHaveLength(1);
    expect(applyFix(externalText, externalFixes[0].edits)).toBe(
      'entity User { name: String } ;external entity Team;',
    );

    const annotationText = 'entity User { name: String } @doc("x") entity Photo;';
    const annotationFixes = buildCedarQuickFixes(annotationText, [
      diagnostic(
        annotationText,
        '@doc',
        'failed to parse schema from string: error parsing schema: unexpected token `@`',
      ),
    ]);
    expect(annotationFixes).toHaveLength(1);
    expect(applyFix(annotationText, annotationFixes[0].edits)).toBe(
      'entity User { name: String } ;@doc("x") entity Photo;',
    );

    const policyText = 'permit(principal, action, resource) permit(principal, action, resource);';
    const policyFixes = buildCedarQuickFixes(policyText, [
      diagnostic(
        policyText,
        'permit(principal, action, resource);',
        'failed to parse policies from string: unexpected token `permit`',
      ),
    ]);
    expect(policyFixes.some((fix) => fix.title === 'Add missing semicolon')).toBe(true);
  });

  it('builds JSON closing-delimiter and string fixes', () => {
    const entitiesText = '[{"uid":{"type":"App::User"},"attrs":{"department":"x"}';
    const entitiesDiagnostics = endDiagnostic(
      entitiesText,
      "Expected ',' or '}' after property value in JSON",
    );
    const entitiesFixes = buildJsonQuickFixes(entitiesText, [entitiesDiagnostics]);
    expect(entitiesFixes).toHaveLength(1);
    expect(entitiesFixes[0].title).toContain('Insert missing closing characters');
    expect(entitiesFixes[0].title).toContain('}]');
    expect(applyFix(entitiesText, entitiesFixes[0].edits)).toBe(`${entitiesText}}]`);

    const stringText = '{"note":"unterminated';
    const stringFixes = buildJsonQuickFixes(stringText, [
      endDiagnostic(stringText, 'Unterminated string in JSON'),
    ]);
    expect(stringFixes).toHaveLength(1);
    expect(applyFix(stringText, stringFixes[0].edits)).toBe('{"note":"unterminated"}');

    const backslashText = '{"note":"trailing\\';
    const backslashFixes = buildJsonQuickFixes(backslashText, [
      endDiagnostic(backslashText, 'Unterminated string in JSON'),
    ]);
    expect(applyFix(backslashText, backslashFixes[0].edits)).toBe('{"note":"trailing\\\\"}');

    expect(buildJsonQuickFixes('{"a":1}', [])).toEqual([]);
  });

  it('derives truncated JSON closers from AST unclosed containers', () => {
    const arrayText = '[{"a":1';
    const arrayFixes = buildJsonQuickFixes(arrayText, [
      endDiagnostic(arrayText, 'Unexpected end of JSON input'),
    ]);
    expect(applyFix(arrayText, arrayFixes[0].edits)).toBe('[{"a":1}]');

    const objectText = '{"a":[1';
    const objectFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(objectText, 'Unexpected end of JSON input'),
    ]);
    expect(applyFix(objectText, objectFixes[0].edits)).toBe('{"a":[1]}');

    // A mismatched closer implicitly closed the array; insert the missing
    // closer before the enclosing object's closer.
    const mismatchText = '{"a":[1}';
    const mismatchFixes = buildJsonQuickFixes(mismatchText, [
      endDiagnostic(mismatchText, 'Unexpected token }'),
    ]);
    expect(mismatchFixes).toHaveLength(1);
    expect(mismatchFixes[0].title).toContain(']');
    expect(applyFix(mismatchText, mismatchFixes[0].edits)).toBe('{"a":[1]}');

    const reverseMismatchText = '[{"a":1]';
    const reverseMismatchFixes = buildJsonQuickFixes(reverseMismatchText, [
      endDiagnostic(reverseMismatchText, 'Unexpected token ]'),
    ]);
    expect(reverseMismatchFixes).toHaveLength(1);
    expect(applyFix(reverseMismatchText, reverseMismatchFixes[0].edits)).toBe('[{"a":1}]');

    // Root-level stray closers are replaced/removed instead of being left
    // after the inserted closers.
    const rootStrayText = '[[1}';
    const rootStrayFixes = buildJsonQuickFixes(rootStrayText, [
      endDiagnostic(rootStrayText, "Unexpected token '}'"),
    ]);
    expect(rootStrayFixes).toHaveLength(1);
    expect(rootStrayFixes[0].title).toContain('Repair mismatched closing characters');
    expect(applyFix(rootStrayText, rootStrayFixes[0].edits)).toBe('[[1]]');
    expect(() => JSON.parse(applyFix(rootStrayText, rootStrayFixes[0].edits))).not.toThrow();

    const rootStraySimpleText = '[1}';
    const rootStraySimpleFixes = buildJsonQuickFixes(rootStraySimpleText, [
      endDiagnostic(rootStraySimpleText, "Unexpected token '}'"),
    ]);
    expect(applyFix(rootStraySimpleText, rootStraySimpleFixes[0].edits)).toBe('[1]');

    const rootObjectStrayText = '{"a":1]';
    const rootObjectStrayFixes = buildJsonQuickFixes(rootObjectStrayText, [
      endDiagnostic(rootObjectStrayText, "Unexpected token ']'"),
    ]);
    expect(applyFix(rootObjectStrayText, rootObjectStrayFixes[0].edits)).toBe('{"a":1}');

    const extraStrayText = '[1]]';
    const extraStrayFixes = buildJsonQuickFixes(extraStrayText, [
      endDiagnostic(extraStrayText, "Unexpected token ']'"),
    ]);
    expect(extraStrayFixes).toHaveLength(1);
    expect(extraStrayFixes[0].title).toContain('Remove stray closing character');
    expect(applyFix(extraStrayText, extraStrayFixes[0].edits)).toBe('[1]');

    // Brackets inside a line comment are not container structure (the old
    // delimiter scanner would pop the array on `]` inside the comment).
    const commentText = '["x" // ]\n';
    const commentFixes = buildJsonQuickFixes(commentText, [
      endDiagnostic(commentText, 'Unexpected end of JSON input'),
    ]);
    expect(applyFix(commentText, commentFixes[0].edits)).toBe('["x" // ]\n]');

    // EOF closers must not land inside a trailing line/block comment.
    const lineCommentText = '["x" // comment';
    const lineCommentFixes = buildJsonQuickFixes(lineCommentText, [
      endDiagnostic(lineCommentText, 'Unexpected end of JSON input'),
    ]);
    expect(lineCommentFixes).toHaveLength(2);
    expect(lineCommentFixes[0].title).toContain('Insert missing closing characters');
    expect(applyFix(lineCommentText, lineCommentFixes[0].edits)).toBe('["x" // comment\n]');
    expect(lineCommentFixes[1].title).toContain('Remove trailing comment');
    expect(applyFix(lineCommentText, lineCommentFixes[1].edits)).toBe('["x" ]');
    expect(() => JSON.parse(applyFix(lineCommentText, lineCommentFixes[1].edits))).not.toThrow();

    const blockCommentText = '{"a":1 /* comment';
    const blockCommentFixes = buildJsonQuickFixes(blockCommentText, [
      endDiagnostic(blockCommentText, 'Unexpected end of JSON input'),
    ]);
    expect(blockCommentFixes).toHaveLength(2);
    expect(applyFix(blockCommentText, blockCommentFixes[0].edits)).toBe('{"a":1 /* comment*/}');
    expect(applyFix(blockCommentText, blockCommentFixes[1].edits)).toBe('{"a":1 }');
    expect(() => JSON.parse(applyFix(blockCommentText, blockCommentFixes[1].edits))).not.toThrow();

    const rootStrayCommentText = '[[1} // comment';
    const rootStrayCommentFixes = buildJsonQuickFixes(rootStrayCommentText, [
      endDiagnostic(rootStrayCommentText, "Unexpected token '}'"),
    ]);
    expect(rootStrayCommentFixes).toHaveLength(2);
    expect(applyFix(rootStrayCommentText, rootStrayCommentFixes[0].edits)).toBe('[[1]] // comment');
    expect(applyFix(rootStrayCommentText, rootStrayCommentFixes[1].edits)).toBe('[[1]] ');

    const trailingLineText = '{"a":1} // comment';
    const trailingLineFixes = buildJsonQuickFixes(trailingLineText, [
      endDiagnostic(trailingLineText, "Unexpected token '/'"),
    ]);
    expect(trailingLineFixes).toHaveLength(1);
    expect(trailingLineFixes[0].title).toBe('Remove trailing comment');
    expect(applyFix(trailingLineText, trailingLineFixes[0].edits)).toBe('{"a":1} ');
    expect(() => JSON.parse(applyFix(trailingLineText, trailingLineFixes[0].edits))).not.toThrow();
  });

  it('builds JSON missing-comma fixes from parser positions', () => {
    const objectText = '{"a":1 "b":2}';
    const objectFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(
        objectText,
        "Expected ',' or '}' after property value in JSON at position 7 (line 1 column 8)",
      ),
    ]);
    expect(objectFixes).toHaveLength(1);
    expect(objectFixes[0].title).toBe('Insert missing comma');
    expect(applyFix(objectText, objectFixes[0].edits)).toBe('{"a":1 ,"b":2}');

    const arrayText = '[1 2]';
    const arrayFixes = buildJsonQuickFixes(arrayText, [
      endDiagnostic(
        arrayText,
        "Expected ',' or ']' after array element in JSON at position 3 (line 1 column 4)",
      ),
    ]);
    expect(arrayFixes).toHaveLength(1);
    expect(applyFix(arrayText, arrayFixes[0].edits)).toBe('[1 ,2]');

    const firefoxFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(
        objectText,
        "JSON.parse: expected ',' or '}' after property value in object at line 1 column 8 of the JSON data",
      ),
    ]);
    expect(firefoxFixes).toHaveLength(1);
    expect(firefoxFixes[0].title).toBe('Insert missing comma');
    expect(applyFix(objectText, firefoxFixes[0].edits)).toBe('{"a":1 ,"b":2}');

    // Missing-comma positions come from the JSON AST, so engine-specific
    // `JSON.parse` message formats are irrelevant (including Safari-style text).
    const safariFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(objectText, "JSON Parse error: Expected '}'"),
    ]);
    expect(safariFixes).toHaveLength(1);
    expect(applyFix(objectText, safariFixes[0].edits)).toBe('{"a":1 ,"b":2}');
  });

  it('does not offer unverified/unclear fixes', () => {
    const text = 'permit(principal, action, resource);\nwhen { true }';
    expect(
      buildCedarQuickFixes(text, [
        diagnostic(text, '{', 'failed to parse policies from string: unexpected token `{`'),
      ]),
    ).toEqual([]);

    const typoText = 'permit(principal is App::User, action, resource);';
    expect(
      buildCedarQuickFixes(typoText, [
        diagnostic(
          typoText,
          'App::User',
          'for policy `policy0`, unrecognized entity type `App::Usr`, did you mean `App::User`?',
        ),
      ]),
    ).toEqual([]);

    const noHelpText = 'permit(principal is App::Usr, action, resource);';
    expect(
      buildCedarQuickFixes(noHelpText, [
        diagnostic(
          noHelpText,
          'App::Usr',
          'for policy `policy0`, unrecognized entity type `App::Usr`',
        ),
      ]),
    ).toEqual([]);
  });

  it('replaces the leaf of rendered bracket/escaped attribute paths without touching the prefix', () => {
    // Root `context.foo` exists, so the old buggy edit (`context.foo`) would
    // validate clean while silently changing which attribute the policy reads.
    expect(validatesClean('permit(principal, action, resource) when { context.foo == 1 };')).toBe(
      true,
    );
    const trapText = 'permit(principal, action, resource) when { context.meta["foo barr"] == 1 };';
    const trapCandidates = expectOracleFix(
      trapText,
      'permit(principal, action, resource) when { context.meta["foo"] == 1 };',
    );
    expect(trapCandidates).not.toContain(
      'permit(principal, action, resource) when { context.foo == 1 };',
    );

    expectOracleFix(
      'permit(principal, action, resource) when { context.meta["phoo"] == 1 };',
      'permit(principal, action, resource) when { context.meta["foo"] == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context["meta"]["leaff"] == 1 };',
      'permit(principal, action, resource) when { context["meta"]["leaf"] == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta["x.y"].leaff == 1 };',
      'permit(principal, action, resource) when { context.meta["x.y"].leaf == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta.phoo == 1 };',
      'permit(principal, action, resource) when { context.meta.foo == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta . phoo == 1 };',
      'permit(principal, action, resource) when { context.meta . foo == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context . meta["phoo"] == 1 };',
      'permit(principal, action, resource) when { context . meta["foo"] == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context["foo barr"] == 1 };',
      'permit(principal, action, resource) when { context["foo"] == 1 };',
    );
    // Escaped quotes/backslashes are decoded for matching and re-quoted canonically.
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta["a\\"c"] == 1 };',
      'permit(principal, action, resource) when { context.meta["a\\"b"] == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta["c\\\\e"] == 1 };',
      'permit(principal, action, resource) when { context.meta["c\\\\d"] == 1 };',
    );
  });

  it('decodes Cedar string escapes in bracket attribute names', () => {
    // JSON.parse rejects Cedar-only escapes (`\'`, `\xHH`, `\u{...}`); the shared
    // Cedar decoder must still find the failing segment and suggest the fix.
    expectOracleFix(
      String.raw`permit(principal, action, resource) when { context.meta["item\'s"] == 1 };`,
      'permit(principal, action, resource) when { context.meta["items"] == 1 };',
    );
    expectOracleFix(
      String.raw`permit(principal, action, resource) when { context.meta["item\x27s"] == 1 };`,
      'permit(principal, action, resource) when { context.meta["items"] == 1 };',
    );
    expectOracleFix(
      String.raw`permit(principal, action, resource) when { context.meta["item\u{27}s"] == 1 };`,
      'permit(principal, action, resource) when { context.meta["items"] == 1 };',
    );
  });

  it('quotes control characters in bracket attribute fixes with Cedar braced escapes', () => {
    // cedar-wasm reports the suggested attribute name with the raw control
    // character; JSON quoting would emit non-braced `\uXXXX` escapes, which
    // Cedar rejects. The quick fix must emit Cedar's braced form and validate
    // clean against the oracle (including the U+0000 `\u{0}` spelling).
    const schema = {
      App: {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['User'],
              context: {
                type: 'Record',
                attributes: {
                  meta: {
                    type: 'Record',
                    attributes: {
                      'a\u0000b': { type: 'Long' },
                      'a\u0001b': { type: 'Long' },
                      'a\u000bb': { type: 'Long' },
                      'a\u001fb': { type: 'Long' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    expectOracleFixForSchema(
      schema,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{0}c"] == 1 };`,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{0}b"] == 1 };`,
    );
    expectOracleFixForSchema(
      schema,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{1}c"] == 1 };`,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{1}b"] == 1 };`,
    );
    expectOracleFixForSchema(
      schema,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{b}c"] == 1 };`,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{b}b"] == 1 };`,
    );
    expectOracleFixForSchema(
      schema,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{1f}c"] == 1 };`,
      String.raw`permit(principal, action, resource) when { context.meta["a\u{1f}b"] == 1 };`,
    );
  });

  it('rewrites dotted accesses to bracket access when the suggested name needs brackets', () => {
    // `x.y` is a non-identifier attribute name: the rewrite must consume the
    // preceding separator instead of leaving `meta.["x.y"]`.
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta.x.leaf == 1 };',
      'permit(principal, action, resource) when { context.meta["x.y"].leaf == 1 };',
    );
    // `c\d` and `a"b` are scalar names that cannot be written as identifiers.
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta.cd == 1 };',
      'permit(principal, action, resource) when { context.meta["c\\\\d"] == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta . cd == 1 };',
      'permit(principal, action, resource) when { context.meta["c\\\\d"] == 1 };',
    );
    expectOracleFix(
      'permit(principal, action, resource) when { context.meta.a_b == 1 };',
      'permit(principal, action, resource) when { context.meta["a\\"b"] == 1 };',
    );

    // A leaf-only diagnostic range still covers the preceding dot from the
    // document, so the candidate is valid and verifies against the oracle.
    const leafText = 'permit(principal, action, resource) when { context.meta.cd == 1 };';
    const leafStart = leafText.lastIndexOf('cd');
    const leafFixes = buildCedarQuickFixes(leafText, [
      spanDiagnostic(
        leafStart,
        2,
        'for policy `policy0`, attribute `meta.cd` in context for App::Action::"read" not found, did you mean `c\\d`?',
      ),
    ]);
    expect(leafFixes).toHaveLength(1);
    expect(leafFixes[0]!.title).toBe('Replace `cd` with `c\\d`');
    const leafCandidate = applyFix(leafText, leafFixes[0]!.edits);
    expect(leafCandidate).toBe(
      'permit(principal, action, resource) when { context.meta["c\\\\d"] == 1 };',
    );
    expect(validatesClean(leafCandidate)).toBe(true);

    // Without a separator to consume, a bracket rewrite is declined instead of
    // producing an invalid `["c\\d"]` insertion.
    const bareText = 'permit(principal, action, resource) when { cd == 1 };';
    expect(
      buildCedarQuickFixes(bareText, [
        spanDiagnostic(
          bareText.indexOf('cd =='),
          2,
          'for policy `policy0`, attribute `cd` in context for App::Action::"read" not found, did you mean `c\\d`?',
        ),
      ]),
    ).toEqual([]);
  });

  it('builds per-occurrence and multi-edit candidates for repeated leaf/method typos', () => {
    const leafText =
      'permit(principal, action, resource) when { principal.address.cty.cty == "x" };';
    const leafCandidates = expectOracleFix(
      leafText,
      'permit(principal, action, resource) when { principal.address.city.city == "x" };',
    );
    // The multi-edit candidate replaces every occurrence; a single-occurrence
    // edit leaves the chain invalid, so it must not be the only candidate.
    expect(leafCandidates[0]).toBe(
      'permit(principal, action, resource) when { principal.address.city.city == "x" };',
    );
    expect(leafCandidates).toContain(
      'permit(principal, action, resource) when { principal.address.city.cty == "x" };',
    );
    expect(leafCandidates).toContain(
      'permit(principal, action, resource) when { principal.address.cty.city == "x" };',
    );
    const leafFixes = buildCedarQuickFixes(leafText, oraclePolicyDiagnostics(leafText));
    expect(leafFixes.map((fix) => fix.title)).toEqual([
      'Replace all `cty` with `city`',
      'Replace `cty` with `city` (1 of 2)',
      'Replace `cty` with `city` (2 of 2)',
    ]);

    const methodText =
      'permit(principal, action, resource) when { context.dt.toDatee().toDatee().toDate() == context.dt };';
    const methodCandidates = expectOracleFix(
      methodText,
      'permit(principal, action, resource) when { context.dt.toDate().toDate().toDate() == context.dt };',
    );
    expect(methodCandidates[0]).toBe(
      'permit(principal, action, resource) when { context.dt.toDate().toDate().toDate() == context.dt };',
    );
    expect(methodCandidates).toContain(
      'permit(principal, action, resource) when { context.dt.toDatee().toDate().toDate() == context.dt };',
    );
    const methodFixes = buildCedarQuickFixes(methodText, oraclePolicyDiagnostics(methodText));
    expect(methodFixes.map((fix) => fix.title)).toEqual([
      'Replace all `toDatee` with `toDate`',
      'Replace `toDatee` with `toDate` (1 of 2)',
      'Replace `toDatee` with `toDate` (2 of 2)',
    ]);

    // Same generator for the review's `isIpv4e().isIpv4e()` example: the
    // multi-edit candidate replaces both occurrences (the chain itself does not
    // type-check twice, so only candidate generation is asserted here).
    const repeatedIpText =
      'permit(principal, action, resource) when { principal.srcIp.isIpv4e().isIpv4e() };';
    const repeatedIpFixes = buildCedarQuickFixes(
      repeatedIpText,
      oraclePolicyDiagnostics(repeatedIpText),
    );
    expect(repeatedIpFixes.map((fix) => applyFix(repeatedIpText, fix.edits))).toContain(
      'permit(principal, action, resource) when { principal.srcIp.isIpv4().isIpv4() };',
    );

    // Whitespace between the dot and the method name is valid Cedar syntax.
    expectOracleFix(
      'permit(principal, action, resource) when { principal.srcIp . isIpv4e() };',
      'permit(principal, action, resource) when { principal.srcIp . isIpv4() };',
    );
  });

  it('refuses to edit an attribute path whose failing segment is ambiguous', () => {
    const text = 'permit(principal, action, resource) when { context.meta.phoo.meta.phoo == 1 };';
    expect(
      buildCedarQuickFixes(text, [
        diagnostic(
          text,
          'context.meta.phoo.meta.phoo',
          'for policy `policy0`, attribute `meta.phoo` in context for App::Action::"read" not found, did you mean `foo`?',
        ),
      ]),
    ).toEqual([]);
  });

  it('ignores JSON external-schema notices when judging quick-fix improvements', () => {
    const externalSchema = {
      '': { entityTypes: { User: { external: true } }, actions: {} },
    };
    const entities = JSON.stringify([{ uid: { type: 'User', id: 'u1' }, attrs: {}, parents: [] }]);
    const response = handleJsonValidate(
      {
        type: 'validate-json',
        id: 1,
        mode: { type: 'entities' },
        content: entities,
        schema: JSON.stringify(externalSchema),
      },
      oracleWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]?.message).toContain('declared `external` in the schema');
    expect(countBlockingQuickFixErrors(response.diagnostics)).toBe(0);

    // A structural JSON fix that leaves only the external-schema notice must
    // still count as an improvement.
    const jsonSyntaxError: CedarEditorDiagnostic = {
      ...response.diagnostics[0]!,
      message: 'Unexpected end of JSON input',
    };
    expect(quickFixImprovesDiagnostics([jsonSyntaxError], response.diagnostics)).toBe(true);
    expect(
      countBlockingQuickFixErrors([
        {
          ...response.diagnostics[0]!,
          message: "entity has type `User` which is declared 'external' in the schema",
        },
      ]),
    ).toBe(0);
  });
});

describe('quick-fix provider fail-closed verification', () => {
  it('policy: a link timeout during candidate verification offers no action, then re-links', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { monaco, providers } = createFakeMonaco();
    ensureCedarQuickFixesRegistered(monaco);
    const provider = providers.get('cedar');
    expect(provider).toBeDefined();
    const text = 'permit(principal, action, resource)';
    const diagnostics = [
      endDiagnostic(text, 'failed to parse policies from string: unexpected end of input'),
    ];
    const { client, workers } = createQuickFixRig({ dropLinkRequests: 1 });
    const { model, unbind } = bindQuickFixModel({
      text,
      diagnostics,
      client,
      schema: 'entity User;',
      linkedSchemas: ['entity Team;'],
    });
    try {
      const blocked = await provider!.provideCodeActions(model);
      expect(blocked.actions).toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
      expect(
        workers[0]?.posted.filter((message) => message.type === 'validate-policy'),
      ).toHaveLength(0);
      // The worker is still marked ready after a single link timeout.
      expect(client.getSnapshot().isReady).toBe(true);

      const offered = await provider!.provideCodeActions(model);
      expect(offered.actions.map((action) => action.title)).toContain('Add missing semicolon');
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
      expect(
        workers[0]?.posted.filter((message) => message.type === 'validate-policy'),
      ).toHaveLength(1);
    } finally {
      unbind();
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('policy: a validation timeout after a successful link still rejects the candidate', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { monaco, providers } = createFakeMonaco();
    ensureCedarQuickFixesRegistered(monaco);
    const provider = providers.get('cedar');
    expect(provider).toBeDefined();
    const text = 'permit(principal, action, resource)';
    const diagnostics = [
      endDiagnostic(text, 'failed to parse policies from string: unexpected end of input'),
    ];
    const { client, workers } = createQuickFixRig({ dropPolicyValidations: 1 });
    const { model, unbind } = bindQuickFixModel({
      text,
      diagnostics,
      client,
      schema: 'entity User;',
      linkedSchemas: ['entity Team;'],
    });
    try {
      const blocked = await provider!.provideCodeActions(model);
      expect(blocked.actions).toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
      expect(
        workers[0]?.posted.filter((message) => message.type === 'validate-policy'),
      ).toHaveLength(1);
      expect(client.getSnapshot().isReady).toBe(true);

      const offered = await provider!.provideCodeActions(model);
      expect(offered.actions.map((action) => action.title)).toContain('Add missing semicolon');
      // The linked set is still cached; only the validation request is retried.
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
      expect(
        workers[0]?.posted.filter((message) => message.type === 'validate-policy'),
      ).toHaveLength(2);
    } finally {
      unbind();
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('schema: a link timeout during candidate verification offers no action, then re-links', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { monaco, providers } = createFakeMonaco();
    ensureCedarQuickFixesRegistered(monaco);
    const provider = providers.get('cedarschema');
    expect(provider).toBeDefined();
    const text = 'entity User { name: String }';
    const diagnostics = [
      endDiagnostic(
        text,
        'failed to parse schema from string: error parsing schema: unexpected end of input',
      ),
    ];
    const { client, workers } = createQuickFixRig({ dropLinkRequests: 1 });
    const { model, unbind } = bindQuickFixModel({
      text,
      diagnostics,
      client,
      linkedSchemas: ['entity Team;'],
      exposeClient: true,
    });
    try {
      const blocked = await provider!.provideCodeActions(model);
      expect(blocked.actions).toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );

      const offered = await provider!.provideCodeActions(model);
      expect(offered.actions.map((action) => action.title)).toContain('Add missing semicolon');
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
    } finally {
      unbind();
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('json: a link timeout during candidate verification offers no action, then re-links', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { monaco, providers } = createFakeMonaco();
    ensureCedarQuickFixesRegistered(monaco);
    ensureJsonQuickFixesRegistered(monaco);
    const provider = providers.get('json');
    expect(provider).toBeDefined();
    const text = '[{"uid":{"type":"User","id":"u1"},"attrs":{}}';
    const diagnostics = [endDiagnostic(text, 'Unexpected end of JSON input')];
    const jsonMode: CedarJsonEditorMode = { type: 'entities' };
    const { client, workers } = createQuickFixRig({ dropLinkRequests: 1 });
    const { model, unbind } = bindQuickFixModel({
      text,
      diagnostics,
      client,
      schema: 'entity User;',
      linkedSchemas: ['entity Team;'],
      jsonMode,
    });
    try {
      const blocked = await provider!.provideCodeActions(model);
      expect(blocked.actions).toEqual([]);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        1,
      );
      expect(workers[0]?.posted.filter((message) => message.type === 'validate-json')).toHaveLength(
        0,
      );

      const offered = await provider!.provideCodeActions(model);
      expect(offered.actions.length).toBeGreaterThan(0);
      expect(workers[0]?.posted.filter((message) => message.type === 'link-schemas')).toHaveLength(
        2,
      );
      expect(workers[0]?.posted.filter((message) => message.type === 'validate-json')).toHaveLength(
        1,
      );
    } finally {
      unbind();
      client.dispose();
      warnSpy.mockRestore();
    }
  });

  it('json: resolves the editor mode once per code-action request', async () => {
    const { monaco, providers } = createFakeMonaco();
    ensureCedarQuickFixesRegistered(monaco);
    ensureJsonQuickFixesRegistered(monaco);
    const provider = providers.get('json');
    expect(provider).toBeDefined();
    const text = '[{"uid":{"type":"User","id":"u1"},"attrs":{}}';
    const diagnostics = [endDiagnostic(text, 'Unexpected end of JSON input')];
    const { client, workers } = createQuickFixRig();
    let modeCalls = 0;
    const { model, unbind } = bindQuickFixModel({
      text,
      diagnostics,
      client,
      schema: 'entity User;',
      linkedSchemas: ['entity Team;'],
      getJsonMode: () => {
        modeCalls += 1;
        return { type: 'entities' };
      },
    });
    try {
      const offered = await provider!.provideCodeActions(model);
      expect(offered.actions.length).toBeGreaterThan(0);
      expect(modeCalls).toBe(1);
      expect(workers[0]?.posted.filter((message) => message.type === 'validate-json')).toHaveLength(
        1,
      );
    } finally {
      unbind();
      client.dispose();
    }
  });

  it('standalone service: a validation timeout rejects the candidate while the worker stays ready', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { monaco, providers } = createFakeMonaco();
    ensureCedarQuickFixesRegistered(monaco);
    const provider = providers.get('cedar');
    expect(provider).toBeDefined();
    const text = 'permit(principal, action, resource)';
    const diagnostics = [
      endDiagnostic(text, 'failed to parse policies from string: unexpected end of input'),
    ];
    let dropValidation = true;
    const posted: Array<{ type: string; id?: number }> = [];
    const worker: QuickFixWorkerHandle = {
      onmessage: null,
      onerror: null,
      terminated: false,
      posted,
      postMessage(message) {
        posted.push(message);
        const reply = (data: unknown) =>
          queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent));
        if (message.type === 'init') {
          reply({ type: 'init-response', ready: true, version: '4.16.0' });
          return;
        }
        if (message.type === 'validate-policy') {
          if (dropValidation) {
            dropValidation = false;
            return;
          }
          reply({ type: 'validate-policy-response', id: message.id, diagnostics: [] });
        }
      },
      terminate() {
        worker.terminated = true;
      },
    };
    const service = new CedarWorkerService({
      workerFactory: () => worker as unknown as Worker,
      initTimeoutMs: 500,
      requestTimeoutMs: 25,
    });
    const model = createFakeModel(text);
    const unbind = bindQuickFixes(model, {
      getState: () => ({ content: text, diagnostics }),
      getService: () => service,
      getSchema: () => undefined,
      isEnabled: () => true,
    });
    try {
      // No CedarClient owns this standalone service, so the provider uses the
      // language-validator fallback instead of the client's verified path.
      expect(clientForService(service)).toBeUndefined();

      const blocked = await provider!.provideCodeActions(model);
      expect(blocked.actions).toEqual([]);
      // A single timeout fails open without restarting the worker, so readiness
      // alone cannot tell whether the candidate was actually validated.
      expect(service.getSnapshot().isReady).toBe(true);
      expect(posted.filter((message) => message.type === 'validate-policy')).toHaveLength(1);

      const offered = await provider!.provideCodeActions(model);
      expect(offered.actions.map((action) => action.title)).toContain('Add missing semicolon');
      expect(posted.filter((message) => message.type === 'validate-policy')).toHaveLength(2);
    } finally {
      unbind();
      service.dispose();
      warnSpy.mockRestore();
    }
  });

  it('standalone service: a transport failure rejects the candidate, then a later request recovers', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { monaco, providers } = createFakeMonaco();
    ensureCedarQuickFixesRegistered(monaco);
    const provider = providers.get('cedar');
    expect(provider).toBeDefined();
    const text = 'permit(principal, action, resource)';
    const diagnostics = [
      endDiagnostic(text, 'failed to parse policies from string: unexpected end of input'),
    ];
    let failValidationPosts = true;
    const posted: Array<{ type: string; id?: number }> = [];
    const worker: QuickFixWorkerHandle = {
      onmessage: null,
      onerror: null,
      terminated: false,
      posted,
      postMessage(message) {
        posted.push(message);
        const reply = (data: unknown) =>
          queueMicrotask(() => worker.onmessage?.({ data } as MessageEvent));
        if (message.type === 'init') {
          reply({ type: 'init-response', ready: true, version: '4.16.0' });
          return;
        }
        if (message.type === 'validate-policy') {
          if (failValidationPosts) throw new Error('postMessage failed');
          reply({ type: 'validate-policy-response', id: message.id, diagnostics: [] });
        }
      },
      terminate() {
        worker.terminated = true;
      },
    };
    const service = new CedarWorkerService({
      workerFactory: () => worker as unknown as Worker,
      initTimeoutMs: 500,
      requestTimeoutMs: 25,
    });
    const model = createFakeModel(text);
    const unbind = bindQuickFixes(model, {
      getState: () => ({ content: text, diagnostics }),
      getService: () => service,
      getSchema: () => undefined,
      isEnabled: () => true,
    });
    try {
      // No CedarClient owns this standalone service, so the provider uses the
      // shared fail-closed helper instead of the client's verified path.
      expect(clientForService(service)).toBeUndefined();

      const blocked = await provider!.provideCodeActions(model);
      expect(blocked.actions).toEqual([]);
      // The worker stayed ready, but the candidate's request never ran.
      expect(service.getSnapshot().isReady).toBe(true);
      expect(posted.filter((message) => message.type === 'validate-policy')).toHaveLength(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to post worker request'),
        expect.any(Error),
      );

      failValidationPosts = false;
      const offered = await provider!.provideCodeActions(model);
      expect(offered.actions.map((action) => action.title)).toContain('Add missing semicolon');
      expect(posted.filter((message) => message.type === 'validate-policy')).toHaveLength(2);
    } finally {
      unbind();
      service.dispose();
      errorSpy.mockRestore();
    }
  });
});
