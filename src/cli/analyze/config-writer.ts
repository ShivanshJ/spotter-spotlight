import fsp from 'fs/promises'
import path from 'path'
import { loadGraph, parseGraph } from '../../graph/load'
import { ElementSchema, isRequestAction, PageSchema, SurfaceSchema, type Graph, type GraphAction, type GraphElement, type Page, type Surface } from '../../graph/schema'
import { claimId, snakeCase } from '../../graph/ids'
import { surfacesOn } from '../../graph/lookup'
import { errorMessage } from '../../errors'
import { deriveReachableFrom } from './reachability'
import { isGenerated, toElements } from './elements'
import { displayPath } from '../command'
import { listWithMore, plural, relativeTo } from '../util'
import { surfaceIdOf, surfaceSelectorsOn, type InspectedRoute, type SharedScan, type SurfaceScan } from './page-inspect'
import { structuralApiKey } from './analyzers/apis'
import type { Control } from './analyzers/extract'
import type { ControlNotes, PageInsight, SurfaceNotes } from './enrich'

export type PageDraft = InspectedRoute & PageInsight

export type ShellDraft = SurfaceScan & SurfaceNotes

export type SharedDraft = SharedScan & SurfaceNotes

export type WriteOptions = {
  outputPath: string
  rootDir: string
  shell?: ShellDraft | null
  shared?: SharedDraft[]
  apiActions?: GraphAction[]
}

export type WriteResult = { graph: Graph; newActions: number }

export const SHELL_ID = 'app_shell'
const SHELL_DESCRIPTION = 'Shared navigation and menus'
const SHARED_DESCRIPTION = 'Shared controls'
// A surface the analyzer writes keeps its prior description as written, so its elements' prior `reveals` are kept the same way.
const SURFACES_REVIEWED = true

// `moved`: selectors of controls a surface on this page now offers, whose prior copies on the page are dropped.
type MergeContext = { prior: Page | undefined; derivedParent: string | undefined; rootDir: string; moved: Set<string> }

type Fields = Record<string, unknown>

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT'
}

async function readPrior(outputPath: string): Promise<Graph | null> {
  try {
    return await loadGraph(outputPath)
  } catch (err) {
    if (!isMissing(err)) console.log(`! Replacing ${displayPath(outputPath)}: ${errorMessage(err)}`)
    return null
  }
}

// Fields the format doesn't define (extensions, `x-*`), which a re-run keeps as written.
function unknownFields(value: object | undefined, known: { shape: object }): Fields {
  const knownKeys = new Set(Object.keys(known.shape))
  return Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => !knownKeys.has(key)))
}

function clean<T extends Fields>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

function describedById(elements: GraphElement[] | undefined): Record<string, string> {
  return Object.fromEntries((elements ?? []).flatMap(e => (e.description ? [[e.id, e.description]] : [])))
}

const MAX_LISTED = 10

// What a page or surface was scanned from, and what the prior file held for it.
type ScannedHolder = { name: string; controls: Control[]; prior: GraphElement[] | undefined }

function unscannedIds({ controls, prior }: ScannedHolder): string[] {
  const scannedIds = new Set(toElements(controls).map(e => e.id))
  return (prior ?? []).map(e => e.id).filter(id => !scannedIds.has(id))
}

// Without a base file, an element the scan no longer finds may be a hand edit or a removed control, so it is kept and reported.
function reportUnscanned(holders: ScannedHolder[]): void {
  const kept = holders.flatMap(h => unscannedIds(h).map(id => `${h.name} ${id}`))
  if (kept.length === 0) return
  const more = kept.length > MAX_LISTED ? ` +${kept.length - MAX_LISTED} more` : ''
  console.log(`! Kept ${plural(kept.length, 'element')} not found in the code: ${kept.slice(0, MAX_LISTED).join(', ')}${more}`)
}

