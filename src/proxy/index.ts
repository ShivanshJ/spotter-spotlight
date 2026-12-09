import crypto from 'crypto'
import { createLLMClient, type ChatClient, type LLMClientConfig } from '../llm/client'
import {
  emitEvent,
  noopAnalytics,
  type AnalyticsHandler,
  type DomStepLogEvent,
  type FlowLogEvent,
  type FlowLogEventName,
  type ToolResultSummary,
} from './analytics'
import { recordLLM, type SpotterDebug } from './debug'
import { answerMessage, parseHistory, parseManifest, parseObservations } from '../agent/answer'
import { NOT_FOUND } from '../agent/decide'
import { decideDomStep, parseDomStepRequest, type DomStepAnswer } from '../agent/dom-step'
import type { AgentResponse, DomStepRequest, ToolObservation } from '../agent/types'
import { loadGraph, parseGraph } from '../graph/load'
import { errorMessage } from '../errors'
import { cutText, trimText } from '../agent/text'
import type { Graph, Page } from '../graph/schema'

export type RequestLike = { body: unknown }
type ResponseLike = { json: (data: unknown) => void; status: (code: number) => ResponseLike }

export type RouteFilter<Req extends RequestLike = RequestLike> = (page: Page, req: Req) => boolean | Promise<boolean>

export interface SpotterProxyOptions<Req extends RequestLike = RequestLike> {
  config: string | Graph | Record<string, unknown>
  llm: LLMClientConfig
  onAnalytics?: AnalyticsHandler
  routeFilter?: RouteFilter<Req>
}

// For `spotter-sdk dev` only: not exported from the package, and the public entry drops it.
export type DevProxyOptions<Req extends RequestLike = RequestLike> = SpotterProxyOptions<Req> & {
  onDebug?: (debug: SpotterDebug) => void
}

type Body = {
  type?: unknown
  event?: unknown
  stepIndex?: unknown
  totalSteps?: unknown
  selector?: unknown
  reason?: unknown
  message?: unknown
  path?: unknown
  query?: unknown
  url?: unknown
  role?: unknown
  history?: unknown
  actions?: unknown
  observations?: unknown
}
type ResolveGraph = () => Promise<Graph>

export const PROCESSING_FAILED = 'Something went wrong. Please try again.'
export const EMPTY_QUERY = 'Ask me where to go or what to do.'
const MAX_FIELD_CHARS = 2000
const MAX_ROLE_CHARS = 100
const MAX_LOG_MESSAGE_CHARS = 500
const MAX_SELECTOR_CHARS = 500
const MAX_REASON_CHARS = 100
const MAX_PATH_CHARS = 500
const FLOW_EVENTS = new Set<FlowLogEventName>([
  'flow_started',
  'flow_completed',
  'flow_step_failed',
  'flow_abandoned',
])

function responseMessage(response: AgentResponse): string | undefined {
  if ('message' in response && typeof response.message === 'string' && response.message) {
    return cutText(response.message, MAX_LOG_MESSAGE_CHARS)
  }
  return undefined
}

function actionArgsOf(response: AgentResponse): Record<string, unknown> | undefined {
  if (response.type === 'run') return response.args
  if (response.type === 'call') return response.calls[0]?.args
  return undefined
}

function requestUrlOf(response: AgentResponse): string | undefined {
  if (response.type !== 'call') return undefined
  const first = response.calls[0]
  return first ? `${first.method} ${first.url}` : undefined
}

function summarizeToolResults(observations: ToolObservation[]): ToolResultSummary[] {
  return observations.map(({ action, ok, status, error }) => ({
    action,
    ok,
    status,
    ...(error ? { error: cutText(error, MAX_LOG_MESSAGE_CHARS) } : {}),
  }))
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? cutText(value, max) : ''
}

function optionalText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 ? cutText(value, max) : undefined
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
}

