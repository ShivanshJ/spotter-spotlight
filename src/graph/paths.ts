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
