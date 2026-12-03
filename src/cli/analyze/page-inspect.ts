// Reads each page component plus the local components it imports (two levels deep) and the
// controls in them. Components most pages import (app shell, nav bar) are left out of every page and
// scanned once into the app shell by `inspectApp`; components a few pages share (a section's side nav)
// are left out of those pages and scanned once per group of pages into a shared surface. A form component that
// another file renders behind open state is a dialog: it is left out of every page and scanned into a surface of its own.
import path from 'path'
import { readText } from '../files'
import { snakeCase } from '../../graph/ids'
import { resolveSourceFile } from './analyzers/route-config'
import { dialogOpener, extractControls, formOf, type Control, type Form } from './analyzers/extract'
import type { DiscoveredRoute } from './analyzers/types'
import { translatorFor, type Translations } from './i18n'

export type InspectOptions = { reader?: SourceReader; translations?: Translations | null }

// UI several pages show, scanned once: `files` are the components its controls come from, `pages` the pages that import them.
export type SurfaceScan = { controls: Control[]; forms: Form[]; pages: string[]; files: string[] }

// Components imported by the same pages, too few for the shell, `on` those pages; or a dialog, with no `on` (it is shown
// through its opener) and `pages` the pages that show the opener. `main` is the file with the most controls, which names the surface.
export type SharedScan = SurfaceScan & { main: string; on: string[] | undefined }

export type AppScan = { pages: InspectedRoute[]; shell: SurfaceScan | null; shared: SharedScan[] }

export type InspectedRoute = DiscoveredRoute & {
  files: string[]
  controls: Control[]
  forms: Form[]
  selectors: Record<string, string>
  resourceOnly: boolean
}

const MAX_DEPTH = 2
const MAX_FILES_PER_PAGE = 12
const MAX_FILE_BYTES = 200_000
const UI_FILE = /\.(tsx|jsx|vue|svelte|js)$/
const LOOKS_LIKE_UI = /<[A-Za-z][\w.]*[\s>/]/

const IMPORT_SPEC = /import\s+(?!type\s)(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

export class SourceReader {
  private cache = new Map<string, string>()

  read(file: string): string {
    if (!this.cache.has(file)) this.cache.set(file, readText(file, MAX_FILE_BYTES))
    return this.cache.get(file)!
  }
}

type FileWalk = { rootDir: string; reader: SourceReader; skip?: Set<string> }

function localImports(file: string, walk: FileWalk): string[] {
  const { rootDir, reader } = walk
  const found: string[] = []
  for (const m of reader.read(file).matchAll(IMPORT_SPEC)) {
    const resolved = resolveSourceFile(file, m[1] ?? m[2], rootDir)
    if (!resolved || resolved.includes(`${path.sep}node_modules${path.sep}`) || !UI_FILE.test(resolved)) continue
    if (LOOKS_LIKE_UI.test(reader.read(resolved))) found.push(resolved)
  }
  return found
}

function pageFiles(entry: string, walk: FileWalk): string[] {
  const skip = walk.skip ?? new Set<string>()
  const files = [entry]
  let frontier = [entry]
  for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
    const next: string[] = []
    for (const file of frontier) {
      for (const imported of localImports(file, walk)) {
        if (files.length >= MAX_FILES_PER_PAGE) return files
        if (files.includes(imported) || skip.has(imported)) continue
        files.push(imported)
        next.push(imported)
      }
    }
    frontier = next
  }
  return files
}

// A component imported by at least half the pages (and by at least 4) is part of the app shell.
const SHELL_MIN_PAGES = 4
// A component imported by fewer pages, but by at least 2, is shared by those pages.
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
  return Math.max(SHELL_MIN_PAGES, Math.ceil(pageCount / 2))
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

// `extracted` caches each file's controls, so a file is parsed once however many walks and scans reach it.
type FileReading = { reader: SourceReader; translations: Translations | null; extracted: Map<string, Control[]> }

type ScanContext = FileReading & { routes: DiscoveredRoute[]; dialogs: Dialog[] }

type FileScan = { controls: Control[]; forms: Form[] }

function extractedControls(file: string, reading: FileReading): Control[] {
  if (!reading.extracted.has(file)) {
    const content = reading.reader.read(file)
    reading.extracted.set(file, extractControls(content, translatorFor(reading.translations, content)))
  }
  return reading.extracted.get(file)!
}

// A file's controls, with `opens` on a control that opens a dialog the file renders.
function fileControls(file: string, context: ScanContext): Control[] {
  const opened = (c: Control) => context.dialogs.find(d => d.parent === file && d.opener === c.key)
  return extractedControls(file, context).map(c => {
    const dialog = opened(c)
    return dialog ? { ...c, opens: surfaceIdOf(dialog.file) } : c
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

// The first walk finds the dialogs, the shell and the shared groups; the second leaves them out, so their files don't use up
// a page's file cap and their controls aren't copied onto each page.
export function inspectApp(routes: DiscoveredRoute[], rootDir: string, options: InspectOptions = {}): AppScan {
  const reader = options.reader ?? new SourceReader()
  const firstWalks = routes.map(r => pageFiles(r.componentFile, { rootDir, reader }))
  const reading = { reader, translations: options.translations ?? null, extracted: new Map<string, Control[]>() }
  const context = { ...reading, routes, dialogs: dialogsIn(firstWalks, { rootDir, reader }, reading) }
  const dialogFiles = new Set(context.dialogs.map(d => d.file))
  const walks = firstWalks.map(files => files.filter(f => !dialogFiles.has(f)))
  const importers = importersOf(walks)
  const shellFiles = shellComponents(importers, routes.length)
  const groups = sharedGroups(importers, routes.length)
  const skip = new Set([...shellFiles, ...groups.flatMap(g => g.files), ...dialogFiles])
  const pages = routes.map(r => inspectPage(r, { rootDir, reader, skip }, context))
  return {
    pages,
    shell: shellOf({ walks, shellFiles }, context),
    shared: [...groups.flatMap(g => sharedOf(g, context) ?? []), ...[...dialogFiles].map(file => dialogOf(file, walks, context))],
  }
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
  const pages = group.pages.map(n => context.routes[n].path)
  return { ...scanned, pages, files: group.files, main: mainFile(group.files, context), on: pages }
}

// A dialog shows on the pages that render a file that opens it.
function dialogOf(file: string, walks: string[][], context: ScanContext): SharedScan {
  const parents = context.dialogs.filter(d => d.file === file).map(d => d.parent)
  const pages = context.routes.filter((_, n) => walks[n].some(f => parents.includes(f))).map(r => r.path)
  return { ...scanFiles([file], context), pages, files: [file], main: file, on: undefined }
}

// Ties go to the first path in sort order, so the surface keeps its name whatever order the files were found in.
function mainFile(files: string[], context: ScanContext): string {
  const count = new Map(files.map(f => [f, scanFiles([f], context).controls.length]))
  return [...files].sort((a, b) => count.get(b)! - count.get(a)! || (a < b ? -1 : 1))[0]
}
