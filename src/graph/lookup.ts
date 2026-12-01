import { matchPattern } from './paths'
import type { Graph, GraphElement, Page, Surface } from './schema'

export type PageContext = { graph: Graph; page: Page; pattern?: string }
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
  return `role=${element.role}[name="${element.label.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`
}

export function isClickable(element: GraphElement): boolean {
  return CLICKABLE_ROLES.has(element.role ?? '') || !!element.to || !!element.opens || element.reveals === true
}

function allElements(graph: Graph): GraphElement[] {
  return [...graph.pages.flatMap(p => p.elements ?? []), ...graph.surfaces.flatMap(s => s.elements)]
}

function isOn(surface: Surface, pattern: string): boolean {
  return surface.on!.some(p => p === pattern || matchPattern(p, pattern) !== null)
}

export function surfacesOn({ graph, page, pattern = page.path }: PageContext): Surface[] {
  const opened = new Set(allElements(graph).flatMap(e => (e.opens ? [e.opens] : [])))
  const present = graph.surfaces.filter(s => (s.on ? isOn(s, pattern) : !opened.has(s.id)))
  const ids = new Set(present.map(s => s.id))
  let grew = true
  while (grew) {
    grew = false
    for (const element of [...(page.elements ?? []), ...present.flatMap(s => s.elements)]) {
      const surface = element.opens && !ids.has(element.opens) ? graph.surfaces.find(s => s.id === element.opens) : undefined
      if (!surface) continue
      present.push(surface)
      ids.add(surface.id)
      grew = true
    }
  }
  return present
}

function locate(context: PageContext, match: (element: GraphElement) => boolean): Located | null {
  const own = (context.page.elements ?? []).find(match)
  if (own) return { element: own }
  for (const surface of surfacesOn(context)) {
    const element = surface.elements.find(match)
    if (element) return { element, surface }
  }
  return null
}

export function findElement(context: PageContext, id: string): Located | null {
  return locate(context, e => e.id === id)
}

export function findControlTo(context: PageContext, path: string): Located | null {
  return locate(context, e => e.to === path && selectorOf(e) !== undefined)
}

export function openerOf(context: PageContext, surfaceId: string): GraphElement | null {
  const candidates = [
    ...(context.page.elements ?? []),
    ...surfacesOn(context).filter(s => s.id !== surfaceId).flatMap(s => s.elements),
  ]
  return candidates.find(e => e.opens === surfaceId && selectorOf(e) !== undefined) ?? null
}
