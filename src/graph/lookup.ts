import { matchPattern } from './paths'
import { roleSelector } from './selector'
import type { Graph, GraphElement, Page, Surface } from './schema'

export type PageContext = { graph: Graph; page: Page; pattern?: string; opened?: Set<string> }
export type Located = { element: GraphElement; surface?: Surface }

const CLICKABLE_ROLES = new Set(['tab', 'link'])

export function titleOf(page: Pick<Page, 'path' | 'title'>): string {
  if (page.title) return page.title
  const segment = page.path.split('/').filter(s => s && !/^[:*]/.test(s)).pop()
  if (!segment) return 'Home'
  const spaced = segment.replace(/[-_]+/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function selectorOf(element: GraphElement): string | undefined {
  if (element.selector) return element.selector
  if (!element.role) return undefined
  return roleSelector(element.role, element.label)
}

export function isClickable(element: GraphElement): boolean {
  return CLICKABLE_ROLES.has(element.role ?? '') || !!element.to || !!element.opens || element.reveals === true
}

function allElements(graph: Graph): GraphElement[] {
  return [...graph.pages.flatMap(p => p.elements ?? []), ...graph.surfaces.flatMap(s => s.elements)]
}

export function openedSurfaces(graph: Graph): Set<string> {
  return new Set(allElements(graph).flatMap(e => (e.opens ? [e.opens] : [])))
}

// A param entry like /projects/:projectId names a page, not a family of pages, so only entries
// with a wildcard match by pattern.
function isOn(surface: Surface, pattern: string): boolean {
  return surface.on!.some(entry => entry === pattern || (entry.includes('*') && matchPattern(entry, pattern) !== null))
}

export function surfacesOn(context: PageContext): Surface[] {
  const { graph, page, pattern = page.path } = context
  const opened = context.opened ?? openedSurfaces(graph)
  const present = graph.surfaces.filter(s => (s.on ? isOn(s, pattern) : !opened.has(s.id)))
  const ids = new Set(present.map(s => s.id))
  let grew = true
  while (grew) {
    grew = false
    for (const element of [...(page.elements ?? []), ...present.flatMap(s => s.elements)]) {
      const surface = element.opens && !ids.has(element.opens) ? graph.surfaces.find(s => s.id === element.opens) : undefined
      if (!surface || surface.on) continue
      present.push(surface)
      ids.add(surface.id)
      grew = true
    }
  }
  return present
}

function locate(context: PageContext, match: (element: GraphElement) => boolean, except?: string): Located | null {
  const own = (context.page.elements ?? []).find(match)
  if (own) return { element: own }
  for (const surface of surfacesOn(context).filter(s => s.id !== except)) {
    const element = surface.elements.find(match)
    if (element) return { element, surface }
  }
  return null
}

export function findElement(context: PageContext, id: string): Located | null {
  const dot = id.indexOf('.')
  if (dot > 0 && dot < id.length - 1) {
    const surfaceId = id.slice(0, dot)
    const elementId = id.slice(dot + 1)
    const surface = surfacesOn(context).find(s => s.id === surfaceId)
    const element = surface?.elements.find(e => e.id === elementId && selectorOf(e) !== undefined)
    if (surface && element) return { element, surface }
  }
  return locate(context, e => e.id === id && selectorOf(e) !== undefined)
}

export function findBySelector(context: PageContext, selector: string): Located | null {
  return locate(context, e => selectorOf(e) === selector)
}

export function findControlTo(context: PageContext, path: string): Located | null {
  return locate(context, e => e.to === path && selectorOf(e) !== undefined)
}

// The element that opens the surface, with the surface it sits in (none when it is on the page).
export function openerLocated(context: PageContext, surfaceId: string): Located | null {
  return locate(context, e => e.opens === surfaceId && selectorOf(e) !== undefined, surfaceId)
}
