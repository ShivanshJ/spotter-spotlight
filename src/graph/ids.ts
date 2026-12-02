// What an id, an action name or a param name may be made of, and what a role may be. Printed fields can't hold whitespace or quotes.
export const IDENTIFIER = /^[A-Za-z0-9_]+$/
// `/`, or `/` and a first character that isn't a slash, so `//host` is rejected. No backslash (browsers read `/\host` as `//host`),
// no control characters, space, DEL or quotes (a path ends up inside `a[href="..."]`). Non-ASCII is allowed.
// eslint-disable-next-line no-control-regex -- the control characters are the point
export const PATH = /^\/([^/\\\x00-\x20"\x7f][^\\\x00-\x20"\x7f]*)?$/
export const ROLE_PATTERN = '[a-z]+'
export const ROLE = new RegExp(`^${ROLE_PATTERN}$`)

// Ids are snake_case and unique within their page or surface. The analyzer and hand-written graphs use the same rule.
export function snakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase()
}

export function words(id: string): string {
  const spaced = snakeCase(id).replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function elementId(key: string): string {
  return snakeCase(key) || 'control'
}

// Adds the id to `taken`, suffixing _2, _3, ... when it is already used.
export function claimId(id: string, taken: Set<string>): string {
  let candidate = id
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}_${n}`
  taken.add(candidate)
  return candidate
}
