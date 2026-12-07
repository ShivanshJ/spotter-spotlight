// In-repo backend route extraction for Next.js App Router and Express/Fastify/Hono handlers.
import path from 'path'
import type { HttpMethod } from '../../../graph/schema'
import { readText, walkFiles } from '../../files'
import type { TextReader } from '../module-resolver'
import { dedupeApiCandidates, type ApiCandidate } from './apis'
import {
  finalizeUrl,
  scanCallArgs,
  snippetAround,
  toHttpMethod,
  uniqueStrings,
  wireKey,
  type ParsedUrl,
} from './api-parse'

export function extractBackendRoutes(rootDir: string, reader?: TextReader): ApiCandidate[] {
  const read = (file: string) => (reader ? reader.read(file) : readText(file, MAX_BACKEND_BYTES))
  const files = walkFiles(rootDir, { include: isBackendSourceFile, limit: MAX_BACKEND_FILES })
  const candidates: ApiCandidate[] = []
  for (const file of files) {
    const content = read(file)
    if (!content) continue
    if (NEXT_ROUTE_FILE_RE.test(file)) {
      candidates.push(...extractNextRoutesFromFile(content, file))
      continue
    }
    candidates.push(...extractExpressRoutesFromFile(content, file))
  }
  return dedupeApiCandidates(candidates)
}

type NextMethodExport = {
  method: HttpMethod
  index: number
}

function extractNextRoutesFromFile(content: string, filePath: string): ApiCandidate[] {
  const parsed = nextApiUrlFromFile(filePath)
  if (!parsed) return []
  const methods = nextMethodsIn(content).sort((a, b) => a.index - b.index)
  const out: ApiCandidate[] = []
  for (let i = 0; i < methods.length; i++) {
    const { method, index } = methods[i]
    const handler = extractHandlerParams(nextHandlerSlice(content, methods, i))
    out.push({
      method,
      url: parsed.url,
      pathParams: parsed.pathParams,
      queryParams: handler.queryParams,
      bodyParams: method === 'GET' ? [] : handler.bodyParams,
      pages: [],
      sourceFile: filePath,
      snippet: snippetAround(content, index),
    })
  }
  return out
}

function extractExpressRoutesFromFile(content: string, filePath: string): ApiCandidate[] {
  if (!/\/api\b/.test(content)) return []
  const out: ApiCandidate[] = []
  for (const m of content.matchAll(EXPRESS_ROUTE_RE)) {
    if (!BACKEND_RECEIVER_RE.test(m[1])) continue
    const method = toHttpMethod(m[2])
    if (!method) continue
    const parsed = finalizeUrl(m[4], null, [])
    if (!parsed) continue
    const open = content.indexOf('(', m.index!)
    const scanned = scanCallArgs(content, open)
    const callText = scanned
      ? content.slice(m.index!, scanned.end)
      : content.slice(m.index!, m.index! + EXPRESS_FALLBACK_SCAN_CHARS)
    const handler = extractHandlerParams(callText)
    out.push({
      method,
      url: parsed.url,
      pathParams: parsed.pathParams,
      queryParams: handler.queryParams,
      bodyParams: method === 'GET' ? [] : handler.bodyParams,
      pages: [],
      sourceFile: filePath,
      snippet: snippetAround(content, m.index!),
    })
  }
  return out
}

function isBackendSourceFile(file: string): boolean {
  const ext = path.extname(file)
  return BACKEND_SOURCE_EXTS.has(ext) && !/\.(?:test|spec|stories|d)$/.test(path.basename(file, ext))
}

function nextApiUrlFromFile(filePath: string): ParsedUrl | null {
  const normalized = filePath.replace(/\\/g, '/')
  const marker = normalized.match(/(?:^|\/)(?:src\/)?app(\/api(?:\/.*)?)\/route\.[^/]+$/)
  if (!marker) return null
  const segments = marker[1]
    .split('/')
    .filter(seg => seg && !/^\([^)]+\)$/.test(seg))
    .map(seg => {
      const param = seg.match(/^\[\[\.\.\.([^\]]+)\]\]$|^\[\.\.\.([^\]]+)\]$|^\[([^\]]+)\]$/)
      return param ? `{${param[1] ?? param[2] ?? param[3]}}` : seg
    })
  return finalizeUrl('/' + segments.join('/'), null, [])
}

