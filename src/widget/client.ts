import type { AgentQuery, AgentResponse, DomStepReply, DomStepRequest } from '../agent/types'

export const DEFAULT_PROXY_TIMEOUT_MS = 30_000
const MAX_PROXY_ERROR_CHARS = 200

export type FlowEventPayload = {
  type: 'flow'
  event: 'flow_started' | 'flow_completed' | 'flow_step_failed' | 'flow_abandoned'
  url: string
  stepIndex: number
  totalSteps: number
  selector?: string
  reason?: string
  message?: string
  query?: string
  path?: string
  turnId?: string
}

export class SpotterRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SpotterRequestError'
  }
}

export function sendFlowEvent(proxyUrl: string, payload: FlowEventPayload, fetchImpl?: typeof fetch): void {
  const transport = fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  if (!transport) return
  try {
    void Promise.resolve(
      transport(proxyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      }),
    ).catch(() => {})
  } catch {
    return
  }
}

export type PostOptions = { timeoutMs?: number; fetchImpl?: typeof fetch }

async function postJson<T>(proxyUrl: string, body: unknown, options: PostOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROXY_TIMEOUT_MS
  const transport = options.fetchImpl ?? fetch
  const controller = typeof AbortController === 'function' ? new AbortController() : undefined
  const timer = controller && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? setTimeout(() => controller.abort(), timeoutMs)
    : undefined
  try {
    const res = await transport(proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(controller ? { signal: controller.signal } : {}),
    })
    if (!res.ok) {
      const detail = await readProxyError(res)
      throw new SpotterRequestError(detail ? `Spotter request failed (${res.status}): ${detail}` : `Spotter request failed (${res.status})`)
    }
    return await (res.json() as Promise<T>)
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new SpotterRequestError('Spotter request timed out. Please try again.')
    }
    throw err
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function sendQuery(
  proxyUrl: string,
  body: AgentQuery,
  options: PostOptions = {},
): Promise<AgentResponse> {
  return postJson<AgentResponse>(proxyUrl, body, options)
}

export async function sendDomStep(
  proxyUrl: string,
  body: DomStepRequest,
  options?: typeof fetch | PostOptions,
): Promise<DomStepReply> {
  const resolved = typeof options === 'function' ? { fetchImpl: options } : options
  return postJson<DomStepReply>(proxyUrl, body, resolved)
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
