// Targeted lexical retrieval over the per-request view: returns a small structured slice grounded in
// existing graph entries and stable IDs, plus the route/opener edges needed to reach each match.
import { findControlTo, selectorOf, surfacesOn, titleOf, type Located, type PageContext } from '../graph/lookup'
import { isReadOnlyAction, isRequestAction, type GraphAction, type GraphElement, type Page, type Param, type Surface } from '../graph/schema'
import { locatedChain } from './steps'
import { inline } from './text'
import { currentContext, currentPage, pageContext, pathOfPattern, type View } from './view'

export type RetrievedPage = {
  path: string
  title: string
  description?: string
  keywords?: string[]
  parent?: string
}

export type RetrievedControl = {
  id: string
  label: string
  role?: string
  description?: string
  to?: string
  opens?: string
  reveals?: boolean
}

export type RetrievedSurface = {
  id: string
  description?: string
  controls: RetrievedControl[]
}

export type RouteStep = {
  label: string
  to?: string
  opens?: string
}

export type RetrievedMatch = {
  page: RetrievedPage
  controls: RetrievedControl[]
  surfaces: RetrievedSurface[]
  route_from_current: RouteStep[]
}

export type RetrievedAction = {
  name: string
  description: string
  run?: GraphAction['run']
  readOnly?: boolean
  confirm?: boolean
  page?: string
  element?: string
  params?: Record<string, Omit<Param, 'element'>>
  required?: string[]
  returns?: string
}

export type GraphSlice = {
  matches: RetrievedMatch[]
  actions: RetrievedAction[]
}

const MAX_MATCHED_PAGES = 4
const MAX_MATCHED_CONTROLS = 6
const MAX_MATCHED_ACTIONS = 6
const MAX_ROUTE_DEPTH = 3
const PREFIX_MIN_LENGTH = 4
const PREFIX_STRENGTH = 0.6

const WEIGHT_PAGE_TITLE = 5
const WEIGHT_PAGE_KEYWORDS = 4
const WEIGHT_PAGE_PATH = 3
const WEIGHT_PAGE_DESCRIPTION = 2
const WEIGHT_CONTROL_LABEL = 4
const WEIGHT_CONTROL_ID = 3
const WEIGHT_CONTROL_DESCRIPTION = 2
const WEIGHT_ACTION_NAME = 5
const WEIGHT_ACTION_KEYWORDS = 4
const WEIGHT_ACTION_DESCRIPTION = 3
const WEIGHT_ACTION_PARAMS = 2
const WEIGHT_ACTION_RETURNS = 1

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'to', 'in', 'on', 'of', 'for', 'is', 'it', 'my', 'me', 'do', 'go',
  'be', 'am', 'are', 'was', 'at', 'by', 'as', 'or', 'and', 'if', 'so', 'we', 'you',
  'your', 'our', 'can', 'could', 'would', 'should', 'will', 'how', 'where', 'what',
  'which', 'who', 'please', 'want', 'need', 'this', 'that', 'these', 'those', 'with',
  'from', 'into', 'about', 'here', 'there', 'some', 'any', 'turn', 'get', 'let',
])

type ScoredControl = { element: GraphElement; score: number; index: number }
type SurfaceHits = Map<string, { surface: Surface; controls: GraphElement[]; score: number }>
type RouteInfo = { steps: RouteStep[]; surfaces: SurfaceEntry[] }
type SurfaceEntry = { surface: Surface; controls: GraphElement[] }
type PageCandidate = {
  page: Page
  index: number
  score: number
  controls: GraphElement[]
  surfaceHits: SurfaceEntry[]
}

export function retrieveGraphSlice(view: View, actions: GraphAction[], query: string): GraphSlice {
  const terms = queryTerms(query)
  if (terms.length === 0) return { matches: [], actions: [] }
  const pagePaths = new Set(view.graph.pages.map(p => p.path))
  const surfaceHitsByPage = collectSurfaceHits(view, terms, pagePaths)
  const candidates = rankPages(view, terms, surfaceHitsByPage)
  const matches = candidates.map(candidate => buildMatch(view, candidate, pagePaths))
  const matchedControlIds = new Set(matches.flatMap(m => [
    ...m.controls.map(c => c.id),
    ...m.surfaces.flatMap(s => s.controls.map(c => c.id)),
  ]))
  const retrievedActions = rankActions(actions, terms, matchedControlIds).map(action => toRetrievedAction(action, view))
  return { matches, actions: retrievedActions }
}