// A page action written before its control moved into a surface still finds it there (a page's lookup reaches its
// surfaces), so it is kept as written, and listed: the surface's own action may now repeat it.
function reportMovedActions(graph: Graph): void {
  const moved = graph.actions.filter(a => a.run === 'click' && a.page && a.element && pressesSurfaceControl(graph, a))
  if (moved.length === 0) return
  const listed = listWithMore(moved.map(a => `${a.name} (${a.page})`), MAX_LISTED)
  const verb = moved.length === 1 ? 'names' : 'name'
  console.log(`! ${plural(moved.length, 'click action')} ${verb} a page for a control in a surface: ${listed}. ` +
    "They still work; delete them if the surface's own action repeats them.")
}

function pressesSurfaceControl(graph: Graph, action: GraphAction): boolean {
  const page = graph.pages.find(p => p.path === action.page)
  if (!page || page.elements?.some(e => e.id === action.element)) return false
  return surfacesOn({ graph, page }).some(s => s.elements.some(e => e.id === action.element))
}

// Prior page elements that a surface shown on that page now offers (the same selector) moved there, so they are dropped.
function withoutMoved(elements: GraphElement[] | undefined, moved: Set<string>): GraphElement[] | undefined {
  return elements?.filter(e => !e.selector || !moved.has(e.selector))
}

// A prior `reveals: false` always wins: it is how a developer undoes a wrong mark. A prior `true` wins only
// when reviewed, so a mark the model wrote can be dropped by a later scan, like `hidden`.
function keptReveals(scanned: GraphElement, before: GraphElement | undefined, reviewed: boolean): boolean | undefined {
  if (before?.reveals === false || (reviewed && before?.reveals === true)) return before.reveals
  return scanned.reveals
}

// Scanned elements keep the unknown fields of the prior element with the same id. Prior elements the
// scan didn't find were added by hand, so they are kept as written, after the scanned ones.
function mergeElements(scanned: GraphElement[], prior: GraphElement[] | undefined, reviewed: boolean): GraphElement[] {
  const priorById = new Map((prior ?? []).map(e => [e.id, e]))
  const scannedIds = new Set(scanned.map(e => e.id))
  const handAdded = (prior ?? []).filter(e => !scannedIds.has(e.id))
  const merge = (e: GraphElement): GraphElement => {
    const before = priorById.get(e.id)
    return clean({ ...unknownFields(before, ElementSchema), ...e, reveals: keptReveals(e, before, reviewed) })
  }
  return [...scanned.map(merge), ...handAdded]
}

function mergePage(draft: PageDraft, context: MergeContext): Page {
  const { prior, derivedParent, rootDir, moved } = context
  const reviewed = !!prior && !isGenerated(prior)
  const priorElements = withoutMoved(prior?.elements, moved)
  const keepHidden = prior?.hidden === false || (reviewed && prior?.hidden === true)
  const hidden = keepHidden ? prior!.hidden : draft.hidden ? true : undefined
  const hiddenReason = hidden === true ? (keepHidden ? prior!.hiddenReason : draft.hiddenReason) : undefined
  const descriptions = { ...draft.controlDescriptions, ...describedById(priorElements) }
  const elements = mergeElements(toElements(draft.controls, descriptions, draft.revealing), priorElements, reviewed)
  const title = reviewed ? prior!.title ?? draft.title : draft.title ?? prior?.title
  const keywords = reviewed ? prior!.keywords ?? draft.keywords : draft.keywords
  return clean({
    ...unknownFields(prior, PageSchema),
    path: draft.path,
    title,
    description: reviewed ? prior!.description : draft.description,
    keywords: keywords?.length ? keywords : undefined,
    parent: prior?.parent ?? derivedParent,
    elements: elements.length ? elements : undefined,
    hidden,
    hiddenReason,
    source: { file: relativeTo(rootDir, draft.componentFile) },
  })
}

function surfaceElements(draft: ShellDraft, prior: Surface | undefined): GraphElement[] {
  const elements = toElements(draft.controls, { ...draft.controlDescriptions, ...describedById(prior?.elements) }, draft.revealing)
  return mergeElements(elements, prior?.elements, SURFACES_REVIEWED)
}

