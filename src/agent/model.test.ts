import { describe, it, expect, vi } from 'vitest'
import { askAgent, MAX_TURNS } from './model'

function client(content: string | Error) {
  const create = vi.fn(async () => {
    if (content instanceof Error) throw content
    return { choices: [{ message: { content } }] }
  })
  return { create, client: { chat: { completions: { create } } } as never }
}

describe('askAgent', () => {
  it('sends the system prompt, the last turns and the message, and parses the decision', async () => {
    const { create, client: c } = client('{"type":"go","page":"/a"}')
    const history = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `t${i}` }) as const)
    const decision = await askAgent(c, { model: 'm', system: 'SYS', history, message: 'hi' })
    expect(decision).toEqual({ type: 'go', page: '/a' })
    const messages = (create.mock.calls[0] as unknown as [{ messages: { role: string; content: string }[] }])[0].messages
    expect(messages[0]).toEqual({ role: 'system', content: 'SYS' })
    expect(messages).toHaveLength(1 + MAX_TURNS + 1)
    expect(messages.at(-1)).toEqual({ role: 'user', content: 'hi' })
  })
  it('returns failed with the error when the call throws', async () => {
    const { client: c } = client(new Error('400 bad'))
    expect(await askAgent(c, { model: 'm', system: 'S', history: [], message: 'x' })).toEqual({ type: 'failed', error: '400 bad' })
  })
})
