/** Splits a fully-qualified schema name into its namespace and short name. */
export function splitQualifiedName(fullName: string): { namespace: string; name: string } {
  const separator = fullName.lastIndexOf('::');
  if (separator === -1) return { namespace: '', name: fullName };
  return { namespace: fullName.slice(0, separator), name: fullName.slice(separator + 2) };
}
