/** Namespace that holds Cedar's built-in primitive and extension types. */
export const BUILTIN_NAMESPACE = '__cedar';

export interface SchemaKeywordInfo {
  label: string;
  detail: string;
  documentation: string;
}

export interface SchemaTypeKeywordInfo extends SchemaKeywordInfo {
  /** Detail used for the unqualified suffix after `__cedar::`. */
  detailUnqualified?: string;
}

export const SCHEMA_KEYWORDS: SchemaKeywordInfo[] = [
  {
    label: 'namespace',
    detail: 'namespace declaration',
    documentation: 'Declares a namespace block for entity types, actions, and common types.',
  },
  {
    label: 'entity',
    detail: 'entity type declaration',
    documentation: 'Declares an entity type with an optional parent list, attributes, and tags.',
  },
  {
    label: 'external',
    detail: 'external declaration',
    documentation:
      'Declares an entity type or action without a definition; resolved by schema linking.',
  },
  {
    label: 'action',
    detail: 'action declaration',
    documentation: 'Declares an action and its appliesTo principal/resource/context specification.',
  },
  {
    label: 'type',
    detail: 'common type declaration',
    documentation: 'Declares a reusable common type.',
  },
  {
    label: 'in',
    detail: 'membership / parent list',
    documentation: 'Lists parent entity types or parent actions.',
  },
  {
    label: 'appliesTo',
    detail: 'action applies-to clause',
    documentation: 'Declares the principal, resource, and context types an action applies to.',
  },
  {
    label: 'enum',
    detail: 'enumerated entity values',
    documentation: 'Declares an enumerated entity type with a fixed list of values.',
  },
  {
    label: 'tags',
    detail: 'entity tag type',
    documentation: 'Declares the type of tags attached to entities of this type.',
  },
  {
    label: 'principal',
    detail: 'principal type in appliesTo',
    documentation: 'Sets the principal entity types allowed by this action.',
  },
  {
    label: 'resource',
    detail: 'resource type in appliesTo',
    documentation: 'Sets the resource entity types allowed by this action.',
  },
  {
    label: 'context',
    detail: 'context shape in appliesTo',
    documentation: 'Declares the request context record expected by this action.',
  },
];

export const SCHEMA_TYPE_KEYWORDS: SchemaTypeKeywordInfo[] = [
  { label: 'String', detail: 'Cedar type', documentation: 'Cedar string type.' },
  { label: 'Long', detail: 'Cedar type', documentation: 'Cedar 64-bit integer type.' },
  { label: 'Bool', detail: 'Cedar type', documentation: 'Cedar boolean type.' },
  {
    label: 'Set',
    detail: 'Cedar type',
    documentation: 'Cedar set type, e.g. `Set<String>` (inserts `Set<>` with the cursor inside).',
  },
  {
    label: 'ipaddr',
    detail: 'Cedar extension type',
    documentation: 'Cedar IP address extension type.',
  },
  {
    label: 'decimal',
    detail: 'Cedar extension type',
    documentation: 'Cedar fixed-point decimal extension type.',
  },
  {
    label: 'datetime',
    detail: 'Cedar extension type',
    documentation: 'Cedar datetime extension type.',
  },
  {
    label: 'duration',
    detail: 'Cedar extension type',
    documentation: 'Cedar duration extension type.',
  },
  {
    label: `${BUILTIN_NAMESPACE}::String`,
    detail: 'qualified Cedar type',
    detailUnqualified: 'Cedar type',
    documentation:
      'Fully-qualified Cedar string type; use it to refer to the primitive even when an entity or common type named `String` is declared.',
  },
  {
    label: `${BUILTIN_NAMESPACE}::Long`,
    detail: 'qualified Cedar type',
    detailUnqualified: 'Cedar type',
    documentation:
      'Fully-qualified Cedar 64-bit integer type; use it to disambiguate from a declared type named `Long`.',
  },
  {
    label: `${BUILTIN_NAMESPACE}::Bool`,
    detail: 'qualified Cedar type',
    detailUnqualified: 'Cedar type',
    documentation:
      'Fully-qualified Cedar boolean type; use it to disambiguate from a declared type named `Bool`.',
  },
  {
    label: `${BUILTIN_NAMESPACE}::ipaddr`,
    detail: 'qualified Cedar extension type',
    detailUnqualified: 'Cedar extension type',
    documentation:
      'Fully-qualified Cedar IP address extension type; use it to disambiguate from a common type named `ipaddr`.',
  },
  {
    label: `${BUILTIN_NAMESPACE}::decimal`,
    detail: 'qualified Cedar extension type',
    detailUnqualified: 'Cedar extension type',
    documentation:
      'Fully-qualified Cedar decimal extension type; use it to disambiguate from a common type named `decimal`.',
  },
  {
    label: `${BUILTIN_NAMESPACE}::datetime`,
    detail: 'qualified Cedar extension type',
    detailUnqualified: 'Cedar extension type',
    documentation:
      'Fully-qualified Cedar datetime extension type; use it to disambiguate from a common type named `datetime`.',
  },
  {
    label: `${BUILTIN_NAMESPACE}::duration`,
    detail: 'qualified Cedar extension type',
    detailUnqualified: 'Cedar extension type',
    documentation:
      'Fully-qualified Cedar duration extension type; use it to disambiguate from a common type named `duration`.',
  },
];

export const KEYWORD_DOCS = new Map<string, string>([
  ...SCHEMA_KEYWORDS.map((keyword): [string, string] => [
    keyword.label,
    `**Cedar schema keyword** \`${keyword.label}\`\n\n${keyword.documentation}`,
  ]),
  ...SCHEMA_TYPE_KEYWORDS.map((type): [string, string] => [
    type.label,
    `**Cedar schema type** \`${type.label}\`\n\n${type.documentation}`,
  ]),
]);
