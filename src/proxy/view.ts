// The per-request view of the graph: routes the host's filter allows, with params filled from the
// current page (`/projects/:projectId/settings` → `/projects/42/settings` on `/projects/42`).
// Routes it can't fill are left out. Spec: docs/graph-format.md, "The per-request view".
import type { Route, SpotterConfig } from '../types'
import { currentPathname, fillPattern, isDynamic, paramsFromPath as pathsParams } from '../graph/paths'

export { isDynamic, currentPathname, matchPattern, fillPattern } from '../graph/paths'

export type View = {
  config: SpotterConfig
  patternOf: Map<string, string>
}

export type ViewOptions = {
  url?: string
  allow?: (route: Route) => boolean
}

export function paramsFromPath(routes: Route[], pathname: string): Record<string, string> {
  return pathsParams(routes.map(r => r.path), pathname)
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
