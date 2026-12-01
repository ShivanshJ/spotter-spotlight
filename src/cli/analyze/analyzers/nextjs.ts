import fs from 'fs'
import path from 'path'
import { hasDependency, readText, walkFiles } from '../../files'
import { extractPageTitle } from './extract'
import type { FrameworkAnalyzer, DiscoveredRoute } from './types'

const ONLY_NODE_MODULES = new Set(['node_modules'])
const NEXT_CONFIGS = ['next.config.js', 'next.config.ts', 'next.config.mjs', 'next.config.cjs']

const PAGE_EXT = /\.(tsx?|jsx?|mdx)$/
const NOT_A_PAGE = /\.(test|spec|stories|d)\.[^.]+$/
const PAGES_SPECIAL = new Set(['_app', '_document', '_error', '404', '500'])

function urlSegment(segment: string): string | null {
  if (/^\(\.+\)/.test(segment)) return null
  if (/^\(.*\)$/.test(segment)) return ''
  if (segment.startsWith('@')) return ''
  if (segment.startsWith('_')) return null
  if (/^\[\[\.\.\..+\]\]$/.test(segment)) return ''
  if (/^\[\.\.\..+\]$/.test(segment)) return null
  const dynamic = segment.match(/^\[(.+)\]$/)
  if (dynamic) return `:${dynamic[1]}`
  return segment
}

function toRoutePath(segments: string[]): string | null {
  const parts: string[] = []
  for (const segment of segments) {
    const part = urlSegment(segment)
    if (part === null) return null
    if (part) parts.push(part)
  }
  return '/' + parts.join('/')
}

export function appRoutePath(appDir: string, filePath: string): string | null {
  const rel = path.relative(appDir, filePath).split(path.sep)
  if (!/^page\.(tsx?|jsx?|mdx)$/.test(rel[rel.length - 1])) return null
  return toRoutePath(rel.slice(0, -1))
}

export function pagesRoutePath(pagesDir: string, filePath: string): string | null {
  const rel = path.relative(pagesDir, filePath).replace(PAGE_EXT, '').split(path.sep)
  if (rel[0] === 'api' || PAGES_SPECIAL.has(rel[rel.length - 1])) return null
  if (rel[rel.length - 1] === 'index') rel.pop()
  return toRoutePath(rel)
}

function routesIn(dir: string, toPath: (dir: string, file: string) => string | null): DiscoveredRoute[] {
  const pages = walkFiles(dir, { skipDirs: ONLY_NODE_MODULES, include: f => PAGE_EXT.test(f) && !NOT_A_PAGE.test(f) })
  return pages.flatMap(file => {
    const routePath = toPath(dir, file)
    if (routePath === null) return []
    return [{ path: routePath, componentFile: file, sourceFile: file, pageTitle: extractPageTitle(readText(file)) }]
  })
}

function sourceDirs(rootDir: string, name: string): string[] {
  return [path.join(rootDir, name), path.join(rootDir, 'src', name)].filter(dir => fs.existsSync(dir))
}

export const nextjsAnalyzer: FrameworkAnalyzer = {
  name: 'Next.js',

  detect(rootDir) {
    return NEXT_CONFIGS.some(f => fs.existsSync(path.join(rootDir, f))) || hasDependency(rootDir, 'next')
  },

  async analyze(rootDir) {
    const routes = [
      ...sourceDirs(rootDir, 'app').flatMap(dir => routesIn(dir, appRoutePath)),
      ...sourceDirs(rootDir, 'pages').flatMap(dir => routesIn(dir, pagesRoutePath)),
    ]
    const seen = new Set<string>()
    return routes.filter(r => !seen.has(r.path) && seen.add(r.path))
  },
}
