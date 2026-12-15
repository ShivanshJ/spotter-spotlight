import fs from 'fs/promises'
import path from 'path'
import type { ActMode, AgentResponse, DomStepReply, Offered } from '../agent/types'
import type { TokenUsage } from '../llm/client'

export type { TokenUsage }
export type ToolResultSummary = {
  action: string
  args?: Record<string, unknown>
  ok: boolean
  status: number
  bytes?: number
  dataPreview?: string
  error?: string
}

export type QueryEvent = {
  type: 'query'
  query: string
  responseType: AgentResponse['type']
  url: string
  role?: string
  ts?: string
  latencyMs?: number
  message?: string
  notFound?: boolean
  round?: number
  toolResults?: ToolResultSummary[]
  routePath?: string
  actionName?: string
  element?: string
  offered?: Offered[]
  error?: string
  traceId?: string
  turnId?: string
  model?: string
  usage?: TokenUsage
  decision?: unknown
  actionArgs?: Record<string, unknown>
  requestUrl?: string
}

export type FlowLogEventName = 'flow_started' | 'flow_completed' | 'flow_step_failed' | 'flow_abandoned'

export type FlowLogEvent = {
  type: 'flow'
  event: FlowLogEventName
  url: string
  stepIndex: number
  totalSteps: number
  selector?: string
  reason?: string
  message?: string
  query?: string
  path?: string
  turnId?: string
  ts?: string
}

export type DomStepLogEvent = {
  type: 'dom_step'
  url: string
  goal: string
  mode: ActMode
  step: number
  op: DomStepReply['op']
  index?: number
  reason?: string
  lastResult?: string
  message?: string
  reply?: DomStepReply
  traceId?: string
  turnId?: string
  latencyMs: number
  model?: string
  usage?: TokenUsage
  error?: string
  ts?: string
}

// One line of the event log. Fields are only ever added, so old logs stay readable.
export type SpotterEvent = QueryEvent | FlowLogEvent | DomStepLogEvent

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
