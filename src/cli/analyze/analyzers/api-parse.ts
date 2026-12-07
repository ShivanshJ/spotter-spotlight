// Shared lexical scanning, URL normalization, and object-key parsing helpers for API extraction.
import { claimId, IDENTIFIER, PATH, snakeCase } from '../../../graph/ids'
import type { HttpMethod } from '../../../graph/schema'

export type ParsedUrl = {
  url: string
  pathParams: string[]
  queryParams: string[]
}

export type CallScan = {
  args: string[]
  end: number
}

export function toHttpMethod(raw: string | undefined): HttpMethod | null {
  if (!raw) return null
  const upper = raw.trim().toUpperCase()
  return HTTP_METHODS.has(upper as HttpMethod) ? (upper as HttpMethod) : null
}

export function wireKey(raw: string): string {
  const trimmed = raw.trim()
  if (IDENTIFIER.test(trimmed)) return trimmed
  return snakeCase(trimmed)
}

export function uniqueStrings(items: Iterable<string>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

export function cleanPrefix(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  return trimmed.startsWith('/') ? trimmed : ''
}

export function finalizeUrl(
  rawUrl: string,
  baseUrl: string | null | undefined,
  queryParams: string[],
): ParsedUrl | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || EXTERNAL_URL_RE.test(trimmed)) return null
  let full = trimmed
  if (baseUrl) {
    const prefix = cleanPrefix(baseUrl)
    if (prefix && full !== prefix && !full.startsWith(prefix + '/')) {
      full = prefix + (full.startsWith('/') ? full : '/' + full)
    }
  }
  if (!full.startsWith('/')) return null
  const collapsed = collapseSlashes(full)
  if (collapsed === '/' || collapsed.includes('..') || STATIC_ASSET_RE.test(collapsed)) return null
  const { url, pathParams } = normalizePathParams(collapsed)
  if (!PATH.test(url)) return null
  return { url, pathParams, queryParams }
}

export function paramNameFromExpr(rawExpr: string): string {
  let expr = rawExpr.trim()
  const unwrap = expr.match(/^(?:encodeURIComponent|String|Number)\s*\(([\s\S]*)\)$/)
  if (unwrap) expr = unwrap[1].trim()
  expr = expr.replace(/\?\./g, '.').replace(/!$/g, '').trim()
  const member = expr.match(/^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/)
  if (member) {
    const [, obj, prop] = member
    return snakeCase(GENERIC_PARAM_OBJECT_RE.test(obj) ? prop : `${obj}_${prop}`) || 'id'
  }
  const trailing = expr.match(/([A-Za-z_$][\w$]*)$/)
  return snakeCase(trailing ? trailing[1] : expr) || 'id'
}

export function snippetAround(content: string, index: number): string {
  const lines = content.split('\n')
  const targetLine = findLineIndex(lines, index)
  const start = Math.max(0, targetLine - SNIPPET_LINES_BEFORE)
  const end = Math.min(lines.length, targetLine + SNIPPET_LINES_AFTER)
  const text = lines.slice(start, end).join('\n').trim()
  return text.length > MAX_SNIPPET_CHARS ? text.slice(0, MAX_SNIPPET_CHARS) + '...' : text
}

export function scanCallArgs(src: string, openParenIdx: number): CallScan | null {
  if (src[openParenIdx] !== '(') return null
  const args: string[] = []
  let depth = 1
  let argStart = openParenIdx + 1
  let i = openParenIdx + 1
  while (i < src.length && depth > 0) {
    const c = src[i]
    if (c === '\'' || c === '"' || c === '`') { i = skipQuoted(src, i); continue }
    if (c === '/' && src[i + 1] === '/') { i = skipLineComment(src, i); continue }
    if (c === '/' && src[i + 1] === '*') { i = skipBlockComment(src, i); continue }
    if (c === '(' || c === '{' || c === '[') { depth++; i++; continue }
    if (c === ')' || c === '}' || c === ']') {
      depth--
      if (depth === 0) {
        const last = src.slice(argStart, i).trim()
        if (last) args.push(last)
        return { args, end: i + 1 }
      }
      i++
      continue
    }
    if (c === ',' && depth === 1) {
      args.push(src.slice(argStart, i).trim())
      argStart = i + 1
    }
    i++
  }
  return null
}

export function skipQuoted(src: string, start: number): number {
  const quote = src[start]
  let i = start + 1
  while (i < src.length) {
    if (src[i] === '\\') { i += 2; continue }
    if (src[i] === quote) return i + 1
    if (quote !== '`' && src[i] === '\n') return i
    if (quote === '`' && src[i] === '$' && src[i + 1] === '{') {
      i = skipBraceBlock(src, i + 1)
      continue
    }
    i++
  }
  return src.length
}

