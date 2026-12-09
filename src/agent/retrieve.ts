// Targeted lexical retrieval over the per-request view: prunes the graph into a minimal JSON sub-graph
// (same pages/surfaces/actions shape) keeping matched elements inside their real parent and opener chains.
import { findControlTo, findElement, selectorOf, surfacesOn, titleOf, type Located, type PageContext } from '../graph/lookup'
import { isReadOnlyAction, isRequestAction, type GraphAction, type GraphElement, type Page, type Param, type Surface } from '../graph/schema'
import { locatedChain } from './steps'
import { inline } from './text'
import type { ToolObservation, Turn } from './types'
import { currentContext, currentPage, pageContext, pageOfPattern, pathOfPattern, type View } from './view'

export type PrunedElement = {
  id: string
  label: string
  role?: string
  description?: string
  to?: string
  opens?: string
  reveals?: boolean
}

export type PrunedPage = {
  path: string
  title: string
  description?: string
  keywords?: string[]
  parent?: string
  elements?: PrunedElement[]
}

export type PrunedSurface = {
  id: string
  description?: string
  everyPage?: boolean
  on?: string[]
  pageCount?: number
  elements?: PrunedElement[]
}

export type PrunedAction = {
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

export type CurrentLocation = {
  path: string
  title?: string
  surfaces?: string[]
}

export type PrunedGraphSlice = {
  app?: { name: string; description?: string }
  pages: PrunedPage[]
  record_pages?: PrunedPage[]
  surfaces: PrunedSurface[]
  actions: PrunedAction[]
  current?: CurrentLocation
}

export type MapSliceOptions = {
  query: string
  history?: Turn[]
  observations?: ToolObservation[]
}

const MAX_MATCHED_PAGES = 5
const MAX_MATCHED_SURFACES = 4
const MAX_MATCHED_CONTROLS = 6
const MAX_MATCHED_ACTIONS = 6
const MAX_LISTED_PAGES = 5
const MAX_OWNING_PAGES = 2
const MAX_ROUTE_DEPTH = 3
const PREFIX_MIN_LENGTH = 4
const PREFIX_STRENGTH = 0.6
const STRONG_MATCH_SCORE = 4
const STRONG_PAGE_SCORE = 8
const MIN_RELATIVE_SCORE = 0.5
const MIN_RELATIVE_PAGE_SCORE = 0.4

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
  'from', 'into', 'about', 'here', 'there', 'some', 'any', 'turn', 'switch', 'get', 'let',
])

type ScoredControl = { element: GraphElement; score: number; index: number }
type PageBucket = { page: Page; controls: GraphElement[]; seen: Set<string> }
type SurfaceBucket = { surface: Surface; controls: GraphElement[]; seen: Set<string> }
type Collector = {
  pages: Map<string, PageBucket>
  surfaces: Map<string, SurfaceBucket>
  presence: Map<string, string[]>
  pagePaths: Set<string>
}

export function buildMapSlice(view: View, actions: GraphAction[], options: MapSliceOptions): PrunedGraphSlice {
  if (options.observations && options.observations.length > 0) {
    return observationSlice(view, actions, options.query)
  }
  const direct = retrieveGraphSlice(view, actions, options.query)
  if (direct) return direct
  const lastUser = [...(options.history ?? [])].reverse().find(turn => turn.role === 'user')
  if (lastUser) {
    const fromHistory = retrieveGraphSlice(view, actions, `${lastUser.text} ${options.query}`)
    if (fromHistory) return fromHistory
  }
  return fallbackIndexSlice(view, actions)
}

export function retrieveGraphSlice(view: View, actions: GraphAction[], query: string): PrunedGraphSlice | null {
  const terms = queryTerms(query)
  if (terms.length === 0) return null
  const collector = createCollector(view)
  const topPageScore = collectMatchedPages(view, terms, collector)
  collectMatchedSurfaces(view, { terms, topPageScore }, collector)
  const matchedActions = collectMatchedActions(view, actions, { terms, collector })
  if (collector.pages.size === 0 && collector.surfaces.size === 0 && matchedActions.length === 0) {
    return null
  }
  return assembleSlice(view, { collector, actions: matchedActions, includeRecordPages: hasReadApi(matchedActions) })
}

