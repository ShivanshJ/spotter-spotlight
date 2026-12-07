import type { AgentQuery, AgentResponse } from '../agent/types'

export const DEFAULT_PROXY_TIMEOUT_MS = 30_000
const MAX_PROXY_ERROR_CHARS = 200

export class SpotterRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SpotterRequestError'
  }
}

export async function sendQuery(
  proxyUrl: string,
  body: AgentQuery,
  options: { timeoutMs?: number } = {},
): Promise<AgentResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROXY_TIMEOUT_MS
  const controller = typeof AbortController === 'function' ? new AbortController() : undefined
  const timer = controller && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? setTimeout(() => controller.abort(), timeoutMs)
    : undefined
  try {
    const res = await fetch(proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(controller ? { signal: controller.signal } : {}),
    })
    if (!res.ok) {
      const detail = await readProxyError(res)
      throw new SpotterRequestError(detail ? `Spotter request failed (${res.status}): ${detail}` : `Spotter request failed (${res.status})`)
    }
    return await (res.json() as Promise<AgentResponse>)
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new SpotterRequestError('Spotter request timed out. Please try again.')
    }
    throw err
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function readProxyError(res: Response): Promise<string> {
  if (typeof res.text !== 'function') return ''
  try {
    const raw = (await res.text()).trim()
    return raw ? extractErrorText(raw).slice(0, MAX_PROXY_ERROR_CHARS) : ''
  } catch {
    return ''
  }
}

function extractErrorText(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { message?: unknown; error?: unknown }
    const text = typeof parsed.message === 'string' ? parsed.message : typeof parsed.error === 'string' ? parsed.error : ''
    return text.trim() || raw
  } catch {
    return raw
  }
}
