import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SpotterConfig } from '../types'

vi.mock('../llm/client', () => ({ createLLMClient: vi.fn(() => ({})) }))
vi.mock('./llm-client', () => ({ routeQuery: vi.fn() }))

import { routeQuery } from './llm-client'
import { createSpotterProxy } from './index'

const mockConfig: SpotterConfig = {
  version: '1',
  mcpServers: [],
  routes: [
    {
      path: '/settings/appearance',
      description: 'Dark mode and theme settings',
      selectors: { darkModeToggle: '[data-testid="dark-mode"]' },
    },
  ],
  actions: [],
}

function makeReqRes(body: object) {
  const req = { body } as any
  const jsonFn = vi.fn()
  const res = { json: jsonFn, status: vi.fn().mockReturnThis() } as any
  return { req, res, jsonFn }
}

describe('createSpotterProxy', () => {
  beforeEach(() => vi.clearAllMocks())

  it('returns navigate steps when LLM routes to a known route', async () => {
    vi.mocked(routeQuery).mockResolvedValue({ type: 'navigate', routePath: '/settings/appearance' })
    const handler = createSpotterProxy({ config: mockConfig, llm: { apiKey: 'test' } })
    const { req, res, jsonFn } = makeReqRes({ query: 'dark mode', url: 'https://app.com/home' })
    await handler(req, res)
    const response = jsonFn.mock.calls[0][0]
    expect(response.type).toBe('navigate')
    expect(response.steps).toBeInstanceOf(Array)
    expect(response.steps[0]).toMatchObject({ description: expect.any(String), selector: expect.any(String) })
  })

  it('reports the LLM call to onDebug without changing the response', async () => {
    vi.mocked(routeQuery).mockResolvedValue({ type: 'general' })
    const onDebug = vi.fn()
    const { req, res, jsonFn } = makeReqRes({ query: 'x', url: 'https://app.com' })
    await createSpotterProxy({ config: mockConfig, llm: { apiKey: 'test' }, onDebug })(req, res)
    expect(onDebug).toHaveBeenCalledTimes(1)
    expect(jsonFn.mock.calls[0][0]).not.toHaveProperty('debug')
  })

  it('returns navigate steps with fallback when route has no selectors', async () => {
    const configNoSelectors: SpotterConfig = {
      ...mockConfig,
      routes: [{ path: '/rewards', description: 'Points page', selectors: {} }],
    }
    vi.mocked(routeQuery).mockResolvedValue({ type: 'navigate', routePath: '/rewards' })
    const handler = createSpotterProxy({ config: configNoSelectors, llm: { apiKey: 'test' } })
    const { req, res, jsonFn } = makeReqRes({ query: 'show my points', url: 'https://app.com/home' })
    await handler(req, res)
    const response = jsonFn.mock.calls[0][0]
    expect(response.type).toBe('navigate')
    expect(response.steps[0].description).toContain('/rewards')
  })

  it('returns unhandled when LLM returns general', async () => {
    vi.mocked(routeQuery).mockResolvedValue({ type: 'general' })
    const handler = createSpotterProxy({ config: mockConfig, llm: { apiKey: 'test' } })
    const { req, res, jsonFn } = makeReqRes({ query: 'what is your phone number?', url: 'https://app.com' })
    await handler(req, res)
    expect(jsonFn.mock.calls[0][0]).toMatchObject({ type: 'unhandled', query: 'what is your phone number?' })
  })

  it('returns error response on unexpected throw', async () => {
    vi.mocked(routeQuery).mockRejectedValue(new Error('network failure'))
    const handler = createSpotterProxy({ config: mockConfig, llm: { apiKey: 'test' } })
    const { req, res, jsonFn } = makeReqRes({ query: 'test', url: 'https://app.com' })
    await handler(req, res)
    expect(jsonFn.mock.calls[0][0]).toMatchObject({ type: 'error' })
  })

  it('calls onAnalytics with correct event shape after each response', async () => {
    vi.mocked(routeQuery).mockResolvedValue({ type: 'navigate', routePath: '/settings/appearance' })
    const onAnalytics = vi.fn()
    const handler = createSpotterProxy({ config: mockConfig, llm: { apiKey: 'test' }, onAnalytics })
    const { req, res } = makeReqRes({ query: 'dark mode', url: 'https://app.com', role: 'admin' })
    await handler(req, res)
    expect(onAnalytics).toHaveBeenCalledWith({
      type: 'query',
      query: 'dark mode',
      responseType: 'navigate',
      url: 'https://app.com',
      role: 'admin',
      routePath: '/settings/appearance',
      ts: expect.any(String),
      latencyMs: expect.any(Number),
    })
  })

  it('returns parent, route and page-action steps when the LLM picks a page action', async () => {
    const config: SpotterConfig = {
      ...mockConfig,
      routes: [
        { path: '/settings', description: 'Settings hub', selectors: {} },
        {
          path: '/settings/billing',
          description: 'Billing',
          selectors: {},
          reachableFrom: ['/settings'],
          actions: [{ name: 'change_plan', description: 'Change plan', selector: '[data-testid="change-plan"]' }],
        },
      ],
    }
    vi.mocked(routeQuery).mockResolvedValue({
      type: 'navigate',
      routePath: '/settings/billing',
      actionName: 'change_plan',
    })
    const handler = createSpotterProxy({ config, llm: { apiKey: 'test' } })
    const { req, res, jsonFn } = makeReqRes({ query: 'change my plan', url: 'https://app.com/home' })
    await handler(req, res)
    const response = jsonFn.mock.calls[0][0]
    expect(response.steps.map((s: { selector: string }) => s.selector)).toEqual([
      'a[href="/settings"]',
      'a[href="/settings/billing"]',
      '[data-testid="change-plan"]',
    ])
  })

  it('does not throw when onAnalytics is not provided', async () => {
    vi.mocked(routeQuery).mockResolvedValue({ type: 'general' })
    const handler = createSpotterProxy({ config: mockConfig, llm: { apiKey: 'test' } })
    const { req, res } = makeReqRes({ query: 'test', url: 'https://app.com' })
    await expect(handler(req, res)).resolves.not.toThrow()
  })

  describe('page context and routeFilter', () => {
    const config: SpotterConfig = {
      version: '1',
      mcpServers: [],
      actions: [],
      routes: [
        { path: '/projects', description: 'All projects', selectors: {} },
        { path: '/projects/:projectId', description: 'One project', selectors: {}, reachableFrom: ['/projects'] },
        { path: '/projects/:projectId/settings', description: 'This project settings', selectors: {}, reachableFrom: ['/projects/:projectId'] },
        { path: '/admin', description: 'Admin console', selectors: {} },
      ],
    }

    it('fills :id routes from the page the user is on', async () => {
      vi.mocked(routeQuery).mockResolvedValue({ type: 'navigate', routePath: '/projects/42/settings' })
      const onAnalytics = vi.fn()
      const handler = createSpotterProxy({ config, llm: { apiKey: 'test' }, onAnalytics })
      const { req, res, jsonFn } = makeReqRes({ query: 'settings for this project', url: 'https://app.com/projects/42' })
      await handler(req, res)
      expect(vi.mocked(routeQuery).mock.calls[0][2]).toContain('/projects/42/settings')
      expect(jsonFn.mock.calls[0][0].steps.map((s: { selector: string }) => s.selector)).toEqual([
        'a[href="/projects/42"]',
        'a[href="/projects/42/settings"]',
      ])
      expect(onAnalytics.mock.calls[0][0].routePath).toBe('/projects/:projectId/settings')
    })

    it('does not offer :id routes the current page cannot fill', async () => {
      vi.mocked(routeQuery).mockResolvedValue({ type: 'navigate', routePath: '/projects/:projectId/settings' })
      const handler = createSpotterProxy({ config, llm: { apiKey: 'test' } })
      const { req, res, jsonFn } = makeReqRes({ query: 'project settings', url: 'https://app.com/projects' })
      await handler(req, res)
      expect(vi.mocked(routeQuery).mock.calls[0][2]).not.toContain(':projectId')
      expect(jsonFn.mock.calls[0][0].type).toBe('unhandled')
    })

    it('hides routes the host filter rejects, using the request', async () => {
      vi.mocked(routeQuery).mockResolvedValue({ type: 'navigate', routePath: '/admin' })
      const handler = createSpotterProxy<{ body: any; user: { admin: boolean } }>({
        config,
        llm: { apiKey: 'test' },
        routeFilter: (route, req) => route.path !== '/admin' || req.user.admin,
      })
      const member = { ...makeReqRes({ query: 'admin', url: 'https://app.com/' }), user: { admin: false } }
      await handler({ body: member.req.body, user: member.user }, member.res)
      expect(vi.mocked(routeQuery).mock.calls[0][2]).not.toContain('/admin')
      expect(member.jsonFn.mock.calls[0][0].type).toBe('unhandled')

      const admin = makeReqRes({ query: 'admin', url: 'https://app.com/' })
      await handler({ body: admin.req.body, user: { admin: true } }, admin.res)
      expect(admin.jsonFn.mock.calls[0][0].type).toBe('navigate')
    })

    it('fails closed when the filter throws', async () => {
      const onAnalytics = vi.fn()
      const handler = createSpotterProxy({
        config,
        llm: { apiKey: 'test' },
        onAnalytics,
        routeFilter: () => { throw new Error('session lookup failed') },
      })
      const { req, res, jsonFn } = makeReqRes({ query: 'x', url: 'https://app.com/' })
      await handler(req, res)
      expect(jsonFn.mock.calls[0][0]).toEqual({ type: 'error', message: 'session lookup failed' })
      expect(routeQuery).not.toHaveBeenCalled()
      expect(onAnalytics.mock.calls[0][0]).toMatchObject({ responseType: 'error', error: 'session lookup failed' })
    })
  })
})
