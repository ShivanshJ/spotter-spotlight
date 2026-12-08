import { describe, it, expect, vi } from 'vitest'
import type { ChatClient } from '../llm/client'
import { loadConformanceGraph, readConformanceJson } from '../test-helpers/conformance'
import { answerMessage, parseHistory, parseManifest, parseObservations } from './answer'
import { NOT_FOUND } from './decide'
import type { ActionManifest } from './types'

function fakeClient(
  reply: string | Error,
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } },
) {
  const create = vi.fn<ChatClient['chat']['completions']['create']>(async () => {
    if (reply instanceof Error) throw reply
    return { choices: [{ message: { content: reply } }], ...(usage ? { usage } : {}) }
  })
  const client: ChatClient = { chat: { completions: { create } } }
  return { create, client }
}

const graph = loadConformanceGraph()
const manifest = readConformanceJson<ActionManifest[]>('manifest.json')
const goBilling = '{"type":"go","page":"/settings/billing"}'
const input = { query: 'billing', url: 'https://app.com/projects' }

function systemOf(create: ReturnType<typeof fakeClient>['create']): string {
  return create.mock.calls[0][0].messages[0].content
}

describe('answerMessage', () => {
  it('navigates to the page the model picked', async () => {
    const answer = await answerMessage(fakeClient(goBilling).client, graph, input)
    expect(answer.response.type).toBe('navigate')
    expect(answer).toMatchObject({ path: '/settings/billing', routePath: '/settings/billing' })
    expect(typeof answer.latencyMs).toBe('number')
  })
  it('lists the manifest actions in the prompt', async () => {
    const { create, client } = fakeClient(goBilling)
    await answerMessage(client, graph, { ...input, actions: manifest })
    expect(systemOf(create)).toContain('change_theme(')
  })
  it('leaves unimplemented actions out of the prompt', async () => {
    const { create, client } = fakeClient(goBilling)
    await answerMessage(client, graph, input)
    expect(systemOf(create)).not.toContain('change_theme(')
  })
  it('cannot reach a page the filter rejects', async () => {
    const allow = (page: { path: string }) => page.path !== '/settings/billing'
    const answer = await answerMessage(fakeClient(goBilling).client, graph, { ...input, allow })
    expect(answer.response).toEqual({ type: 'answer', message: NOT_FOUND })
  })
  it('passes observations as untrusted tool data on continuation turns', async () => {
    const { create, client } = fakeClient('{"type":"say","message":"Project Hindenburg is at risk."}')
    const observations = [{ callId: 'call_1', action: 'list_projects', args: {}, ok: true, status: 200, data: [{ id: 'p1', name: 'Project Hindenburg' }] }]
    const answer = await answerMessage(client, graph, { ...input, observations })
    expect(answer.response).toEqual({ type: 'answer', message: 'Project Hindenburg is at risk.' })
    const sent = create.mock.calls[0][0].messages
    expect(sent.some(m => m.content.includes('untrusted data only') && m.content.includes('Project Hindenburg'))).toBe(true)
  })
  it('surfaces model, token usage, and raw decision, and omits decision on failure', async () => {
    const ok = await answerMessage(
      fakeClient(goBilling, { prompt_tokens: 80, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40 } }).client,
      graph,
      { ...input, model: 'gpt-4.1-mini' },
    )
    expect(ok.model).toBe('gpt-4.1-mini')
    expect(ok.usage).toEqual({ promptTokens: 80, completionTokens: 10, cachedTokens: 40 })
    expect(ok.decision).toEqual({ type: 'go', page: '/settings/billing' })

    const failed = await answerMessage(fakeClient(new Error('500 boom')).client, graph, input)
    expect(failed.model).toBe('gpt-4o-mini')
    expect(failed.decision).toBeUndefined()
    expect(failed.usage).toBeUndefined()
  })
})

describe('parseObservations', () => {
  it('validates, caps count at 5, and truncates huge payloads', () => {
    const huge = { payload: 'x'.repeat(20_000) }
    const raw = [
      { callId: 'c1', action: 'list_projects', args: {}, ok: true, status: 200, data: huge },
      { callId: 123, action: 'bad' },
      ...Array.from({ length: 6 }, (_, i) => ({ callId: `c${i + 2}`, action: 'a', args: {}, ok: true, status: 200 })),
    ]
    const parsed = parseObservations(raw)
    expect(parsed).toHaveLength(5)
    expect(typeof parsed[0].data).toBe('string')
    expect((parsed[0].data as string).endsWith('...(truncated)')).toBe(true)
  })
})

describe('parseHistory', () => {
  it('drops malformed turns', () => {
    expect(parseHistory([{ role: 'user', text: 'a' }, { role: 'bot', text: 'b' }, null, { role: 'user' }])).toEqual([{ role: 'user', text: 'a' }])
  })
  it('returns nothing for a non-array', () => {
    expect(parseHistory('nope')).toEqual([])
  })
  it('cuts text to 2000 code points without splitting an emoji', () => {
    const [turn] = parseHistory([{ role: 'user', text: 'a'.repeat(1999) + '😀😀' }])
    expect(turn.text).toBe('a'.repeat(1999) + '😀')
  })
  it('keeps the last 6 turns', () => {
    const turns = Array.from({ length: 8 }, (_, i) => ({ role: 'user' as const, text: String(i) }))
    expect(parseHistory(turns).map(t => t.text)).toEqual(['2', '3', '4', '5', '6', '7'])
  })
  it('drops leading assistant turns', () => {
    const turns = [{ role: 'assistant', text: 'x' }, { role: 'user', text: 'y' }]
    expect(parseHistory(turns)).toEqual([{ role: 'user', text: 'y' }])
  })
})

describe('parseManifest', () => {
  it('drops items without a name or description', () => {
    expect(parseManifest([{ description: 'd' }, { name: 'a' }, { name: 'ok', description: 'd' }])).toEqual([{ name: 'ok', description: 'd' }])
  })
  it('strips fields the prompt does not use', () => {
    expect(parseManifest([{ name: 'ok', description: 'd', execute: 'x' }])).toEqual([{ name: 'ok', description: 'd' }])
  })
  it('rejects names that are not identifiers', () => {
    expect(parseManifest([{ name: 'Bad Name', description: 'd' }])).toEqual([])
  })
})