// A surface's prior description wins, as it may be reviewed; else the model's; else a fallback.
function shellSurface(shell: ShellDraft, prior: Surface | undefined, pagePaths: string[]): Surface {
  const everyPage = pagePaths.every(p => shell.pages.includes(p))
  return clean({
    ...unknownFields(prior, SurfaceSchema),
    id: SHELL_ID,
    description: prior?.description ?? shell.description ?? SHELL_DESCRIPTION,
    on: everyPage ? undefined : shell.pages,
    elements: surfaceElements(shell, prior),
  })
}

// A surface the analyzer made from shared components names its main file in `source`; any other surface but
// app_shell was written by hand.
export function isSharedSurface(surface: Surface): boolean {
  return surface.id !== SHELL_ID && !!surface.source?.file
}

type SharedMatch = { draft: SharedDraft; prior: Surface | undefined; id: string }

function defaultSurfaceId(draft: SharedDraft): string {
  return draft.id ?? surfaceIdOf(draft.main)
}

// A group keeps the surface it had: an explicit id (inline popover) matches only by id, otherwise the prior shared surface
// with the same main file, else the one with its default id. A new id is claimed after the kept ones, so it never takes
// app_shell's, a hand-written surface's or a kept one's.
function matchShared(priorSurfaces: Surface[], drafts: SharedDraft[], rootDir: string): SharedMatch[] {
  const unmatched = new Set(priorSurfaces.filter(isSharedSurface))
  const take = (found: Surface | undefined) => (found && unmatched.delete(found) ? found : undefined)
  const byExplicitId = drafts.map(d => (d.id ? take([...unmatched].find(s => s.id === d.id)) : undefined))
  const byFile = drafts.map((d, n) =>
    byExplicitId[n] ?? (d.id ? undefined : take([...unmatched].find(s => s.source!.file === relativeTo(rootDir, d.main)))),
  )
  const priors = drafts.map((d, n) =>
    byFile[n] ?? (d.id ? undefined : take([...unmatched].find(s => s.id === defaultSurfaceId(d)))),
  )
  const taken = new Set([SHELL_ID, ...priorSurfaces.filter(s => !unmatched.has(s)).map(s => s.id)])
  return drafts.map((draft, n) => ({ draft, prior: priors[n], id: priors[n]?.id ?? claimId(defaultSurfaceId(draft), taken) }))
}

function sharedSurface({ draft, prior, id }: SharedMatch, rootDir: string): Surface {
  return clean({
    ...unknownFields(prior, SurfaceSchema),
    id,
    description: prior?.description ?? draft.description ?? SHARED_DESCRIPTION,
    on: draft.on,
    source: { file: relativeTo(rootDir, draft.main) },
    elements: surfaceElements(draft, prior),
  })
}

type SurfacePlan = { shell: ShellDraft | null | undefined; shared: SharedMatch[]; rootDir: string }

// app_shell first, then the shared surfaces (dialogs among them) in scan order, then hand-written surfaces as written. A shared surface
// whose components no longer form a group is dropped, as app_shell is when nothing is shared by most pages.
function mergeSurfaces(prior: Graph | null, plan: SurfacePlan, pagePaths: string[]): Surface[] {
  const priorSurfaces = prior?.surfaces ?? []
  const priorShell = priorSurfaces.find(s => s.id === SHELL_ID)
  const handWritten = priorSurfaces.filter(s => s.id !== SHELL_ID && !isSharedSurface(s))
  return [
    ...(plan.shell ? [shellSurface(plan.shell, priorShell, pagePaths)] : []),
    ...plan.shared.map(match => sharedSurface(match, plan.rootDir)),
    ...handWritten,
  ]
}

// A control Spotter presses for an action: a click control (named by its id), or a form's submit control with the params it fills.
type PressControl = { name: string; element: string; description: string; page?: string; form?: Pick<GraphAction, 'params' | 'required'> }

// What a page or surface's notes ask to press. `page` is the page the controls are on; a surface has none.
type PressSource = Pick<ControlNotes, 'doing' | 'formActions'> & { page?: string }