export function formatGraphSlice(slice: GraphSlice): string {
  if (slice.matches.length === 0 && slice.actions.length === 0) return ''
  return `Retrieved graph slice for this request (exact entries from the app map; controls[].id, page.path, and actions[].name are valid):\n${JSON.stringify(slice)}`
}

function rankPages(view: View, terms: string[], surfaceHitsByPage: Map<string, SurfaceHits>): PageCandidate[] {
  const candidates: PageCandidate[] = []
  view.graph.pages.forEach((page, index) => {
    const matchedControls = rankControls(page.elements ?? [], terms)
    const ownControlScore = matchedControls[0]?.score ?? 0
    const pageHits = surfaceHitsByPage.get(page.path)
    const surfaceScore = pageHits ? Math.max(0, ...[...pageHits.values()].map(h => h.score)) : 0
    const score = scorePageFields(page, terms) + ownControlScore + surfaceScore
    if (score <= 0) return
    candidates.push({
      page,
      index,
      score,
      controls: matchedControls.slice(0, MAX_MATCHED_CONTROLS).map(c => c.element),
      surfaceHits: pageHits ? [...pageHits.values()].map(({ surface, controls }) => ({ surface, controls })) : [],
    })
  })
  return candidates
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_MATCHED_PAGES)
}

function buildMatch(view: View, candidate: PageCandidate, pagePaths: Set<string>): RetrievedMatch {
  const route = routeFromCurrent(view, candidate.page)
  const { pageOpeners, surfaces: matchedSurfaces } = resolveSurfaceOpeners(pageContext(view, candidate.page), candidate.surfaceHits)
  const controls = deduplicateControls([...candidate.controls, ...pageOpeners])
  const surfaces = mergeSurfaces([...route.surfaces, ...matchedSurfaces], pagePaths)
  return {
    page: toRetrievedPage(candidate.page),
    controls: controls.map(control => toRetrievedControl(control, pagePaths)),
    surfaces,
    route_from_current: route.steps,
  }
}

function collectSurfaceHits(view: View, terms: string[], pagePaths: Set<string>): Map<string, SurfaceHits> {
  const byPage = new Map<string, SurfaceHits>()
  const presence = surfacePresence(view)
  const current = currentPage(view)
  for (const surface of view.graph.surfaces) {
    const pages = presence.get(surface.id)
    if (!pages || pages.length === 0) continue
    const nonNav = surface.elements.filter(e => !e.to || !pagePaths.has(e.to))
    const matched = rankControls(nonNav, terms)
    if (matched.length === 0) continue
    const controls = matched.slice(0, MAX_MATCHED_CONTROLS).map(c => c.element)
    const targetPages = targetPagesForSurface(surface, pages, current)
    for (const targetPath of targetPages) {
      const map = byPage.get(targetPath) ?? new Map()
      map.set(surface.id, { surface, controls, score: matched[0].score })
      byPage.set(targetPath, map)
    }
  }
  return byPage
}

// Shared surfaces present on the current page attach there so they don't fan out to every page.
function targetPagesForSurface(surface: Surface, pages: string[], current: Page | undefined): string[] {
  const isScoped = surface.on !== undefined && pages.length <= 2
  if (isScoped) return pages
  if (current && pages.includes(current.path)) return [current.path]
  return [pages[0]]
}

function surfacePresence(view: View): Map<string, string[]> {
  const presence = new Map<string, string[]>()
  for (const page of view.graph.pages) {
    for (const surface of surfacesOn(pageContext(view, page))) {
      const list = presence.get(surface.id) ?? []
      list.push(page.path)
      presence.set(surface.id, list)
    }
  }
  return presence
}

function deduplicateControls(controls: GraphElement[]): GraphElement[] {
  const seen = new Set<string>()
  return controls.filter(control => {
    if (seen.has(control.id)) return false
    seen.add(control.id)
    return true
  })
}

