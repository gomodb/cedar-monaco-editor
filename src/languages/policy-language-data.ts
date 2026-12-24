/** Static completion/hover data for Cedar policy operators and extension functions. */

export interface PolicyOperatorInfo {
  label: string;
  detail: string;
}

export interface PolicyExtensionFunctionInfo {
  name: string;
  signature: string;
  description: string;
}

export const POLICY_OPERATORS: readonly PolicyOperatorInfo[] = [
  { label: '&&', detail: 'logical AND' },
  { label: '||', detail: 'logical OR' },
  { label: '!', detail: 'logical NOT' },
  { label: '==', detail: 'equality' },
  { label: '!=', detail: 'inequality' },
  { label: '<', detail: 'less than' },
  { label: '<=', detail: 'less than or equal' },
  { label: '>', detail: 'greater than' },
  { label: '>=', detail: 'greater than or equal' },
  { label: '+', detail: 'addition' },
  { label: '-', detail: 'subtraction' },
  { label: '*', detail: 'multiplication' },
];

export const POLICY_EXTENSION_FUNCTIONS: readonly PolicyExtensionFunctionInfo[] = [
  {
    name: 'ip',
    signature: 'ip("127.0.0.1")',
    description: 'Creates an ipaddr extension value from a string.',
  },
  {
    name: 'decimal',
    signature: 'decimal("1.5")',
    description: 'Creates a decimal extension value from a string.',
  },
  {
    name: 'datetime',
    signature: 'datetime("2024-01-01")',
    description: 'Creates a datetime extension value from an ISO-8601 string.',
  },
  {
    name: 'duration',
    signature: 'duration("1h")',
    description: 'Creates a duration extension value from a duration string.',
  },
];

export function findPolicyExtensionFunction(name: string): PolicyExtensionFunctionInfo | undefined {
  return POLICY_EXTENSION_FUNCTIONS.find((candidate) => candidate.name === name);
}

export function policyFunctionMarkdown(fn: PolicyExtensionFunctionInfo): string {
  return [
    `**Extension function** \`${fn.name}\``,
    '',
    `Signature: \`${fn.signature}\``,
    '',
    fn.description,
  ].join('\n');
}
