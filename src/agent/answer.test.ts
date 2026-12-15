import { describe, it, expect, vi } from 'vitest'
import { parseGraph } from '../graph/load'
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

function scriptedClient(...replies: object[]) {
  const { create, client } = fakeClient('')
  for (const reply of replies) {
    create.mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify(reply) } }], usage: { prompt_tokens: 10 } })
  }
  return { create, client }
}

function systemOf(create: ReturnType<typeof fakeClient>['create']): string {
  return create.mock.calls[0][0].messages[0].content
}

function userOf(create: ReturnType<typeof fakeClient>['create']): string {
  const messages = create.mock.calls[0][0].messages
  return messages[messages.length - 1].content
}

describe('answerMessage', () => {
  it('navigates to the page the model picked', async () => {
    const answer = await answerMessage(fakeClient(goBilling).client, graph, input)
    expect(answer.response.type).toBe('navigate')
    expect(answer).toMatchObject({ path: '/settings/billing', routePath: '/settings/billing' })
    expect(typeof answer.latencyMs).toBe('number')
  })
  it('lists matching manifest actions in the prompt', async () => {
    const { create, client } = fakeClient(goBilling)
    await answerMessage(client, graph, { query: 'change theme', url: 'https://app.com/projects', actions: manifest })
    expect(systemOf(create)).toContain('"name":"change_theme"')
  })
  it('leaves unimplemented actions out of the prompt', async () => {
    const { create, client } = fakeClient(goBilling)
    await answerMessage(client, graph, { query: 'change theme', url: 'https://app.com/projects' })
    expect(systemOf(create)).not.toContain('change_theme')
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
    expect(failed.model).toBe('gpt-4.1-mini')
    expect(failed.decision).toBeUndefined()
    expect(failed.usage).toBeUndefined()
  })
  it('sends a pruned JSON sub-graph in system with raw query in user message', async () => {
    const { create, client } = fakeClient(goBilling)
    await answerMessage(client, graph, { query: 'billing', url: 'https://app.com/projects' })
    const system = systemOf(create)
    expect(system).toContain('"/settings/billing"')
    expect(system).not.toContain('"/reports"')
    expect(system).not.toContain('"/alerts"')
    expect(system).toContain('"current":{"path":"/projects","title":"Projects","surfaces":["app_shell"]}')
    expect(userOf(create)).toBe('billing')
  })
  it('surfaces controls beyond the 40-control cap directly in the pruned JSON sub-graph', async () => {
    const denseGraph = parseGraph({
      version: '1',
      pages: [
        {
          path: '/settings/appearance',
          title: 'Appearance',
          elements: [
            ...Array.from({ length: 45 }, (_, i) => ({ id: `btn_${i}`, label: `Option ${i}`, role: 'button' })),
            { id: 'dark_theme', label: 'Dark mode', role: 'switch', description: 'Switch to dark theme' },
          ],
        },
      ],
    })
    const { create, client } = fakeClient('{"type":"go","page":"/settings/appearance","element":"dark_theme"}')
    await answerMessage(client, denseGraph, { query: 'turn on dark mode', url: 'https://app.com/settings/appearance' })
    const system = systemOf(create)
    expect(system).toContain('"id":"dark_theme"')
    expect(system).not.toContain('"id":"btn_0"')
    expect(userOf(create)).toBe('turn on dark mode')
  })
  it('falls back to a compact page/action index on 0 lexical hits with a page-independent prefix before current', async () => {
    const pages = Array.from({ length: 10 }, (_, i) => ({
      path: `/section-${i}`,
      title: `Section ${i}`,
      elements: [{ id: `s${i}_btn`, label: `Action ${i}`, role: 'button' }],
    }))
    const largeGraph = parseGraph({ version: '1', pages })
    const first = fakeClient('{"type":"off_topic"}')
    const second = fakeClient('{"type":"off_topic"}')
    await answerMessage(first.client, largeGraph, { query: 'what is the weather', url: 'https://app.com/section-0' })
    await answerMessage(second.client, largeGraph, { query: 'what is the weather', url: 'https://app.com/section-5' })

    const sys1 = systemOf(first.create)
    const sys2 = systemOf(second.create)
    expect(sys1).not.toContain('s0_btn')
    expect(sys1).toContain('"/section-0"')
    expect(sys1.split('\nUser is on:')[0]).toBe(sys2.split('\nUser is on:')[0])
  })
  it('falls back to the last user turn in history when a follow-up query has no lexical hits', async () => {
    const { create, client } = fakeClient(goBilling)
    await answerMessage(client, graph, {
      query: 'yes do that',
      url: 'https://app.com/projects',
      history: [
        { role: 'user', text: 'billing' },
        { role: 'assistant', text: 'Did you mean Billing?' },
      ],
    })
    const system = systemOf(create)
    expect(system).toContain('"/settings/billing"')
    expect(system).not.toContain('"/reports"')
  })
})

