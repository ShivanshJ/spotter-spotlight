import { describe, it, expect } from 'vitest'
import { buildRoutingPrompt } from './llm-client'
import { summarizeConfig, findRouteByPath } from './site-map'
import { buildNavigateSteps } from './navigate-steps'
import { buildView } from './view'
import { loadConformanceConfig, readConformanceJson, readConformanceText } from '../test-helpers/conformance'
import type { NavigateStep } from '../agent/types'

type ContextCase = {
  name: string
  url: string
  deny?: string[]
  routePath?: string
  actionName?: string
  expectedPaths: string[]
  expectedRoutePath?: string
  expectedSteps?: NavigateStep[]
}

describe('buildRoutingPrompt conformance', () => {
  it('matches the shared conformance prompt', () => {
    const prompt = buildRoutingPrompt(summarizeConfig(buildView(loadConformanceConfig()).config))
    expect(prompt).toBe(readConformanceText('routing-prompt.txt'))
  })
})

describe('per-request view conformance', () => {
  const config = loadConformanceConfig()
  for (const c of readConformanceJson<ContextCase[]>('context-cases.json')) {
    it(c.name, () => {
      const deny = new Set(c.deny ?? [])
      const view = buildView(config, { url: c.url, allow: c.deny ? r => !deny.has(r.path) : undefined })
      expect(view.config.routes.map(r => r.path)).toEqual(c.expectedPaths)
      if (c.routePath) {
        const route = findRouteByPath(view.config, c.routePath)!
        expect(view.patternOf.get(route.path)).toBe(c.expectedRoutePath)
        expect(buildNavigateSteps(view.config, route, c.actionName)).toEqual(c.expectedSteps)
      }
    })
  }
})