function resolveSurfaceOpeners(
  context: PageContext,
  entries: SurfaceEntry[],
): { pageOpeners: GraphElement[]; surfaces: SurfaceEntry[] } {
  const pageOpeners: GraphElement[] = []
  const surfaces: SurfaceEntry[] = []
  for (const entry of entries) {
    const first = entry.controls[0]
    if (first) {
      for (const item of locatedChain(context, { element: first, surface: entry.surface })) {
        if (!item.surface) {
          pageOpeners.push(item.element)
        } else if (item.surface.id !== entry.surface.id) {
          surfaces.push({ surface: item.surface, controls: [item.element] })
        }
      }
    }
    surfaces.push(entry)
  }
  return { pageOpeners, surfaces }
}

function mergeSurfaces(entries: SurfaceEntry[], pagePaths: Set<string>): RetrievedSurface[] {
  const byId = new Map<string, { surface: Surface; controls: GraphElement[]; seen: Set<string> }>()
  for (const entry of entries) {
    const existing = byId.get(entry.surface.id) ?? { surface: entry.surface, controls: [], seen: new Set<string>() }
    for (const control of entry.controls) {
      if (existing.seen.has(control.id)) continue
      existing.seen.add(control.id)
      existing.controls.push(control)
    }
    byId.set(entry.surface.id, existing)
  }
  return [...byId.values()].map(({ surface, controls }) => {
    const description = inline(surface.description ?? '')
    return {
      id: surface.id,
      ...(description ? { description } : {}),
      controls: controls.map(c => toRetrievedControl(c, pagePaths)),
    }
  })
}

function routeFromCurrent(view: View, target: Page): RouteInfo {
  const currentPath = view.current.page.path
  if (!currentPath || currentPath === target.path) return { steps: [], surfaces: [] }
  const currentCtx = currentContext(view)
  const direct = findControlTo(currentCtx, target.path)
  if (direct) return routeFromLocated(currentCtx, direct)
  return routeByParents(view, target) ?? routeByBfs(view, target) ?? { steps: [{ label: titleOf(target), to: target.path }], surfaces: [] }
}

function routeByParents(view: View, target: Page): RouteInfo | null {
  const currentCtx = currentContext(view)
  const chain: Page[] = [target]
  let cursor = target
  while (chain.length <= MAX_ROUTE_DEPTH && cursor.parent) {
    const parent = view.graph.pages.find(p => p.path === cursor.parent)
    if (!parent || chain.some(p => p.path === parent.path)) break
    chain.unshift(parent)
    if (parent.path === currentCtx.page.path || findControlTo(currentCtx, parent.path)) {
      return assembleChainRoute(view, chain)
    }
    cursor = parent
  }
  return null
}

function assembleChainRoute(view: View, chain: Page[]): RouteInfo {
  const currentCtx = currentContext(view)
  const steps: RouteStep[] = []
  const surfaces: SurfaceEntry[] = []
  if (chain[0].path !== currentCtx.page.path) {
    const first = findControlTo(currentCtx, chain[0].path)
    if (first) {
      const part = routeFromLocated(currentCtx, first)
      steps.push(...part.steps)
      surfaces.push(...part.surfaces)
    } else {
      steps.push({ label: titleOf(chain[0]), to: chain[0].path })
    }
  }
  for (let i = 0; i < chain.length - 1; i++) {
    const fromPage = chain[i]
    const nextPage = chain[i + 1]
    const ctx = fromPage.path === currentCtx.page.path ? currentCtx : pageContext(view, fromPage)
    const link = findControlTo(ctx, nextPage.path)
    if (link) {
      const part = routeFromLocated(ctx, link)
      steps.push(...part.steps)
      if (fromPage.path === currentCtx.page.path) surfaces.push(...part.surfaces)
    } else {
      steps.push({ label: titleOf(nextPage), to: nextPage.path })
    }
  }
  return { steps, surfaces }
}

type BfsNode = { context: PageContext; depth: number; steps: RouteStep[]; surfaces: SurfaceEntry[] }

