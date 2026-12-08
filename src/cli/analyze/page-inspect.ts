// Reads each page component plus the local components it imports (transitively through imports and barrels) and the
// controls in them. Components most pages import (app shell, nav bar) are left out of every page and
// scanned once into the app shell by `inspectApp`; components a few pages share (a section's side nav)
// are left out of those pages and scanned once per group of pages into a shared surface. A form component that
// another file renders behind open state is a dialog: it is left out of every page and scanned into a surface of its own.
import path from 'path'
import { readText } from '../files'
import { claimId, snakeCase } from '../../graph/ids'
import { dialogOpener, extractControls, extractInlinePopovers, formOf, type Control, type Form } from './analyzers/extract'
import {
  dedupeApiCandidates,
  extractApiCallsFromSource,
  extractBackendRoutes,
  extractFileEnv,
  extractOpenApiCandidates,
  mergeFileEnvs,
  type ApiCandidate,
  type FileEnv,
} from './analyzers/apis'
import { detectSemantics, type ComponentSemantics } from './analyzers/semantics'
import type { DiscoveredRoute } from './analyzers/types'
import { translatorFor, type Translations } from './i18n'
import { jsModuleResolver, type ModuleResolver } from './module-resolver'

export type InspectOptions = {
  reader?: SourceReader
  translations?: Translations | null
  maxDepth?: number
  maxFilesPerPage?: number
  resolver?: ModuleResolver
  semantics?: ComponentSemantics
  openapi?: string
}

// UI several pages show, scanned once: `files` are the components its controls come from, `pages` the pages that import them.
export type SurfaceScan = { controls: Control[]; forms: Form[]; pages: string[]; files: string[] }

// Components imported by the same pages, too few for the shell, `on` those pages; or a dialog/popover, with no `on` (it is shown
// through its opener) and `pages` the pages that show the opener. `main` is the file with the most controls, which names the surface
// unless `id` supplies an explicit surface id (used for inline popovers).
export type SharedScan = SurfaceScan & { id?: string; main: string; on: string[] | undefined }

export type AppScan = { pages: InspectedRoute[]; shell: SurfaceScan | null; shared: SharedScan[]; apis: ApiCandidate[] }

export type InspectedRoute = DiscoveredRoute & {
  files: string[]
  controls: Control[]
  forms: Form[]
  selectors: Record<string, string>
  resourceOnly: boolean
}

const DEFAULT_MAX_DEPTH = 5
const DEFAULT_MAX_FILES_PER_PAGE = 60
const API_WALK_MAX_DEPTH = 3
const API_MAX_FILES_PER_SCOPE = 40
const MAX_FILE_BYTES = 200_000

export class SourceReader {
  private cache = new Map<string, string>()

  read(file: string): string {
    if (!this.cache.has(file)) this.cache.set(file, readText(file, MAX_FILE_BYTES))
    return this.cache.get(file)!
  }
}

type FileWalk = {
  rootDir: string
  reader: SourceReader
  resolver: ModuleResolver
  maxDepth: number
  maxFilesPerPage: number
  skip?: Set<string>
}

function localImports(file: string, walk: FileWalk): string[] {
  return walk.resolver.resolveUiImports(file, walk.rootDir, walk.reader)
}

function pageFiles(entry: string, walk: FileWalk): string[] {
  const skip = walk.skip ?? new Set<string>()
  const files = [entry]
  let frontier = [entry]
  for (let depth = 0; depth < walk.maxDepth && frontier.length; depth++) {
    const next: string[] = []
    for (const file of frontier) {
      for (const imported of localImports(file, walk)) {
        if (files.length >= walk.maxFilesPerPage) return files
        if (files.includes(imported) || skip.has(imported)) continue
        files.push(imported)
        next.push(imported)
      }
    }
    frontier = next
  }
  return files
}

// A component imported by at least half the pages is part of the app shell; by fewer, but at least 2, it is shared by those pages.
const SHARED_MIN_PAGES = 2

type Importers = Map<string, number[]>

// The indexes of the pages whose walk reaches each component (a page's own file isn't counted).
function importersOf(walks: string[][]): Importers {
  const importers: Importers = new Map()
  walks.forEach((files, page) => {
    for (const f of new Set(files.slice(1))) importers.set(f, [...(importers.get(f) ?? []), page])
  })
  return importers
}

function shellThreshold(pageCount: number): number {
  return Math.max(SHARED_MIN_PAGES, Math.ceil(pageCount / 2))
}

function shellComponents(importers: Importers, pageCount: number): Set<string> {
  const threshold = shellThreshold(pageCount)
  return new Set([...importers].filter(([, pages]) => pages.length >= threshold).map(([f]) => f))
}

