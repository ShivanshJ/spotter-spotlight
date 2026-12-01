// The per-request view: pages the host's filter allows, with params filled from the current page.
// Pages it can't fill are left out. Spec: "Routes with params" in docs/graph-format.md.
import { currentPathname, fillPattern, isDynamic, paramsFromPath } from '../graph/paths'
import { openedSurfaces, type PageContext } from '../graph/lookup'
import type { Graph, GraphElement, Page } from '../graph/schema'

// `opened` holds the ids of surfaces some element opens, worked out on the full graph, so a surface
// whose opener sits on a page this user can't see is not mistaken for one shown on every page.
export type View = { graph: Graph; patternOf: Map<string, string>; opened: Set<string> }
export type ViewOptions = { url?: string; allow?: (page: Page) => boolean }

type Concrete = (path: string) => string | null

function concreteFor(graph: Graph, url: string | undefined): Concrete {
  const pathname = currentPathname(url)
  const paths = graph.pages.map(p => p.path)
  const known = pathname ? paramsFromPath(paths, pathname) : {}
  const staticPaths = new Set(paths.filter(p => !isDynamic(p)))
  return path => (isDynamic(path) ? (pathname ? fillPattern(path, pathname, known, staticPaths) : null) : path)
}

function fillTo(element: GraphElement, concrete: Concrete): GraphElement {
  if (!element.to) return element
  const to = concrete(element.to)
  if (to !== null) return { ...element, to }
  const withoutTo = { ...element }
  delete withoutTo.to
  return withoutTo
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

export function buildView(graph: Graph, options: ViewOptions = {}): View {
  const concrete = concreteFor(graph, options.url)
  const patternOf = new Map<string, string>()
  const pages: Page[] = []
  for (const page of graph.pages) {
    if (page.hidden === true || (options.allow && !options.allow(page))) continue
    const path = concrete(page.path)
    if (path === null || patternOf.has(path)) continue
    patternOf.set(path, page.path)
    pages.push(concretePage(page, path, concrete))
  }
  const surfaces = graph.surfaces.map(s => ({ ...s, elements: s.elements.map(e => fillTo(e, concrete)) }))
  return { graph: { ...graph, pages, surfaces }, patternOf, opened: openedSurfaces(graph) }
}

export function pageContext(view: View, page: Page): PageContext {
  return { graph: view.graph, page, pattern: view.patternOf.get(page.path) ?? page.path, opened: view.opened }
}