function routeByBfs(view: View, target: Page): RouteInfo | null {
  const pagesByPath = new Map(view.graph.pages.map(p => [p.path, p]))
  const currentCtx = currentContext(view)
  const visited = new Set<string>([currentCtx.page.path])
  const queue: BfsNode[] = [{ context: currentCtx, depth: 0, steps: [], surfaces: [] }]
  while (queue.length > 0) {
    const node = queue.shift()!
    if (node.depth >= MAX_ROUTE_DEPTH) continue
    for (const { targetPath, located } of outgoingLinks(node.context, pagesByPath)) {
      if (visited.has(targetPath)) continue
      visited.add(targetPath)
      const hop = routeFromLocated(node.context, located)
      const steps = [...node.steps, ...hop.steps]
      const surfaces = node.depth === 0 ? [...node.surfaces, ...hop.surfaces] : node.surfaces
      if (targetPath === target.path) return { steps, surfaces }
      const nextPage = pagesByPath.get(targetPath)
      if (nextPage) queue.push({ context: pageContext(view, nextPage), depth: node.depth + 1, steps, surfaces })
    }
  }
  return null
}

function outgoingLinks(context: PageContext, pagesByPath: Map<string, Page>): { targetPath: string; located: Located }[] {
  const seen = new Set<string>()
  const links: { targetPath: string; located: Located }[] = []
  const collect = (elements: GraphElement[], surface?: Surface) => {
    for (const element of elements) {
      if (!element.to || !pagesByPath.has(element.to) || seen.has(element.to) || !selectorOf(element)) continue
      seen.add(element.to)
      links.push({ targetPath: element.to, located: surface ? { element, surface } : { element } })
    }
  }
  collect(context.page.elements ?? [])
  for (const surface of surfacesOn(context)) collect(surface.elements, surface)
  return links
}

function routeFromLocated(context: PageContext, located: Located): RouteInfo {
  const chain = locatedChain(context, located)
  const steps: RouteStep[] = []
  const surfaces: SurfaceEntry[] = []
  chain.forEach((item, index) => {
    const isLast = index === chain.length - 1
    const label = inline(item.element.label)
    if (isLast && item.element.to) {
      steps.push({ label, to: item.element.to })
    } else if (item.element.opens) {
      steps.push({ label, opens: item.element.opens })
    } else if (item.element.to) {
      steps.push({ label, to: item.element.to })
    }
    if (item.surface) surfaces.push({ surface: item.surface, controls: [item.element] })
  })
  return { steps, surfaces }
}

function rankActions(actions: GraphAction[], terms: string[], matchedControlIds: Set<string>): GraphAction[] {
  const scored = actions.flatMap((action, index) => {
    const fieldScore = scoreActionFields(action, terms)
    const controlBoost = action.element && matchedControlIds.has(action.element) ? 1 : 0
    const score = fieldScore + controlBoost
    return score > 0 ? [{ action, score, index }] : []
  })
  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_MATCHED_ACTIONS)
    .map(item => item.action)
}