type FileGroup = { files: string[]; pages: number[] }

// Components below the shell threshold, grouped by the exact set of pages that import them.
function sharedGroups(importers: Importers, pageCount: number): FileGroup[] {
  const threshold = shellThreshold(pageCount)
  const groups = new Map<string, FileGroup>()
  for (const [file, pages] of importers) {
    if (pages.length < SHARED_MIN_PAGES || pages.length >= threshold) continue
    const key = pages.join(',')
    if (!groups.has(key)) groups.set(key, { files: [], pages })
    groups.get(key)!.files.push(file)
  }
  return [...groups.values()]
}

// The selectors of the controls that the surfaces shown on this page already offer.
export function surfaceSelectorsOn(pagePath: string, surfaces: SurfaceScan[]): Set<string> {
  return new Set(surfaces.filter(s => s.pages.includes(pagePath)).flatMap(s => s.controls.map(c => c.selector)))
}

export function isResourceOnly(content: string): boolean {
  if (!content) return false
  const hasDefault = /export\s+default\b|export\s*\{[^}]*\bdefault\b/.test(content)
  const hasHandler = /export\s+(async\s+)?function\s+(loader|action)\b|export\s+const\s+(loader|action)\b|export\s*\{[^}]*\b(loader|action)\b/.test(content)
  return hasHandler && !hasDefault
}

// The component a file defines, by its name, or its folder's for an index file: src/LeftNav/index.tsx is LeftNav.
function componentName(file: string): string {
  const name = path.basename(file, path.extname(file))
  return name === 'index' ? path.basename(path.dirname(file)) : name
}

// The id of the surface a file's controls make: src/LeftNav.tsx is left_nav.
export function surfaceIdOf(file: string): string {
  return snakeCase(componentName(file)) || 'shared'
}

// `opener` is the key of the control in `parent` that opens the dialog `file` defines.
type Dialog = { file: string; parent: string; opener: string }

// An inline conditional popover in `file`, split into its own opened surface `surfaceId`.
type Popover = { file: string; name: string; opener: string; controlKeys: string[]; surfaceId: string }

// `extracted` caches each file's controls, so a file is parsed once however many walks and scans reach it.
type FileReading = {
  reader: SourceReader
  translations: Translations | null
  semantics: ComponentSemantics
  extracted: Map<string, Control[]>
}

type ScanContext = FileReading & { routes: DiscoveredRoute[]; dialogs: Dialog[]; popovers: Popover[] }

type FileScan = { controls: Control[]; forms: Form[] }

function extractedControls(file: string, reading: FileReading): Control[] {
  if (!reading.extracted.has(file)) {
    const content = reading.reader.read(file)
    reading.extracted.set(file, extractControls(content, translatorFor(reading.translations, content), reading.semantics))
  }
  return reading.extracted.get(file)!
}

// A file's controls, with `opens` on a control that opens a dialog or inline popover, and popover children excluded.
function fileControls(file: string, context: ScanContext): Control[] {
  const filePopovers = context.popovers.filter(p => p.file === file)
  const hiddenKeys = new Set(filePopovers.flatMap(p => p.controlKeys))
  const dialogTarget = (c: Control) => context.dialogs.find(d => d.parent === file && d.opener === c.key)?.file
  const popoverTarget = (c: Control) => filePopovers.find(p => p.opener === c.key)?.surfaceId
  return extractedControls(file, context)
    .filter(c => !hiddenKeys.has(c.key))
    .map(c => {
      const dialog = dialogTarget(c)
      const opens = dialog ? surfaceIdOf(dialog) : popoverTarget(c)
      return opens ? { ...c, opens } : c
    })
}

function scanFiles(files: Iterable<string>, context: ScanContext): FileScan {
  const byKey = new Map<string, Control>()
  const forms: Form[] = []
  for (const f of files) {
    const controls = fileControls(f, context)
    const form = formOf(controls)
    if (form) forms.push(form)
    for (const c of controls) if (!byKey.has(c.key)) byKey.set(c.key, c)
  }
  return { controls: [...byKey.values()], forms }
}

// The form components the walked files render as dialogs. The rendered tag is matched to the imported file's component name.
function dialogsIn(walks: string[][], walk: FileWalk, reading: FileReading): Dialog[] {
  return [...new Set(walks.flat())].flatMap(parent => localImports(parent, walk).flatMap(file => {
    if (!formOf(extractedControls(file, reading))) return []
    const content = reading.reader.read(parent)
    const opener = dialogOpener(content, componentName(file), translatorFor(reading.translations, content))
    return opener ? [{ file, parent, opener }] : []
  }))
}

