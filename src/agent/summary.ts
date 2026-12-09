import { surfacesOn, titleOf } from '../graph/lookup'
import { isReadOnlyAction, isRequestAction, type GraphAction, type GraphElement, type Page, type Param, type Surface } from '../graph/schema'
import { pressTarget } from './actions'
import { inline } from './text'
import { currentContext, currentPage, pageContext, pathOfPattern, type View } from './view'

const MAX_CONTROLS = 40
const MAX_LISTED_PAGES = 5
export const COMPACT_PAGE_THRESHOLD = 25
export const COMPACT_CONTROL_THRESHOLD = 150

function quoted(text: string): string {
  return JSON.stringify(inline(text))
}

function controlText(element: GraphElement, pagePaths: Set<string>): string {
  const target = element.to && pagePaths.has(element.to) ? ` → ${element.to}` : ''
  const opens = element.opens ? `, opens ${element.opens}` : ''
  const description = inline(element.description ?? '')
  return `${element.id} ${quoted(element.label)} (${element.role ?? 'element'}${target}${opens})${description ? `: ${description}` : ''}`
}

// What the control lists need: the pages in the view (an arrow only points at one), the ids of
// the controls click actions press, and whether inline controls are rendered.
type Listing = { pagePaths: Set<string>; pressed: Map<string, Set<string>>; includeControls: boolean }

// Where each runnable click action's control is pressed for this request: in a surface, on the page
// it goes to first, or on the user's page.
function pressedControls(view: View, actions: GraphAction[]): Map<string, Set<string>> {
  const pressed = new Map<string, Set<string>>()
  for (const action of actions) {
    const target = pressTarget(view, action)
    if (!target) continue
    const holder = target.located.surface?.id ?? (target.page ?? view.current.page).path
    pressed.set(holder, (pressed.get(holder) ?? new Set<string>()).add(target.located.element.id))
  }
  return pressed
}

// A cut list keeps every control a click action presses, first, so the agent can still find the
// control the action works through. The rest follow in file order.
function listedControls(elements: GraphElement[], pressed: Set<string>): GraphElement[] {
  if (elements.length <= MAX_CONTROLS) return elements
  const kept = elements.filter(e => pressed.has(e.id))
  const rest = elements.filter(e => !pressed.has(e.id))
  return [...kept, ...rest.slice(0, Math.max(0, MAX_CONTROLS - kept.length))]
}

// `holder` is the page path or surface id the elements belong to.
function controlsLine(elements: GraphElement[], holder: string, listing: Listing): string[] {
  if (!listing.includeControls || elements.length === 0) return []
  const listed = listedControls(elements, listing.pressed.get(holder) ?? new Set())
  const shown = listed.map(e => controlText(e, listing.pagePaths))
  const more = elements.length > listed.length ? [`+${elements.length - listed.length} more`] : []
  return [`      controls: ${[...shown, ...more].join('; ')}`]
}

function pageLines(page: Page, listing: Listing): string[] {
  const text = [quoted(titleOf(page)), inline(page.description ?? '')].filter(Boolean).join(' ')
  const parent = page.parent ? ` [in: ${page.parent}]` : ''
  return [`  - ${page.path}: ${text}${keywordsNote(page.keywords)}${parent}`, ...controlsLine(page.elements ?? [], page.path, listing)]
}

function presence(surface: Surface, view: View, presentOn: string[]): string {
  if (!surface.on && view.opened.has(surface.id)) return ''
  if (presentOn.length === view.graph.pages.length) return ' (every page)'
  return presentOn.length > MAX_LISTED_PAGES ? ` (on ${presentOn.length} pages)` : ` (on ${presentOn.join(', ')})`
}

function surfaceLines(surface: Surface, note: string, listing: Listing): string[] {
  const description = inline(surface.description ?? '')
  return [`  surface ${surface.id}${note}:${description ? ` ${description}` : ''}`, ...controlsLine(surface.elements, surface.id, listing)]
}

function sharedSection(view: View, listing: Listing): { lines: string[]; shownIds: Set<string> } {
  const presentIn = new Map<string, string[]>()
  for (const page of view.graph.pages) {
    for (const surface of surfacesOn(pageContext(view, page))) {
      if (!presentIn.has(surface.id)) presentIn.set(surface.id, [])
      presentIn.get(surface.id)!.push(page.path)
    }
  }
  const shown = view.graph.surfaces.filter(s => s.elements.length > 0 && presentIn.has(s.id))
  return {
    lines: shown.flatMap(s => surfaceLines(s, presence(s, view, presentIn.get(s.id)!), listing)),
    shownIds: new Set(shown.map(s => s.id)),
  }
}

function directSurfacesHere(view: View, shownIds: Set<string>): string[] {
  if (!view.current.page.path || shownIds.size === 0) return []
  return surfacesOn(currentContext(view))
    .filter(s => shownIds.has(s.id) && (s.on !== undefined || !view.opened.has(s.id)))
    .map(s => s.id)
}

