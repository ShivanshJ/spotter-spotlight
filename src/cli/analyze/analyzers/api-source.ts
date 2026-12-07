// Frontend HTTP call extraction (fetch, axios, and typed HTTP client wrappers) from source files.
import { claimId } from '../../../graph/ids'
import type { HttpMethod } from '../../../graph/schema'
import { dedupeApiCandidates, type ApiCandidate, type FileEnv } from './apis'
import {
  cleanPrefix,
  extractNamedObjectProperty,
  extractObjectKeys,
  finalizeUrl,
  paramNameFromExpr,
  scanCallArgs,
  skipBraceBlock,
  snippetAround,
  splitTopLevel,
  toHttpMethod,
  uniqueStrings,
  wireKey,
  type ParsedUrl,
} from './api-parse'

export function extractApiCallsFromSource(
  content: string,
  filePath: string,
  sharedEnv?: FileEnv,
): ApiCandidate[] {
  if (!content) return []
  const local = extractFileEnv(content)
  const env = sharedEnv ? mergeFileEnvs([sharedEnv, local]) : local
  return dedupeApiCandidates([
    ...extractFetchCalls(content, filePath, env),
    ...extractClientCalls(content, filePath, env),
    ...extractAxiosConfigCalls(content, filePath, env),
  ])
}

export function extractFileEnv(content: string): FileEnv {
  const consts = new Map<string, string>()
  for (const m of content.matchAll(CONST_PATH_RE)) {
    const cleaned = cleanPrefix(m[3])
    if (cleaned) consts.set(m[1], cleaned)
  }

  const clientBases = new Map<string, string>()
  for (const m of content.matchAll(CLIENT_CREATE_RE)) {
    const openBrace = m.index! + m[0].length - 1
    const end = skipBraceBlock(content, openBrace)
    const base = readBaseProp(content.slice(openBrace, end), consts)
    if (base) clientBases.set(m[1], base)
  }

  const defaultBase = readBaseProp(content, consts)
    ?? DEFAULT_BASE_ENV_KEYS.map(key => consts.get(key)).find((val): val is string => Boolean(val))
    ?? null
  return { consts, clientBases, defaultBase }
}

export function mergeFileEnvs(envs: FileEnv[]): FileEnv {
  const consts = new Map<string, string>()
  const clientBases = new Map<string, string>()
  let defaultBase: string | null = null
  for (const env of envs) {
    for (const [k, v] of env.consts) consts.set(k, v)
    for (const [k, v] of env.clientBases) clientBases.set(k, v)
    if (env.defaultBase) defaultBase = env.defaultBase
  }
  return { consts, clientBases, defaultBase }
}

function extractFetchCalls(content: string, filePath: string, env: FileEnv): ApiCandidate[] {
  const out: ApiCandidate[] = []
  for (const m of content.matchAll(FETCH_CALL_RE)) {
    if (isDefinitionContext(content, m.index!)) continue
    const open = m.index! + m[0].length - 1
    const scanned = scanCallArgs(content, open)
    if (!scanned || scanned.args.length === 0) continue
    const parsed = normalizeUrlExpr(scanned.args[0], { consts: env.consts })
    if (!parsed) continue
    const method = extractFetchMethod(scanned.args[1])
    const bodyParams = method === 'GET' ? [] : extractFetchBodyKeys(scanned.args[1])
    out.push({
      method,
      url: parsed.url,
      pathParams: parsed.pathParams,
      queryParams: parsed.queryParams,
      bodyParams,
      pages: [],
      sourceFile: filePath,
      snippet: snippetAround(content, m.index!),
    })
  }
  return out
}

