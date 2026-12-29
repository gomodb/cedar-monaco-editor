import type {
  CedarActionInfo,
  CedarCommonTypeInfo,
  CedarEntityInfo,
  SchemaAttributeInfo,
} from './schema-model.js';

export function escapeMarkdownText(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

/**
 * Wraps `value` in a CommonMark inline-code span. Backslashes do not escape
 * backticks inside code spans, so the fence is one backtick longer than the
 * longest backtick run in the value. Values that begin or end with a backtick
 * or space are padded: CommonMark strips one leading/trailing space from
 * padded spans that are not all spaces, preserving the user's content.
 */
export function inlineCode(value: string): string {
  let maxRun = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '`') continue;
    let run = 1;
    while (value[index + run] === '`') run += 1;
    if (run > maxRun) maxRun = run;
    index += run - 1;
  }
  const fence = '`'.repeat(maxRun + 1);
  const needsPadding =
    value.length > 0 && !/^ *$/.test(value) && (/^[` ]/.test(value) || /[` ]$/.test(value));
  return needsPadding ? `${fence} ${value} ${fence}` : `${fence}${value}${fence}`;
}

function attributeLines(attributes: SchemaAttributeInfo[]): string[] {
  return attributes.map((attribute) => {
    const optional = attribute.required ? '' : ' (optional)';
    return `- ${inlineCode(attribute.name)}: ${inlineCode(attribute.type)}${optional}`;
  });
}

/** Blank-line-separated `Annotations` block, or no lines when absent. */
function annotationLines(annotations: Record<string, string> | undefined): string[] {
  if (!annotations) return [];
  return [
    '',
    'Annotations:',
    ...Object.entries(annotations).map(
      ([key, value]) => `- ${inlineCode(key)}: ${escapeMarkdownText(value)}`,
    ),
  ];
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
  lines.push(...annotationLines(entity.annotations));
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
  lines.push(...annotationLines(action.annotations));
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
  lines.push(...annotationLines(commonType.annotations));
  return lines.join('\n');
}

export function attributeMarkdown(attribute: SchemaAttributeInfo): string {
  const lines = [
    `**Attribute** ${inlineCode(attribute.name)}`,
    '',
    `Type: ${inlineCode(attribute.type)}`,
  ];
  if (!attribute.required) lines.push('', 'Optional attribute.');
  lines.push(...annotationLines(attribute.annotations));
  return lines.join('\n');
}
