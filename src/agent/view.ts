// The per-request view: pages the host's filter allows, with params filled from the current page.
// Pages it can't fill are left out. Spec: "The per-request view" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
import { PATH } from '../graph/ids'
import { bestMatch, currentPathname, fillPattern, isDynamic, paramsFromPath } from '../graph/paths'
import { openedSurfaces, type PageContext } from '../graph/lookup'
import type { Graph, GraphElement, Page } from '../graph/schema'

// `opened` holds the ids of surfaces some element opens, worked out on the full graph, so a surface
// whose opener sits on a page this user can't see is not mistaken for one shown on every page.
//
// `current` is the full-graph page the user is on, even when it is hidden or filtered out, because
// navigation starts from it. Its controls are cut like every other page's.
export type View = { graph: Graph; patternOf: Map<string, string>; opened: Set<string>; current: { page: Page; pattern: string } }
export type ViewOptions = { url?: string; allow?: (page: Page) => boolean }

type Concrete = (path: string) => string | null
type Fill = { path: Concrete; elements: (elements: GraphElement[]) => GraphElement[] }

function concreteFor(graph: Graph, pathname: string, staticPaths: Set<string>): Concrete {
  const paths = graph.pages.map(p => p.path)
  const known = pathname ? paramsFromPath(paths, pathname) : {}
  return path => {
    if (!isDynamic(path)) return path
    const filled = pathname ? fillPattern(path, pathname, { known, staticPaths }) : null
    return filled !== null && PATH.test(filled) ? filled : null
  }
}

function fillTo(element: GraphElement, concrete: Concrete): GraphElement {
  if (!element.to) return element
  const to = concrete(element.to)
  if (to !== null) return { ...element, to }
  const withoutTo = { ...element }
  delete withoutTo.to
  return withoutTo
}

// A control that links to a page this user can't see is left out, so the prompt never names that
// page. `to` is matched as written, before filling, so a link to a hidden pattern goes too.
function fillFor(concrete: Concrete, unseen: Set<string>): Fill {
  return {
    path: concrete,
    elements: elements => elements.filter(e => !e.to || !unseen.has(e.to)).map(e => fillTo(e, concrete)),
  }
}

function concretePage(page: Page, path: string, fill: Fill): Page {
  const { parent: rawParent, ...rest } = page
  const parent = rawParent ? fill.path(rawParent) : null
  return {
    ...rest,
    path,
    ...(parent ? { parent } : {}),
    ...(page.elements ? { elements: fill.elements(page.elements) } : {}),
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

function currentOf(graph: Graph, pathname: string, fill: Fill): View['current'] {
  const match = pathname ? bestMatch(graph.pages.map(p => p.path), pathname) : null
  const page = match && graph.pages.find(p => p.path === match.pattern)
  if (!match || !page) return { page: { path: pathname }, pattern: pathname }
  return { page: concretePage(page, pathname, fill), pattern: match.pattern }
}

export function buildView(graph: Graph, options: ViewOptions = {}): View {
  const pathname = currentPathname(options.url)
  const staticPaths = new Set(graph.pages.map(p => p.path).filter(p => !isDynamic(p)))
  const concrete = concreteFor(graph, pathname, staticPaths)
  const shown = new Set(graph.pages.filter(p => p.hidden !== true && (!options.allow || options.allow(p))))
  const fill = fillFor(concrete, new Set(graph.pages.filter(p => !shown.has(p)).map(p => p.path)))
  const patternOf = new Map<string, string>()
  const collected: Page[] = []
  for (const page of graph.pages) {
    if (!shown.has(page)) continue
    const path = concrete(page.path)
    if (path === null || patternOf.has(path)) continue
    if (isDynamic(page.path) && staticPaths.has(path)) continue
    patternOf.set(path, page.path)
    collected.push(concretePage(page, path, fill))
  }
  const surfaces = graph.surfaces.map(s => ({ ...s, elements: fill.elements(s.elements) }))
  return {
    graph: { ...graph, pages: withoutAbsentParents(collected), surfaces },
    patternOf,
    opened: openedSurfaces(graph),
    current: currentOf(graph, pathname, fill),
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
