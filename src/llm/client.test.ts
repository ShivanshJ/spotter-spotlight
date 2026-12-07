import { describe, it, expect, vi } from 'vitest'
import { completeJson, type ChatClient } from './client'

function fake(content: string | null, baseURL?: string) {
  const create = vi.fn<ChatClient['chat']['completions']['create']>(async () => ({ choices: [{ message: { content } }] }))
  return { create, client: { baseURL, chat: { completions: { create } } } }
}

const messages = [{ role: 'user' as const, content: 'hi' }]

describe('completeJson', () => {
  it('asks for JSON mode and temperature 0', async () => {
    const { create, client } = fake('{"a":1}')
    await completeJson(client, { model: 'm', messages })
    expect(create).toHaveBeenCalledWith({ model: 'm', response_format: { type: 'json_object' }, temperature: 0, messages })
  })

  it('leaves JSON mode off on Anthropic', async () => {
    const { create, client } = fake('{"a":1}', 'https://api.anthropic.com/v1/')
    await completeJson(client, { model: 'm', messages })
    expect(create).toHaveBeenCalledWith({ model: 'm', messages })
  })

  it('parses JSON wrapped in code fences or prose', async () => {
    expect(await completeJson(fake('```json\n{"a":1}\n```').client, { model: 'm', messages })).toEqual({ a: 1 })
    expect(await completeJson(fake('Sure! {"a":1} Hope that helps').client, { model: 'm', messages })).toEqual({ a: 1 })
  })

  it('throws when the content is not JSON', async () => {
    await expect(completeJson(fake('no json here').client, { model: 'm', messages })).rejects.toThrow(/did not return JSON/)
  })

  it('throws on empty content', async () => {
    await expect(completeJson(fake(null).client, { model: 'm', messages })).rejects.toThrow('empty response from the model')
  })

  it('throws LLMTimeoutError when the model does not respond before timeoutMs', async () => {
    const create = vi.fn<ChatClient['chat']['completions']['create']>(() => new Promise(() => {}))
    const client: ChatClient = { chat: { completions: { create } } }
    await expect(completeJson(client, { model: 'm', messages, timeoutMs: 25 })).rejects.toMatchObject({
      name: 'LLMTimeoutError',
      timedOut: true,
    })
  })
})
