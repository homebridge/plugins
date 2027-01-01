/**
 * A settings screen can describe a setting once, and point to it from other places with `$ref`. This puts the
 * description in each of those places, so that the test settings get real values there.
 */

// A plugin could have a few descriptions that point to each other many times, and that grows very fast
const MAX_REFERENCES = 2000

/** What `#/definitions/schedule` points to. Only places in the same file count. */
function find(root: any, reference: string): any {
  if (!reference.startsWith('#/')) {
    return undefined
  }
  try {
    return reference.slice(2).split('/').map(x => decodeURIComponent(x).replaceAll('~1', '/').replaceAll('~0', '~')).reduce((x, key) => (x && typeof x === 'object' && Object.hasOwn(x, key)
      ? x[key]
      : undefined), root)
  } catch {
    return undefined
  }
}

/** The same schema without `$ref`. One that points to itself, or to nothing, stays as it is. */
export function withoutReferences(schema: any): any {
  let left = MAX_REFERENCES
  const fill = (value: any, inside: string[]): any => {
    if (Array.isArray(value)) {
      return value.map(x => fill(x, inside))
    }
    if (!value || typeof value !== 'object') {
      return value
    }
    const { $ref: reference, ...own } = value
    if (typeof reference === 'string' && !inside.includes(reference) && left > 0) {
      const target = find(schema, reference)
      if (target && typeof target === 'object' && !Array.isArray(target)) {
        left -= 1
        // Such as a title of its own, which goes before the one in the description
        return {
          ...fill(target, [...inside, reference]),
          ...fill(own, inside),
        }
      }
    }
    return Object.fromEntries(Object.entries(value).map(([key, x]) => [
      key,
      fill(x, inside),
    ]))
  }
  return fill(schema, [])
}