function extractClientCalls(content: string, filePath: string, env: FileEnv): ApiCandidate[] {
  const out: ApiCandidate[] = []
  for (const m of content.matchAll(CLIENT_CALL_RE)) {
    const receiver = m[1]
    const method = toHttpMethod(m[2])
    if (!method) continue
    const leaf = receiver.split('.').pop() ?? receiver
    if (NON_HTTP_RECEIVERS.has(leaf.toLowerCase())) continue
    const open = m.index! + m[0].length - 1
    const scanned = scanCallArgs(content, open)
    if (!scanned || scanned.args.length === 0) continue
    if (looksLikeHandler(scanned.args[1])) continue
    const clientBase = env.clientBases.get(receiver) ?? env.clientBases.get(leaf) ?? env.defaultBase
    const knownClient = isLikelyHttpClient(receiver, env)
    const parsed = normalizeUrlExpr(scanned.args[0], { consts: env.consts, baseUrl: knownClient ? clientBase : null })
    if (!parsed) continue
    if (!knownClient && !/^\/(?:api|v\d+)\b/i.test(parsed.url)) continue
    const { queryParams, bodyParams } = extractClientCallParams(method, scanned.args)
    out.push({
      method,
      url: parsed.url,
      pathParams: parsed.pathParams,
      queryParams: uniqueStrings([...parsed.queryParams, ...queryParams]),
      bodyParams: uniqueStrings(bodyParams),
      pages: [],
      sourceFile: filePath,
      snippet: snippetAround(content, m.index!),
    })
  }
  return out
}

function extractAxiosConfigCalls(content: string, filePath: string, env: FileEnv): ApiCandidate[] {
  const out: ApiCandidate[] = []
  for (const m of content.matchAll(AXIOS_OBJ_RE)) {
    const open = content.indexOf('(', m.index!)
    const scanned = scanCallArgs(content, open)
    const cfg = scanned?.args[0]
    if (!cfg) continue
    const urlProp = extractNamedObjectProperty(cfg, 'url')
    if (!urlProp) continue
    const parsed = normalizeUrlExpr(urlProp, { consts: env.consts, baseUrl: env.defaultBase })
    if (!parsed) continue
    const method = extractFetchMethod(cfg)
    const paramsProp = extractNamedObjectProperty(cfg, 'params')
    const dataProp = extractNamedObjectProperty(cfg, 'data')
    out.push({
      method,
      url: parsed.url,
      pathParams: parsed.pathParams,
      queryParams: uniqueStrings([...parsed.queryParams, ...(paramsProp ? extractObjectKeys(paramsProp) : [])]),
      bodyParams: dataProp ? extractObjectKeys(dataProp) : [],
      pages: [],
      sourceFile: filePath,
      snippet: snippetAround(content, m.index!),
    })
  }
  return out
}

function extractClientCallParams(
  method: HttpMethod,
  args: string[],
): { queryParams: string[]; bodyParams: string[] } {
  const queryParams: string[] = []
  const bodyParams: string[] = []
  const arg2 = args[1]
  const arg3 = args[2]
  if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    if (arg2?.trim().startsWith('{') && !looksLikeConfigObject(arg2)) bodyParams.push(...extractObjectKeys(arg2))
    const cfg = arg3 ?? (arg2 && looksLikeConfigObject(arg2) ? arg2 : undefined)
    const paramsProp = cfg ? extractNamedObjectProperty(cfg, 'params') : null
    if (paramsProp) queryParams.push(...extractObjectKeys(paramsProp))
    return { queryParams, bodyParams }
  }
  if (!arg2) return { queryParams, bodyParams }
  const paramsProp = extractNamedObjectProperty(arg2, 'params')
  if (paramsProp) queryParams.push(...extractObjectKeys(paramsProp))
  const dataProp = method === 'DELETE' ? extractNamedObjectProperty(arg2, 'data') : null
  if (dataProp) bodyParams.push(...extractObjectKeys(dataProp))
  return { queryParams, bodyParams }
}

