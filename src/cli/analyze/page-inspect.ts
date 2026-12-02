// Reads each page component plus the local components it imports (two levels deep) and the
// controls in them. Components most pages import (app shell, nav bar) are left out of every page and
// scanned once by `inspectShell`.
import path from 'path'
import { readText } from '../files'
import { resolveSourceFile } from './analyzers/route-config'
import { extractControls, type Control } from './analyzers/extract'
import type { DiscoveredRoute } from './analyzers/types'
import { translatorFor, type Translations } from './i18n'

export type InspectOptions = { reader?: SourceReader; translations?: Translations | null }

export type ShellScan = { controls: Control[]; pages: string[] }

export type InspectedRoute = DiscoveredRoute & {
  files: string[]
  controls: Control[]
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

function sharedComponents(routes: DiscoveredRoute[], rootDir: string, reader: SourceReader): Set<string> {
  const pageCount = new Map<string, number>()
  for (const r of routes) {
    for (const f of new Set(pageFiles(r.componentFile, { rootDir, reader }).slice(1))) {
      pageCount.set(f, (pageCount.get(f) ?? 0) + 1)
    }
  }
  const threshold = Math.max(4, Math.ceil(routes.length / 2))
  return new Set([...pageCount].filter(([, n]) => n >= threshold).map(([f]) => f))
}

export function isResourceOnly(content: string): boolean {
  if (!content) return false
  const hasDefault = /export\s+default\b|export\s*\{[^}]*\bdefault\b/.test(content)
  const hasHandler = /export\s+(async\s+)?function\s+(loader|action)\b|export\s+const\s+(loader|action)\b|export\s*\{[^}]*\b(loader|action)\b/.test(content)
  return hasHandler && !hasDefault
}

function controlsIn(files: Iterable<string>, reader: SourceReader, translations: Translations | null): Control[] {
  const byKey = new Map<string, Control>()
  for (const f of files) {
    const content = reader.read(f)
    for (const c of extractControls(content, translatorFor(translations, content))) if (!byKey.has(c.key)) byKey.set(c.key, c)
  }
  return [...byKey.values()]
}

export function inspectPages(routes: DiscoveredRoute[], rootDir: string, options: InspectOptions = {}): InspectedRoute[] {
  const reader = options.reader ?? new SourceReader()
  const shared = sharedComponents(routes, rootDir, reader)
  return routes.map(r => {
    const files = pageFiles(r.componentFile, { rootDir, reader, skip: shared })
    const controls = controlsIn(files, reader, options.translations ?? null)
    return {
      ...r,
      files,
      controls,
      selectors: Object.fromEntries(controls.map(c => [c.key, c.selector])),
      resourceOnly: isResourceOnly(reader.read(r.componentFile)),
    }
  })
}

// The components most pages import, scanned once, and the paths of the pages that show them.
export function inspectShell(routes: DiscoveredRoute[], rootDir: string, options: InspectOptions = {}): ShellScan | null {
  const reader = options.reader ?? new SourceReader()
  const shared = sharedComponents(routes, rootDir, reader)
  const controls = controlsIn(shared, reader, options.translations ?? null)
  if (controls.length === 0) return null
  const pages = routes
    .filter(r => pageFiles(r.componentFile, { rootDir, reader }).some(f => shared.has(f)))
    .map(r => r.path)
  return { controls, pages }
}
