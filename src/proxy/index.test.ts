import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('../llm/client', async importOriginal => ({ ...(await importOriginal<object>()), createLLMClient: vi.fn(() => ({ chat: { completions: { create: vi.fn() } } })) }))
vi.mock('../agent/model', async importOriginal => ({ ...(await importOriginal<object>()), askAgentDetailed: vi.fn() }))

import { createLLMClient } from '../llm/client'
import { askAgentDetailed, type AgentCallResult } from '../agent/model'
import { loadConformanceGraph, readConformanceJson } from '../test-helpers/conformance'
import { createDevProxy, createSpotterProxy, EMPTY_QUERY, PROCESSING_FAILED } from './index'
import { parseGraph } from '../graph/load'
import type { Page } from '../graph/schema'

const graph = loadConformanceGraph()
const manifest = readConformanceJson<object[]>('manifest.json')
const llm = { apiKey: 'test' }

function mockDecision(decision: AgentCallResult['decision'], usage?: AgentCallResult['usage']) {
  vi.mocked(askAgentDetailed).mockResolvedValue({ decision, ...(usage ? { usage } : {}) })
}

function makeReqRes(body: object) {
  const req = { body }
  const jsonFn = vi.fn()
  const statusFn = vi.fn().mockReturnThis()
  const res = { json: jsonFn, status: statusFn }
  return { req, res, jsonFn, statusFn }
}

async function ask(body: object, options: Partial<Parameters<typeof createSpotterProxy>[0]> = {}) {
  const onAnalytics = vi.fn()
  const { req, res, jsonFn, statusFn } = makeReqRes(body)
  await createSpotterProxy({ config: graph, llm, onAnalytics, ...options })(req, res)
  return { response: jsonFn.mock.calls[0][0], event: onAnalytics.mock.calls[0]?.[0], status: statusFn.mock.calls[0]?.[0] }
}

const question = { query: 'billing', url: 'https://app.com/projects' }

const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

