import { createLLMClient, type LLMConfig } from '../llm/client'
import { emitEvent, noopAnalytics, type AnalyticsHandler } from './analytics'
import { recordLLM, type SpotterDebug } from './debug'
import { answerMessage, parseHistory, parseManifest } from '../agent/answer'
import { loadGraph, parseGraph } from '../graph/load'
import { errorMessage } from '../errors'
import type { Graph, Page } from '../graph/schema'

export type RequestLike = { body: unknown }
type ResponseLike = { json: (data: unknown) => void; status: (code: number) => ResponseLike }

export type RouteFilter<Req extends RequestLike = RequestLike> = (page: Page, req: Req) => boolean | Promise<boolean>

export interface SpotterProxyOptions<Req extends RequestLike = RequestLike> {
  config: string | Graph | Record<string, unknown>
  llm: LLMConfig
  onAnalytics?: AnalyticsHandler
  routeFilter?: RouteFilter<Req>
  onDebug?: (debug: SpotterDebug) => void
}

type Body = { query?: unknown; url?: unknown; role?: unknown; history?: unknown; actions?: unknown }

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
  const llmClient = createLLMClient(options.llm)
  const analytics = options.onAnalytics ?? noopAnalytics
  const resolveGraph = (): Promise<Graph> =>
    typeof options.config === 'string' ? loadGraph(options.config) : Promise.resolve(parseGraph(options.config))

  return async (req: Req, res: ResponseLike) => {
    const body = (req.body ?? {}) as Body
    const query = String(body.query ?? '')
    const url = String(body.url ?? '')
    const base = { type: 'query' as const, query, url, ...(typeof body.role === 'string' ? { role: body.role } : {}) }
    try {
      const graph = await resolveGraph()
      const allow = await allowedPages(graph, options.routeFilter, req)
      const recorder = options.onDebug ? recordLLM(llmClient) : undefined
      const answer = await answerMessage(recorder?.client ?? llmClient, graph, {
        query,
        url,
        history: parseHistory(body.history),
        actions: parseManifest(body.actions),
        allow,
        model: options.llm.model,
      })
      const { response, latencyMs, routePath, actionName, element, offered, error } = answer
      await emitEvent(analytics, { ...base, responseType: response.type, ts: now(), latencyMs, routePath, actionName, element, offered, error })
      if (recorder) options.onDebug?.(recorder.snapshot())
      res.json(response)
    } catch (err) {
      const message = errorMessage(err)
      await emitEvent(analytics, { ...base, responseType: 'error', ts: now(), error: message })
      res.json({ type: 'error', message })
    }
  }
}
