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

const LIMITS = {
  pages: 5,
  surfaces: 4,
  controls: 6,
  actions: 6,
  listedPages: 5,
  owningPages: 2,
  routeDepth: 3,
  recentMessages: 2,
} as const

const SCORING = {
  prefixMinLength: 4,
  prefixStrength: 0.6,
  strongControl: 4,
  strongPage: 8,
  relativeControl: 0.5,
  relativePage: 0.4,
} as const

const WEIGHT = {
  page: { title: 5, keywords: 4, path: 3, description: 2 },
  control: { label: 4, id: 3, description: 2 },
  action: { name: 5, keywords: 4, description: 3, params: 2, returns: 1 },
} as const

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'to', 'in', 'on', 'of', 'for', 'is', 'it', 'my', 'me', 'do', 'go',
  'be', 'am', 'are', 'was', 'at', 'by', 'as', 'or', 'and', 'if', 'so', 'we', 'you',
  'your', 'our', 'can', 'could', 'would', 'should', 'will', 'how', 'where', 'what',
  'which', 'who', 'please', 'want', 'need', 'this', 'that', 'these', 'those', 'with',
  'from', 'into', 'about', 'here', 'there', 'some', 'any', 'turn', 'switch', 'get', 'let',
  'its', 'not', 'no', 'yes', 'ok', 'okay', 'again', 'still', 'just', 'did', 'does', 'has', 'have', 'but', 'now',
  'then', 'they', 'them', 'didn', 'doesn', 'isn',
])

const EMPTY_PAGES = new Map<string, Page>()

type Scored = { score: number; index: number }
type ScoredControl = Scored & { element: GraphElement }
type ControlBucket<T> = { item: T; controls: GraphElement[]; seen: Set<string> }
type Collector = {
  pages: Map<string, ControlBucket<Page>>
  surfaces: Map<string, ControlBucket<Surface>>
  presence: Map<string, string[]>
  pagesByPath: Map<string, Page>
}

export function buildMapSlice(view: View, actions: GraphAction[], options: MapSliceOptions): PrunedGraphSlice {
  const queries = [options.query, ...recentUserTexts(options.history ?? [])]
  if (options.observations?.length) return observationSlice(view, actions, queries)
  return retrieveGraphSlice(view, actions, queries) ?? fallbackIndexSlice(view, actions)
}

// Everything the agent can search for, without details, so it knows which words the app uses.
export function buildSiteMap(view: View, actions: GraphAction[]): string {
  const presence = surfacePresence(view)
  const pages = [...view.graph.pages, ...view.dynamicPages].map(p => outlineLine(p.path, titleOf(p)))
  const surfaces = view.graph.surfaces
    .filter(s => s.elements.length > 0 && presence.has(s.id))
    .map(s => outlineLine(s.id, s.description))
  return [
    'Pages:', ...pages,
    ...(surfaces.length ? ['Shared surfaces:', ...surfaces] : []),
    ...(actions.length ? [`Actions: ${actions.map(a => a.name).join(', ')}`] : []),
  ].join('\n')
}

// Each query is searched on its own and results merge in order, so the first query's matches lead.
export function retrieveGraphSlice(view: View, actions: GraphAction[], queries: string[]): PrunedGraphSlice | null {
  const collector: Collector = {
    pages: new Map(),
    surfaces: new Map(),
    presence: surfacePresence(view),
    pagesByPath: new Map(view.graph.pages.map(p => [p.path, p])),
  }
  const matched = new Set<GraphAction>()
  for (const terms of queries.map(queryTerms)) {
    if (terms.length === 0) continue
    const topPageScore = collectMatchedPages(view, terms, collector)
    collectMatchedSurfaces(view, { terms, topPageScore }, collector)
    for (const action of collectMatchedActions(view, actions, { terms, collector })) matched.add(action)
  }
  const matchedActions = [...matched]
  if (collector.pages.size === 0 && collector.surfaces.size === 0 && matchedActions.length === 0) {
    return null
  }
  return assembleSlice(view, { collector, actions: matchedActions, includeRecordPages: hasReadApi(matchedActions) })
}

export function serializeMapSlice(slice: PrunedGraphSlice): string {
  return JSON.stringify(slice)
}

// A follow-up like "redo it" names nothing, so the messages before it are searched too, newest first.
function recentUserTexts(history: Turn[]): string[] {
  return history.filter(turn => turn.role === 'user').slice(-LIMITS.recentMessages).reverse().map(turn => turn.text)
}

function outlineLine(name: string, detail = ''): string {
  const text = inline(detail)
  return text ? `- ${name}: ${text}` : `- ${name}`
}

