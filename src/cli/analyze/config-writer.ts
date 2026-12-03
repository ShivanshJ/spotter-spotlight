import fsp from 'fs/promises'
import path from 'path'
import { loadGraph, parseGraph } from '../../graph/load'
import { ElementSchema, PageSchema, SurfaceSchema, type Graph, type GraphAction, type GraphElement, type Page, type Surface } from '../../graph/schema'
import { claimId, snakeCase } from '../../graph/ids'
import { errorMessage } from '../../errors'
import { deriveReachableFrom } from './reachability'
import { isGenerated, toElements } from './elements'
import { displayPath } from '../command'
import { plural, relativeTo } from '../util'
import type { PageInsight, ShellNotes } from './enrich'
import type { InspectedRoute, ShellScan } from './page-inspect'

export type PageDraft = InspectedRoute & PageInsight

export type ShellDraft = ShellScan & ShellNotes

export type WriteOptions = { outputPath: string; rootDir: string; shell?: ShellDraft | null }

export type WriteResult = { graph: Graph; newActions: number }

export const SHELL_ID = 'app_shell'
const SHELL_DESCRIPTION = 'Shared navigation and menus'
// The shell keeps its prior description as written, so its elements' prior `reveals` are kept the same way.
const SHELL_REVIEWED = true

type MergeContext = { prior: Page | undefined; derivedParent: string | undefined; rootDir: string }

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

function unscannedIds(controls: ShellScan['controls'], prior: GraphElement[] | undefined): string[] {
  const scannedIds = new Set(toElements(controls).map(e => e.id))
  return (prior ?? []).map(e => e.id).filter(id => !scannedIds.has(id))
}