function paramText(name: string, param: Param, required: Set<string>): string {
  const type = param.enum ? param.enum.map(v => JSON.stringify(v)).join(' | ') : param.type ?? 'string'
  return `${name}${required.has(name) ? '' : '?'}: ${type}`
}

function keywordsNote(keywords: string[] | undefined): string {
  const words = (keywords ?? []).map(inline).filter(Boolean)
  return words.length ? ` (also: ${words.join(', ')})` : ''
}

function actionLine(action: GraphAction, view: View): string {
  const required = new Set(action.required ?? [])
  const params = Object.entries(action.params ?? {}).map(([name, param]) => paramText(name, param, required))
  const signature = params.length ? `(${params.join(', ')})` : ''
  const kind = isRequestAction(action) ? (isReadOnlyAction(action) ? ' [read]' : ' [write]') : ''
  const path = action.page ? pathOfPattern(view, action.page) : undefined
  const ui = path ? ` [in the UI: ${path}]` : ''
  const confirm = action.confirm ? ' [asks first]' : ''
  const returns = isRequestAction(action) && action.returns ? ` → returns: ${inline(action.returns)}` : ''
  return `  - ${action.name}${signature}${kind}: ${inline(action.description)}${keywordsNote(action.keywords)}${ui}${confirm}${returns}`
}

function recordPagesSection(view: View, actions: GraphAction[]): string {
  const hasReadApi = actions.some(a => isRequestAction(a) && isReadOnlyAction(a))
  if (!hasReadApi || view.dynamicPages.length === 0) return ''
  const lines = view.dynamicPages.map(page => {
    const text = [quoted(titleOf(page)), inline(page.description ?? '')].filter(Boolean).join(' ')
    return `  - ${page.path}: ${text}${keywordsNote(page.keywords)}`
  })
  return `Record pages (fill :param with an id from a [read] action):\n${lines.join('\n')}\n\n`
}

function appLine(view: View): string {
  const app = view.graph.app
  const name = inline(app?.name ?? '')
  if (!name) return ''
  const description = inline(app?.description ?? '')
  return `App: ${name}${description ? `. ${description}` : ''}\n\n`
}

function userLine(view: View, hereSurfaces: string[]): string {
  const path = view.current.page.path
  if (!path) return ''
  const page = currentPage(view)
  const title = page ? ` ${quoted(titleOf(page))}` : ''
  const here = hereSurfaces.length ? ` (shared here: ${hereSurfaces.join(', ')})` : ''
  return `\n\nUser is on: ${path}${title}${here}`
}

function visibleSurfaces(view: View): Surface[] {
  const seen = new Set<string>()
  for (const page of view.graph.pages) {
    for (const surface of surfacesOn(pageContext(view, page))) seen.add(surface.id)
  }
  return view.graph.surfaces.filter(surface => seen.has(surface.id))
}

function totalVisibleControls(view: View): number {
  const pageControls = view.graph.pages.reduce((sum, page) => sum + (page.elements?.length ?? 0), 0)
  const surfaceControls = visibleSurfaces(view).reduce((sum, surface) => sum + surface.elements.length, 0)
  return pageControls + surfaceControls
}

export function hasTruncatedControls(view: View): boolean {
  return (
    view.graph.pages.some(page => (page.elements?.length ?? 0) > MAX_CONTROLS) ||
    visibleSurfaces(view).some(surface => surface.elements.length > MAX_CONTROLS)
  )
}

export function shouldUseCompactSummary(view: View): boolean {
  return view.graph.pages.length > COMPACT_PAGE_THRESHOLD || totalVisibleControls(view) > COMPACT_CONTROL_THRESHOLD
}

function renderSummary(view: View, actions: GraphAction[], includeControls: boolean): string {
  const listing: Listing = {
    pagePaths: new Set(view.graph.pages.map(p => p.path)),
    pressed: includeControls ? pressedControls(view, actions) : new Map(),
    includeControls,
  }
  const pageText = view.graph.pages.flatMap(p => pageLines(p, listing)).join('\n') || '  (none)'
  const recordPages = recordPagesSection(view, actions)
  const { lines: surfaceText, shownIds } = sharedSection(view, listing)
  const shared = surfaceText.length ? `Shared controls:\n${surfaceText.join('\n')}\n\n` : ''
  const actionText = actions.map(a => actionLine(a, view)).join('\n') || '  (none)'
  const hereSurfaces = directSurfacesHere(view, shownIds)
  return `${appLine(view)}Pages:\n${pageText}\n\n${recordPages}${shared}Actions:\n${actionText}${userLine(view, hereSurfaces)}`
}

export function summarizeView(view: View, actions: GraphAction[]): string {
  return renderSummary(view, actions, true)
}

export function summarizeCompactView(view: View, actions: GraphAction[]): string {
  return renderSummary(view, actions, false)
}