function parseFlowEvent(body: Body): FlowLogEvent | null {
  if (typeof body.event !== 'string' || !FLOW_EVENTS.has(body.event as FlowLogEventName)) return null
  const selector = optionalText(body.selector, MAX_SELECTOR_CHARS)
  const reason = optionalText(body.reason, MAX_REASON_CHARS)
  const message = optionalText(body.message, MAX_LOG_MESSAGE_CHARS)
  const query = optionalText(body.query, MAX_FIELD_CHARS)
  const flowPath = optionalText(body.path, MAX_PATH_CHARS)
  return {
    type: 'flow',
    event: body.event as FlowLogEventName,
    url: text(body.url, MAX_FIELD_CHARS),
    stepIndex: nonNegativeInt(body.stepIndex),
    totalSteps: nonNegativeInt(body.totalSteps),
    ...(selector ? { selector } : {}),
    ...(reason ? { reason } : {}),
    ...(message ? { message } : {}),
    ...(query ? { query } : {}),
    ...(flowPath ? { path: flowPath } : {}),
    ts: now(),
  }
}

// A path is read once; a failed read is dropped so the next request retries.
function graphResolver(config: SpotterProxyOptions['config']): ResolveGraph {
  if (typeof config !== 'string') {
    const graph = Promise.resolve().then(() => parseGraph(config))
    return () => graph
  }
  let cached: Promise<Graph> | undefined
  return () => {
    cached ??= loadGraph(config).catch(err => {
      cached = undefined
      throw err
    })
    return cached
  }
}

function now(): string {
  return new Date().toISOString()
}

type DomStepRuntime = {
  llmClient: ChatClient
  llm: LLMClientConfig
  analytics: AnalyticsHandler
  onDebug?: (debug: SpotterDebug) => void
}

function buildDomStepLogEvent(request: DomStepRequest, answer: DomStepAnswer): DomStepLogEvent {
  const { reply, latencyMs, model, usage, error } = answer
  const index = 'index' in reply ? reply.index : undefined
  const reason = 'reason' in reply && reply.reason ? cutText(reply.reason, MAX_LOG_MESSAGE_CHARS) : undefined
  const lastStepResult = request.history?.at(-1)?.result
  const lastResult = lastStepResult ? cutText(lastStepResult, MAX_LOG_MESSAGE_CHARS) : undefined
  const message = 'message' in reply && reply.message ? cutText(reply.message, MAX_LOG_MESSAGE_CHARS) : undefined
  return {
    type: 'dom_step',
    url: request.url,
    goal: request.goal,
    mode: request.mode,
    step: (request.history?.length ?? 0) + 1,
    op: reply.op,
    ...(index !== undefined ? { index } : {}),
    ...(reason ? { reason } : {}),
    ...(lastResult ? { lastResult } : {}),
    ...(message ? { message } : {}),
    latencyMs,
    model,
    ...(usage ? { usage } : {}),
    ...(error ? { error } : {}),
    ts: now(),
  }
}

async function handleDomStep(body: unknown, res: ResponseLike, runtime: DomStepRuntime): Promise<void> {
  const request = parseDomStepRequest(body)
  if (!request) {
    res.status(400).json({ op: 'fail', message: 'Invalid dom_step request' })
    return
  }
  const recorder = runtime.onDebug ? recordLLM(runtime.llmClient) : undefined
  const answer = await decideDomStep(recorder?.client ?? runtime.llmClient, {
    request,
    model: runtime.llm.model,
    timeoutMs: runtime.llm.timeoutMs,
  })
  await emitEvent(runtime.analytics, buildDomStepLogEvent(request, answer))
  if (recorder) runtime.onDebug?.({ ...recorder.snapshot(), reply: answer.reply })
  res.json(answer.reply)
}

async function allowedPages<Req extends RequestLike>(
  graph: Graph,
  filter: RouteFilter<Req> | undefined,
  req: Req
): Promise<((page: Page) => boolean) | undefined> {
  if (!filter) return undefined
  const verdicts = await Promise.all(graph.pages.map(page => filter(page, req)))
  const allowed = new Set(graph.pages.filter((_, i) => verdicts[i] === true).map(page => page.path))
  return page => allowed.has(page.path)
}