export function serializeMapSlice(slice: PrunedGraphSlice): string {
  return JSON.stringify(slice)
}

function observationSlice(view: View, actions: GraphAction[], query: string): PrunedGraphSlice {
  const index = fallbackIndexSlice(view, actions)
  const direct = retrieveGraphSlice(view, actions, query)
  if (!direct) return index
  const pagesByPath = new Map(direct.pages.map(p => [p.path, p]))
  const surfacesById = new Map(direct.surfaces.map(s => [s.id, s]))
  return {
    ...(index.app ? { app: index.app } : {}),
    pages: index.pages.map(p => pagesByPath.get(p.path) ?? p),
    ...(index.record_pages ? { record_pages: index.record_pages } : {}),
    surfaces: index.surfaces.map(s => surfacesById.get(s.id) ?? s),
    actions: index.actions,
    ...(index.current ? { current: index.current } : {}),
  }
}

function fallbackIndexSlice(view: View, actions: GraphAction[]): PrunedGraphSlice {
  const presence = surfacePresence(view)
  const app = appSection(view)
  const pages = view.graph.pages.map(page => toPrunedPage(page, [], new Set()))
  const recordPages = hasReadApi(actions) ? recordPagesSection(view) : undefined
  const surfaces = view.graph.surfaces
    .filter(s => s.elements.length > 0 && presence.has(s.id))
    .map(s => toPrunedSurface(s, view, { presentOn: presence.get(s.id)!, controls: [], pagePaths: new Set() }))
  const prunedActions = actions.map(action => toPrunedAction(action, view))
  const current = currentSection(view, presence)
  return {
    ...(app ? { app } : {}),
    pages,
    ...(recordPages ? { record_pages: recordPages } : {}),
    surfaces,
    actions: prunedActions,
    ...(current ? { current } : {}),
  }
}

function createCollector(view: View): Collector {
  return {
    pages: new Map(),
    surfaces: new Map(),
    presence: surfacePresence(view),
    pagePaths: new Set(view.graph.pages.map(p => p.path)),
  }
}

function addPage(collector: Collector, page: Page, controls: GraphElement[] = []): void {
  const bucket = collector.pages.get(page.path) ?? { page, controls: [], seen: new Set<string>() }
  for (const control of controls) {
    if (bucket.seen.has(control.id)) continue
    bucket.seen.add(control.id)
    bucket.controls.push(control)
  }
  collector.pages.set(page.path, bucket)
}

function addSurface(collector: Collector, surface: Surface, controls: GraphElement[]): void {
  const bucket = collector.surfaces.get(surface.id) ?? { surface, controls: [], seen: new Set<string>() }
  for (const control of controls) {
    if (bucket.seen.has(control.id)) continue
    bucket.seen.add(control.id)
    bucket.controls.push(control)
  }
  collector.surfaces.set(surface.id, bucket)
}

function addLocatedWithOpeners(context: PageContext, located: Located, collector: Collector): void {
  for (const item of locatedChain(context, located)) {
    if (item.surface) {
      addSurface(collector, item.surface, [item.element])
    } else {
      addPage(collector, context.page, [item.element])
    }
  }
}

function collectMatchedPages(view: View, terms: string[], collector: Collector): number {
  const scored = view.graph.pages.flatMap((page, index) => {
    const matchedControls = rankControls(page.elements ?? [], terms)
    const controlScore = matchedControls[0]?.score ?? 0
    const controlFloor = controlScore >= STRONG_MATCH_SCORE ? controlScore * MIN_RELATIVE_SCORE : 0
    const controls = matchedControls.filter(c => c.score >= controlFloor).slice(0, MAX_MATCHED_CONTROLS).map(c => c.element)
    const score = scorePageFields(page, terms) + controlScore
    return score > 0 ? [{ page, index, score, controls }] : []
  })
  if (scored.length === 0) return 0
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  const topScore = scored[0].score
  const pageFloor = topScore >= STRONG_PAGE_SCORE ? topScore * MIN_RELATIVE_PAGE_SCORE : 0
  const top = scored.filter(item => item.score >= pageFloor).slice(0, MAX_MATCHED_PAGES)
  for (const item of top) {
    addPage(collector, item.page, item.controls)
    collectRouteSurfaces(view, item.page, collector)
  }
  return topScore
}