// Without a base file, an element the scan no longer finds may be a hand edit or a removed control, so it is kept and reported.
function reportUnscanned(drafts: PageDraft[], prior: Graph | null, shell: ShellScan | null | undefined): void {
  const priorByPath = new Map(prior?.pages.map(p => [p.path, p]) ?? [])
  const priorShell = prior?.surfaces.find(s => s.id === SHELL_ID)
  const kept = [
    ...drafts.flatMap(d => unscannedIds(d.controls, priorByPath.get(d.path)?.elements).map(id => `${d.path} ${id}`)),
    ...(shell ? unscannedIds(shell.controls, priorShell?.elements).map(id => `${SHELL_ID} ${id}`) : []),
  ]
  if (kept.length === 0) return
  const more = kept.length > MAX_LISTED ? ` +${kept.length - MAX_LISTED} more` : ''
  console.log(`! Kept ${plural(kept.length, 'element')} not found in the code: ${kept.slice(0, MAX_LISTED).join(', ')}${more}`)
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
  const { prior, derivedParent, rootDir } = context
  const reviewed = !!prior && !isGenerated(prior)
  const keepHidden = prior?.hidden === false || (reviewed && prior?.hidden === true)
  const hidden = keepHidden ? prior!.hidden : draft.hidden ? true : undefined
  const hiddenReason = hidden === true ? (keepHidden ? prior!.hiddenReason : draft.hiddenReason) : undefined
  const descriptions = { ...draft.controlDescriptions, ...describedById(prior?.elements) }
  const elements = mergeElements(toElements(draft.controls, descriptions, draft.revealing), prior?.elements, reviewed)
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

function shellSurface(shell: ShellDraft, prior: Surface | undefined, pagePaths: string[]): Surface {
  const everyPage = pagePaths.every(p => shell.pages.includes(p))
  const elements = toElements(shell.controls, { ...shell.controlDescriptions, ...describedById(prior?.elements) })
  return clean({
    ...unknownFields(prior, SurfaceSchema),
    id: SHELL_ID,
    description: prior?.description ?? SHELL_DESCRIPTION,
    on: everyPage ? undefined : shell.pages,
    elements: mergeElements(elements, prior?.elements, SHELL_REVIEWED),
  })
}

function mergeSurfaces(prior: Graph | null, shell: ShellDraft | null | undefined, pagePaths: string[]): Surface[] {
  const priorShell = prior?.surfaces.find(s => s.id === SHELL_ID)
  const kept = prior?.surfaces.filter(s => s.id !== SHELL_ID) ?? []
  return shell ? [shellSurface(shell, priorShell, pagePaths), ...kept] : kept
}

type ClickControl = { element: string; description: string; page?: string }

// A shell action is found by its element id, which must be one only a single surface uses.
function usedByOtherSurface(id: string, surfaces: Surface[]): boolean {
  return surfaces.some(s => s.id !== SHELL_ID && s.elements.some(e => e.id === id))
}

function clickControls(drafts: PageDraft[], shell: ShellDraft | null | undefined, surfaces: Surface[]): ClickControl[] {
  const inShell = Object.entries(shell?.doing ?? {}).filter(([id]) => !usedByOtherSurface(id, surfaces))
  return [
    ...inShell.map(([element, description]) => ({ element, description })),
    ...drafts.flatMap(d => Object.entries(d.doing).map(([element, description]) => ({ element, description, page: d.path }))),
  ]
}

// The name is the element id. When it is taken, a page control gets its page added ("remove_teams_id") and a shell
// control a number. Prior names are taken first, so a name never moves to another control between runs.
function actionName(control: ClickControl, taken: Set<string>): string {
  if (!taken.has(control.element) || !control.page) return claimId(control.element, taken)
  return claimId(`${control.element}_${snakeCase(control.page) || 'home'}`, taken)
}

// Prior actions are kept as written, so removing `run` stops Spotter pressing a button. A control gets no new action
// when a prior one already presses it (even renamed or edited) or when an action registered in code (no `element`) has its name.
function newClickActions(prior: GraphAction[], controls: ClickControl[]): GraphAction[] {
  const pressed = (c: ClickControl) => prior.some(p => p.element === c.element && p.page === c.page)
  const registered = (c: ClickControl) => prior.some(p => p.name === c.element && !p.element)
  const taken = new Set(prior.map(p => p.name))
  return controls
    .filter(c => !pressed(c) && !registered(c))
    .map(c => clean({ name: actionName(c, taken), description: c.description, page: c.page, element: c.element, run: 'click' }))
}

export async function hasReviewedPages(outputPath: string): Promise<boolean> {
  try {
    return (await loadGraph(outputPath)).pages.some(p => !isGenerated(p))
  } catch {
    return false
  }
}

// The graph goes through `parseGraph` before it is saved: a file it rejects is an analyzer bug, never something to write.
// The saved keys follow the schema's order, with unknown fields after the known ones.
export async function writeGraph(drafts: PageDraft[], options: WriteOptions): Promise<WriteResult> {
  const prior = await readPrior(options.outputPath)
  const priorByPath = new Map(prior?.pages.map(p => [p.path, p]) ?? [])
  const paths = drafts.map(d => d.path)
  const derivedParents = deriveReachableFrom(paths)
  const pages = drafts.map(draft => mergePage(draft, {
    prior: priorByPath.get(draft.path),
    derivedParent: derivedParents.get(draft.path)?.[0],
    rootDir: options.rootDir,
  }))
  const surfaces = mergeSurfaces(prior, options.shell, paths)
  const shown = drafts.filter((_, n) => pages[n].hidden !== true)
  const priorActions = prior?.actions ?? []
  const added = newClickActions(priorActions, clickControls(shown, options.shell, surfaces))
  const graph = parseGraph({
    ...prior,
    version: '1',
    pages,
    surfaces,
    actions: [...priorActions, ...added],
  })
  reportUnscanned(drafts, prior, options.shell)
  await fsp.mkdir(path.dirname(options.outputPath), { recursive: true })
  await fsp.writeFile(options.outputPath, JSON.stringify(graph, null, 2) + '\n', 'utf-8')
  return { graph, newActions: added.length }
}