export function createSpotterProxy<Req extends RequestLike = RequestLike>(
  options: SpotterProxyOptions<Req>
): (req: Req, res: ResponseLike) => Promise<void> {
  const { config, llm, onAnalytics, routeFilter } = options
  return createDevProxy({ config, llm, onAnalytics, routeFilter })
}

export function createDevProxy<Req extends RequestLike = RequestLike>(
  options: DevProxyOptions<Req>
): (req: Req, res: ResponseLike) => Promise<void> {
  const llmClient = createLLMClient(options.llm)
  const analytics = options.onAnalytics ?? noopAnalytics
  const resolveGraph = graphResolver(options.config)

  return async (req: Req, res: ResponseLike) => {
    const body = (req.body ?? {}) as Body
    if (body.type === 'flow') {
      const flowEvent = parseFlowEvent(body)
      if (!flowEvent) {
        res.status(400).json({ ok: false, error: 'Invalid flow event' })
        return
      }
      await emitEvent(analytics, flowEvent)
      res.json({ ok: true })
      return
    }
    if (body.type === 'dom_step') {
      await handleDomStep(body, res, { llmClient, llm: options.llm, analytics, onDebug: options.onDebug })
      return
    }
    const query = text(body.query, MAX_FIELD_CHARS)
    const url = text(body.url, MAX_FIELD_CHARS)
    const traceId = crypto.randomUUID()
    const base = {
      type: 'query' as const,
      query,
      url,
      traceId,
      ...(typeof body.role === 'string' ? { role: cutText(body.role, MAX_ROLE_CHARS) } : {}),
    }
    if (trimText(query) === '') {
      await emitEvent(analytics, { ...base, responseType: 'answer', ts: now() })
      return res.json({ type: 'answer', message: EMPTY_QUERY })
    }
    try {
      const graph = await resolveGraph()
      const allow = await allowedPages(graph, options.routeFilter, req)
      const recorder = options.onDebug ? recordLLM(llmClient) : undefined
      const observations = parseObservations(body.observations)
      const answer = await answerMessage(recorder?.client ?? llmClient, graph, {
        query,
        url,
        history: parseHistory(body.history),
        actions: parseManifest(body.actions),
        observations,
        allow,
        model: options.llm.model,
        timeoutMs: options.llm.timeoutMs,
      })
      const { response, latencyMs, routePath, actionName, element, offered, error, model, usage, decision } = answer
      const message = responseMessage(response)
      const notFound = response.type === 'answer' && response.message === NOT_FOUND ? true : undefined
      const round = observations.length > 0 ? observations.length + 1 : undefined
      const toolResults = observations.length > 0 ? summarizeToolResults(observations) : undefined
      const actionArgs = actionArgsOf(response)
      const requestUrl = requestUrlOf(response)
      await emitEvent(analytics, {
        ...base,
        responseType: response.type,
        ts: now(),
        latencyMs,
        model,
        ...(usage ? { usage } : {}),
        ...(decision ? { decision } : {}),
        ...(actionArgs ? { actionArgs } : {}),
        ...(requestUrl ? { requestUrl } : {}),
        ...(message ? { message } : {}),
        ...(notFound ? { notFound } : {}),
        ...(round ? { round } : {}),
        ...(toolResults ? { toolResults } : {}),
        routePath,
        actionName,
        element,
        offered,
        error,
      })
      if (recorder) options.onDebug?.({ ...recorder.snapshot(), reply: response })
      res.json(response)
    } catch (err) {
      const detail = errorMessage(err)
      console.error(`Spotter: ${detail}`)
      await emitEvent(analytics, { ...base, responseType: 'error', ts: now(), error: detail })
      res.json({ type: 'error', message: PROCESSING_FAILED })
    }
  }
}