function observationSlice(view: View, actions: GraphAction[], queries: string[]): PrunedGraphSlice {
  const index = fallbackIndexSlice(view, actions)
  const direct = retrieveGraphSlice(view, actions, queries)
  if (!direct) return index
  const pagesByPath = new Map(direct.pages.map(p => [p.path, p]))
  const surfacesById = new Map(direct.surfaces.map(s => [s.id, s]))
  return composeSlice({
    app: index.app,
    pages: index.pages.map(p => pagesByPath.get(p.path) ?? p),
    recordPages: index.record_pages,
    surfaces: index.surfaces.map(s => surfacesById.get(s.id) ?? s),
    actions: index.actions,
    current: index.current,
  })
}

function fallbackIndexSlice(view: View, actions: GraphAction[]): PrunedGraphSlice {
  const presence = surfacePresence(view)
  return composeSlice({
    app: appSection(view),
    pages: view.graph.pages.map(page => toPrunedPage(page, [], EMPTY_PAGES)),
    recordPages: hasReadApi(actions) ? recordPagesSection(view) : undefined,
    surfaces: view.graph.surfaces
      .filter(s => s.elements.length > 0 && presence.has(s.id))
      .map(s => toPrunedSurface(s, view, { presentOn: presence.get(s.id)!, controls: [], pagesByPath: EMPTY_PAGES })),
    actions: actions.map(action => toPrunedAction(action, view)),
    current: currentSection(view, presence),
  })
}

function assembleSlice(
  view: View,
  parts: { collector: Collector; actions: GraphAction[]; includeRecordPages: boolean },
): PrunedGraphSlice {
  const { collector, actions, includeRecordPages } = parts
  const surfaces = [...collector.surfaces.values()].map(b =>
    toPrunedSurface(b.item, view, {
      presentOn: collector.presence.get(b.item.id) ?? [],
      controls: b.controls,
      pagesByPath: collector.pagesByPath,
    }),
  )
  return composeSlice({
    app: appSection(view),
    pages: [...collector.pages.values()].map(b => toPrunedPage(b.item, b.controls, collector.pagesByPath)),
    recordPages: includeRecordPages ? recordPagesSection(view) : undefined,
    surfaces,
    actions: actions.map(action => toPrunedAction(action, view)),
    current: currentSection(view, collector.presence, new Set(surfaces.map(s => s.id))),
  })
}

// Keep "current" last so fallback prompts share an identical prefix across navigations.
function composeSlice(parts: {
  app?: PrunedGraphSlice['app']
  pages: PrunedPage[]
  recordPages?: PrunedPage[]
  surfaces: PrunedSurface[]
  actions: PrunedAction[]
  current?: CurrentLocation
}): PrunedGraphSlice {
  return {
    ...(parts.app ? { app: parts.app } : {}),
    pages: parts.pages,
    ...(parts.recordPages ? { record_pages: parts.recordPages } : {}),
    surfaces: parts.surfaces,
    actions: parts.actions,
    ...(parts.current ? { current: parts.current } : {}),
  }
}

function appendUnique(bucket: ControlBucket<unknown>, controls: GraphElement[]): void {
  for (const control of controls) {
    if (bucket.seen.has(control.id)) continue
    bucket.seen.add(control.id)
    bucket.controls.push(control)
  }
}

function addPage(collector: Collector, page: Page, controls: GraphElement[] = []): void {
  const bucket = collector.pages.get(page.path) ?? { item: page, controls: [], seen: new Set<string>() }
  appendUnique(bucket, controls)
  collector.pages.set(page.path, bucket)
}

function addSurface(collector: Collector, surface: Surface, controls: GraphElement[]): void {
  const bucket = collector.surfaces.get(surface.id) ?? { item: surface, controls: [], seen: new Set<string>() }
  appendUnique(bucket, controls)
  collector.surfaces.set(surface.id, bucket)
}

function addLocatedWithOpeners(context: PageContext, located: Located, collector: Collector): void {
  for (const item of locatedChain(context, located)) {
    if (item.surface) addSurface(collector, item.surface, [item.element])
    else addPage(collector, context.page, [item.element])
  }
}

function collectMatchedPages(view: View, terms: string[], collector: Collector): number {
  const scored = view.graph.pages.flatMap((page, index) => {
    const matchedControls = rankControls(page.elements ?? [], terms)
    const controlScore = matchedControls[0]?.score ?? 0
    const controlFloor = relativeFloor(controlScore, SCORING.strongControl, SCORING.relativeControl)
    const controls = matchedControls.filter(c => c.score >= controlFloor).slice(0, LIMITS.controls).map(c => c.element)
    const score = scorePageFields(page, terms) + controlScore
    return score > 0 ? [{ page, index, score, controls }] : []
  })
  if (scored.length === 0) return 0
  scored.sort(byScoreDesc)
  const topScore = scored[0].score
  const pageFloor = relativeFloor(topScore, SCORING.strongPage, SCORING.relativePage)
  for (const item of scored.filter(i => i.score >= pageFloor).slice(0, LIMITS.pages)) {
    addPage(collector, item.page, item.controls)
    collectRouteSurfaces(view, item.page, collector)
  }
  return topScore
}

