// Question → response. The endpoint, `dev` and `eval` all use this, so eval measures production.
import type { ChatClient } from '../llm/client'
import { routeQuery } from './llm-client'
import { findActionByIntent, findRouteByPath, summarizeConfig } from './site-map'
import { buildNavigateSteps } from './navigate-steps'
import { buildView } from './view'
import type { Route, SpotterConfig, SpotterResponse } from '../types'

export type AnswerContext = {
  url?: string
  allow?: (route: Route) => boolean
}

export type Answer = {
  response: SpotterResponse
  routePath?: string  // the route as written in the config, e.g. /projects/:projectId/settings
  path?: string       // where the user is sent, e.g. /projects/42/settings
  actionName?: string
  error?: string
  latencyMs: number
}

export async function answerQuery(
  client: ChatClient,
  config: SpotterConfig,
  query: string,
  context: AnswerContext = {},
  model?: string
): Promise<Answer> {
  const started = Date.now()
  const view = buildView(config, context)
  const result = await routeQuery(client, query, summarizeConfig(view.config), model)
  const done = (answer: Omit<Answer, 'latencyMs'>): Answer => ({ ...answer, latencyMs: Date.now() - started })

  if (result.type === 'navigate') {
    const route = findRouteByPath(view.config, result.routePath)
    if (!route) return done({ response: { type: 'unhandled', query } })
    const steps = buildNavigateSteps(view.config, route, result.actionName)
    const actionName = route.actions?.some(a => a.name === result.actionName) ? result.actionName : undefined
    return done({
      response: { type: 'navigate', steps },
      routePath: view.patternOf.get(route.path) ?? route.path,
      path: route.path,
      ...(actionName ? { actionName } : {}),
    })
  }
  if (result.type === 'action') {
    const action = findActionByIntent(config, result.actionIntent)
    return done({
      response: action
        ? { type: 'answer', content: `Action available but not enabled on this plan: ${action.endpoint}` }
        : { type: 'unhandled', query },
    })
  }
  return done({ response: { type: 'unhandled', query }, ...(result.error ? { error: result.error } : {}) })
}
