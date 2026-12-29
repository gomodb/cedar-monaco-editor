/**
 * Structural Cedar JSON schema path predicates shared by completion context,
 * key candidates, and hover.
 *
 * Decisions follow the container hierarchy (namespace -> declaration -> type
 * object -> attributes map -> attribute definition) instead of counting
 * trailing `attributes`/`annotations` segments, so user-named declarations such
 * as a common type named `attributes` are classified correctly.
 */

/** True when `path` points at a Cedar type object (common type, shape, ...). */
function isSchemaTypeObjectPath(path: string[]): boolean {
  const length = path.length;
  if (length === 3 && path[1] === 'commonTypes') return true;
  if (length === 4 && path[1] === 'entityTypes' && path[3] === 'shape') return true;
  if (length === 4 && path[1] === 'entityTypes' && path[3] === 'tags') return true;
  if (length === 5 && path[1] === 'actions' && path[3] === 'appliesTo' && path[4] === 'context') {
    return true;
  }
  if (path[length - 1] === 'element' && isSchemaTypeObjectPath(path.slice(0, -1))) return true;
  // Attribute definitions are type objects too.
  return isAttributeDefinitionObjectPath(path);
}

/**
 * True when `path` is an `attributes` map (keys are user-defined attribute
 * names). Declarations may themselves be named `attributes`, so the parent must
 * be a type object.
 */
export function isAttributesMapPath(path: string[]): boolean {
  return path[path.length - 1] === 'attributes' && isSchemaTypeObjectPath(path.slice(0, -1));
}

/** True when `path` points at an attribute definition object inside a map. */
export function isAttributeDefinitionObjectPath(path: string[]): boolean {
  return path.length >= 2 && isAttributesMapPath(path.slice(0, -1));
}

/** True when `path` points at an object that may carry an annotations map. */
function isAnnotationHostPath(path: string[]): boolean {
  if (path.length === 1) return true; // namespace definition
  if (
    path.length === 3 &&
    (path[1] === 'entityTypes' || path[1] === 'actions' || path[1] === 'commonTypes')
  ) {
    return true; // entity, action, or common type declaration
  }
  // Common type definitions, shapes, action contexts, tags, set elements, and
  // attribute definitions are type objects. An entity/action named `annotations`
  // is a declaration, not a host, so the name itself stays a user-named key.
  return isSchemaTypeObjectPath(path);
}

/**
 * True when the current container is a free-form `annotations` map. Attribute
 * or declaration names may themselves be `annotations`; only a structural
 * annotation host counts.
 */
export function isAnnotationsPath(path: string[]): boolean {
  return path[path.length - 1] === 'annotations' && isAnnotationHostPath(path.slice(0, -1));
}

/**
 * True when the container at `path` is a user-named key map (namespace map,
 * entity/action/common-type maps, attributes, or annotations), where keys are
 * user-defined rather than schema keywords.
 */
export function isUserNamedKeyContainer(path: string[]): boolean {
  if (path.length === 0) return true;
  if (path.length === 2) {
    return (
      path[1] === 'entityTypes' ||
      path[1] === 'actions' ||
      path[1] === 'commonTypes' ||
      path[1] === 'annotations'
    );
  }
  return isAnnotationsPath(path) || isAttributesMapPath(path);
}