function pressControls({ doing, formActions, page }: PressSource): PressControl[] {
  const clicks = Object.entries(doing).map(([element, description]) => ({ name: element, element, description, page }))
  const forms = formActions.map(f => ({
    name: f.name,
    element: f.submit,
    description: f.description,
    page,
    form: { params: f.params, required: f.required },
  }))
  return [...clicks, ...forms]
}

// A surface action is found by its element id, which must be one only a single surface uses.
function usedByOtherSurface(elementId: string, surfaceId: string, surfaces: Surface[]): boolean {
  return surfaces.some(s => s.id !== surfaceId && s.elements.some(e => e.id === elementId))
}

function surfacePressControls(plan: SurfacePlan, surfaces: Surface[]): PressControl[] {
  const sources = [
    ...(plan.shell ? [{ id: SHELL_ID, notes: plan.shell }] : []),
    ...plan.shared.map(m => ({ id: m.id, notes: m.draft })),
  ]
  return sources.flatMap(({ id, notes }) => pressControls(notes).filter(c => !usedByOtherSurface(c.element, id, surfaces)))
}

// The name is the element id, or the form action's name. When it is taken, a control on a page gets its page added
// ("remove_teams_id") and a surface control a number. Prior names are taken first, so a name never moves to another
// control between runs.
function actionName(control: PressControl, taken: Set<string>): string {
  if (!taken.has(control.name) || !control.page) return claimId(control.name, taken)
  return claimId(`${control.name}_${snakeCase(control.page) || 'home'}`, taken)
}

const LOGOUT_ACTION_RE = /(?:^|[/_\s-])(log[\s_-]?out|sign[\s_-]?out)(?:$|[/_\s-])/i
const CONTROL_SUFFIX_RE = /_(?:button|btn|link|item|menu_item|action)$/i

function isLogoutText(text: string | undefined): boolean {
  return !!text && LOGOUT_ACTION_RE.test(text)
}

function isLogoutRequest(action: GraphAction): boolean {
  return isLogoutText(action.name)
    || isLogoutText(action.request?.url)
    || isLogoutText(action.description)
    || (action.keywords ?? []).some(isLogoutText)
}

function isLogoutControl(control: PressControl): boolean {
  return isLogoutText(control.name) || isLogoutText(control.element) || isLogoutText(control.description)
}

function baseOperationName(name: string): string {
  return name.replace(CONTROL_SUFFIX_RE, '')
}

function supersededByApi(control: PressControl, requests: GraphAction[]): boolean {
  if (control.form || requests.length === 0) return false
  if (isLogoutControl(control) && requests.some(isLogoutRequest)) return true
  const op = baseOperationName(control.name)
  return requests.some(a => a.name === control.name || a.name === op || baseOperationName(a.name) === op)
}

// Prior request actions are preserved as written (even if renamed or hand-edited), matched by method + structural URL
// or by action name for registered code actions.
function newApiActions(prior: GraphAction[], incoming: GraphAction[]): GraphAction[] {
  const existingKeys = new Set(
    prior.filter(a => isRequestAction(a) && a.request).map(a => structuralApiKey(a.request!.method, a.request!.url)),
  )
  const taken = new Set(prior.map(p => p.name))
  const added: GraphAction[] = []
  for (const action of incoming) {
    if (!isRequestAction(action) || !action.request) continue
    const key = structuralApiKey(action.request.method, action.request.url)
    if (existingKeys.has(key) || prior.some(p => p.name === action.name && !p.element)) continue
    existingKeys.add(key)
    added.push(clean({ ...action, name: claimId(action.name, taken) }))
  }
  return added
}

// Prior actions are kept as written, so removing `run` stops Spotter pressing a button. A control gets no new action
// when a prior one already presses it (even renamed or edited) or when an action registered in code (no `element`) has its name.
// A prior action with a `page` never blocks a surface control's action, even for the same element id.
function newPressActions(prior: GraphAction[], controls: PressControl[]): GraphAction[] {
  const pressed = (c: PressControl) => prior.some(p => p.element === c.element && p.page === c.page)
  const registered = (c: PressControl) => prior.some(p => p.name === c.name && !p.element)
  const taken = new Set(prior.map(p => p.name))
  return controls
    .filter(c => !pressed(c) && !registered(c))
    .map(c => clean({
      name: actionName(c, taken),
      description: c.description,
      page: c.page,
      element: c.element,
      run: c.form ? 'form' : 'click',
      params: c.form?.params,
      required: c.form?.required,
    }))
}

