// Reads each page component plus the local components it imports (two levels deep) and the
// controls in them. Components most pages import (app shell, nav bar) are left out of every page and
// scanned once into the app shell by `inspectApp`.
import path from 'path'
import { readText } from '../files'
import { resolveSourceFile } from './analyzers/route-config'
import { extractControls, type Control } from './analyzers/extract'
import type { DiscoveredRoute } from './analyzers/types'
import { translatorFor, type Translations } from './i18n'

export type InspectOptions = { reader?: SourceReader; translations?: Translations | null }

// `files` are the shared components the shell's controls come from.
export type ShellScan = { controls: Control[]; pages: string[]; files: string[] }

export type AppScan = { pages: InspectedRoute[]; shell: ShellScan | null }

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

// A component imported by at least half the pages (and by at least 4) is part of the app shell.
const SHELL_MIN_PAGES = 4

function sharedComponents(walks: string[][]): Set<string> {
  const pageCount = new Map<string, number>()
  for (const files of walks) {
    for (const f of new Set(files.slice(1))) pageCount.set(f, (pageCount.get(f) ?? 0) + 1)
  }
  const threshold = Math.max(SHELL_MIN_PAGES, Math.ceil(walks.length / 2))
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

// The first walk finds the shell; the second leaves it out so shell files don't use up a page's file cap.
export function inspectApp(routes: DiscoveredRoute[], rootDir: string, options: InspectOptions = {}): AppScan {
  const reader = options.reader ?? new SourceReader()
  const translations = options.translations ?? null
  const walks = routes.map(r => pageFiles(r.componentFile, { rootDir, reader }))
  const shared = sharedComponents(walks)
  const pages = routes.map(r => {
    const files = pageFiles(r.componentFile, { rootDir, reader, skip: shared })
    const controls = controlsIn(files, reader, translations)
    return {
      ...r,
      files,
      controls,
      selectors: Object.fromEntries(controls.map(c => [c.key, c.selector])),
      resourceOnly: isResourceOnly(reader.read(r.componentFile)),
    }
  })
  return { pages, shell: shellOf({ routes, walks, shared }, reader, translations) }
}

type ShellParts = { routes: DiscoveredRoute[]; walks: string[][]; shared: Set<string> }

function shellOf(parts: ShellParts, reader: SourceReader, translations: Translations | null): ShellScan | null {
  const controls = controlsIn(parts.shared, reader, translations)
  if (controls.length === 0) return null
  const pages = parts.routes.filter((_, n) => parts.walks[n].some(f => parts.shared.has(f))).map(r => r.path)
  return { controls, pages, files: [...parts.shared] }
}
