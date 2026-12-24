import type {
  CedarActionInfo,
  CedarCommonTypeInfo,
  CedarEntityInfo,
  SchemaAttributeInfo,
} from './schema-model.js';

export function escapeMarkdownText(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

function inlineCode(value: string): string {
  return `\`${value.replace(/`/g, '\\`')}\``;
}

function attributeLines(attributes: SchemaAttributeInfo[]): string[] {
  return attributes.map((attribute) => {
    const optional = attribute.required ? '' : ' (optional)';
    return `- ${inlineCode(attribute.name)}: ${inlineCode(attribute.type)}${optional}`;
  });
}

export function entityMarkdown(entity: CedarEntityInfo): string {
  const lines = [`**Entity type** ${inlineCode(entity.name)}`];
  if (entity.external) lines.push('', 'External declaration: defined by another linked schema.');
  if (entity.enumValues) {
    lines.push(`Values: ${entity.enumValues.map(inlineCode).join(', ')}`);
  } else if (entity.attributes.length > 0) {
    lines.push('', 'Attributes:', ...attributeLines(entity.attributes));
  } else {
    lines.push('', 'No attributes.');
  }
  if (entity.memberOfTypes.length > 0) {
    lines.push('', `Member of: ${entity.memberOfTypes.map(inlineCode).join(', ')}`);
  }
  if (entity.tags) lines.push('', `Tags: ${inlineCode(entity.tags)}`);
  if (entity.annotations) {
    lines.push('', 'Annotations:');
    for (const [key, value] of Object.entries(entity.annotations)) {
      lines.push(`- ${inlineCode(key)}: ${escapeMarkdownText(value)}`);
    }
  }
  return lines.join('\n');
}

export function actionMarkdown(action: CedarActionInfo): string {
  const lines = [`**Action** ${inlineCode(action.fullName)}`];
  if (action.external) lines.push('', 'External declaration: defined by another linked schema.');
  if (action.principalTypes.length > 0 || action.resourceTypes.length > 0) {
    lines.push(
      '',
      'Applies to:',
      `- principal: ${action.principalTypes.map(inlineCode).join(', ') || '—'}`,
      `- resource: ${action.resourceTypes.map(inlineCode).join(', ') || '—'}`,
    );
  }
  if (action.contextAttributes.length > 0) {
    lines.push('', 'Context:', ...attributeLines(action.contextAttributes));
  }
  if (action.memberOf.length > 0) {
    lines.push('', `Member of: ${action.memberOf.map(inlineCode).join(', ')}`);
  }
  if (action.annotations) {
    lines.push('', 'Annotations:');
    for (const [key, value] of Object.entries(action.annotations)) {
      lines.push(`- ${inlineCode(key)}: ${escapeMarkdownText(value)}`);
    }
  }
  return lines.join('\n');
}

export function enumValueMarkdown(entity: CedarEntityInfo, value: string): string {
  const values = entity.enumValues?.map(inlineCode).join(', ') ?? '';
  return [
    `**Enum value** ${inlineCode(value)}`,
    '',
    `Entity type: ${inlineCode(entity.name)}`,
    '',
    `Values: ${values}`,
  ].join('\n');
}

export function commonTypeMarkdown(commonType: CedarCommonTypeInfo): string {
  const lines = [
    `**Common type** ${inlineCode(commonType.name)}`,
    '',
    `Type: ${inlineCode(commonType.type)}`,
  ];
  if (commonType.annotations) {
    lines.push('', 'Annotations:');
    for (const [key, value] of Object.entries(commonType.annotations)) {
      lines.push(`- ${inlineCode(key)}: ${escapeMarkdownText(value)}`);
    }
  }
  return lines.join('\n');
}

export function attributeMarkdown(attribute: SchemaAttributeInfo): string {
  const optional = attribute.required ? '' : '\n\nOptional attribute.';
  return `**Attribute** ${inlineCode(attribute.name)}\n\nType: ${inlineCode(attribute.type)}${optional}`;
}
