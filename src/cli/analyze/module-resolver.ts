// Resolves local UI module imports for a file, following barrel re-exports transitively
// while scoping barrel traversal to the specific symbols the caller imported.
import path from 'path'
import { resolveSourceFile } from './analyzers/route-config'

export type TextReader = { read(file: string): string }

// Language/framework-specific strategy for finding local UI and code files imported by a source file.
export type ModuleResolver = {
  resolveUiImports(file: string, rootDir: string, reader: TextReader): string[]
  resolveCodeImports?(file: string, rootDir: string, reader: TextReader): string[]
}

export const jsModuleResolver: ModuleResolver = {
  resolveUiImports(file: string, rootDir: string, reader: TextReader): string[] {
    return collectImports(file, { rootDir, reader, mode: 'ui' })
  },
  resolveCodeImports(file: string, rootDir: string, reader: TextReader): string[] {
    return collectImports(file, { rootDir, reader, mode: 'code' })
  },
}

export function parseImports(content: string): ParsedImport[] {
  const imports: ParsedImport[] = []
  for (const m of content.matchAll(IMPORT_RE)) {
    const spec = m[2] ?? m[3]
    if (!spec) continue
    const symbols = parseImportClause(m[1])
    if (symbols === 'skip') continue
    imports.push({ spec, symbols, locals: importedLocals(m[1]) })
  }
  return imports
}

type ParsedImport = {
  spec: string
  symbols: Set<string> | null
  // The names the import binds in the importing file; null for side-effect and dynamic imports.
  locals: string[] | null
}

type NamedReexport = {
  spec: string
  sourceName: string
  exportedName: string
}

type BarrelExports = {
  named: NamedReexport[]
  namespaces: Array<{ spec: string; exportedName: string }>
  stars: string[]
}

type TraversalMode = 'ui' | 'code'

type TraversalState = {
  rootDir: string
  reader: TextReader
  mode: TraversalMode
  active: Set<string>
  visited: Set<string>
  found: Set<string>
}

const UI_FILE = /\.(tsx|jsx|vue|svelte|js)$/
const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|vue)$/
const LOOKS_LIKE_UI = /<[A-Za-z][\w.]*[\s>/]/