export async function hasReviewedPages(outputPath: string): Promise<boolean> {
  try {
    return (await loadGraph(outputPath)).pages.some(p => !isGenerated(p))
  } catch {
    return false
  }
}

type PageMerge = { pages: Page[]; holders: ScannedHolder[] }

// `holders` pair each page's scanned controls with its prior elements, less the ones that moved into a surface on the page
// (a dialog is not on a page: it is shown through its opener).
function mergePages(drafts: PageDraft[], prior: Graph | null, plan: SurfacePlan): PageMerge {
  const scans = [...(plan.shell ? [plan.shell] : []), ...plan.shared.map(m => m.draft).filter(d => d.on)]
  const priorByPath = new Map(prior?.pages.map(p => [p.path, p]) ?? [])
  const derivedParents = deriveReachableFrom(drafts.map(d => d.path))
  const contexts = drafts.map(draft => ({
    prior: priorByPath.get(draft.path),
    derivedParent: derivedParents.get(draft.path)?.[0],
    rootDir: plan.rootDir,
    moved: surfaceSelectorsOn(draft.path, scans),
  }))
  return {
    pages: drafts.map((draft, n) => mergePage(draft, contexts[n])),
    holders: drafts.map((d, n) => ({ name: d.path, controls: d.controls, prior: withoutMoved(contexts[n].prior?.elements, contexts[n].moved) })),
  }
}

function surfaceHolders(plan: SurfacePlan, prior: Graph | null): ScannedHolder[] {
  const priorShell = prior?.surfaces.find(s => s.id === SHELL_ID)
  return [
    ...(plan.shell ? [{ name: SHELL_ID, controls: plan.shell.controls, prior: priorShell?.elements }] : []),
    ...plan.shared.map(m => ({ name: m.id, controls: m.draft.controls, prior: m.prior?.elements })),
  ]
}

// The graph goes through `parseGraph` before it is saved: a file it rejects is an analyzer bug, never something to write.
// The saved keys follow the schema's order, with unknown fields after the known ones.
export async function writeGraph(drafts: PageDraft[], options: WriteOptions): Promise<WriteResult> {
  const prior = await readPrior(options.outputPath)
  const { rootDir, shell } = options
  const plan: SurfacePlan = { shell, shared: matchShared(prior?.surfaces ?? [], options.shared ?? [], rootDir), rootDir }
  const { pages, holders } = mergePages(drafts, prior, plan)
  const surfaces = mergeSurfaces(prior, plan, drafts.map(d => d.path))
  const shown = drafts.filter((_, n) => pages[n].hidden !== true)
  const priorActions = prior?.actions ?? []
  const addedApis = newApiActions(priorActions, options.apiActions ?? [])
  const activeRequests = [...priorActions, ...addedApis].filter(isRequestAction)
  const candidateControls = [
    ...surfacePressControls(plan, surfaces),
    ...shown.flatMap(d => pressControls({ ...d, page: d.path })),
  ].filter(c => !supersededByApi(c, activeRequests))
  const addedPress = newPressActions([...priorActions, ...addedApis], candidateControls)
  const added = [...addedApis, ...addedPress]
  const graph = parseGraph({
    ...prior,
    version: '1',
    pages,
    surfaces,
    actions: [...priorActions, ...added],
  })
  reportUnscanned([...holders, ...surfaceHolders(plan, prior)])
  reportMovedActions(graph)
  await fsp.mkdir(path.dirname(options.outputPath), { recursive: true })
  await fsp.writeFile(options.outputPath, JSON.stringify(graph, null, 2) + '\n', 'utf-8')
  return { graph, newActions: added.length }
}
