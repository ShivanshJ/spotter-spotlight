import { describe, it, expect, vi } from 'vitest'
import {
  completeJson,
  completeJsonWithUsage,
  createLLMClient,
  DEFAULT_LLM_TIMEOUT_MS,
  type ChatClient,
} from './client'

function fake(
  content: string | null,
  options?: { baseURL?: string; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } },
) {
  const create = vi.fn<ChatClient['chat']['completions']['create']>(async () => ({
    choices: [{ message: { content } }],
    ...(options?.usage ? { usage: options.usage } : {}),
  }))
  return { create, client: { baseURL: options?.baseURL, chat: { completions: { create } } } }
}

const messages = [{ role: 'user' as const, content: 'hi' }]

describe('completeJson', () => {
  it('asks for JSON mode and temperature 0', async () => {
    const { create, client } = fake('{"a":1}')
    await completeJson(client, { model: 'm', messages })
    expect(create).toHaveBeenCalledWith({ model: 'm', response_format: { type: 'json_object' }, temperature: 0, messages })
  })

  it('leaves JSON mode off on Anthropic', async () => {
    const { create, client } = fake('{"a":1}', { baseURL: 'https://api.anthropic.com/v1/' })
    await completeJson(client, { model: 'm', messages })
    expect(create).toHaveBeenCalledWith({ model: 'm', messages })
  })

  it('leaves JSON mode off for Claude models routed via OpenRouter', async () => {
    const { create, client } = fake('{"a":1}', { baseURL: 'https://openrouter.ai/api/v1' })
    await completeJson(client, { model: 'anthropic/claude-haiku-4.5', messages })
    expect(create).toHaveBeenCalledWith({ model: 'anthropic/claude-haiku-4.5', messages })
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

describe('completeJsonWithUsage', () => {
  it('captures prompt, completion, and cached tokens when returned', async () => {
    const { client } = fake('{"ok":true}', {
      usage: { prompt_tokens: 120, completion_tokens: 18, prompt_tokens_details: { cached_tokens: 64 } },
    })
    const result = await completeJsonWithUsage(client, { model: 'm', messages })
    expect(result).toEqual({
      data: { ok: true },
      usage: { promptTokens: 120, completionTokens: 18, cachedTokens: 64 },
    })
  })

  it('omits usage when the provider does not report token counts', async () => {
    const result = await completeJsonWithUsage(fake('{"ok":true}').client, { model: 'm', messages })
    expect(result).toEqual({ data: { ok: true } })
    expect(result).not.toHaveProperty('usage')
  })
})

describe('createLLMClient', () => {
  it('uses an injected client without requiring apiKey and preserves timeoutMs precedence', async () => {
    const { create, client } = fake('{"ok":true}', { baseURL: 'https://api.anthropic.com/v1/' })
    const wrapped = createLLMClient({ client: { ...client, timeoutMs: 7_500 } })
    expect(wrapped.timeoutMs).toBe(7_500)
    expect(wrapped.baseURL).toBe('https://api.anthropic.com/v1/')
    expect(await completeJson(wrapped, { model: 'm', messages })).toEqual({ ok: true })
    expect(create).toHaveBeenCalledTimes(1)

    expect(createLLMClient({ client, timeoutMs: 4_000 }).timeoutMs).toBe(4_000)
    expect(createLLMClient({ client }).timeoutMs).toBe(DEFAULT_LLM_TIMEOUT_MS)
  })
})