function collectMatchedSurfaces(
  view: View,
  match: { terms: string[]; topPageScore: number },
  collector: Collector,
): void {
  const candidates = view.graph.surfaces.flatMap((surface, index) => {
    const presentOn = collector.presence.get(surface.id)
    if (!presentOn?.length) return []
    const nonNav = surface.elements.filter(e => !e.to || !collector.pagesByPath.has(e.to))
    const matched = rankControls(nonNav, match.terms)
    return matched.length ? [{ surface, presentOn, matched, score: matched[0].score, index }] : []
  })
  if (candidates.length === 0) return
  const maxScore = Math.max(match.topPageScore, ...candidates.map(c => c.score))
  const floor = relativeFloor(maxScore, SCORING.strongControl, SCORING.relativeControl)
  const kept = candidates.filter(c => c.score >= floor).sort(byScoreDesc).slice(0, LIMITS.surfaces)
  const current = currentPage(view)
  for (const item of kept) {
    const controls = item.matched.filter(c => c.score >= floor).slice(0, LIMITS.controls).map(c => c.element)
    const onCurrent = current !== undefined && item.presentOn.includes(current.path)
    if (!onCurrent) ensureOwningPages(view, item.presentOn, collector)
    const hostPage = collector.pagesByPath.get(onCurrent ? current.path : item.presentOn[0])
    if (!hostPage) continue
    if (controls[0]) addLocatedWithOpeners(pageContext(view, hostPage), { element: controls[0], surface: item.surface }, collector)
    addSurface(collector, item.surface, controls)
  }
}