// Inline conditional dropdowns/popovers rendered behind boolean open state inside walked files.
function inlinePopoversIn(walks: string[][], dialogFiles: Set<string>, reading: FileReading): Popover[] {
  const componentIds = new Set([...walks.flatMap(files => files.slice(1)), ...dialogFiles].map(surfaceIdOf))
  const raw = [...new Set(walks.flat())].flatMap(file => {
    const content = reading.reader.read(file)
    return extractInlinePopovers(content, translatorFor(reading.translations, content), reading.semantics)
      .map(p => ({ file, ...p }))
  })
  const nameCounts = new Map<string, number>()
  for (const p of raw) nameCounts.set(p.name, (nameCounts.get(p.name) ?? 0) + 1)
  const taken = new Set(['app_shell', ...componentIds])
  return raw.map(p => {
    const collides = (nameCounts.get(p.name) ?? 0) > 1 || componentIds.has(p.name)
    const base = collides ? `${surfaceIdOf(p.file)}_${p.name}` : p.name
    return { ...p, surfaceId: claimId(base, taken) }
  })
}

// The first walk finds the dialogs, the shell and the shared groups; the second leaves them out, so their files don't use up
// a page's file cap and their controls aren't copied onto each page.
export function inspectApp(routes: DiscoveredRoute[], rootDir: string, options: InspectOptions = {}): AppScan {
  const reader = options.reader ?? new SourceReader()
  const baseWalk: FileWalk = {
    rootDir,
    reader,
    resolver: options.resolver ?? jsModuleResolver,
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxFilesPerPage: options.maxFilesPerPage ?? DEFAULT_MAX_FILES_PER_PAGE,
  }
  const firstWalks = routes.map(r => pageFiles(r.componentFile, baseWalk))
  const reading: FileReading = {
    reader,
    translations: options.translations ?? null,
    semantics: options.semantics ?? detectSemantics(rootDir),
    extracted: new Map<string, Control[]>(),
  }
  const dialogs = dialogsIn(firstWalks, baseWalk, reading)
  const dialogFiles = new Set(dialogs.map(d => d.file))
  const walks = firstWalks.map(files => files.filter(f => !dialogFiles.has(f)))
  const popovers = inlinePopoversIn(walks, dialogFiles, reading)
  const context: ScanContext = { ...reading, routes, dialogs, popovers }
  const importers = importersOf(walks)
  const shellFiles = shellComponents(importers, routes.length)
  const groups = sharedGroups(importers, routes.length)
  const skip = new Set([...shellFiles, ...groups.flatMap(g => g.files), ...dialogFiles])
  const pages = routes.map(r => inspectPage(r, { ...baseWalk, skip }, context))
  const shell = shellOf({ walks, shellFiles }, context)
  const shared = [
    ...groups.flatMap(g => sharedOf(g, context) ?? []),
    ...[...dialogFiles].map(file => dialogOf(file, walks, context)),
    ...popovers.map(p => popoverOf(p, walks, context)),
  ]
  const apis = collectAppApis({ pages, shell, shared, shellFiles, sharedFiles: skip }, baseWalk, options.openapi)
  return { pages, shell, shared, apis }
}

type ApiCollectionInput = {
  pages: InspectedRoute[]
  shell: SurfaceScan | null
  shared: SharedScan[]
  shellFiles: Set<string>
  sharedFiles: Set<string>
}

function codeFilesFrom(seeds: string[], walk: FileWalk): string[] {
  const resolveCode = walk.resolver.resolveCodeImports
  const skip = walk.skip ?? new Set<string>()
  const files = [...new Set(seeds)]
  if (!resolveCode) return files
  let frontier = [...files]
  for (let depth = 0; depth < walk.maxDepth && frontier.length; depth++) {
    const next: string[] = []
    for (const file of frontier) {
      for (const imported of resolveCode(file, walk.rootDir, walk.reader)) {
        if (files.length >= walk.maxFilesPerPage) return files
        if (files.includes(imported) || skip.has(imported)) continue
        files.push(imported)
        next.push(imported)
      }
    }
    frontier = next
  }
  return files
}

type ApiFileScanContext = {
  pagePaths: string[]
  cache: Map<string, ApiCandidate[]>
  reader: SourceReader
  sharedEnv: FileEnv
}

function apisInFiles(files: string[], ctx: ApiFileScanContext): ApiCandidate[] {
  const out: ApiCandidate[] = []
  for (const file of files) {
    if (!ctx.cache.has(file)) ctx.cache.set(file, extractApiCallsFromSource(ctx.reader.read(file), file, ctx.sharedEnv))
    for (const candidate of ctx.cache.get(file)!) {
      out.push(ctx.pagePaths.length > 0 ? { ...candidate, pages: ctx.pagePaths } : candidate)
    }
  }
  return out
}