describe('searching the map', () => {
  const find = { type: 'search', query: 'dark mode' }
  const typo = { query: 'drak theem', url: 'https://app.com/projects' }

  it('searches the whole map in the words of the model, then answers', async () => {
    const { create, client } = scriptedClient(find, { type: 'go', page: '/settings/appearance', element: 'theme_toggle' })
    const answer = await answerMessage(client, graph, typo)
    expect(answer).toMatchObject({ response: { type: 'navigate' }, element: 'theme_toggle', usage: { promptTokens: 20 } })
    expect(systemOf(create)).not.toContain('theme_toggle')
    expect(create.mock.calls[1][0].messages.at(-1)?.content).toContain('"id":"theme_toggle"')
  })
  it('runs an API action it found by searching', async () => {
    const apiGraph = parseGraph({
      version: '1',
      pages: [{ path: '/policies', title: 'Policies' }],
      actions: [{ name: 'create_policy', description: 'Create a new policy', run: 'request', request: { method: 'POST', url: '/api/policies' }, params: { name: { type: 'string' } }, required: ['name'] }],
    })
    const create = { type: 'do', action: 'create_policy', args: { name: 'No secrets' } }
    const answer = await answerMessage(scriptedClient({ type: 'search', query: 'create policy' }, create).client, apiGraph, { query: 'crate polcy No secrets', url: 'https://app.com/policies' })
    expect(answer.response).toMatchObject({ type: 'call', calls: [{ method: 'POST', url: '/api/policies', body: { name: 'No secrets' } }] })
  })
  it('stops an off-topic question after one model call', async () => {
    const { create, client } = scriptedClient({ type: 'off_topic' })
    const answer = await answerMessage(client, graph, { ...typo, query: 'what is the weather' })
    expect(answer.response.type).toBe('unhandled')
    expect(create).toHaveBeenCalledTimes(1)
  })
  it('gives up after two searches', async () => {
    const { create, client } = scriptedClient(find, find, find)
    const answer = await answerMessage(client, graph, typo)
    expect(answer.response).toEqual({ type: 'answer', message: NOT_FOUND })
    expect(create).toHaveBeenCalledTimes(3)
    expect(create.mock.calls[2][0].messages.at(-1)?.content).toContain('Search limit reached')
  })
  it('never finds a page the filter rejects', async () => {
    const { create, client } = scriptedClient({ type: 'search', query: 'billing' }, { type: 'say', message: 'No.' })
    await answerMessage(client, graph, { ...typo, allow: page => page.path !== '/settings/billing' })
    expect(JSON.stringify(create.mock.calls)).not.toContain('/settings/billing')
  })
})

describe('a follow-up in an ongoing chat', () => {
  it('still sees the control asked for earlier when the latest words match something else', async () => {
    const chatGraph = parseGraph({
      version: '1',
      pages: [
        { path: '/viewer', title: 'Viewer', elements: [{ id: 'theme_toggle', label: 'Light mode', role: 'button' }] },
        { path: '/undo', title: 'Redo history', description: 'Review a change and its details' },
      ],
    })
    const { create, client } = fakeClient('{"type":"act","page":"/viewer","goal":"Turn on light mode","mode":"do"}')
    const answer = await answerMessage(client, chatGraph, {
      query: 'redo it, its not done',
      url: 'https://app.com/viewer',
      history: [
        { role: 'user', text: 'light mode' },
        { role: 'assistant', text: 'Here is the light mode toggle.\n[go to /viewer, point at "Light mode"]' },
      ],
    })
    expect(systemOf(create)).toContain('"id":"theme_toggle"')
    expect(answer.response).toMatchObject({ type: 'act', mode: 'do' })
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
  it('keeps the last 40 turns', () => {
    const turns = Array.from({ length: 42 }, (_, i) => ({ role: 'user' as const, text: String(i) }))
    const kept = parseHistory(turns)
    expect(kept).toHaveLength(40)
    expect(kept[0].text).toBe('2')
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
