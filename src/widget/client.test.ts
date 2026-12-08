import { describe, it, expect, vi, afterEach } from 'vitest'
import { sendFlowEvent, sendQuery } from './client'
import type { AgentResponse } from '../agent/types'

afterEach(() => vi.restoreAllMocks())

describe('sendQuery', () => {
  it('POSTs to proxyUrl and returns parsed response', async () => {
    const mockResponse: AgentResponse = {
      type: 'navigate',
      message: 'Taking you to Foo',
      steps: [{ selector: '#foo', description: 'Click foo', interactionType: 'click', path: '/foo' }],
      path: '/foo',
      breadcrumb: ['Foo'],
    }

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    }))

    const result = await sendQuery('/api/spotter', {
      query: 'dark mode',
      url: 'https://app.com',
      sessionToken: 'tok123',
    })

    expect(fetch).toHaveBeenCalledWith('/api/spotter', expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }))
    expect(result).toEqual(mockResponse)
  })

  it('throws on non-ok response including error body detail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: () => Promise.resolve(JSON.stringify({ error: 'Invalid model name' })),
    }))
    await expect(sendQuery('/api/spotter', { query: 'test', url: 'https://app.com' }))
      .rejects.toThrow('Spotter request failed (400): Invalid model name')
  })

  it('throws a timeout message when the proxy request aborts', async () => {
    vi.stubGlobal('fetch', vi.fn((_url, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      })
    })))
    await expect(sendQuery('/api/spotter', { query: 'test', url: 'https://app.com' }, { timeoutMs: 20 }))
      .rejects.toThrow('Spotter request timed out. Please try again.')
  })
})

describe('sendFlowEvent', () => {
  it('POSTs JSON with keepalive and swallows network or sync errors', async () => {
    const customFetch = vi.fn().mockRejectedValueOnce(new Error('offline'))
    const payload = {
      type: 'flow' as const,
      event: 'flow_step_failed' as const,
      url: 'https://app.com/rules',
      stepIndex: 0,
      totalSteps: 1,
      selector: '#missing',
      reason: 'selector_not_found',
    }
    expect(() => sendFlowEvent('/api/spotter', payload, customFetch)).not.toThrow()
    expect(customFetch).toHaveBeenCalledWith('/api/spotter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    })

    const throwingFetch = vi.fn(() => { throw new Error('sync boom') })
    expect(() => sendFlowEvent('/api/spotter', payload, throwingFetch)).not.toThrow()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
})
