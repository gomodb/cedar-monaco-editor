/** Static completion/hover data for Cedar policy operators and extension functions. */

export interface PolicyOperatorInfo {
  label: string;
  detail: string;
}

export interface PolicyExtensionFunctionInfo {
  name: string;
  signature: string;
  description: string;
  /** Cedar extension type produced by the function. */
  returns: string;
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
    returns: 'ipaddr',
  },
  {
    name: 'decimal',
    signature: 'decimal("1.5")',
    description: 'Creates a decimal extension value from a string.',
    returns: 'decimal',
  },
  {
    name: 'datetime',
    signature: 'datetime("2024-01-01")',
    description: 'Creates a datetime extension value from an ISO-8601 string.',
    returns: 'datetime',
  },
  {
    name: 'duration',
    signature: 'duration("1h")',
    description: 'Creates a duration extension value from a duration string.',
    returns: 'duration',
  },
];

export interface PolicyExtensionMethodInfo {
  name: string;
  signature: string;
  description: string;
  /** Cedar type returned by the method, when useful for chained completion/hover. */
  returns?: string;
}

export interface PolicySetMethodInfo {
  name: string;
  signature: string;
  description: string;
  returns: 'boolean';
}

/** Standard Cedar methods available on every `Set` value. */
export const POLICY_SET_METHODS: readonly PolicySetMethodInfo[] = [
  {
    name: 'contains',
    signature: 'contains(element)',
    description: 'Returns true when the set contains the given element.',
    returns: 'boolean',
  },
  {
    name: 'containsAll',
    signature: 'containsAll(set)',
    description: 'Returns true when the set contains every element of the other set.',
    returns: 'boolean',
  },
  {
    name: 'containsAny',
    signature: 'containsAny(set)',
    description: 'Returns true when the set contains any element of the other set.',
    returns: 'boolean',
  },
  {
    name: 'isEmpty',
    signature: 'isEmpty()',
    description: 'Returns true when the set has no elements.',
    returns: 'boolean',
  },
];

/** Cedar extension methods grouped by the extension type's schema name. */
export const POLICY_EXTENSION_METHODS: Readonly<
  Record<string, readonly PolicyExtensionMethodInfo[]>
> = {
  ipaddr: [
    {
      name: 'isIpv4',
      signature: 'isIpv4()',
      description: 'Returns true for IPv4 addresses.',
      returns: 'boolean',
    },
    {
      name: 'isIpv6',
      signature: 'isIpv6()',
      description: 'Returns true for IPv6 addresses.',
      returns: 'boolean',
    },
    {
      name: 'isLoopback',
      signature: 'isLoopback()',
      returns: 'boolean',
      description: 'Returns true for loopback addresses.',
    },
    {
      name: 'isMulticast',
      signature: 'isMulticast()',
      returns: 'boolean',
      description: 'Returns true for multicast addresses.',
    },
    {
      name: 'isInRange',
      signature: 'isInRange(ip)',
      returns: 'boolean',
      description: 'Returns true when this address is within the given range.',
    },
    {
      name: 'lessThan',
      signature: 'lessThan(ip)',
      returns: 'boolean',
      description: 'Compares this address with another IP address.',
    },
    {
      name: 'greaterThan',
      signature: 'greaterThan(ip)',
      returns: 'boolean',
      description: 'Compares this address with another IP address.',
    },
  ],
  decimal: [
    {
      name: 'lessThan',
      signature: 'lessThan(decimal)',
      returns: 'boolean',
      description: 'Compares this decimal with another decimal.',
    },
    {
      name: 'lessThanOrEqual',
      signature: 'lessThanOrEqual(decimal)',
      returns: 'boolean',
      description: 'Compares this decimal with another decimal.',
    },
    {
      name: 'greaterThan',
      signature: 'greaterThan(decimal)',
      returns: 'boolean',
      description: 'Compares this decimal with another decimal.',
    },
    {
      name: 'greaterThanOrEqual',
      signature: 'greaterThanOrEqual(decimal)',
      returns: 'boolean',
      description: 'Compares this decimal with another decimal.',
    },
  ],
  datetime: [
    {
      name: 'offset',
      signature: 'offset(duration)',
      returns: 'datetime',
      description: 'Returns this datetime shifted by a duration.',
    },
    {
      name: 'durationSince',
      signature: 'durationSince(datetime)',
      returns: 'duration',
      description: 'Returns the duration since another datetime.',
    },
    {
      name: 'toDate',
      signature: 'toDate()',
      returns: 'datetime',
      description: 'Returns the date portion of this datetime.',
    },
    {
      name: 'toTime',
      signature: 'toTime()',
      returns: 'duration',
      description: 'Returns the time portion of this datetime.',
    },
  ],
  duration: [
    {
      name: 'toMilliseconds',
      signature: 'toMilliseconds()',
      returns: 'long',
      description: 'Returns this duration in milliseconds.',
    },
    {
      name: 'toSeconds',
      signature: 'toSeconds()',
      returns: 'long',
      description: 'Returns this duration in seconds.',
    },
    {
      name: 'toMinutes',
      signature: 'toMinutes()',
      returns: 'long',
      description: 'Returns this duration in minutes.',
    },
    {
      name: 'toHours',
      signature: 'toHours()',
      description: 'Returns this duration in hours.',
      returns: 'long',
    },
    {
      name: 'toDays',
      signature: 'toDays()',
      description: 'Returns this duration in days.',
      returns: 'long',
    },
  ],
};

export function extensionMethodsForType(typeName: string): readonly PolicyExtensionMethodInfo[] {
  return POLICY_EXTENSION_METHODS[typeName] ?? [];
}

/** Returns the extension type produced by a known extension function call. */
export function extensionTypeForFunction(name: string): string | undefined {
  return POLICY_EXTENSION_FUNCTIONS.find((candidate) => candidate.name === name)?.returns;
}

/** Returns the result type of an extension method on a known extension type. */
export function extensionMethodReturnType(
  typeName: string,
  methodName: string,
): string | undefined {
  return POLICY_EXTENSION_METHODS[typeName]?.find((candidate) => candidate.name === methodName)
    ?.returns;
}

export function findPolicySetMethod(name: string): PolicySetMethodInfo | undefined {
  return POLICY_SET_METHODS.find((candidate) => candidate.name === name);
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

export function policySetMethodMarkdown(method: PolicySetMethodInfo): string {
  return [
    `**Set method** \`${method.name}\``,
    '',
    `Signature: \`${method.signature}\``,
    '',
    method.description,
  ].join('\n');
}
