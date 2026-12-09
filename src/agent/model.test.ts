import { describe, it, expect, vi } from 'vitest'
import type { ChatClient } from '../llm/client'
import { NOT_FOUND } from './decide'
import { askAgent, askAgentDetailed } from './model'

function fakeClient(reply: string | null | Error) {
  const create = vi.fn<ChatClient['chat']['completions']['create']>(async () => {
    if (reply instanceof Error) throw reply
    return { choices: [{ message: { content: reply } }] }
  })
  const client: ChatClient = { chat: { completions: { create } } }
  return { create, client }
}

const request = { model: 'm', system: 'SYS', history: [], message: 'hi' }

describe('askAgent', () => {
  it('sends the system prompt, the history in order and the message, in JSON mode', async () => {
    const { create, client } = fakeClient('{"type":"go","page":"/a"}')
    const history = [{ role: 'user', text: 'one' }, { role: 'assistant', text: 'two' }] as const
    const decision = await askAgent(client, { ...request, history: [...history] })
    expect(decision).toEqual({ type: 'go', page: '/a' })
    expect(create).toHaveBeenCalledWith({
      model: 'm',
      response_format: { type: 'json_object' },
      temperature: 0,
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'one' },
        { role: 'assistant', content: 'two' },
        { role: 'user', content: 'hi' },
      ],
    })
  })
  it('prepends per-turn context to the current user message without altering system or history', async () => {
    const { create, client } = fakeClient('{"type":"go","page":"/a"}')
    await askAgent(client, { ...request, context: 'SLICE' })
    expect(create).toHaveBeenCalledWith({
      model: 'm',
      response_format: { type: 'json_object' },
      temperature: 0,
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'SLICE\n\nUser request:\nhi' },
      ],
    })
  })
  it('fails with the message when the call throws', async () => {
    expect(await askAgent(fakeClient(new Error('400 bad')).client, request)).toEqual({ type: 'failed', error: '400 bad' })
  })
  it('captures HTTP status and timeout flags on failures', async () => {
    const bad = Object.assign(new Error('400 Invalid request'), { status: 400 })
    expect(await askAgent(fakeClient(bad).client, request)).toEqual({ type: 'failed', error: '400 Invalid request', status: 400 })
    const slow: ChatClient = { chat: { completions: { create: () => new Promise(() => {}) } } }
    expect(await askAgent(slow, { ...request, timeoutMs: 20 })).toMatchObject({ type: 'failed', timedOut: true })
  })
  it('fails on empty content', async () => {
    expect(await askAgent(fakeClient('').client, request)).toEqual({ type: 'failed', error: 'empty response from the model' })
  })
  it('fails with the parse error on non-JSON content', async () => {
    expect(await askAgent(fakeClient('no json').client, request)).toEqual({ type: 'failed', error: 'the model did not return JSON' })
  })
  it('keeps the message of a go, trimmed, and ignores a blank one', async () => {
    const reply = (message: string) => fakeClient(JSON.stringify({ type: 'go', page: '/a', message })).client
    expect([await askAgent(reply('  Here.  '), request), await askAgent(reply('  '), request)])
      .toEqual([{ type: 'go', page: '/a', message: 'Here.' }, { type: 'go', page: '/a' }])
  })
  it('turns JSON of the wrong shape into not found, not a failure', async () => {
    expect(await askAgent(fakeClient('{"foo":1}').client, request)).toEqual({ type: 'say', message: NOT_FOUND })
  })
})

describe('askAgentDetailed', () => {
  it('returns parsed decision alongside token usage when reported', async () => {
    const create = vi.fn<ChatClient['chat']['completions']['create']>(async () => ({
      choices: [{ message: { content: '{"type":"go","page":"/a"}' } }],
      usage: { prompt_tokens: 90, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 30 } },
    }))
    const client: ChatClient = { chat: { completions: { create } } }
    expect(await askAgentDetailed(client, request)).toEqual({
      decision: { type: 'go', page: '/a' },
      usage: { promptTokens: 90, completionTokens: 12, cachedTokens: 30 },
    })
  })
})