function ensureOwningPages(view: View, presentOn: string[], collector: Collector): void {
  let added = 0
  for (const path of presentOn) {
    if (added >= LIMITS.owningPages) break
    const page = collector.pagesByPath.get(path)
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
  const kept = actions
    .flatMap((action, index) => {
      const score = scoreActionFields(action, query.terms) + (action.element && matchedIds.has(action.element) ? 1 : 0)
      return score > 0 ? [{ action, score, index }] : []
    })
    .sort(byScoreDesc)
    .slice(0, LIMITS.actions)
    .map(item => item.action)
  const dynamicHit = view.dynamicPages.some(page => scorePageFields(page, query.terms) > 0)
  const result = dynamicHit && !hasReadApi(kept)
    ? [...kept, ...actions.filter(a => isRequestAction(a) && isReadOnlyAction(a)).slice(0, LIMITS.actions - kept.length)]
    : kept
  for (const action of result) attachActionLocation(view, action, query.collector)
  return result
}

function attachActionLocation(view: View, action: GraphAction, collector: Collector): void {
  if (!action.page) return
  const page = pageOfPattern(view, action.page)
  if (!page) return
  const ctx = pageContext(view, page)
  const located = action.element ? findElement(ctx, action.element) : null
  if (located) addLocatedWithOpeners(ctx, located, collector)
  else addPage(collector, page)
  collectRouteSurfaces(view, page, collector)
}

function matchedControlIds(collector: Collector): Set<string> {
  const ids = new Set<string>()
  for (const bucket of [...collector.pages.values(), ...collector.surfaces.values()]) {
    for (const c of bucket.controls) ids.add(c.id)
  }
  return ids
}

function collectRouteSurfaces(view: View, target: Page, collector: Collector): void {
  const currentPath = view.current.page.path
  if (!currentPath || currentPath === target.path) return
  const currentCtx = currentContext(view)
  const hop = findControlTo(currentCtx, target.path)
    ?? firstReachableAncestor(view, target, collector.pagesByPath)
    ?? firstBfsLink(view, target, collector.pagesByPath)
  if (!hop) return
  for (const item of locatedChain(currentCtx, hop)) {
    if (item.surface) addSurface(collector, item.surface, [item.element])
  }
}

function firstReachableAncestor(view: View, target: Page, pagesByPath: Map<string, Page>): Located | null {
  const currentCtx = currentContext(view)
  const seen = new Set<string>([target.path])
  let cursor = target
  while (seen.size <= LIMITS.routeDepth && cursor.parent) {
    const parent = pagesByPath.get(cursor.parent)
    if (!parent || seen.has(parent.path)) break
    seen.add(parent.path)
    if (parent.path === currentCtx.page.path) return null
    const direct = findControlTo(currentCtx, parent.path)
    if (direct) return direct
    cursor = parent
  }
  return null
}

function firstBfsLink(view: View, target: Page, pagesByPath: Map<string, Page>): Located | null {
  const currentCtx = currentContext(view)
  const visited = new Set<string>([currentCtx.page.path])
  const queue: { context: PageContext; depth: number; firstLink?: Located }[] = [{ context: currentCtx, depth: 0 }]
  while (queue.length > 0) {
    const node = queue.shift()!
    if (node.depth >= LIMITS.routeDepth) continue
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

function appSection(view: View): { name: string; description?: string } | undefined {
  const name = inline(view.graph.app?.name ?? '')
  if (!name) return undefined
  const description = inline(view.graph.app?.description ?? '')
  return { name, ...(description ? { description } : {}) }
}

function recordPagesSection(view: View): PrunedPage[] | undefined {
  return view.dynamicPages.length ? view.dynamicPages.map(page => toPrunedPage(page, [], EMPTY_PAGES)) : undefined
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

function toPrunedPage(page: Page, controls: GraphElement[], pagesByPath: ReadonlyMap<string, Page>): PrunedPage {
  const description = inline(page.description ?? '')
  const keywords = (page.keywords ?? []).map(inline).filter(Boolean)
  const elements = controls.map(c => toPrunedElement(c, pagesByPath))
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
  detail: { presentOn: string[]; controls: GraphElement[]; pagesByPath: ReadonlyMap<string, Page> },
): PrunedSurface {
  const description = inline(surface.description ?? '')
  const elements = detail.controls.map(c => toPrunedElement(c, detail.pagesByPath))
  return {
    id: surface.id,
    ...(description ? { description } : {}),
    ...surfacePresenceFields(surface, view, detail.presentOn),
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
  if (presentOn.length > LIMITS.listedPages) return { pageCount: presentOn.length }
  return presentOn.length > 0 ? { on: presentOn } : {}
}

function toPrunedElement(element: GraphElement, pagesByPath: ReadonlyMap<string, Page>): PrunedElement {
  const description = inline(element.description ?? '')
  return {
    id: element.id,
    label: inline(element.label),
    ...(element.role ? { role: element.role } : {}),
    ...(description ? { description } : {}),
    ...(element.to && pagesByPath.has(element.to) ? { to: element.to } : {}),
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

function byScoreDesc(a: Scored, b: Scored): number {
  return b.score - a.score || a.index - b.index
}

function relativeFloor(topScore: number, strongThreshold: number, ratio: number): number {
  return topScore >= strongThreshold ? topScore * ratio : 0
}

function rankControls(elements: GraphElement[], terms: string[]): ScoredControl[] {
  return elements
    .map((element, index) => ({ element, score: scoreControlFields(element, terms), index }))
    .filter(item => item.score > 0)
    .sort(byScoreDesc)
}

function scoreWeighted(fields: [string, number][], terms: string[]): number {
  let total = 0
  for (const [text, weight] of fields) total += scoreField(text, terms, weight)
  return total
}

function scorePageFields(page: Page, terms: string[]): number {
  return scoreWeighted([
    [titleOf(page), WEIGHT.page.title],
    [(page.keywords ?? []).join(' '), WEIGHT.page.keywords],
    [page.path, WEIGHT.page.path],
    [page.description ?? '', WEIGHT.page.description],
  ], terms)
}

function scoreControlFields(element: GraphElement, terms: string[]): number {
  return scoreWeighted([
    [element.label, WEIGHT.control.label],
    [element.id, WEIGHT.control.id],
    [element.description ?? '', WEIGHT.control.description],
  ], terms)
}

function scoreActionFields(action: GraphAction, terms: string[]): number {
  const paramText = Object.entries(action.params ?? {})
    .flatMap(([name, param]) => [name, param.description ?? '', ...(param.enum ?? []).map(String)])
    .join(' ')
  return scoreWeighted([
    [action.name, WEIGHT.action.name],
    [(action.keywords ?? []).join(' '), WEIGHT.action.keywords],
    [action.description, WEIGHT.action.description],
    [paramText, WEIGHT.action.params],
    [action.returns ?? '', WEIGHT.action.returns],
  ], terms)
}

function queryTerms(query: string): string[] {
  const kept = tokenize(query).filter(token => token.length >= 2 && !STOP_WORDS.has(token))
  return [...new Set(kept.map(normalizeToken))]
}

function tokenize(text: string): string[] {
  if (!text) return []
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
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
    Math.min(queryTerm.length, fieldToken.length) >= SCORING.prefixMinLength &&
    (queryTerm.startsWith(fieldToken) || fieldToken.startsWith(queryTerm))
  ) {
    return SCORING.prefixStrength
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
