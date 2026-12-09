import { runnableActions } from '../../agent/actions'
import { buildMapSlice } from '../../agent/retrieve'
import { buildView } from '../../agent/view'
import { isClickable } from '../../graph/lookup'
import { isReadOnlyAction, isRequestAction, type Graph, type GraphAction, type GraphElement, type Page, type Surface } from '../../graph/schema'
import { plural } from '../util'
import { isGenerated } from './elements'

export type MapMetrics = {
  visiblePages: Page[]
  hiddenPages: Page[]
  surfaces: Surface[]
  readApis: GraphAction[]
  writeApis: GraphAction[]
  uiActions: GraphAction[]
  pageControls: number
  surfaceControls: number
  totalControls: number
  promptChars: number
  promptTokens: number
}

export type HealthWarning = {
  title: string
  detail: string
  items: string[]
}

export type RouteNode = {
  page: Page
  children: RouteNode[]
}

type ControlEntry = {
  holder: string
  element: GraphElement
}

const CHARS_PER_TOKEN = 4
const DUPLICATE_LABEL_THRESHOLD = 2
const ROOT_PATH = '/'

export function computeMetrics(graph: Graph): MapMetrics {
  const visiblePages = graph.pages.filter(p => p.hidden !== true)
  const hiddenPages = graph.pages.filter(p => p.hidden === true)
  const surfaces = graph.surfaces
  const readApis = graph.actions.filter(a => isRequestAction(a) && isReadOnlyAction(a))
  const writeApis = graph.actions.filter(a => isRequestAction(a) && !isReadOnlyAction(a))
  const uiActions = graph.actions.filter(a => !isRequestAction(a))
  const pageControls = visiblePages.reduce((sum, p) => sum + (p.elements?.length ?? 0), 0)
  const surfaceControls = surfaces.reduce((sum, s) => sum + s.elements.length, 0)
  const view = buildView(graph)
  const promptChars = JSON.stringify(buildMapSlice(view, runnableActions(view), { query: '' })).length

  return {
    visiblePages,
    hiddenPages,
    surfaces,
    readApis,
    writeApis,
    uiActions,
    pageControls,
    surfaceControls,
    totalControls: pageControls + surfaceControls,
    promptChars,
    promptTokens: Math.ceil(promptChars / CHARS_PER_TOKEN),
  }
}

export function detectHealthWarnings(metrics: MapMetrics): HealthWarning[] {
  const warnings: HealthWarning[] = []
  const placeholderPages = metrics.visiblePages.filter(isGenerated)
  if (placeholderPages.length > 0) {
    warnings.push({
      title: `${plural(placeholderPages.length, 'visible page')} with placeholder description`,
      detail: 'Add an LLM key and re-run analyze, or edit descriptions in your config so Spotter matches user questions accurately.',
      items: placeholderPages.map(p => p.path),
    })
  }

  const controls = collectVisibleControls(metrics)
  const duplicates = findDuplicateLabels(controls)
  if (duplicates.length > 0) {
    warnings.push({
      title: `${plural(duplicates.length, 'duplicate control label')} across visible pages and surfaces`,
      detail: 'Repeated labels can create ambiguity when selecting controls. Consider disambiguating labels or consolidating shared controls into a surface.',
      items: duplicates.map(d => `"${d.label}" (×${d.count})`),
    })
  }

  const roleless = controls.filter(({ element }) => !element.role && !isClickable(element))
  if (roleless.length > 0) {
    warnings.push({
      title: `${plural(roleless.length, 'non-interactive element')} with no role`,
      detail: 'Elements without a role or navigation behavior may not be reliably targeted or clicked.',
      items: roleless.map(({ holder, element }) => `${holder}#${element.id}`),
    })
  }

  return warnings
}

export function buildRouteTree(pages: Page[]): RouteNode[] {
  const byPath = new Map(pages.map(p => [p.path, p]))
  const parentMap = new Map<string, string | null>()
  for (const page of pages) parentMap.set(page.path, parentPathOf(page, byPath))
  for (const page of pages) {
    if (hasParentCycle(page.path, parentMap)) parentMap.set(page.path, null)
  }

  const nodes = new Map<string, RouteNode>(pages.map(page => [page.path, { page, children: [] }]))
  const roots: RouteNode[] = []
  for (const page of pages) {
    const node = nodes.get(page.path)!
    const parentPath = parentMap.get(page.path)
    if (parentPath && nodes.has(parentPath)) nodes.get(parentPath)!.children.push(node)
    else roots.push(node)
  }
  return sortedTree(roots)
}

function collectVisibleControls(metrics: MapMetrics): ControlEntry[] {
  const fromPages = metrics.visiblePages.flatMap(p => (p.elements ?? []).map(element => ({ holder: p.path, element })))
  const fromSurfaces = metrics.surfaces.flatMap(s => s.elements.map(element => ({ holder: `surface ${s.id}`, element })))
  return [...fromPages, ...fromSurfaces]
}

function findDuplicateLabels(entries: ControlEntry[]): Array<{ label: string; count: number }> {
  const counts = new Map<string, { label: string; count: number }>()
  for (const { element } of entries) {
    const trimmed = element.label.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    const existing = counts.get(key)
    if (existing) existing.count += 1
    else counts.set(key, { label: trimmed, count: 1 })
  }
  return [...counts.values()]
    .filter(entry => entry.count >= DUPLICATE_LABEL_THRESHOLD)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

function pathAncestors(routePath: string): string[] {
  if (routePath === ROOT_PATH) return []
  const segments = routePath.split('/').filter(Boolean)
  const ancestors: string[] = []
  for (let i = segments.length - 1; i >= 1; i--) {
    ancestors.push('/' + segments.slice(0, i).join('/'))
  }
  ancestors.push(ROOT_PATH)
  return ancestors
}

function parentPathOf(page: Page, byPath: Map<string, Page>): string | null {
  if (page.parent && page.parent !== page.path && byPath.has(page.parent)) return page.parent
  for (const ancestor of pathAncestors(page.path)) {
    if (byPath.has(ancestor)) return ancestor
  }
  return null
}

function hasParentCycle(startPath: string, parentMap: Map<string, string | null>): boolean {
  const seen = new Set<string>([startPath])
  let current = parentMap.get(startPath) ?? null
  while (current !== null) {
    if (seen.has(current)) return true
    seen.add(current)
    current = parentMap.get(current) ?? null
  }
  return false
}

function comparePaths(a: string, b: string): number {
  if (a === ROOT_PATH && b !== ROOT_PATH) return -1
  if (b === ROOT_PATH && a !== ROOT_PATH) return 1
  return a.localeCompare(b)
}

function sortedTree(nodes: RouteNode[]): RouteNode[] {
  return [...nodes]
    .sort((a, b) => comparePaths(a.page.path, b.page.path))
    .map(node => ({ page: node.page, children: sortedTree(node.children) }))
}