export function skipBraceBlock(src: string, openIdx: number): number {
  let depth = 0
  let i = openIdx
  while (i < src.length) {
    const c = src[i]
    if (c === '\'' || c === '"' || c === '`') { i = skipQuoted(src, i); continue }
    if (c === '/' && src[i + 1] === '/') { i = skipLineComment(src, i); continue }
    if (c === '/' && src[i + 1] === '*') { i = skipBlockComment(src, i); continue }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
    i++
  }
  return src.length
}

export function splitTopLevel(src: string, delimiter: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '\'' || c === '"' || c === '`') { i = skipQuoted(src, i); continue }
    if (c === '/' && src[i + 1] === '/') { i = skipLineComment(src, i); continue }
    if (c === '/' && src[i + 1] === '*') { i = skipBlockComment(src, i); continue }
    if (c === '(' || c === '{' || c === '[') { depth++; i++; continue }
    if (c === ')' || c === '}' || c === ']') { depth--; i++; continue }
    if (c === delimiter && depth === 0) {
      parts.push(src.slice(start, i).trim())
      start = i + 1
    }
    i++
  }
  parts.push(src.slice(start).trim())
  return parts.filter(Boolean)
}

export function extractObjectKeys(expr: string): string[] {
  const body = findOutermostObject(expr)
  if (body === null) return []
  const keys: string[] = []
  for (const raw of splitTopLevel(body, ',')) {
    const item = raw.replace(/^\/\*[\s\S]*?\*\/\s*/g, '').replace(/^\/\/[^\n]*\n\s*/g, '').trim()
    if (!item || item.startsWith('...')) continue
    const keyed = item.match(/^(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))\s*:/)
    if (keyed) {
      const key = wireKey(keyed[1] ?? keyed[2])
      if (key) keys.push(key)
      continue
    }
    if (/^[A-Za-z_$][\w$]*$/.test(item)) {
      const key = wireKey(item)
      if (key) keys.push(key)
    }
  }
  return uniqueStrings(keys)
}

export function extractNamedObjectProperty(optsExpr: string, propName: string): string | null {
  const body = findOutermostObject(optsExpr)
  if (body === null) return null
  const re = new RegExp(`^${propName}\\s*:\\s*([\\s\\S]+)$`)
  for (const item of splitTopLevel(body, ',')) {
    const match = item.match(re)
    if (match) return match[1].trim()
  }
  return null
}

function collapseSlashes(url: string): string {
  const collapsed = url.replace(/\/{2,}/g, '/')
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed
}

function normalizePathParams(rawUrl: string): { url: string; pathParams: string[] } {
  const taken = new Set<string>()
  const pathParams: string[] = []
  const cleaned = rawUrl
    .replace(/\$\{[^}]*(?:query|search|params|qs)[^}]*\}?$/i, '')
    .replace(/\$\{([^}]+)\}/g, (_, expr: string) => `{${paramNameFromExpr(expr)}}`)
  const withBraces = cleaned.replace(COLON_PARAM_RE, (_, name: string) => `{${name}}`)
  const url = withBraces.replace(URL_PARAM_RE, (_, raw: string) => {
    const param = claimId(snakeCase(raw) || 'id', taken)
    pathParams.push(param)
    return `{${param}}`
  })
  return { url, pathParams }
}

function findOutermostObject(expr: string): string | null {
  const start = expr.indexOf('{')
  if (start === -1) return null
  const end = skipBraceBlock(expr, start)
  return expr.slice(start + 1, end - 1)
}

function findLineIndex(lines: string[], charOffset: number): number {
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    const next = offset + lines[i].length + 1
    if (charOffset < next) return i
    offset = next
  }
  return 0
}

function skipLineComment(src: string, start: number): number {
  const end = src.indexOf('\n', start + 2)
  return end === -1 ? src.length : end + 1
}

function skipBlockComment(src: string, start: number): number {
  const end = src.indexOf('*/', start + 2)
  return end === -1 ? src.length : end + 2
}

const HTTP_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const STATIC_ASSET_RE = /\.(?:css|js|mjs|cjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|map|html?|pdf)$/i
const EXTERNAL_URL_RE = /^(?:https?:\/\/|\/\/|(?:mailto|data|blob|javascript|wss?):)/i
const URL_PARAM_RE = /\{([^}]+)\}/g
const COLON_PARAM_RE = /:([A-Za-z_][\w-]*)/g
const GENERIC_PARAM_OBJECT_RE = /^(?:params|props|req|request|query|data|item|row|record|route|this|state|input|form|payload|options|opts|body|args)$/i
const MAX_SNIPPET_CHARS = 360
const SNIPPET_LINES_BEFORE = 2
const SNIPPET_LINES_AFTER = 5
