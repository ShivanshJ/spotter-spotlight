import { describe, it, expect, vi } from 'vitest'
import { jsonRequest, parseModelJson, routeQuery } from './llm-client'
import type { RouteResult } from './llm-client'

const makeMockClient = (result: RouteResult) => ({
  chat: {
    completions: {
      create: vi.fn().mockResolvedValue({
        choices: [{ message: { content: JSON.stringify(result) } }],
      }),
    },
  },
})

describe('routeQuery', () => {
  it('returns navigate result with routePath for a navigation query', async () => {
    const client = makeMockClient({ type: 'navigate', routePath: '/settings/appearance' })
    const result = await routeQuery(
      client as any,
      'how do I turn on dark mode?',
      'Routes:\n  - /settings/appearance: "Dark mode settings"'
    )
    expect(result.type).toBe('navigate')
    expect((result as { type: 'navigate'; routePath: string }).routePath).toBe('/settings/appearance')
  })

  it('returns action result with actionIntent for an action query', async () => {
    const client = makeMockClient({ type: 'action', actionIntent: 'get user points balance' })
    const result = await routeQuery(
      client as any,
      'how many points do I have?',
      'Actions:\n  - "get user points balance" → GET /api/user/rewards'
    )
    expect(result.type).toBe('action')
    expect((result as { type: 'action'; actionIntent: string }).actionIntent).toBe('get user points balance')
  })

  it('returns general for a non-navigation query', async () => {
    const client = makeMockClient({ type: 'general' })
    const result = await routeQuery(
      client as any,
      'what is your refund policy?',
      'Routes:\n  - /settings/appearance: "Dark mode settings"'
    )
    expect(result.type).toBe('general')
  })

  it('defaults to general if LLM returns unexpected JSON', async () => {
    const client = {
      chat: { completions: { create: vi.fn().mockResolvedValue({ choices: [{ message: { content: 'not json' } }] }) } },
    }
    const result = await routeQuery(client as any, 'some query', 'Routes:\n  (none)')
    expect(result.type).toBe('general')
  })

  it('reports why the LLM call failed', async () => {
    const client = { chat: { completions: { create: vi.fn().mockRejectedValue(new Error('401 Incorrect API key')) } } }
    const result = await routeQuery(client as any, 'some query', 'Routes:\n  (none)')
    expect(result).toEqual({ type: 'general', error: '401 Incorrect API key' })
  })

  it('passes actionName through on a navigate result', async () => {
    const client = makeMockClient({ type: 'navigate', routePath: '/settings/billing', actionName: 'change_plan' })
    const result = await routeQuery(client as any, 'change my plan', 'Routes:\n  (none)')
    expect(result).toEqual({ type: 'navigate', routePath: '/settings/billing', actionName: 'change_plan' })
  })

  it('sends the routing prompt as the system message', async () => {
    const client = makeMockClient({ type: 'general' })
    await routeQuery(client as any, 'q', 'Routes:\n  (none)')
    const call = client.chat.completions.create.mock.calls[0][0]
    expect(call.messages[0].content).toContain('Site map:\nRoutes:\n  (none)')
    expect(call.messages[0].content).toContain('actionName')
  })

  it('passes baseURL and model to the OpenAI client', async () => {
    const client = makeMockClient({ type: 'general' })
    const result = await routeQuery(
      client as any,
      'some query',
      'Routes:\n  (none)',
      'gpt-4-turbo'
    )
    expect(result.type).toBe('general')
    expect(client.chat.completions.create).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gpt-4-turbo' })
    )
  })
})

describe('provider-safe requests', () => {
  it('asks for JSON mode and temperature 0, except on Anthropic', () => {
    expect(jsonRequest({} as any)).toEqual({ response_format: { type: 'json_object' }, temperature: 0 })
    expect(jsonRequest({ baseURL: 'https://api.openai.com/v1' } as any)).toHaveProperty('response_format')
    expect(jsonRequest({ baseURL: 'https://api.anthropic.com/v1/' } as any)).toEqual({})
  })

  it('parses JSON wrapped in code fences or prose', () => {
    expect(parseModelJson('{"type":"general"}')).toEqual({ type: 'general' })
    expect(parseModelJson('```json\n{"type":"navigate","routePath":"/a"}\n```')).toEqual({ type: 'navigate', routePath: '/a' })
    expect(parseModelJson('Sure! {"type":"general"} Hope that helps')).toEqual({ type: 'general' })
    expect(() => parseModelJson('no json here')).toThrow(/did not return JSON/)
  })
})