type SurfaceCandidate = {
  surface: Surface
  presentOn: string[]
  matched: ScoredControl[]
  score: number
  index: number
}

function collectMatchedSurfaces(
  view: View,
  match: { terms: string[]; topPageScore: number },
  collector: Collector,
): void {
  const candidates: SurfaceCandidate[] = []
  view.graph.surfaces.forEach((surface, index) => {
    const presentOn = collector.presence.get(surface.id)
    if (!presentOn || presentOn.length === 0) return
    const nonNav = surface.elements.filter(e => !e.to || !collector.pagePaths.has(e.to))
    const matched = rankControls(nonNav, match.terms)
    if (matched.length === 0) return
    candidates.push({ surface, presentOn, matched, score: matched[0].score, index })
  })
  if (candidates.length === 0) return
  const maxScore = Math.max(match.topPageScore, ...candidates.map(c => c.score))
  const floor = maxScore >= STRONG_MATCH_SCORE ? maxScore * MIN_RELATIVE_SCORE : 0
  const kept = candidates
    .filter(c => c.score >= floor)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_MATCHED_SURFACES)
  const current = currentPage(view)
  for (const item of kept) {
    const controls = item.matched.filter(c => c.score >= floor).slice(0, MAX_MATCHED_CONTROLS).map(c => c.element)
    const onCurrent = current !== undefined && item.presentOn.includes(current.path)
    if (!onCurrent) ensureOwningPages(view, item.presentOn, collector)
    const hostPath = onCurrent ? current.path : item.presentOn[0]
    const hostPage = view.graph.pages.find(p => p.path === hostPath)
    if (hostPage) addSurfaceWithOpeners(pageContext(view, hostPage), { surface: item.surface, controls }, collector)
  }
}

function addSurfaceWithOpeners(
  context: PageContext,
  entry: { surface: Surface; controls: GraphElement[] },
  collector: Collector,
): void {
  const first = entry.controls[0]
  if (first) {
    for (const item of locatedChain(context, { element: first, surface: entry.surface })) {
      if (item.surface && item.surface.id !== entry.surface.id) {
        addSurface(collector, item.surface, [item.element])
      } else if (!item.surface) {
        addPage(collector, context.page, [item.element])
      }
    }
  }
  addSurface(collector, entry.surface, entry.controls)
}

function ensureOwningPages(view: View, presentOn: string[], collector: Collector): void {
  let added = 0
  for (const path of presentOn) {
    if (added >= MAX_OWNING_PAGES) break
    const page = view.graph.pages.find(p => p.path === path)
    if (!page) continue
    addPage(collector, page)
    if (added === 0) collectRouteSurfaces(view, page, collector)
    added += 1
  }
}

function collectMatchedActions(
  view: View,
  actions: GraphAction[],
  query: { terms: string[]; collector: Collector },
): GraphAction[] {
  const matchedIds = matchedControlIds(query.collector)
  const scored = actions.flatMap((action, index) => {
    const fieldScore = scoreActionFields(action, query.terms)
    const controlBoost = action.element && matchedIds.has(action.element) ? 1 : 0
    const score = fieldScore + controlBoost
    return score > 0 ? [{ action, score, index }] : []
  })
  const dynamicHit = view.dynamicPages.some(page => scorePageFields(page, query.terms) > 0)
  const kept = scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_MATCHED_ACTIONS)
    .map(item => item.action)
  const withDynamicReads = dynamicHit && !hasReadApi(kept)
    ? [...kept, ...actions.filter(a => isRequestAction(a) && isReadOnlyAction(a)).slice(0, MAX_MATCHED_ACTIONS - kept.length)]
    : kept
  for (const action of withDynamicReads) attachActionLocation(view, action, query.collector)
  return withDynamicReads
}

