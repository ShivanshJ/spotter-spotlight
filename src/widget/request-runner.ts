import type { CallRequest, ToolObservation } from '../agent/types'

export const MAX_RESPONSE_CHARS = 16_000

const SMALL_ENTRY_BUDGET = 256
const MIN_TRUNCATE_BUDGET = 64
const TRUNCATED_SUFFIX = '... (truncated)'
const MAX_ERROR_CHARS = 500
const HTML_CONTENT_TYPE_RE = /\b(?:text\/html|application\/xhtml\+xml)\b/i
const HTML_DOCUMENT_RE = /^<(?:!doctype\s+html\b|html[\s>])/i
const JSON_WRAPPER_OVERHEAD = 2
const OBJECT_TAIL_RESERVE = 40
const DEFAULT_MARKER_RESERVE = 24
const ARRAY_ITEM_OVERHEAD = 4

export type RequestRunnerOptions = {
  fetch?: typeof fetch
  apiBaseUrl?: string
}

type SmallEntry = [key: string, value: unknown, size: number]
type ObjectEntry = [key: string, value: unknown]
type ObjectPackState = {
  result: Record<string, unknown>
  used: number
  skippedKeys: number
}

export async function executeCall(call: CallRequest, options?: RequestRunnerOptions): Promise<ToolObservation> {
  if (!isSafeRelativeUrl(call.url)) {
    return failure(call, 0, 'Invalid request URL')
  }

  const targetUrl = resolveUrl(call.url, options?.apiBaseUrl)
  const init: RequestInit = {
    method: call.method,
    credentials: 'include',
    headers: buildHeaders(call),
    ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
  }

  try {
    const res = await runFetch(targetUrl, init, options?.fetch)
    const raw = await parseResponseBody(res)
    if (!res.ok) {
      const data = isHtmlResponse(res, raw) ? undefined : truncateData(raw)
      return {
        ...failure(call, res.status, extractError(res, raw)),
        ...(data !== undefined ? { data } : {}),
      }
    }
    if (isHtmlResponse(res, raw)) {
      return failure(
        call,
        res.status,
        `Expected JSON from ${call.url}, got HTML (SPA fallback). Set --api or app.apiBaseUrl.`,
      )
    }
    const data = truncateData(raw)
    return {
      callId: call.id,
      action: call.action,
      args: call.args,
      ok: true,
      status: res.status,
      ...(data !== undefined ? { data } : {}),
    }
  } catch (err) {
    return failure(call, 0, err instanceof Error ? err.message : String(err))
  }
}

export function truncateData(data: unknown, limit = MAX_RESPONSE_CHARS): unknown {
  const capped = capValue(data, limit)
  const serialized = safeStringify(capped)
  if (serialized === undefined) return undefined
  if (serialized.length <= limit) return capped
  return truncateString(serialized, limit)
}

export function isSafeRelativeUrl(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//') && !url.includes('\\')
}

function resolveUrl(url: string, apiBaseUrl?: string): string {
  const base = apiBaseUrl?.replace(/\/+$/, '')
  return base ? `${base}${url}` : url
}

function buildHeaders(call: CallRequest): Record<string, string> {
  const headers: Record<string, string> = { ...(call.headers ?? {}) }
  if (call.body !== undefined && !hasContentType(headers)) {
    headers['Content-Type'] = 'application/json'
  }
  return headers
}

function hasContentType(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')
}

function runFetch(targetUrl: string, init: RequestInit, customFetch?: typeof fetch): Promise<Response> {
  return customFetch ? customFetch(targetUrl, init) : globalThis.fetch(targetUrl, init)
}

async function parseResponseBody(res: Response): Promise<unknown> {
  if (typeof res.text === 'function') {
    const raw = await res.text()
    if (raw === '') return undefined
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  }
  if (typeof res.json === 'function') {
    try {
      return await res.json()
    } catch {
      return undefined
    }
  }
  return undefined
}

function isHtmlResponse(res: Response, raw: unknown): boolean {
  const contentType = res.headers?.get?.('content-type') ?? ''
  if (HTML_CONTENT_TYPE_RE.test(contentType) && (typeof raw === 'string' || raw === undefined)) return true
  return typeof raw === 'string' && HTML_DOCUMENT_RE.test(raw.trimStart())
}

function extractError(res: Response, data: unknown): string {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const record = data as Record<string, unknown>
    if (typeof record.error === 'string' && record.error.trim()) return record.error.slice(0, MAX_ERROR_CHARS)
    if (typeof record.message === 'string' && record.message.trim()) return record.message.slice(0, MAX_ERROR_CHARS)
  }
  if (typeof data === 'string' && data.trim() && !isHtmlResponse(res, data)) return data.slice(0, MAX_ERROR_CHARS)
  if (res.statusText) return res.statusText.slice(0, MAX_ERROR_CHARS)
  return `HTTP ${res.status}`
}

function failure(call: CallRequest, status: number, error: string): ToolObservation {
  return { callId: call.id, action: call.action, args: call.args, ok: false, status, error }
}

