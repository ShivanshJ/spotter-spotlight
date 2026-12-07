import { createLLMClient, type LLMConfig } from '../llm/client'
import { emitEvent, noopAnalytics, type AnalyticsHandler, type ToolResultSummary } from './analytics'
import { recordLLM, type SpotterDebug } from './debug'
import { answerMessage, parseHistory, parseManifest, parseObservations } from '../agent/answer'
import { NOT_FOUND } from '../agent/decide'
import type { AgentResponse, ToolObservation } from '../agent/types'
import { loadGraph, parseGraph } from '../graph/load'
import { errorMessage } from '../errors'
import { cutText, trimText } from '../agent/text'
import type { Graph, Page } from '../graph/schema'

export type RequestLike = { body: unknown }
type ResponseLike = { json: (data: unknown) => void; status: (code: number) => ResponseLike }

export type RouteFilter<Req extends RequestLike = RequestLike> = (page: Page, req: Req) => boolean | Promise<boolean>

export interface SpotterProxyOptions<Req extends RequestLike = RequestLike> {
  config: string | Graph | Record<string, unknown>
  llm: LLMConfig
  onAnalytics?: AnalyticsHandler
  routeFilter?: RouteFilter<Req>
}

// For `spotter-sdk dev` only: not exported from the package, and the public entry drops it.
export type DevProxyOptions<Req extends RequestLike = RequestLike> = SpotterProxyOptions<Req> & {
  onDebug?: (debug: SpotterDebug) => void
}

type Body = { query?: unknown; url?: unknown; role?: unknown; history?: unknown; actions?: unknown; observations?: unknown }
type ResolveGraph = () => Promise<Graph>

export const PROCESSING_FAILED = 'Something went wrong. Please try again.'
export const EMPTY_QUERY = 'Ask me where to go or what to do.'
const MAX_FIELD_CHARS = 2000
const MAX_ROLE_CHARS = 100
const MAX_LOG_MESSAGE_CHARS = 500

function responseMessage(response: AgentResponse): string | undefined {
  if ('message' in response && typeof response.message === 'string' && response.message) {
    return cutText(response.message, MAX_LOG_MESSAGE_CHARS)
  }
  return undefined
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
    const query = text(body.query, MAX_FIELD_CHARS)
    const url = text(body.url, MAX_FIELD_CHARS)
    const base = { type: 'query' as const, query, url, ...(typeof body.role === 'string' ? { role: cutText(body.role, MAX_ROLE_CHARS) } : {}) }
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
      const { response, latencyMs, routePath, actionName, element, offered, error } = answer
      const message = responseMessage(response)
      const notFound = response.type === 'answer' && response.message === NOT_FOUND ? true : undefined
      const round = observations.length > 0 ? observations.length + 1 : undefined
      const toolResults = observations.length > 0 ? summarizeToolResults(observations) : undefined
      await emitEvent(analytics, {
        ...base,
        responseType: response.type,
        ts: now(),
        latencyMs,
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