function collectAppApis(input: ApiCollectionInput, baseWalk: FileWalk, openapiPath?: string): ApiCandidate[] {
  const apiWalk: FileWalk = {
    ...baseWalk,
    maxDepth: API_WALK_MAX_DEPTH,
    maxFilesPerPage: API_MAX_FILES_PER_SCOPE,
  }
  const scopes: { files: string[]; pagePaths: string[] }[] = input.pages.map(page => ({
    files: codeFilesFrom(page.files, { ...apiWalk, skip: input.sharedFiles }),
    pagePaths: [page.path],
  }))
  if (input.shellFiles.size > 0) {
    scopes.push({ files: codeFilesFrom([...input.shellFiles], apiWalk), pagePaths: [] })
  }
  for (const surface of input.shared) {
    scopes.push({ files: codeFilesFrom(surface.files, apiWalk), pagePaths: surface.pages })
  }
  const allFiles = [...new Set(scopes.flatMap(s => s.files))]
  const sharedEnv = mergeFileEnvs(allFiles.map(file => extractFileEnv(baseWalk.reader.read(file))))
  const cache = new Map<string, ApiCandidate[]>()
  const collected: ApiCandidate[] = []
  for (const scope of scopes) {
    collected.push(...apisInFiles(scope.files, { pagePaths: scope.pagePaths, cache, reader: baseWalk.reader, sharedEnv }))
  }
  collected.push(...extractOpenApiCandidates(baseWalk.rootDir, openapiPath))
  collected.push(...extractBackendRoutes(baseWalk.rootDir, baseWalk.reader))
  return dedupeApiCandidates(collected)
}

function inspectPage(route: DiscoveredRoute, walk: FileWalk, context: ScanContext): InspectedRoute {
  const files = pageFiles(route.componentFile, walk)
  const { controls, forms } = scanFiles(files, context)
  return {
    ...route,
    files,
    controls,
    forms,
    selectors: Object.fromEntries(controls.map(c => [c.key, c.selector])),
    resourceOnly: isResourceOnly(context.reader.read(route.componentFile)),
  }
}

function shellOf(parts: { walks: string[][]; shellFiles: Set<string> }, context: ScanContext): SurfaceScan | null {
  const scanned = scanFiles(parts.shellFiles, context)
  if (scanned.controls.length === 0) return null
  const pages = context.routes.filter((_, n) => parts.walks[n].some(f => parts.shellFiles.has(f))).map(r => r.path)
  return { ...scanned, pages, files: [...parts.shellFiles] }
}

function sharedOf(group: FileGroup, context: ScanContext): SharedScan | null {
  const scanned = scanFiles(group.files, context)
  if (scanned.controls.length === 0) return null
  const main = mainFile(group.files, context)
  const files = [main, ...group.files.filter(f => f !== main)]
  const pages = group.pages.map(n => context.routes[n].path)
  return { ...scanned, pages, files, main, on: pages }
}

// A dialog shows on the pages that render a file that opens it.
function dialogOf(file: string, walks: string[][], context: ScanContext): SharedScan {
  const parents = context.dialogs.filter(d => d.file === file).map(d => d.parent)
  const pages = context.routes.filter((_, n) => walks[n].some(f => parents.includes(f))).map(r => r.path)
  return { ...scanFiles([file], context), pages, files: [file], main: file, on: undefined }
}

// An inline popover shows only through its opener on the pages whose walk reaches its file.
function popoverOf(popover: Popover, walks: string[][], context: ScanContext): SharedScan {
  const keys = new Set(popover.controlKeys)
  const controls = extractedControls(popover.file, context)
    .filter(c => keys.has(c.key))
    .map(c => {
      const dialog = context.dialogs.find(d => d.parent === popover.file && d.opener === c.key)
      return dialog ? { ...c, opens: surfaceIdOf(dialog.file) } : c
    })
  const form = formOf(controls)
  const pages = context.routes.filter((_, n) => walks[n].includes(popover.file)).map(r => r.path)
  return {
    id: popover.surfaceId,
    controls,
    forms: form ? [form] : [],
    pages,
    files: [popover.file],
    main: popover.file,
    on: undefined,
  }
}

// Ties go to the first path in sort order, so the surface keeps its name whatever order the files were found in.
function mainFile(files: string[], context: ScanContext): string {
  const count = new Map(files.map(f => [f, scanFiles([f], context).controls.length]))
  return [...files].sort((a, b) => count.get(b)! - count.get(a)! || (a < b ? -1 : 1))[0]
}
