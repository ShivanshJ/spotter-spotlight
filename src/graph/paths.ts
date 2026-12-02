import { PATH } from './ids'

type Segment =
  | { kind: 'static'; value: string }
  | { kind: 'param'; name: string; optional: boolean }
  | { kind: 'splat' }

function segmentsOf(path: string): string[] {
  return path.split('/').filter(Boolean)
}

function parse(pattern: string): Segment[] {
  return segmentsOf(pattern).map((s): Segment => {
    if (s === '*' || s.startsWith('*')) return { kind: 'splat' }
    if (s.startsWith(':')) return { kind: 'param', name: s.slice(1).replace(/\?$/, ''), optional: s.endsWith('?') }
    return { kind: 'static', value: s }
  })
}

export function isDynamic(path: string): boolean {
  return /(^|\/)[:*]/.test(path)
}

const ORIGIN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*/

// One explicit rule both SDKs share (conformance/pathname-cases.json), not WHATWG URL parsing: a `#/`
// URL routes by its hash, otherwise the path is what follows the origin. No percent-encoding or dot
// resolution; the browser has already normalized `location.href`. Anything that isn't a PATH is ''.
export function currentPathname(url: string | undefined): string {
  if (!url) return ''
  const hashAt = url.indexOf('#')
  const fragment = hashAt === -1 ? '' : url.slice(hashAt + 1)
  const beforeHash = hashAt === -1 ? url : url.slice(0, hashAt)
  const raw = fragment.startsWith('/') ? fragment.split('?')[0] : beforeHash.split('?')[0].replace(ORIGIN, '') || '/'
  const pathname = raw.length > 1 ? raw.replace(/\/+$/, '') : raw
  return PATH.test(pathname) ? pathname : ''
}

function matchFrom(segs: Segment[], parts: string[]): Record<string, string> | null {
  if (segs.length === 0) return parts.length === 0 ? {} : null
  const [seg, ...restSegs] = segs
  if (seg.kind === 'splat') return {}
  if (seg.kind === 'static') return parts[0] === seg.value ? matchFrom(restSegs, parts.slice(1)) : null
  if (parts.length > 0) {
    const rest = matchFrom(restSegs, parts.slice(1))
    if (rest) return { [seg.name]: parts[0], ...rest }
  }
  return seg.optional ? matchFrom(restSegs, parts) : null
}

export function matchPattern(pattern: string, pathname: string): Record<string, string> | null {
  return matchFrom(parse(pattern), segmentsOf(pathname))
}

function specificity(pattern: string): number {
  return parse(pattern).reduce((n, s) => n + (s.kind === 'static' ? 3 : s.kind === 'param' ? 2 : 1), 0)
}

function sharesStaticPrefix(segs: Segment[], parts: string[], index: number): boolean {
  let sawStatic = false
  for (let j = 0; j < index; j++) {
    const seg = segs[j]
    if (seg.kind === 'splat' || parts[j] === undefined) return false
    if (seg.kind === 'static') {
      if (seg.value !== parts[j]) return false
      sawStatic = true
    }
  }
  return sawStatic
}

type Target = { parts: string[]; staticPaths: Set<string> }

function valueByPosition(segs: Segment[], index: number, target: Target): string | undefined {
  const { parts, staticPaths } = target
  const value = parts[index]
  if (value === undefined || !sharesStaticPrefix(segs, parts, index)) return undefined
  const isStaticRoute = staticPaths.has('/' + parts.slice(0, index + 1).join('/'))
  return isStaticRoute ? undefined : value
}

export type FillOptions = { known: Record<string, string>; staticPaths?: Set<string> }

export function fillPattern(pattern: string, pathname: string, options: FillOptions): string | null {
  const segs = parse(pattern)
  const target = { parts: segmentsOf(pathname), staticPaths: options.staticPaths ?? new Set<string>() }
  const out: string[] = []
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    if (seg.kind === 'splat') return null
    if (seg.kind === 'static') {
      out.push(seg.value)
      continue
    }
    const value = options.known[seg.name] ?? valueByPosition(segs, i, target)
    if (value !== undefined) out.push(value)
    else if (!seg.optional) return null
  }
  return '/' + out.join('/')
}

export function bestMatch(paths: string[], pathname: string): { pattern: string; params: Record<string, string> } | null {
  let best: { pattern: string; params: Record<string, string>; score: number } | null = null
  for (const pattern of paths) {
    const params = matchPattern(pattern, pathname)
    if (!params) continue
    const score = specificity(pattern)
    if (!best || score > best.score) best = { pattern, params, score }
  }
  return best && { pattern: best.pattern, params: best.params }
}

export function paramsFromPath(paths: string[], pathname: string): Record<string, string> {
  return bestMatch(paths, pathname)?.params ?? {}
}
