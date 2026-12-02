import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('../llm/client', async importOriginal => ({ ...(await importOriginal<object>()), createLLMClient: vi.fn(() => ({ chat: { completions: { create: vi.fn() } } })) }))
vi.mock('../agent/model', () => ({ askAgent: vi.fn() }))

import { askAgent } from '../agent/model'
import { MODEL_FAILED } from '../agent/respond'
import { loadConformanceGraph, readConformanceJson } from '../test-helpers/conformance'
import { createDevProxy, createSpotterProxy, EMPTY_QUERY, PROCESSING_FAILED } from './index'
import type { Page } from '../graph/schema'

const graph = loadConformanceGraph()
const manifest = readConformanceJson<object[]>('manifest.json')
const llm = { apiKey: 'test' }

function makeReqRes(body: object) {
  const req = { body }
  const jsonFn = vi.fn()
  const res = { json: jsonFn, status: vi.fn().mockReturnThis() }
  return { req, res, jsonFn }
}

async function ask(body: object, options: Partial<Parameters<typeof createSpotterProxy>[0]> = {}) {
  const onAnalytics = vi.fn()
  const { req, res, jsonFn } = makeReqRes(body)
  await createSpotterProxy({ config: graph, llm, onAnalytics, ...options })(req, res)
  return { response: jsonFn.mock.calls[0][0], event: onAnalytics.mock.calls[0][0] }
}

const question = { query: 'billing', url: 'https://app.com/projects' }

const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

describe('createSpotterProxy', () => {
  beforeEach(() => vi.clearAllMocks())

  it('navigates on a go decision and logs the page', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'go', page: '/settings/billing' })
    const { response, event } = await ask(question)
    expect(response).toMatchObject({ type: 'navigate', path: '/settings/billing' })
    expect(event).toMatchObject({ responseType: 'navigate', routePath: '/settings/billing', latencyMs: expect.any(Number) })
  })

  it('runs an action the page implements and logs it', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'do', action: 'change_theme', args: { theme: 'dark' } })
    const { response, event } = await ask({ ...question, actions: manifest })
    expect(response).toEqual({ type: 'run', action: 'change_theme', args: { theme: 'dark' } })
    expect(event).toMatchObject({ responseType: 'run', actionName: 'change_theme' })
  })

  it('offers choices and logs what was offered', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'choose', message: 'Which?', choices: [{ type: 'go', page: '/settings/billing' }, { type: 'go', page: '/projects' }] })
    const { response, event } = await ask(question)
    expect(response.type).toBe('offer')
    expect(event.offered).toEqual([{ routePath: '/settings/billing' }, { routePath: '/projects' }])
  })

  it('passes each page and the request to routeFilter, and a rejected page cannot be reached', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'go', page: '/settings/billing' })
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
    expect(askAgent).not.toHaveBeenCalled()
    expect(event).toMatchObject({ responseType: 'error', error: 'session lookup failed' })
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('session lookup failed'))
  })

  it('tells the developer to re-run analyze for a pre-release config', async () => {
    const { response, event } = await ask(question, { config: { version: '1', routes: [], actions: [] } })
    expect(response).toEqual({ type: 'error', message: PROCESSING_FAILED })
    expect(event.error).toContain('Re-run `spotter-sdk analyze`')
  })

  it('answers with MODEL_FAILED and logs the cause when the model call fails', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'failed', error: '401 bad key' })
    const { response, event } = await ask(question)
    expect(response).toEqual({ type: 'error', message: MODEL_FAILED })
    expect(event).toMatchObject({ responseType: 'error', error: '401 bad key' })
  })

  it('returns an error for a config path that does not exist', async () => {
    const { response, event } = await ask(question, { config: '/nonexistent/spotter.config.json' })
    expect(response).toEqual({ type: 'error', message: PROCESSING_FAILED })
    expect(event.error).toBeTruthy()
  })

  it('treats a query or url that is not a string as empty', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'say', message: 'hi' })
    const { event } = await ask({ query: 'billing', url: 42 })
    expect(event.url).toBe('')
    const { response } = await ask({ query: ['billing'], url: question.url })
    expect(response).toEqual({ type: 'answer', message: EMPTY_QUERY })
  })

  it('cuts the query and url to 2000 code points', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'say', message: 'hi' })
    const { event } = await ask({ query: 'q'.repeat(2500), url: 'https://app.com/' + 'u'.repeat(2500) })
    expect(event.query).toHaveLength(2000)
    expect(event.url).toHaveLength(2000)
    expect(vi.mocked(askAgent).mock.calls[0][1].message).toHaveLength(2000)
  })

  it('answers an empty query without calling the model', async () => {
    const { response } = await ask({ query: ' \n\t ', url: question.url })
    expect(response).toEqual({ type: 'answer', message: EMPTY_QUERY })
    expect(askAgent).not.toHaveBeenCalled()
  })

  it('logs role only when it is a string, cut to 100 characters', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'say', message: 'hi' })
    expect((await ask({ ...question, role: 'r'.repeat(150) })).event.role).toHaveLength(100)
    expect((await ask({ ...question, role: { admin: true } })).event).not.toHaveProperty('role')
  })

  it('reads a config path once', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'say', message: 'hi' })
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
    vi.mocked(askAgent).mockResolvedValue({ type: 'say', message: 'hi' })
    const onDebug = vi.fn()
    const { req, res, jsonFn } = makeReqRes(question)
    await createDevProxy({ config: graph, llm, onDebug })(req, res)
    expect(onDebug).toHaveBeenCalledTimes(1)
    expect(jsonFn).toHaveBeenCalledWith({ type: 'answer', message: 'hi' })
  })

  it('the public proxy ignores onDebug', async () => {
    vi.mocked(askAgent).mockResolvedValue({ type: 'say', message: 'hi' })
    const onDebug = vi.fn()
    await ask(question, { onDebug } as object)
    expect(onDebug).not.toHaveBeenCalled()
  })
})
