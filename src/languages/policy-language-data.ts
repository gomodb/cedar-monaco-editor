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

export interface PolicyExtensionMethodInfo {
  name: string;
  signature: string;
  description: string;
}

/** Cedar extension methods grouped by the extension type's schema name. */
export const POLICY_EXTENSION_METHODS: Readonly<
  Record<string, readonly PolicyExtensionMethodInfo[]>
> = {
  ipaddr: [
    { name: 'isIpv4', signature: 'isIpv4()', description: 'Returns true for IPv4 addresses.' },
    { name: 'isIpv6', signature: 'isIpv6()', description: 'Returns true for IPv6 addresses.' },
    {
      name: 'isLoopback',
      signature: 'isLoopback()',
      description: 'Returns true for loopback addresses.',
    },
    {
      name: 'isMulticast',
      signature: 'isMulticast()',
      description: 'Returns true for multicast addresses.',
    },
    {
      name: 'isInRange',
      signature: 'isInRange(ip)',
      description: 'Returns true when this address is within the given range.',
    },
    {
      name: 'lessThan',
      signature: 'lessThan(ip)',
      description: 'Compares this address with another IP address.',
    },
    {
      name: 'greaterThan',
      signature: 'greaterThan(ip)',
      description: 'Compares this address with another IP address.',
    },
  ],
  decimal: [
    {
      name: 'lessThan',
      signature: 'lessThan(decimal)',
      description: 'Compares this decimal with another decimal.',
    },
    {
      name: 'lessThanOrEqual',
      signature: 'lessThanOrEqual(decimal)',
      description: 'Compares this decimal with another decimal.',
    },
    {
      name: 'greaterThan',
      signature: 'greaterThan(decimal)',
      description: 'Compares this decimal with another decimal.',
    },
    {
      name: 'greaterThanOrEqual',
      signature: 'greaterThanOrEqual(decimal)',
      description: 'Compares this decimal with another decimal.',
    },
  ],
  datetime: [
    {
      name: 'offset',
      signature: 'offset(duration)',
      description: 'Returns this datetime shifted by a duration.',
    },
    {
      name: 'durationSince',
      signature: 'durationSince(datetime)',
      description: 'Returns the duration since another datetime.',
    },
    {
      name: 'toDate',
      signature: 'toDate()',
      description: 'Returns the date portion of this datetime.',
    },
    {
      name: 'toTime',
      signature: 'toTime()',
      description: 'Returns the time portion of this datetime.',
    },
  ],
  duration: [
    {
      name: 'toMilliseconds',
      signature: 'toMilliseconds()',
      description: 'Returns this duration in milliseconds.',
    },
    {
      name: 'toSeconds',
      signature: 'toSeconds()',
      description: 'Returns this duration in seconds.',
    },
    {
      name: 'toMinutes',
      signature: 'toMinutes()',
      description: 'Returns this duration in minutes.',
    },
    { name: 'toHours', signature: 'toHours()', description: 'Returns this duration in hours.' },
    { name: 'toDays', signature: 'toDays()', description: 'Returns this duration in days.' },
  ],
};

export function extensionMethodsForType(typeName: string): readonly PolicyExtensionMethodInfo[] {
  return POLICY_EXTENSION_METHODS[typeName] ?? [];
}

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

export function policyMethodMarkdown(method: PolicyExtensionMethodInfo): string {
  return [
    `**Extension method** \`${method.name}\``,
    '',
    `Signature: \`${method.signature}\``,
    '',
    method.description,
  ].join('\n');
}
