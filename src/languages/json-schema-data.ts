/** Shared Cedar JSON schema key/type metadata for completion and hover. */

export const JSON_SCHEMA_TYPE_VALUES = [
  'String',
  'Long',
  'Boolean',
  'Set',
  'Record',
  'Entity',
  'EntityOrCommon',
  'Extension',
] as const;

export const JSON_SCHEMA_TYPE_DOCS: Readonly<Record<string, string>> = {
  String: 'Cedar string type.',
  Long: 'Cedar 64-bit integer type.',
  Boolean: 'Cedar boolean type.',
  Set: 'Cedar set type; define its element type with `element`.',
  Record: 'Cedar record type; define `attributes` and optional `additionalAttributes`.',
  Entity: 'Cedar entity reference type; `name` selects the entity type.',
  EntityOrCommon: 'Entity reference or common type; `name` selects it.',
  Extension: 'Cedar extension type; `name` selects ipaddr, decimal, datetime, or duration.',
};

export const JSON_SCHEMA_KEY_DOCS: Readonly<Record<string, string>> = {
  uid: 'Entity UID object (`type` and `id`).',
  attrs: 'Entity attributes, keyed by schema attribute name.',
  parents: 'Array of parent entity UIDs.',
  tags: 'Optional entity tags, keyed by tag name.',
  type: 'Entity type name or Cedar schema type kind.',
  id: 'Entity id string.',
  entityTypes: 'Entity type definitions in this namespace.',
  actions: 'Action definitions in this namespace.',
  commonTypes: 'Common type definitions in this namespace.',
  annotations: 'Schema annotations.',
  shape: 'Entity attribute shape (`type: "Record"`, `attributes`).',
  memberOfTypes: 'Parent entity types.',
  appliesTo: 'Principal/resource types and context for this action.',
  memberOf: 'Parent action UIDs (or type/id objects in Cedar JSON schema).',
  principalTypes: 'Entity types allowed as principal.',
  resourceTypes: 'Entity types allowed as resource.',
  context: 'Context shape for this action.',
  attributes: 'Record attribute definitions.',
  additionalAttributes: 'Whether additional attributes are allowed.',
  element: 'Element type for a Set.',
  name: 'Entity or common type name.',
  external: 'Declare this entity or action as external (resolved by schema linking).',
};
