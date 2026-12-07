// The per-request view: pages the host's filter allows, with params filled from the current page.
// Pages it can't fill are left out. Spec: "The per-request view" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
import { PATH } from '../graph/ids'
import { bestMatch, currentPathname, fillPattern, isDynamic, paramsFromPath } from '../graph/paths'
import { openedSurfaces, type PageContext } from '../graph/lookup'
import type { Graph, GraphElement, Page } from '../graph/schema'

// `opened` holds the ids of surfaces some element opens, worked out on the full graph, so a surface
// whose opener sits on a page this user can't see is not mistaken for one shown on every page.
//
// `surfacesWith` maps an element id to the surfaces that hold it, also on the full graph: ids are
// unique only within a page or surface, and the view drops some links, which could hide a repeat.
//
// `current` is the full-graph page the user is on, even when it is hidden or filtered out, because
// navigation starts from it. Its links to pages the user can't see are cut like every other page's.
export type View = {
  graph: Graph
  patternOf: Map<string, string>
  opened: Set<string>
  surfacesWith: Map<string, string[]>
  current: { page: Page; pattern: string }
  // Pages hidden or denied by routeFilter; used to gate request actions without blocking unfilled dynamic routes.
  deniedPatterns: Set<string>
  // Allowed dynamic pages whose params weren't in the current URL, so concrete paths discovered via API can navigate to them.
  dynamicPages: Page[]
  staticPaths: Set<string>
}
export type ViewOptions = { url?: string; allow?: (page: Page) => boolean }

type Concrete = (path: string) => string | null

function concreteFor(graph: Graph, pathname: string, staticPaths: Set<string>): Concrete {
  const paths = graph.pages.map(p => p.path)
  const known = pathname ? paramsFromPath(paths, pathname) : {}
  return path => {
    if (!isDynamic(path)) return path
    const filled = pathname ? fillPattern(path, pathname, { known, staticPaths }) : null
    return filled !== null && PATH.test(filled) ? filled : null
  }
}

function withoutTo(element: GraphElement): GraphElement {
  const copy = { ...element }
  delete copy.to
  return copy
}

function fillTo(element: GraphElement, concrete: Concrete): GraphElement {
  if (!element.to) return element
  const to = concrete(element.to)
  return to !== null ? { ...element, to } : withoutTo(element)
}

function linkTarget(paths: string[], to: string): string | undefined {
  return paths.includes(to) ? to : bestMatch(paths, to)?.pattern
}

// A control whose `to` leads, by exact path or else the most specific match, to no page this user
// can see is left out, so the prompt never names that page. One that also opens a surface stays
// without `to`, so the surface keeps its opener.
function withoutUnseenLinks(graph: Graph, seenPaths: Set<string>): Graph {
  const paths = graph.pages.map(p => p.path)
  const leadsUnseen = (element: GraphElement) => {
    const target = element.to ? linkTarget(paths, element.to) : undefined
    return target !== undefined && !seenPaths.has(target)
  }
  const trim = (elements: GraphElement[]) =>
    elements.filter(e => e.opens || !leadsUnseen(e)).map(e => (leadsUnseen(e) ? withoutTo(e) : e))
  return {
    ...graph,
    pages: graph.pages.map(p => (p.elements ? { ...p, elements: trim(p.elements) } : p)),
    surfaces: graph.surfaces.map(s => ({ ...s, elements: trim(s.elements) })),
  }
}

function concretePage(page: Page, path: string, concrete: Concrete): Page {
  const { parent: rawParent, ...rest } = page
  const parent = rawParent ? concrete(rawParent) : null
  return {
    ...rest,
    path,
    ...(parent ? { parent } : {}),
    ...(page.elements ? { elements: page.elements.map(e => fillTo(e, concrete)) } : {}),
  }
}

function withoutAbsentParents(pages: Page[]): Page[] {
  const present = new Set(pages.map(p => p.path))
  return pages.map(page => {
    if (!page.parent || present.has(page.parent)) return page
    const withoutParent = { ...page }
    delete withoutParent.parent
    return withoutParent
  })
}

function currentOf(graph: Graph, pathname: string, concrete: Concrete): View['current'] {
  const match = pathname ? bestMatch(graph.pages.map(p => p.path), pathname) : null
  const page = match && graph.pages.find(p => p.path === match.pattern)
  if (!match || !page) return { page: { path: pathname }, pattern: pathname }
  return { page: concretePage(page, pathname, concrete), pattern: match.pattern }
}

function surfacesWithElements(graph: Graph): Map<string, string[]> {
  const holders = new Map<string, string[]>()
  for (const surface of graph.surfaces) {
    for (const id of new Set(surface.elements.map(e => e.id))) holders.set(id, [...(holders.get(id) ?? []), surface.id])
  }
  return holders
}

export function buildView(graph: Graph, options: ViewOptions = {}): View {
  const pathname = currentPathname(options.url)
  const staticPaths = new Set(graph.pages.map(p => p.path).filter(p => !isDynamic(p)))
  const concrete = concreteFor(graph, pathname, staticPaths)
  const shown = graph.pages.map(p => p.hidden !== true && (!options.allow || options.allow(p)))
  const deniedPatterns = new Set(graph.pages.filter((_, i) => !shown[i]).map(p => p.path))
  const trimmed = withoutUnseenLinks(graph, new Set(graph.pages.filter((_, i) => shown[i]).map(p => p.path)))
  const patternOf = new Map<string, string>()
  const collected: Page[] = []
  const dynamicPages: Page[] = []
  trimmed.pages.forEach((page, i) => {
    if (!shown[i]) return
    const path = concrete(page.path)
    if (path === null) {
      if (isDynamic(page.path) && !page.path.includes('*')) dynamicPages.push(page)
      return
    }
    if (patternOf.has(path)) return
    if (isDynamic(page.path) && staticPaths.has(path)) return
    patternOf.set(path, page.path)
    collected.push(concretePage(page, path, concrete))
  })
  const surfaces = trimmed.surfaces.map(s => ({ ...s, elements: s.elements.map(e => fillTo(e, concrete)) }))
  return {
    graph: { ...graph, pages: withoutAbsentParents(collected), surfaces },
    patternOf,
    opened: openedSurfaces(graph),
    surfacesWith: surfacesWithElements(graph),
    current: currentOf(trimmed, pathname, concrete),
    deniedPatterns,
    dynamicPages,
    staticPaths,
  }
}

export function pageContext(view: View, page: Page): PageContext {
  return { graph: view.graph, page, pattern: view.patternOf.get(page.path) ?? page.path, opened: view.opened }
}

export function currentContext(view: View): PageContext {
  return { graph: view.graph, page: view.current.page, pattern: view.current.pattern, opened: view.opened }
}

// The view's page at the current page's concrete path: none when it is hidden, filtered out or unknown.
export function currentPage(view: View): Page | undefined {
  return view.graph.pages.find(p => p.path === view.current.page.path)
}

export function pathOfPattern(view: View, pattern: string): string | undefined {
  return [...view.patternOf].find(([, candidate]) => candidate === pattern)?.[0]
}

export function pageOfPattern(view: View, pattern: string): Page | undefined {
  const path = pathOfPattern(view, pattern)
  return path === undefined ? undefined : view.graph.pages.find(p => p.path === path)
}
