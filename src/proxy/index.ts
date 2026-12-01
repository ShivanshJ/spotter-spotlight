import { createLLMClient } from '../llm/client'
import type { LLMConfig } from '../llm/client'
import { emitEvent, noopAnalytics } from './analytics'
import type { AnalyticsHandler } from './analytics'
import { answerQuery } from './answer'
import { recordLLM, type SpotterDebug } from './debug'
import { loadConfig } from './site-map'
import { errorMessage } from '../errors'
import { SpotterConfigSchema } from '../types'
import type { Route, SpotterConfig, SpotterQuery } from '../types'

export type RequestLike = { body: SpotterQuery }
type ResponseLike = { json: (data: unknown) => void; status: (code: number) => ResponseLike }

export type RouteFilter<Req extends RequestLike = RequestLike> = (route: Route, req: Req) => boolean | Promise<boolean>

export interface SpotterProxyOptions<Req extends RequestLike = RequestLike> {
  config: string | SpotterConfig
  llm: LLMConfig
  onAnalytics?: AnalyticsHandler
  routeFilter?: RouteFilter<Req>
  onDebug?: (debug: SpotterDebug) => void
}

function now(): string {
  return new Date().toISOString()
}

async function allowedRoutes<Req extends RequestLike>(
  config: SpotterConfig,
  filter: RouteFilter<Req> | undefined,
  req: Req
): Promise<((route: Route) => boolean) | undefined> {
  if (!filter) return undefined
  const verdicts = await Promise.all(config.routes.map(route => filter(route, req)))
  const allowed = new Set(config.routes.filter((_, i) => verdicts[i] === true))
  return route => allowed.has(route)
}

export function createSpotterProxy<Req extends RequestLike = RequestLike>(
  options: SpotterProxyOptions<Req>
): (req: Req, res: ResponseLike) => Promise<void> {
  const llmClient = createLLMClient(options.llm)
  const analytics = options.onAnalytics ?? noopAnalytics

  async function resolveConfig(): Promise<SpotterConfig> {
    return typeof options.config === 'string' ? loadConfig(options.config) : SpotterConfigSchema.parse(options.config)
  }

  return async (req: Req, res: ResponseLike) => {
    const { query, url, role } = req.body ?? ({} as Partial<SpotterQuery>)
    const base = { type: 'query' as const, query: String(query ?? ''), url: String(url ?? ''), ...(role ? { role } : {}) }
    try {
      const config = await resolveConfig()
      const allow = await allowedRoutes(config, options.routeFilter, req)
      const recorder = options.onDebug ? recordLLM(llmClient) : undefined
      const { response, latencyMs, routePath, actionName, error } =
        await answerQuery(recorder?.client ?? llmClient, config, query, { url, allow }, options.llm.model)
      await emitEvent(analytics, { ...base, responseType: response.type, ts: now(), latencyMs, routePath, actionName, error })
      if (recorder) options.onDebug?.(recorder.snapshot())
      res.json(response)
    } catch (err) {
      const message = errorMessage(err)
      await emitEvent(analytics, { ...base, responseType: 'error', ts: now(), error: message })
      res.json({ type: 'error', message })
    }
  }
}
