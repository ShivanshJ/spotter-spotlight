import { describe, it, expect, vi } from 'vitest'
import { recordLLM } from './debug'

function fakeClient(create: (params: unknown) => Promise<unknown>) {
  return { baseURL: 'https://api.example.com/v1', chat: { completions: { create } } } as any
}

const params = { model: 'm', messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'hi' }] }

describe('recordLLM', () => {
  it('captures prompt, request, host and response', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: '{"type":"general"}' } }] })
    const { client, snapshot } = recordLLM(fakeClient(create))
    await client.chat.completions.create(params as any)
    expect(snapshot()).toEqual({ host: 'api.example.com', prompt: 'SYS', request: params, response: '{"type":"general"}' })
  })

  it('captures the error and rethrows', async () => {
    const { client, snapshot } = recordLLM(fakeClient(() => Promise.reject(new Error('401 bad key'))))
    await expect(client.chat.completions.create(params as any)).rejects.toThrow('401')
    expect(snapshot().error).toContain('401 bad key')
  })

  it('keeps baseURL visible so provider detection still works', () => {
    const { client } = recordLLM(fakeClient(vi.fn()))
    expect((client as any).baseURL).toBe('https://api.example.com/v1')
  })
})