function nextMethodsIn(content: string): NextMethodExport[] {
  const found = new Map<HttpMethod, number>()
  for (const re of [NEXT_EXPORT_FN_RE, NEXT_EXPORT_CONST_RE]) {
    for (const m of content.matchAll(re)) {
      const method = toHttpMethod(m[1])
      if (method && !found.has(method)) found.set(method, m.index!)
    }
  }
  for (const m of content.matchAll(NEXT_EXPORT_LIST_RE)) {
    for (const item of m[1].split(',')) {
      const name = item.trim().split(/\s+as\s+/).pop()?.trim()
      const method = toHttpMethod(name)
      if (method && !found.has(method)) found.set(method, m.index!)
    }
  }
  return [...found.entries()].map(([method, index]) => ({ method, index }))
}

function nextHandlerSlice(content: string, methods: NextMethodExport[], idx: number): string {
  const start = methods[idx].index
  const nextStart = methods[idx + 1]?.index ?? content.length
  return content.slice(start, Math.min(nextStart, start + MAX_NEXT_HANDLER_SCAN_CHARS))
}

function extractHandlerParams(snippet: string): { queryParams: string[]; bodyParams: string[] } {
  const queryParams: string[] = []
  for (const m of snippet.matchAll(SEARCH_PARAMS_GET_RE)) {
    const key = wireKey(m[1])
    if (key) queryParams.push(key)
  }
  queryParams.push(...extractDestructuredKeys(snippet, QUERY_DESTRUCTURE_RE))
  const bodyParams = extractDestructuredKeys(snippet, BODY_DESTRUCTURE_RE)
  return { queryParams: uniqueStrings(queryParams), bodyParams: uniqueStrings(bodyParams) }
}

function extractDestructuredKeys(snippet: string, pattern: RegExp): string[] {
  const keys: string[] = []
  for (const m of snippet.matchAll(pattern)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/[:=]/)[0].trim()
      const key = wireKey(name)
      if (key) keys.push(key)
    }
  }
  return keys
}

const MAX_BACKEND_FILES = 2000
const MAX_BACKEND_BYTES = 200_000
const EXPRESS_FALLBACK_SCAN_CHARS = 400
const MAX_NEXT_HANDLER_SCAN_CHARS = 1500
const BACKEND_RECEIVER_RE = /^(?:app|router|server|fastify|hono)$/i
const BACKEND_SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
const NEXT_ROUTE_FILE_RE = /(?:^|[\\/])(?:src[\\/])?app[\\/]api(?:[\\/].+)?[\\/]route\.(?:ts|tsx|js|mjs)$/
const NEXT_EXPORT_FN_RE = /\bexport\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g
const NEXT_EXPORT_CONST_RE = /\bexport\s+(?:const|let|var)\s+(GET|POST|PUT|PATCH|DELETE)\s*=/g
const NEXT_EXPORT_LIST_RE = /\bexport\s*\{([^}]*)\}/g
const EXPRESS_ROUTE_RE = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\.\s*(get|post|put|patch|delete)\s*\(\s*(['"`])(\/api(?:\/[^'"`\n]*)?)\3\s*,/gi
const SEARCH_PARAMS_GET_RE = /searchParams\.get\s*\(\s*['"]([^'"]+)['"]\s*\)/g
const BODY_DESTRUCTURE_RE = /const\s*\{([^}]+)\}\s*=\s*(?:await\s+)?[\w$.]+\.(?:json|body)\b/g
const QUERY_DESTRUCTURE_RE = /const\s*\{([^}]+)\}\s*=\s*[\w$.]+\.query\b/g