const IMPORT_RE = /\bimport\s+(?:([^'";]*?)\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
const NAMED_REEXPORT_RE = /\bexport\s+\{([^}]*)\}\s*from\s+['"]([^'"]+)['"]/g
const NAMESPACE_REEXPORT_RE = /\bexport\s+\*\s+as\s+([\w$]+)\s+from\s+['"]([^'"]+)['"]/g
const STAR_REEXPORT_RE = /\bexport\s+\*\s+from\s+['"]([^'"]+)['"]/g
const BARREL_STMT_RE = /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+['"][^'"]+['"]\s*;?/g

function collectImports(file: string, options: { rootDir: string; reader: TextReader; mode: TraversalMode }): string[] {
  const state: TraversalState = {
    rootDir: options.rootDir,
    reader: options.reader,
    mode: options.mode,
    active: new Set([file]),
    visited: new Set(),
    found: new Set(),
  }
  for (const { spec, symbols } of usedImports(options.reader.read(file))) {
    const resolved = resolveLocal(file, spec, options.rootDir)
    if (resolved) followTarget(resolved, symbols, state)
  }
  return [...state.found]
}

// An import whose names the file never mentions (e.g. a component left behind by a commented-out
// `<Navbar />`) does not put that module on the page.
function usedImports(source: string): ParsedImport[] {
  const code = stripComments(source)
  const body = code.replace(IMPORT_RE, '')
  return parseImports(code).filter(({ locals }) => locals === null || locals.some(name => mentions(body, name)))
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

function mentions(code: string, name: string): boolean {
  return new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(code)
}

function followTarget(file: string, wanted: Set<string> | null, state: TraversalState): void {
  if (state.active.has(file)) return
  if (state.mode === 'code' && !CODE_FILE.test(file)) return
  const nextWanted = unseenWanted(file, wanted, state.visited)
  if (nextWanted === 'done') return

  const content = state.reader.read(file)
  if (state.mode === 'ui') {
    if (isUiFile(file, content)) {
      state.found.add(file)
      return
    }
    traverseBarrel(file, nextWanted, state)
    return
  }

  const targets = barrelTargets(file, nextWanted, state)
  if (targets.size === 0 || !isPureBarrel(content)) state.found.add(file)
  if (targets.size > 0) traverseTargets(file, targets, state)
}

function traverseBarrel(file: string, wanted: Set<string> | null, state: TraversalState): void {
  traverseTargets(file, barrelTargets(file, wanted, state), state)
}

function traverseTargets(file: string, targets: Map<string, Set<string> | null>, state: TraversalState): void {
  state.active.add(file)
  for (const [targetFile, targetWanted] of targets) {
    followTarget(targetFile, targetWanted, state)
  }
  state.active.delete(file)
}

function isPureBarrel(content: string): boolean {
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(BARREL_STMT_RE, '')
    .trim()
  return stripped.length === 0
}

function barrelTargets(file: string, wanted: Set<string> | null, state: TraversalState): Map<string, Set<string> | null> {
  const exports = parseBarrelExports(state.reader.read(file))
  const targets = new Map<string, Set<string> | null>()
  const matched = new Set<string>()

  for (const { spec, sourceName, exportedName } of exports.named) {
    if (wanted !== null && !wanted.has(exportedName)) continue
    matched.add(exportedName)
    const resolved = resolveLocal(file, spec, state.rootDir)
    if (resolved) addTarget(targets, resolved, wanted === null ? null : new Set([sourceName]))
  }

  for (const { spec, exportedName } of exports.namespaces) {
    if (wanted !== null && !wanted.has(exportedName)) continue
    matched.add(exportedName)
    const resolved = resolveLocal(file, spec, state.rootDir)
    if (resolved) addTarget(targets, resolved, null)
  }

  const remaining = wanted === null ? null : new Set([...wanted].filter(s => !matched.has(s)))
  if (remaining === null || remaining.size > 0) {
    for (const spec of exports.stars) {
      const resolved = resolveLocal(file, spec, state.rootDir)
      if (resolved) addTarget(targets, resolved, remaining)
    }
  }

  return targets
}

function parseBarrelExports(content: string): BarrelExports {
  const named: NamedReexport[] = []
  for (const m of content.matchAll(NAMED_REEXPORT_RE)) {
    for (const entry of parseNamedList(m[1])) named.push({ spec: m[2], ...entry })
  }
  const namespaces: Array<{ spec: string; exportedName: string }> = []
  for (const m of content.matchAll(NAMESPACE_REEXPORT_RE)) {
    namespaces.push({ exportedName: m[1], spec: m[2] })
  }
  const stars: string[] = []
  for (const m of content.matchAll(STAR_REEXPORT_RE)) {
    stars.push(m[1])
  }
  return { named, namespaces, stars }
}

// Returns the exported symbol names requested from the target module, `null` when all exports
// could be used (namespace, side-effect, or dynamic import), or `'skip'` for type-only imports.
function parseImportClause(rawClause: string | undefined): Set<string> | null | 'skip' {
  if (!rawClause) return null
  const clause = rawClause.trim()
  if (!clause) return null
  if (/^type\s+/.test(clause)) return 'skip'
  if (/\*\s+as\s+/.test(clause)) return null

  const braceMatch = clause.match(/\{([\s\S]*)\}/)
  const defaultPart = (braceMatch ? clause.slice(0, braceMatch.index) : clause).replace(/,\s*$/, '').trim()
  const symbols = new Set<string>()
  if (/^[\w$]+$/.test(defaultPart)) symbols.add('default')
  if (braceMatch) {
    for (const { sourceName } of parseNamedList(braceMatch[1])) symbols.add(sourceName)
  }
  return symbols.size > 0 ? symbols : 'skip'
}

function importedLocals(rawClause: string | undefined): string[] | null {
  const clause = rawClause?.trim()
  if (!clause) return null
  const braceMatch = clause.match(/\{([\s\S]*)\}/)
  const head = (braceMatch ? clause.slice(0, braceMatch.index) : clause).replace(/,\s*$/, '').trim()
  const locals = braceMatch ? parseNamedList(braceMatch[1]).map(entry => entry.exportedName) : []
  const namespace = head.match(/\*\s+as\s+([\w$]+)/)
  if (namespace) locals.push(namespace[1])
  else if (/^[\w$]+$/.test(head)) locals.push(head)
  return locals
}

function parseNamedList(body: string): Array<{ sourceName: string; exportedName: string }> {
  const entries: Array<{ sourceName: string; exportedName: string }> = []
  for (const raw of body.split(',')) {
    const item = raw.trim()
    if (!item || /^type\s+/.test(item)) continue
    const m = item.match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/)
    if (!m) continue
    entries.push({ sourceName: m[1], exportedName: m[2] ?? m[1] })
  }
  return entries
}

function unseenWanted(file: string, wanted: Set<string> | null, visited: Set<string>): Set<string> | null | 'done' {
  const wildcardKey = `${file}\0*`
  if (visited.has(wildcardKey)) return 'done'
  if (wanted === null) {
    visited.add(wildcardKey)
    return null
  }
  const remaining = new Set<string>()
  for (const sym of wanted) {
    const key = `${file}\0${sym}`
    if (visited.has(key)) continue
    visited.add(key)
    remaining.add(sym)
  }
  return remaining.size > 0 ? remaining : 'done'
}

function addTarget(targets: Map<string, Set<string> | null>, file: string, symbols: Set<string> | null): void {
  if (symbols === null) {
    targets.set(file, null)
    return
  }
  const existing = targets.get(file)
  if (existing === null) return
  if (!existing) {
    targets.set(file, new Set(symbols))
    return
  }
  for (const s of symbols) existing.add(s)
}

function isUiFile(file: string, content: string): boolean {
  return UI_FILE.test(file) && LOOKS_LIKE_UI.test(content)
}

function resolveLocal(fromFile: string, spec: string, rootDir: string): string | null {
  const resolved = resolveSourceFile(fromFile, spec, rootDir)
  if (!resolved || resolved.includes(`${path.sep}node_modules${path.sep}`)) return null
  return resolved
}
