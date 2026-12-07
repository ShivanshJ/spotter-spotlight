import fs from 'fs/promises'
import path from 'path'

export type ToolResultSummary = { action: string; ok: boolean; status: number; error?: string }

// One line of the event log. Fields are only ever added, so old logs stay readable.
export type SpotterEvent = {
  type: 'query'
  query: string
  responseType: 'navigate' | 'run' | 'call' | 'offer' | 'answer' | 'unhandled' | 'error'
  url: string
  role?: string
  ts?: string          // ISO time the answer was sent
  latencyMs?: number   // time spent choosing the answer, mostly the LLM call
  message?: string     // assistant text shown to the user
  notFound?: boolean   // true when the reply fell back to the not-found message
  round?: number       // tool-loop turn number (>1 for follow-ups after browser tool calls)
  toolResults?: ToolResultSummary[]  // outcomes of browser tool calls fed into this turn
  routePath?: string   // page chosen, as written in the graph (e.g. /projects/:projectId)
  actionName?: string  // action chosen
  element?: string     // control a navigate reveals
  offered?: { routePath?: string; actionName?: string }[]  // choices of an offer
  error?: string       // set when the LLM call or the request failed, e.g. a bad key or model name
}

export type AnalyticsHandler = (event: SpotterEvent) => void | Promise<void>

export const noopAnalytics: AnalyticsHandler = () => {}

export async function emitEvent(handler: AnalyticsHandler, event: SpotterEvent): Promise<void> {
  try {
    await handler(event)
  } catch {
    return
  }
}

export function createNdjsonLogger(file: string): AnalyticsHandler {
  let ready: Promise<unknown> | null = null
  let queue: Promise<void> = Promise.resolve()
  return event => {
    ready ??= fs.mkdir(path.dirname(path.resolve(file)), { recursive: true })
    queue = queue.then(() => ready).then(() => fs.appendFile(file, JSON.stringify(event) + '\n', 'utf-8')).catch(() => {})
    return queue
  }
}