function attachActionLocation(view: View, action: GraphAction, collector: Collector): void {
  if (!action.page) return
  const page = pageOfPattern(view, action.page)
  if (!page) return
  const located = action.element ? findElement(pageContext(view, page), action.element) : null
  if (located) {
    addLocatedWithOpeners(pageContext(view, page), located, collector)
  } else {
    addPage(collector, page)
  }
  collectRouteSurfaces(view, page, collector)
}

function matchedControlIds(collector: Collector): Set<string> {
  const ids = new Set<string>()
  for (const bucket of collector.pages.values()) {
    for (const c of bucket.controls) ids.add(c.id)
  }
  for (const bucket of collector.surfaces.values()) {
    for (const c of bucket.controls) ids.add(c.id)
  }
  return ids
}

function collectRouteSurfaces(view: View, target: Page, collector: Collector): void {
  const currentPath = view.current.page.path
  if (!currentPath || currentPath === target.path) return
  const currentCtx = currentContext(view)
  const direct = findControlTo(currentCtx, target.path)
  if (direct) {
    addRouteChain(currentCtx, direct, collector)
    return
  }
  const parentHit = firstReachableAncestor(view, target)
  if (parentHit) {
    addRouteChain(currentCtx, parentHit, collector)
    return
  }
  const bfsFirst = firstBfsLink(view, target)
  if (bfsFirst) addRouteChain(currentCtx, bfsFirst, collector)
}

function addRouteChain(context: PageContext, located: Located, collector: Collector): void {
  for (const item of locatedChain(context, located)) {
    if (item.surface) addSurface(collector, item.surface, [item.element])
  }
}

function firstReachableAncestor(view: View, target: Page): Located | null {
  const currentCtx = currentContext(view)
  const seen = new Set<string>([target.path])
  let cursor = target
  while (seen.size <= MAX_ROUTE_DEPTH && cursor.parent) {
    const parent = view.graph.pages.find(p => p.path === cursor.parent)
    if (!parent || seen.has(parent.path)) break
    seen.add(parent.path)
    if (parent.path === currentCtx.page.path) return null
    const direct = findControlTo(currentCtx, parent.path)
    if (direct) return direct
    cursor = parent
  }
  return null
}

type BfsEntry = { context: PageContext; depth: number; firstLink?: Located }

