import fs from 'fs'
import path from 'path'

const IGNORED_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'storybook-static',
  '__tests__', '__fixtures__',
])

export type WalkOptions = {
  skipDirs?: Set<string>
  maxDepth?: number
  include?: (file: string) => boolean
  limit?: number
}

export function walkFiles(dir: string, options: WalkOptions = {}): string[] {
  const { skipDirs = IGNORED_DIRS, maxDepth = Infinity, include = () => true, limit = Infinity } = options
  const found: string[] = []
  const visit = (current: string, depth: number) => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (found.length >= limit) return
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (depth < maxDepth && !skipDirs.has(entry.name) && !entry.name.startsWith('.')) visit(full, depth + 1)
      } else if (include(full)) {
        found.push(full)
      }
    }
  }
  visit(dir, 0)
  return found
}

export function readText(file: string, maxBytes = Infinity): string {
  try {
    return fs.statSync(file).size <= maxBytes ? fs.readFileSync(file, 'utf-8') : ''
  } catch {
    return ''
  }
}

export function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch {
    return undefined
  }
}

export function hasDependency(rootDir: string, ...names: string[]): boolean {
  const pkg = readJson(path.join(rootDir, 'package.json')) as { dependencies?: object; devDependencies?: object } | undefined
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies }
  return names.some(name => name in deps)
}

export function findRepoRoot(dir: string): string | null {
  return ancestors(dir).find(d => fs.existsSync(path.join(d, '.git'))) ?? null
}

export function ancestorsToRepoRoot(dir: string): string[] {
  const all = ancestors(dir)
  const root = findRepoRoot(dir)
  return root ? all.slice(0, all.indexOf(root) + 1) : all
}

function ancestors(dir: string): string[] {
  const out = [path.resolve(dir)]
  for (let parent = path.dirname(out[0]); parent !== out[out.length - 1]; parent = path.dirname(parent)) out.push(parent)
  return out
}

export function appendLines(file: string, lines: string[]): void {
  const existing = readText(file)
  const separator = existing === '' || existing.endsWith('\n') ? '' : '\n'
  fs.writeFileSync(file, existing + separator + lines.join('\n') + '\n')
}
