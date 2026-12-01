// The per-request view of the graph: routes the host's filter allows, with params filled from the
// current page (`/projects/:projectId/settings` → `/projects/42/settings` on `/projects/42`).
// Routes it can't fill are left out. Spec: docs/graph-format.md, "The per-request view".
import type { Route, SpotterConfig } from '../types'

type Segment =
  | { kind: 'static'; value: string }
  | { kind: 'param'; name: string; optional: boolean }
  | { kind: 'splat' }

export type View = {
  config: SpotterConfig
  patternOf: Map<string, string>
}

export type ViewOptions = {
  url?: string
  allow?: (route: Route) => boolean
}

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

export function currentPathname(url: string | undefined): string {
  if (!url) return ''
  try {
    const parsed = new URL(url, 'http://localhost')
    const hashPath = parsed.hash.startsWith('#/') ? parsed.hash.slice(1).split('?')[0] : ''
    const pathname = hashPath || parsed.pathname
    return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  } catch {
    return ''
  }
}

function matchFrom(segs: Segment[], parts: string[], s: number, p: number): Record<string, string> | null {
  if (s === segs.length) return p === parts.length ? {} : null
  const seg = segs[s]
  if (seg.kind === 'splat') return {}
  if (seg.kind === 'static') return parts[p] === seg.value ? matchFrom(segs, parts, s + 1, p + 1) : null
  if (parts[p] !== undefined) {
    const rest = matchFrom(segs, parts, s + 1, p + 1)
    if (rest) return { [seg.name]: parts[p], ...rest }
  }
  return seg.optional ? matchFrom(segs, parts, s + 1, p) : null
}

export function matchPattern(pattern: string, pathname: string): Record<string, string> | null {
  return matchFrom(parse(pattern), segmentsOf(pathname), 0, 0)
}

function specificity(pattern: string): number {
  return parse(pattern).reduce((n, s) => n + (s.kind === 'static' ? 3 : s.kind === 'param' ? 2 : 1), 0)
}

export function paramsFromPath(routes: Route[], pathname: string): Record<string, string> {
  let best: { score: number; params: Record<string, string> } | null = null
  for (const r of routes) {
    const params = matchPattern(r.path, pathname)
    if (!params) continue
    const score = specificity(r.path)
    if (!best || score > best.score) best = { score, params }
  }
  return best?.params ?? {}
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

function valueByPosition(segs: Segment[], index: number, parts: string[], staticPaths: Set<string>): string | undefined {
  const value = parts[index]
  if (value === undefined || !sharesStaticPrefix(segs, parts, index)) return undefined
  const isStaticRoute = staticPaths.has('/' + parts.slice(0, index + 1).join('/'))
  return isStaticRoute ? undefined : value
}

export function fillPattern(
  pattern: string,
  pathname: string,
  known: Record<string, string>,
  staticPaths: Set<string> = new Set()
): string | null {
  const segs = parse(pattern)
  const parts = segmentsOf(pathname)
  const out: string[] = []
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    if (seg.kind === 'splat') return null
    if (seg.kind === 'static') {
      out.push(seg.value)
      continue
    }
    const value = known[seg.name] ?? valueByPosition(segs, i, parts, staticPaths)
    if (value !== undefined) out.push(value)
    else if (!seg.optional) return null
  }
  return '/' + out.join('/')
}

export function buildView(config: SpotterConfig, options: ViewOptions = {}): View {
  const pathname = currentPathname(options.url)
  const known = pathname ? paramsFromPath(config.routes, pathname) : {}
  const staticPaths = new Set(config.routes.filter(r => !isDynamic(r.path)).map(r => r.path))
  const concrete = (path: string): string | null => {
    if (!isDynamic(path)) return path
    return pathname ? fillPattern(path, pathname, known, staticPaths) : null
  }

  const patternOf = new Map<string, string>()
  const routes: Route[] = []
  for (const route of config.routes) {
    if (route.navigable === false || (options.allow && !options.allow(route))) continue
    const path = concrete(route.path)
    if (path === null || patternOf.has(path)) continue
    patternOf.set(path, route.path)
    const reachableFrom = route.reachableFrom?.map(concrete).filter((p): p is string => p !== null)
    routes.push({ ...route, path, ...(route.reachableFrom ? { reachableFrom } : {}) })
  }
  return { config: { ...config, routes }, patternOf }
}