function rankControls(elements: GraphElement[], terms: string[]): ScoredControl[] {
  return elements
    .map((element, index) => ({ element, score: scoreControlFields(element, terms), index }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
}

function scorePageFields(page: Page, terms: string[]): number {
  const keywords = (page.keywords ?? []).join(' ')
  return (
    scoreField(titleOf(page), terms, WEIGHT_PAGE_TITLE) +
    scoreField(keywords, terms, WEIGHT_PAGE_KEYWORDS) +
    scoreField(page.path, terms, WEIGHT_PAGE_PATH) +
    scoreField(page.description ?? '', terms, WEIGHT_PAGE_DESCRIPTION)
  )
}

function scoreControlFields(element: GraphElement, terms: string[]): number {
  return (
    scoreField(element.label, terms, WEIGHT_CONTROL_LABEL) +
    scoreField(element.id, terms, WEIGHT_CONTROL_ID) +
    scoreField(element.description ?? '', terms, WEIGHT_CONTROL_DESCRIPTION)
  )
}

function scoreActionFields(action: GraphAction, terms: string[]): number {
  const keywords = (action.keywords ?? []).join(' ')
  const paramText = Object.entries(action.params ?? {})
    .flatMap(([name, param]) => [name, param.description ?? '', ...(param.enum ?? []).map(String)])
    .join(' ')
  return (
    scoreField(action.name, terms, WEIGHT_ACTION_NAME) +
    scoreField(keywords, terms, WEIGHT_ACTION_KEYWORDS) +
    scoreField(action.description, terms, WEIGHT_ACTION_DESCRIPTION) +
    scoreField(paramText, terms, WEIGHT_ACTION_PARAMS) +
    scoreField(action.returns ?? '', terms, WEIGHT_ACTION_RETURNS)
  )
}

function toRetrievedPage(page: Page): RetrievedPage {
  const description = inline(page.description ?? '')
  const keywords = (page.keywords ?? []).map(inline).filter(Boolean)
  return {
    path: page.path,
    title: inline(titleOf(page)),
    ...(description ? { description } : {}),
    ...(keywords.length ? { keywords } : {}),
    ...(page.parent ? { parent: page.parent } : {}),
  }
}

function toRetrievedControl(element: GraphElement, pagePaths: Set<string>): RetrievedControl {
  const description = inline(element.description ?? '')
  return {
    id: element.id,
    label: inline(element.label),
    ...(element.role ? { role: element.role } : {}),
    ...(description ? { description } : {}),
    ...(element.to && pagePaths.has(element.to) ? { to: element.to } : {}),
    ...(element.opens ? { opens: element.opens } : {}),
    ...(element.reveals === true ? { reveals: true } : {}),
  }
}

function toRetrievedParams(params: Record<string, Param> | undefined): Record<string, Omit<Param, 'element'>> | undefined {
  if (!params) return undefined
  const entries = Object.entries(params).map(([name, param]) => {
    const description = param.description ? inline(param.description) : undefined
    return [
      name,
      {
        ...(param.type ? { type: param.type } : {}),
        ...(param.enum ? { enum: param.enum } : {}),
        ...(description ? { description } : {}),
      },
    ] as const
  })
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function toRetrievedAction(action: GraphAction, view: View): RetrievedAction {
  const page = action.page ? pathOfPattern(view, action.page) : undefined
  const params = toRetrievedParams(action.params)
  const returns = action.returns ? inline(action.returns) : undefined
  return {
    name: action.name,
    description: inline(action.description),
    ...(action.run ? { run: action.run } : {}),
    ...(isRequestAction(action) ? { readOnly: isReadOnlyAction(action) } : {}),
    ...(action.confirm ? { confirm: true } : {}),
    ...(page ? { page } : {}),
    ...(action.element ? { element: action.element } : {}),
    ...(params ? { params } : {}),
    ...(action.required?.length ? { required: action.required } : {}),
    ...(returns ? { returns } : {}),
  }
}

function queryTerms(query: string): string[] {
  const raw = tokenize(query)
  const kept = raw.filter(token => token.length >= 2 && !STOP_WORDS.has(token))
  return [...new Set(kept.map(normalizeToken))]
}

function tokenize(text: string): string[] {
  if (!text) return []
  const split = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
  return split.match(/[\p{L}\p{N}]+/gu) ?? []
}

function normalizeToken(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`
  if (token.length > 4 && /(?:sh|ch|x|z)es$/.test(token)) return token.slice(0, -2)
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us') && !token.endsWith('is')) {
    return token.slice(0, -1)
  }
  return token
}

function matchStrength(queryTerm: string, fieldToken: string): number {
  if (queryTerm === fieldToken) return 1
  if (
    Math.min(queryTerm.length, fieldToken.length) >= PREFIX_MIN_LENGTH &&
    (queryTerm.startsWith(fieldToken) || fieldToken.startsWith(queryTerm))
  ) {
    return PREFIX_STRENGTH
  }
  return 0
}

function scoreField(text: string, terms: string[], weight: number): number {
  if (!text) return 0
  const fieldTokens = tokenize(text).map(normalizeToken)
  if (fieldTokens.length === 0) return 0
  let total = 0
  for (const term of terms) {
    let best = 0
    for (const token of fieldTokens) {
      const strength = matchStrength(term, token)
      if (strength > best) best = strength
      if (best === 1) break
    }
    total += best * weight
  }
  return total
}