function capValue(data: unknown, limit: number): unknown {
  if (data === undefined) return undefined
  const serialized = safeStringify(data)
  if (serialized === undefined) return undefined
  if (serialized.length <= limit) return data
  if (typeof data === 'string') return truncateString(data, limit)
  if (Array.isArray(data)) return truncateArray(data, limit)
  if (data !== null && typeof data === 'object') return truncateObject(data as Record<string, unknown>, limit)
  return truncateString(serialized, limit)
}

function truncateString(text: string, limit: number): string {
  const maxRaw = Math.max(0, limit - TRUNCATED_SUFFIX.length - JSON_WRAPPER_OVERHEAD)
  let candidate = `${text.slice(0, maxRaw)}${TRUNCATED_SUFFIX}`
  let encoded = safeStringify(candidate) ?? ''
  while (encoded.length > limit && maxRaw > 0 && candidate.length > TRUNCATED_SUFFIX.length) {
    const excess = encoded.length - limit
    const cut = Math.max(1, Math.ceil(excess / 2))
    const bodyLen = Math.max(0, candidate.length - TRUNCATED_SUFFIX.length - cut)
    candidate = `${text.slice(0, bodyLen)}${TRUNCATED_SUFFIX}`
    encoded = safeStringify(candidate) ?? ''
  }
  return candidate
}

function truncateArray(items: unknown[], limit: number): unknown[] {
  const kept: unknown[] = []
  let used = JSON_WRAPPER_OVERHEAD

  for (let i = 0; i < items.length; i += 1) {
    const remaining = items.length - i
    const markerReserve = remaining > 1
      ? (safeStringify(moreItemsMarker(remaining - 1))?.length ?? DEFAULT_MARKER_RESERVE) + 1
      : 0
    const encoded = safeStringify(items[i])
    if (encoded === undefined) continue
    const comma = kept.length > 0 ? 1 : 0
    if (used + comma + encoded.length + markerReserve <= limit) {
      kept.push(items[i])
      used += comma + encoded.length
      continue
    }
    if (kept.length === 0) {
      const firstBudget = Math.max(MIN_TRUNCATE_BUDGET, limit - markerReserve - ARRAY_ITEM_OVERHEAD)
      kept.push(capValue(items[i], firstBudget))
      if (items.length > 1) kept.push(moreItemsMarker(items.length - 1))
      return kept
    }
    kept.push(moreItemsMarker(remaining))
    return kept
  }
  return kept
}

function moreItemsMarker(remaining: number): string {
  return `... +${remaining} more items`
}

function truncateObject(record: Record<string, unknown>, limit: number): Record<string, unknown> {
  const { small, large } = partitionObjectEntries(record)
  const afterSmall = packSmallEntries(small, limit)
  const { result, skippedKeys } = packLargeEntries(large, afterSmall, limit)
  if (skippedKeys > 0) {
    result._truncated = `... +${skippedKeys} more keys`
  }
  return result
}

function partitionObjectEntries(record: Record<string, unknown>): {
  small: SmallEntry[]
  large: ObjectEntry[]
} {
  const small: SmallEntry[] = []
  const large: ObjectEntry[] = []

  for (const [key, value] of Object.entries(record)) {
    const encoded = safeStringify(value)
    if (encoded === undefined) continue
    const entrySize = (safeStringify(key)?.length ?? key.length + JSON_WRAPPER_OVERHEAD) + 1 + encoded.length
    if (entrySize <= SMALL_ENTRY_BUDGET) small.push([key, value, entrySize])
    else large.push([key, value])
  }
  return { small, large }
}

function packSmallEntries(entries: SmallEntry[], limit: number): ObjectPackState {
  const result: Record<string, unknown> = {}
  let used = JSON_WRAPPER_OVERHEAD
  let skippedKeys = 0

  for (const [key, value, entrySize] of entries) {
    const comma = Object.keys(result).length > 0 ? 1 : 0
    if (used + comma + entrySize + OBJECT_TAIL_RESERVE <= limit) {
      result[key] = value
      used += comma + entrySize
    } else {
      skippedKeys += 1
    }
  }
  return { result, used, skippedKeys }
}

function packLargeEntries(entries: ObjectEntry[], state: ObjectPackState, limit: number): ObjectPackState {
  const result: Record<string, unknown> = { ...state.result }
  let { used, skippedKeys } = state
  const remainingBudget = Math.max(MIN_TRUNCATE_BUDGET, limit - used - OBJECT_TAIL_RESERVE)
  const perLarge = entries.length > 0
    ? Math.max(MIN_TRUNCATE_BUDGET, Math.floor(remainingBudget / entries.length))
    : 0

  for (const [key, value] of entries) {
    const keyOverhead = (safeStringify(key)?.length ?? key.length + JSON_WRAPPER_OVERHEAD) + JSON_WRAPPER_OVERHEAD
    const valueBudget = Math.max(MIN_TRUNCATE_BUDGET, perLarge - keyOverhead)
    const capped = capValue(value, valueBudget)
    const encoded = safeStringify(capped)
    if (encoded === undefined) continue
    const comma = Object.keys(result).length > 0 ? 1 : 0
    if (used + comma + keyOverhead + encoded.length <= limit) {
      result[key] = capped
      used += comma + keyOverhead + encoded.length
    } else {
      skippedKeys += 1
    }
  }
  return { result, used, skippedKeys }
}

function safeStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)
  } catch {
    return undefined
  }
}