describe('createSpotterProxy', () => {
  beforeEach(() => vi.clearAllMocks())

  it('navigates on a go decision and logs the page with traceId, model, usage, and raw decision', async () => {
    mockDecision(
      { type: 'go', page: '/settings/billing' },
      { promptTokens: 100, completionTokens: 15, cachedTokens: 50 },
    )
    const { response, event } = await ask(question)
    expect(response).toMatchObject({ type: 'navigate', path: '/settings/billing' })
    expect(event).toMatchObject({
      type: 'query',
      responseType: 'navigate',
      routePath: '/settings/billing',
      latencyMs: expect.any(Number),
      traceId: expect.any(String),
      model: 'gpt-4.1-mini',
      usage: { promptTokens: 100, completionTokens: 15, cachedTokens: 50 },
      decision: { type: 'go', page: '/settings/billing' },
    })
  })

  it('runs an action the page implements and logs actionArgs', async () => {
    mockDecision({ type: 'do', action: 'change_theme', args: { theme: 'dark' } })
    const { response, event } = await ask({ ...question, actions: manifest })
    expect(response).toEqual({ type: 'run', action: 'change_theme', args: { theme: 'dark' } })
    expect(event).toMatchObject({
      responseType: 'run',
      actionName: 'change_theme',
      actionArgs: { theme: 'dark' },
    })
  })

  it('logs actionArgs and requestUrl for request call replies', async () => {
    const apiGraph = parseGraph({
      version: '1',
      pages: [{ path: '/rules', description: 'Rules' }],
      actions: [
        {
          name: 'update_policy',
          description: 'Update policy',
          run: 'request',
          params: { id: { type: 'string' }, enabled: { type: 'boolean' } },
          required: ['id'],
          request: { method: 'PUT', url: '/api/policies/{id}' },
        },
      ],
    })
    mockDecision({ type: 'do', action: 'update_policy', args: { id: 'dark_mode', enabled: true } })
    const { response, event } = await ask(question, { config: apiGraph })
    expect(response.type).toBe('call')
    expect(event).toMatchObject({
      responseType: 'call',
      actionName: 'update_policy',
      actionArgs: { id: 'dark_mode', enabled: true },
      requestUrl: 'PUT /api/policies/dark_mode',
    })
  })

  it('offers choices and logs what was offered', async () => {
    mockDecision({ type: 'choose', message: 'Which?', choices: [{ type: 'go', page: '/settings/billing' }, { type: 'go', page: '/projects' }] })
    const { response, event } = await ask(question)
    expect(response.type).toBe('offer')
    expect(event.offered).toEqual([{ routePath: '/settings/billing' }, { routePath: '/projects' }])
  })

  it('passes each page and the request to routeFilter, and a rejected page cannot be reached', async () => {
    mockDecision({ type: 'go', page: '/settings/billing' })
    const seen: string[] = []
    const routeFilter = (page: Page, req: { body: unknown }) => {
      seen.push(page.path)
      expect(req.body).toMatchObject(question)
      return page.path !== '/settings/billing'
    }
    const { response } = await ask(question, { routeFilter })
    expect(seen).toEqual(graph.pages.map(p => p.path))
    expect(response.type).toBe('answer')
  })

  it('fails closed when the filter throws', async () => {
    const { response, event } = await ask(question, { routeFilter: () => { throw new Error('session lookup failed') } })
    expect(response).toEqual({ type: 'error', message: PROCESSING_FAILED })
    expect(askAgentDetailed).not.toHaveBeenCalled()
    expect(event).toMatchObject({ responseType: 'error', error: 'session lookup failed' })
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('session lookup failed'))
  })

  it('errors and logs the cause for an invalid config', async () => {
    const { response, event } = await ask(question, { config: { version: '2', pages: [] } })
    expect(response).toEqual({ type: 'error', message: PROCESSING_FAILED })
    expect(event.error).toContain('Unsupported graph version "2"')
  })

  it('surfaces the model error to the client and logs the cause when the model call fails', async () => {
    mockDecision({ type: 'failed', error: '401 bad key', status: 401 })
    const { response, event } = await ask(question)
    expect(response).toEqual({ type: 'error', message: 'AI request failed (401): bad key' })
    expect(event).toMatchObject({ responseType: 'error', error: '401 bad key' })
    expect(event).not.toHaveProperty('decision')
  })

  it('returns an error for a config path that does not exist', async () => {
    const { response, event } = await ask(question, { config: '/nonexistent/spotter.config.json' })
    expect(response).toEqual({ type: 'error', message: PROCESSING_FAILED })
    expect(event.error).toBeTruthy()
  })

  it('treats a query or url that is not a string as empty', async () => {
    mockDecision({ type: 'say', message: 'hi' })
    const { event } = await ask({ query: 'billing', url: 42 })
    expect(event.url).toBe('')
    const { response } = await ask({ query: ['billing'], url: question.url })
    expect(response).toEqual({ type: 'answer', message: EMPTY_QUERY })
  })

  it('cuts the query and url to 2000 code points', async () => {
    mockDecision({ type: 'say', message: 'hi' })
    const { event } = await ask({ query: 'q'.repeat(2500), url: 'https://app.com/' + 'u'.repeat(2500) })
    expect(event.query).toHaveLength(2000)
    expect(event.url).toHaveLength(2000)
    expect(vi.mocked(askAgentDetailed).mock.calls[0][1].message).toHaveLength(2000)
  })

  it('answers an empty query without calling the model', async () => {
    const { response } = await ask({ query: ' \n\t ', url: question.url })
    expect(response).toEqual({ type: 'answer', message: EMPTY_QUERY })
    expect(askAgentDetailed).not.toHaveBeenCalled()
  })

  it('logs role only when it is a string, cut to 100 characters', async () => {
    mockDecision({ type: 'say', message: 'hi' })
    expect((await ask({ ...question, role: 'r'.repeat(150) })).event.role).toHaveLength(100)
    expect((await ask({ ...question, role: { admin: true } })).event).not.toHaveProperty('role')
  })

  it('handles flow POST events without calling the model and caps fields', async () => {
    const { response, event } = await ask({
      type: 'flow',
      event: 'flow_step_failed',
      url: 'https://app.com/integrations',
      stepIndex: 0,
      totalSteps: 1,
      selector: '#s'.repeat(400),
      reason: 'selector_not_found',
      message: 'missing',
      query: 'open integrations',
      path: '/integrations',
    })
    expect(response).toEqual({ ok: true })
    expect(askAgentDetailed).not.toHaveBeenCalled()
    expect(event).toMatchObject({
      type: 'flow',
      event: 'flow_step_failed',
      url: 'https://app.com/integrations',
      stepIndex: 0,
      totalSteps: 1,
      reason: 'selector_not_found',
      message: 'missing',
      query: 'open integrations',
      path: '/integrations',
      ts: expect.any(String),
    })
    expect(event.selector).toHaveLength(500)
  })

  it('rejects invalid flow event names with 400 and no LLM call', async () => {
    const { response, event, status } = await ask({ type: 'flow', event: 'unknown_event', url: '/' })
    expect(status).toBe(400)
    expect(response).toMatchObject({ ok: false })
    expect(event).toBeUndefined()
    expect(askAgentDetailed).not.toHaveBeenCalled()
  })

  it('reads a config path once', async () => {
    mockDecision({ type: 'say', message: 'hi' })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-proxy-'))
    const file = path.join(dir, 'spotter.config.json')
    fs.writeFileSync(file, JSON.stringify(graph))
    const handler = createSpotterProxy({ config: file, llm })
    const first = makeReqRes(question)
    await handler(first.req, first.res)
    fs.writeFileSync(file, 'not json')
    const second = makeReqRes(question)
    await handler(second.req, second.res)
    expect(second.jsonFn.mock.calls[0][0]).toEqual({ type: 'answer', message: 'hi' })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('the dev proxy reports the model call to onDebug without changing the response', async () => {
    mockDecision({ type: 'say', message: 'hi' })
    const onDebug = vi.fn()
    const { req, res, jsonFn } = makeReqRes(question)
    await createDevProxy({ config: graph, llm, onDebug })(req, res)
    expect(onDebug).toHaveBeenCalledTimes(1)
    expect(jsonFn).toHaveBeenCalledWith({ type: 'answer', message: 'hi' })
  })

  it('the public proxy ignores onDebug', async () => {
    mockDecision({ type: 'say', message: 'hi' })
    const onDebug = vi.fn()
    await ask(question, { onDebug } as object)
    expect(onDebug).not.toHaveBeenCalled()
  })

  it('routes dom_step requests without loading the graph and emits DomStepLogEvent', async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ op: 'click', index: 3, reason: 'Toggle dark mode' }) } }],
      usage: { prompt_tokens: 210, completion_tokens: 18, prompt_tokens_details: { cached_tokens: 40 } },
    })
    vi.mocked(createLLMClient).mockReturnValueOnce({ chat: { completions: { create } } })
    const { response, event, status } = await ask(
      {
        type: 'dom_step',
        goal: 'Switch to dark mode',
        mode: 'do',
        url: 'https://app.com/rules',
        state: { title: 'Rules', header: '', content: '[3]<button>Dark mode</button>', footer: '' },
        history: [{ op: 'scroll', down: true, result: 'scrolled' }],
      },
      { config: '/nonexistent/spotter.config.json' },
    )
    expect(status).toBeUndefined()
    expect(response).toEqual({ op: 'click', index: 3, reason: 'Toggle dark mode' })
    expect(askAgentDetailed).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledOnce()
    expect(event).toMatchObject({
      type: 'dom_step',
      url: 'https://app.com/rules',
      goal: 'Switch to dark mode',
      mode: 'do',
      step: 2,
      op: 'click',
      index: 3,
      latencyMs: expect.any(Number),
      model: 'gpt-4.1-mini',
      usage: { promptTokens: 210, completionTokens: 18, cachedTokens: 40 },
      ts: expect.any(String),
    })
    expect(event).not.toHaveProperty('message')
    expect(event).not.toHaveProperty('error')
  })

  it('logs index 0, message, and model errors on dom_step events', async () => {
    const create = vi.fn()
      .mockResolvedValueOnce({
        choices: [{ message: { content: JSON.stringify({ op: 'highlight', index: 0, message: 'Click here.' }) } }],
      })
      .mockRejectedValueOnce(Object.assign(new Error('401 bad key'), { status: 401 }))
    vi.mocked(createLLMClient).mockReturnValueOnce({ chat: { completions: { create } } })
    const onAnalytics = vi.fn()
    const handler = createSpotterProxy({ config: graph, llm, onAnalytics })

    const first = makeReqRes({
      type: 'dom_step',
      goal: 'Find dark mode',
      mode: 'locate',
      url: 'https://app.com/rules',
      state: { content: '[0]<button>Theme</button>' },
    })
    await handler(first.req, first.res)
    expect(first.jsonFn.mock.calls[0][0]).toEqual({ op: 'highlight', index: 0, message: 'Click here.' })
    expect(onAnalytics.mock.calls[0][0]).toMatchObject({
      type: 'dom_step',
      step: 1,
      op: 'highlight',
      index: 0,
      message: 'Click here.',
    })

    const second = makeReqRes({
      type: 'dom_step',
      goal: 'Find dark mode',
      mode: 'do',
      url: 'https://app.com/rules',
      state: { content: '[0]<button>Theme</button>' },
    })
    await handler(second.req, second.res)
    expect(second.jsonFn.mock.calls[0][0]).toMatchObject({ op: 'fail' })
    expect(onAnalytics.mock.calls[1][0]).toMatchObject({
      type: 'dom_step',
      step: 1,
      op: 'fail',
      error: '401 bad key',
    })
    expect(onAnalytics.mock.calls[1][0]).not.toHaveProperty('index')
  })

  it('rejects invalid dom_step payloads with 400 and no LLM call or analytics event', async () => {
    const create = vi.fn()
    vi.mocked(createLLMClient).mockReturnValueOnce({ chat: { completions: { create } } })
    const { response, event, status } = await ask({ type: 'dom_step', goal: '', url: 'https://app.com/rules' })
    expect(status).toBe(400)
    expect(response).toEqual({ op: 'fail', message: 'Invalid dom_step request' })
    expect(event).toBeUndefined()
    expect(create).not.toHaveBeenCalled()
    expect(askAgentDetailed).not.toHaveBeenCalled()
  })

  it('the dev proxy records dom_step LLM calls to onDebug', async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ op: 'done', message: 'Already dark.' }) } }],
    })
    vi.mocked(createLLMClient).mockReturnValueOnce({ chat: { completions: { create } } })
    const onDebug = vi.fn()
    const { req, res, jsonFn } = makeReqRes({
      type: 'dom_step',
      goal: 'Switch to dark mode',
      mode: 'do',
      url: 'https://app.com/rules',
      state: { content: '[1]<button>Light</button>' },
    })
    await createDevProxy({ config: graph, llm, onDebug })(req, res)
    expect(jsonFn).toHaveBeenCalledWith({ op: 'done', message: 'Already dark.' })
    expect(onDebug).toHaveBeenCalledTimes(1)
    expect(onDebug.mock.calls[0][0]).toMatchObject({
      prompt: expect.stringContaining('one UI step at a time'),
      response: JSON.stringify({ op: 'done', message: 'Already dark.' }),
      reply: { op: 'done', message: 'Already dark.' },
    })
  })

  it('logs tool result args, byte size, capped dataPreview, and turnId on multi-round queries', async () => {
    mockDecision({ type: 'say', message: 'You have 2 orders.' })
    const bigPayload = { orders: [{ id: 1, note: 'x'.repeat(800) }] }
    const { event } = await ask({
      ...question,
      turnId: '  turn-abc-123  ',
      observations: [
        {
          callId: 'c1',
          action: 'getOrders',
          args: { status: 'open', note: 'a'.repeat(600) },
          ok: true,
          status: 200,
          data: bigPayload,
        },
        {
          callId: 'c2',
          action: 'ping',
          args: {},
          ok: false,
          status: 500,
          error: 'boom',
        },
      ],
    })
    expect(event.turnId).toBe('turn-abc-123')
    expect(event.round).toBe(3)
    expect(event.toolResults).toHaveLength(2)
    expect(event.toolResults[0]).toMatchObject({
      action: 'getOrders',
      args: { status: 'open', note: expect.any(String) },
      ok: true,
      status: 200,
      bytes: Buffer.byteLength(JSON.stringify(bigPayload), 'utf8'),
    })
    expect((event.toolResults[0].args as { note: string }).note.length).toBeLessThanOrEqual(200)
    expect(event.toolResults[0].dataPreview.length).toBeLessThanOrEqual(500)
    expect(event.toolResults[1]).toEqual({ action: 'ping', ok: false, status: 500, error: 'boom' })
  })

  it('logs traceId, turnId, and full reply on dom_step events and turnId on flow events', async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ op: 'input', index: 2, text: 'hello', doneAfter: true, message: 'Typed.' }) } }],
    })
    vi.mocked(createLLMClient).mockReturnValueOnce({ chat: { completions: { create } } })
    const onAnalytics = vi.fn()
    const handler = createSpotterProxy({ config: graph, llm, onAnalytics })

    const stepReq = makeReqRes({
      type: 'dom_step',
      goal: 'Type hello',
      mode: 'do',
      url: 'https://app.com/form',
      turnId: 'turn-dom-1',
      state: { content: '[2]<input name="q">' },
    })
    await handler(stepReq.req, stepReq.res)
    expect(onAnalytics.mock.calls[0][0]).toMatchObject({
      type: 'dom_step',
      traceId: expect.any(String),
      turnId: 'turn-dom-1',
      op: 'input',
      index: 2,
      reply: { op: 'input', index: 2, text: 'hello', doneAfter: true, message: 'Typed.' },
    })

    const flowReq = makeReqRes({
      type: 'flow',
      event: 'flow_step_failed',
      url: 'https://app.com/form',
      stepIndex: 0,
      totalSteps: 1,
      turnId: 'turn-dom-1',
    })
    await handler(flowReq.req, flowReq.res)
    expect(onAnalytics.mock.calls[1][0]).toMatchObject({
      type: 'flow',
      event: 'flow_step_failed',
      turnId: 'turn-dom-1',
    })
  })
})