function extractFetchBodyKeys(optsExpr: string | undefined): string[] {
  if (!optsExpr) return []
  const bodyVal = extractNamedObjectProperty(optsExpr, 'body')
  if (!bodyVal) return []
  const stringify = bodyVal.match(/\bJSON\.stringify\s*\(/)
  if (stringify) {
    const open = bodyVal.indexOf('(', stringify.index!)
    const scanned = scanCallArgs(bodyVal, open)
    if (scanned?.args[0]?.trim().startsWith('{')) return extractObjectKeys(scanned.args[0])
    return []
  }
  return bodyVal.startsWith('{') ? extractObjectKeys(bodyVal) : []
}

function extractFetchMethod(optsExpr: string | undefined): HttpMethod {
  if (!optsExpr) return 'GET'
  const methodVal = extractNamedObjectProperty(optsExpr, 'method')
  const match = methodVal?.match(/^['"]([A-Za-z]+)['"]$/)
  return toHttpMethod(match?.[1]) ?? 'GET'
}

function isLikelyHttpClient(receiver: string, env: FileEnv): boolean {
  const leaf = receiver.split('.').pop() ?? receiver
  if (NON_HTTP_RECEIVERS.has(leaf.toLowerCase())) return false
  if (env.clientBases.has(receiver) || env.clientBases.has(leaf)) return true
  return HTTP_CLIENT_RE.test(leaf)
}

function looksLikeConfigObject(expr: string): boolean {
  const keys = extractObjectKeys(expr)
  return keys.length > 0 && keys.every(k => REQUEST_CONFIG_KEYS.has(k))
}

function looksLikeHandler(expr: string | undefined): boolean {
  if (!expr) return false
  const t = expr.trim()
  return /=>/.test(t) || /^(?:async\s+)?function\b/.test(t)
}

function isDefinitionContext(content: string, matchIdx: number): boolean {
  const before = content.slice(Math.max(0, matchIdx - DEFINITION_LOOKBACK_CHARS), matchIdx)
  return /\b(?:function|class)\s+$/.test(before)
}

function readBaseProp(text: string, consts: Map<string, string>): string | null {
  for (const m of text.matchAll(BASE_PROP_RE)) {
    const val = m[2] ? cleanPrefix(m[2]) : consts.get(m[3] ?? '')
    if (val) return val
  }
  return null
}

function normalizeUrlExpr(
  rawExpr: string,
  options: { consts: Map<string, string>; baseUrl?: string | null },
): ParsedUrl | null {
  const parts = exprToTemplateParts(rawExpr)
  if (!parts) return null
  const { rawUrl, queryParams } = evaluateUrlParts(parts, options.consts)
  return finalizeUrl(rawUrl, options.baseUrl, queryParams)
}

type TemplatePart = { kind: 'lit'; text: string } | { kind: 'expr'; expr: string }

type UrlEvalState = {
  url: string
  inQuery: boolean
  taken: Set<string>
  queryParams: string[]
}

function exprToTemplateParts(rawExpr: string): TemplatePart[] | null {
  let expr = rawExpr.trim()
  if (/^new\s+URL\s*\([\s\S]*\)$/.test(expr)) {
    const scanned = scanCallArgs(expr, expr.indexOf('('))
    if (scanned?.args[0]) expr = scanned.args[0]
  }
  const segments = splitTopLevel(expr, '+')
  if (segments.length === 0) return null
  const parts: TemplatePart[] = []
  for (const seg of segments) {
    if ((seg.startsWith('\'') && seg.endsWith('\'')) || (seg.startsWith('"') && seg.endsWith('"'))) {
      parts.push({ kind: 'lit', text: seg.slice(1, -1) })
    } else if (seg.startsWith('`') && seg.endsWith('`')) {
      parts.push(...parseTemplateParts(seg))
    } else if (/^[A-Za-z_$][\w$.?]*$/.test(seg) || /^encodeURIComponent\s*\(/.test(seg)) {
      parts.push({ kind: 'expr', expr: seg })
    } else {
      return null
    }
  }
  return parts
}

function parseTemplateParts(template: string): TemplatePart[] {
  const parts: TemplatePart[] = []
  let i = 1
  let buf = ''
  const end = template.length - 1
  while (i < end) {
    if (template[i] === '\\' && i + 1 < end) { buf += template[i + 1]; i += 2; continue }
    if (template[i] === '$' && template[i + 1] === '{') {
      if (buf) { parts.push({ kind: 'lit', text: buf }); buf = '' }
      const close = skipBraceBlock(template, i + 1)
      parts.push({ kind: 'expr', expr: template.slice(i + 2, close - 1).trim() })
      i = close
      continue
    }
    buf += template[i++]
  }
  if (buf) parts.push({ kind: 'lit', text: buf })
  return parts
}

function evaluateUrlParts(
  parts: TemplatePart[],
  consts: Map<string, string>,
): { rawUrl: string; queryParams: string[] } {
  const state: UrlEvalState = { url: '', inQuery: false, taken: new Set<string>(), queryParams: [] }
  for (const part of parts) {
    if (part.kind === 'lit') {
      appendTemplateLiteral(state, part.text)
      continue
    }
    appendTemplateExpr(state, part.expr, consts)
  }
  const qPos = state.url.indexOf('?')
  return { rawUrl: qPos >= 0 ? state.url.slice(0, qPos) : state.url, queryParams: uniqueStrings(state.queryParams) }
}

function appendTemplateLiteral(state: UrlEvalState, text: string): void {
  const qIdx = !state.inQuery ? text.indexOf('?') : -1
  if (qIdx >= 0) {
    state.url += text.slice(0, qIdx)
    state.inQuery = true
    const qTail = text.slice(qIdx)
    state.url += qTail
    state.queryParams.push(...extractQueryKeysFromLiteral(qTail))
    return
  }
  state.url += text
  if (state.inQuery) state.queryParams.push(...extractQueryKeysFromLiteral(text))
}

function appendTemplateExpr(
  state: UrlEvalState,
  expr: string,
  consts: Map<string, string>,
): void {
  if (state.inQuery) {
    const spKeys = searchParamsKeysIn(expr)
    if (spKeys.length > 0) {
      state.queryParams.push(...spKeys)
      return
    }
    const keyMatch = state.url.match(/[?&]([A-Za-z_][\w.-]*)=$/)
    if (keyMatch) {
      const key = wireKey(keyMatch[1])
      if (key) state.queryParams.push(key)
    }
    return
  }
  if (consts.has(expr)) { state.url += consts.get(expr)!; return }
  if (state.url === '' && isOriginOrEnvExpr(expr)) return
  if (state.url !== '' && !state.url.endsWith('/') && /(?:query|search|params|qs)/i.test(expr)) return
  const param = claimId(paramNameFromExpr(expr), state.taken)
  state.url += `{${param}}`
}

function isOriginOrEnvExpr(expr: string): boolean {
  return /^(?:(?:window|globalThis)\.)?location\.origin$|^origin$|^(?:import\.meta\.env|process\.env)\b/.test(expr)
}

function searchParamsKeysIn(expr: string): string[] {
  const match = expr.match(/\bnew\s+URLSearchParams\s*\(\s*(\{[\s\S]*\})\s*\)/)
  return match ? extractObjectKeys(match[1]) : []
}

function extractQueryKeysFromLiteral(queryPart: string): string[] {
  const keys: string[] = []
  for (const m of queryPart.matchAll(/(?:^|[?&])([A-Za-z_][\w.-]*)=/g)) {
    const key = wireKey(m[1])
    if (key) keys.push(key)
  }
  return keys
}

const DEFINITION_LOOKBACK_CHARS = 24
const DEFAULT_BASE_ENV_KEYS = ['API_BASE', 'API_BASE_URL', 'BASE_URL', 'API_URL', 'API_PREFIX', 'API_ROOT'] as const
const NON_HTTP_RECEIVERS = new Set([
  'map', 'set', 'weakmap', 'weakset', 'headers', 'formdata', 'urlsearchparams',
  'searchparams', 'params', 'query', 'cookies', 'localstorage', 'sessionstorage',
  'cache', 'store', 'object', 'reflect', 'document', 'window', 'globalthis',
  'console', 'math', 'json', 'array', 'promise', 'regexp', 'date', 'intl',
  'router', 'history', 'navigator', 'location',
])
const HTTP_CLIENT_RE = /^(?:axios|api|http|client|fetcher|ky|got|superagent|request|sdk|backend|service)$|(?:client|api|http|fetcher|service)$/i
const REQUEST_CONFIG_KEYS = new Set(['headers', 'params', 'signal', 'timeout', 'withCredentials', 'credentials', 'responseType', 'baseURL'])
const CONST_PATH_RE = /\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:[^;\n]*?(?:\|\||\?\?)\s*)?(['"`])(\/[^'"`\n]*)\2/g
const BASE_PROP_RE = /\bbaseURL?\s*:\s*(?:(['"`])(\/[^'"`\n]*)\1|([A-Za-z_$][\w$]*))/gi
const CLIENT_CREATE_RE = /\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[\w$.]*create\w*\s*\(\s*\{|\{)/g
const FETCH_CALL_RE = /(?<![.\w$])(?:(?:window|globalThis)\s*\.\s*)?(?:fetch|[A-Za-z_$][\w$]*Fetch)\s*\(/g
const CLIENT_CALL_RE = /(?<![\w$])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*\.\s*(get|post|put|patch|delete)\s*(?:<[^>()]*>)?\s*\(/gi
const AXIOS_OBJ_RE = /(?<![.\w$])axios\s*(?:<[^>()]*>)?\s*\(\s*\{/g