function firstBfsLink(view: View, target: Page): Located | null {
  const pagesByPath = new Map(view.graph.pages.map(p => [p.path, p]))
  const currentCtx = currentContext(view)
  const visited = new Set<string>([currentCtx.page.path])
  const queue: BfsEntry[] = [{ context: currentCtx, depth: 0 }]
  while (queue.length > 0) {
    const node = queue.shift()!
    if (node.depth >= MAX_ROUTE_DEPTH) continue
    for (const { targetPath, located } of outgoingLinks(node.context, pagesByPath)) {
      if (visited.has(targetPath)) continue
      visited.add(targetPath)
      const firstLink = node.firstLink ?? located
      if (targetPath === target.path) return firstLink
      const nextPage = pagesByPath.get(targetPath)
      if (nextPage) queue.push({ context: pageContext(view, nextPage), depth: node.depth + 1, firstLink })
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

function assembleSlice(
  view: View,
  parts: { collector: Collector; actions: GraphAction[]; includeRecordPages: boolean },
): PrunedGraphSlice {
  const { collector, actions, includeRecordPages } = parts
  const app = appSection(view)
  const pages = [...collector.pages.values()].map(b => toPrunedPage(b.page, b.controls, collector.pagePaths))
  const recordPages = includeRecordPages ? recordPagesSection(view) : undefined
  const surfaces = [...collector.surfaces.values()].map(b =>
    toPrunedSurface(b.surface, view, {
      presentOn: collector.presence.get(b.surface.id) ?? [],
      controls: b.controls,
      pagePaths: collector.pagePaths,
    }),
  )
  const prunedActions = actions.map(action => toPrunedAction(action, view))
  const shownSurfaceIds = new Set(surfaces.map(s => s.id))
  const current = currentSection(view, collector.presence, shownSurfaceIds)
  return {
    ...(app ? { app } : {}),
    pages,
    ...(recordPages ? { record_pages: recordPages } : {}),
    surfaces,
    actions: prunedActions,
    ...(current ? { current } : {}),
  }
}

function appSection(view: View): { name: string; description?: string } | undefined {
  const name = inline(view.graph.app?.name ?? '')
  if (!name) return undefined
  const description = inline(view.graph.app?.description ?? '')
  return { name, ...(description ? { description } : {}) }
}

function recordPagesSection(view: View): PrunedPage[] | undefined {
  if (view.dynamicPages.length === 0) return undefined
  return view.dynamicPages.map(page => toPrunedPage(page, [], new Set()))
}

function currentSection(
  view: View,
  presence: Map<string, string[]>,
  shownSurfaceIds?: Set<string>,
): CurrentLocation | undefined {
  const path = view.current.page.path
  if (!path) return undefined
  const page = currentPage(view)
  const directSurfaces = surfacesOn(currentContext(view))
    .filter(s => presence.has(s.id) && (!shownSurfaceIds || shownSurfaceIds.has(s.id)) && (s.on !== undefined || !view.opened.has(s.id)))
    .map(s => s.id)
  return {
    path,
    ...(page ? { title: inline(titleOf(page)) } : {}),
    ...(directSurfaces.length ? { surfaces: directSurfaces } : {}),
  }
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

function hasReadApi(actions: GraphAction[]): boolean {
  return actions.some(a => isRequestAction(a) && isReadOnlyAction(a))
}

function toPrunedPage(page: Page, controls: GraphElement[], pagePaths: Set<string>): PrunedPage {
  const description = inline(page.description ?? '')
  const keywords = (page.keywords ?? []).map(inline).filter(Boolean)
  const elements = controls.map(c => toPrunedElement(c, pagePaths))
  return {
    path: page.path,
    title: inline(titleOf(page)),
    ...(description ? { description } : {}),
    ...(keywords.length ? { keywords } : {}),
    ...(page.parent ? { parent: page.parent } : {}),
    ...(elements.length ? { elements } : {}),
  }
}

function toPrunedSurface(
  surface: Surface,
  view: View,
  detail: { presentOn: string[]; controls: GraphElement[]; pagePaths: Set<string> },
): PrunedSurface {
  const description = inline(surface.description ?? '')
  const elements = detail.controls.map(c => toPrunedElement(c, detail.pagePaths))
  const presence = surfacePresenceFields(surface, view, detail.presentOn)
  return {
    id: surface.id,
    ...(description ? { description } : {}),
    ...presence,
    ...(elements.length ? { elements } : {}),
  }
}

function surfacePresenceFields(
  surface: Surface,
  view: View,
  presentOn: string[],
): Pick<PrunedSurface, 'everyPage' | 'on' | 'pageCount'> {
  if (!surface.on && view.opened.has(surface.id)) return {}
  if (presentOn.length === view.graph.pages.length && presentOn.length > 0) return { everyPage: true }
  if (presentOn.length > MAX_LISTED_PAGES) return { pageCount: presentOn.length }
  return presentOn.length > 0 ? { on: presentOn } : {}
}

function toPrunedElement(element: GraphElement, pagePaths: Set<string>): PrunedElement {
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

function toPrunedParams(params: Record<string, Param> | undefined): Record<string, Omit<Param, 'element'>> | undefined {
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

function toPrunedAction(action: GraphAction, view: View): PrunedAction {
  const page = action.page ? pathOfPattern(view, action.page) : undefined
  const params = toPrunedParams(action.params)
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
