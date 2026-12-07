import { describe, it, expect, vi, afterEach } from 'vitest'
import type { CallRequest } from '../agent/types'
import { executeCall, MAX_RESPONSE_CHARS, truncateData } from './request-runner'

function makeCall(overrides: Partial<CallRequest> = {}): CallRequest {
  return {
    id: 'call_1',
    action: 'list_projects',
    args: {},
    method: 'GET',
    url: '/api/projects',
    readOnly: true,
    ...overrides,
  }
}

function mockResponse(
  body: string,
  init: { ok?: boolean; status?: number; statusText?: string; contentType?: string } = {},
): Response {
  const { ok = true, status = 200, statusText = 'OK', contentType } = init
  return {
    ok,
    status,
    statusText,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? (contentType ?? null) : null) },
    text: () => Promise.resolve(body),
    json: () => Promise.resolve(JSON.parse(body)),
  } as unknown as Response
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('executeCall URL validation', () => {
  it.each([
    'https://evil.example/api/projects',
    'http://localhost/api/projects',
    '//evil.example/api/projects',
    'api/projects',
    '/\\evil.example',
    '',
  ])('rejects unsafe URL %s without calling fetch', async (url) => {
    const customFetch = vi.fn()
    const obs = await executeCall(makeCall({ url }), { fetch: customFetch })

    expect(customFetch).not.toHaveBeenCalled()
    expect(obs).toEqual({
      callId: 'call_1',
      action: 'list_projects',
      args: {},
      ok: false,
      status: 0,
      error: 'Invalid request URL',
    })
  })
})

describe('executeCall requests and responses', () => {
  it('sends GET with credentials include and parses JSON response', async () => {
    const customFetch = vi.fn().mockResolvedValue(mockResponse(JSON.stringify([{ id: 'p1', name: 'Hindenburg' }])))
    const obs = await executeCall(makeCall(), { fetch: customFetch })

    expect(customFetch).toHaveBeenCalledWith('/api/projects', {
      method: 'GET',
      credentials: 'include',
      headers: {},
    })
    expect(obs).toEqual({
      callId: 'call_1',
      action: 'list_projects',
      args: {},
      ok: true,
      status: 200,
      data: [{ id: 'p1', name: 'Hindenburg' }],
    })
  })

  it('resolves relative url against apiBaseUrl stripping trailing slashes', async () => {
    const customFetch = vi.fn().mockResolvedValue(mockResponse(JSON.stringify({ ok: true })))
    await executeCall(makeCall({ url: '/projects' }), {
      fetch: customFetch,
      apiBaseUrl: 'https://api.example.com/v1///',
    })

    expect(customFetch).toHaveBeenCalledWith('https://api.example.com/v1/projects', expect.any(Object))
  })

  it('sends JSON body and Content-Type header for write calls', async () => {
    const customFetch = vi.fn().mockResolvedValue(mockResponse(JSON.stringify({ theme: 'dark' })))
    const call = makeCall({
      action: 'set_theme',
      method: 'PATCH',
      url: '/api/preferences',
      readOnly: false,
      args: { theme: 'dark' },
      body: { theme: 'dark' },
      headers: { 'X-Client': 'spotter' },
    })

    const obs = await executeCall(call, { fetch: customFetch })

    expect(customFetch).toHaveBeenCalledWith('/api/preferences', {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'X-Client': 'spotter', 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'dark' }),
    })
    expect(obs.ok).toBe(true)
    expect(obs.data).toEqual({ theme: 'dark' })
  })

  it('falls back to plain text when response is not valid JSON', async () => {
    const customFetch = vi.fn().mockResolvedValue(mockResponse('Signed out successfully'))
    const obs = await executeCall(makeCall(), { fetch: customFetch })

    expect(obs.ok).toBe(true)
    expect(obs.data).toBe('Signed out successfully')
  })

  it('handles empty 204 responses without data', async () => {
    const customFetch = vi.fn().mockResolvedValue(mockResponse('', { status: 204 }))
    const obs = await executeCall(makeCall({ method: 'DELETE', readOnly: false }), { fetch: customFetch })

    expect(obs).toEqual({
      callId: 'call_1',
      action: 'list_projects',
      args: {},
      ok: true,
      status: 204,
    })
  })

  it('uses global fetch when options.fetch is omitted', async () => {
    const globalFetch = vi.fn().mockResolvedValue(mockResponse(JSON.stringify({ count: 3 })))
    vi.stubGlobal('fetch', globalFetch)

    const obs = await executeCall(makeCall())

    expect(globalFetch).toHaveBeenCalledWith('/api/projects', expect.objectContaining({ credentials: 'include' }))
    expect(obs.data).toEqual({ count: 3 })
  })
})

describe('executeCall error handling', () => {
  it('returns ok false with extracted message on HTTP error status', async () => {
    const customFetch = vi.fn().mockResolvedValue(
      mockResponse(JSON.stringify({ error: 'Project not found' }), { ok: false, status: 404, statusText: 'Not Found' })
    )
    const obs = await executeCall(makeCall(), { fetch: customFetch })

    expect(obs.ok).toBe(false)
    expect(obs.status).toBe(404)
    expect(obs.error).toBe('Project not found')
  })

  it('rejects 200 OK text/html SPA fallback responses cleanly without passing HTML as data', async () => {
    const html = '<!DOCTYPE html><html lang="en"><head><title>App</title></head><body></body></html>'
    const customFetch = vi.fn().mockResolvedValue(mockResponse(html, { contentType: 'text/html; charset=utf-8' }))
    const obs = await executeCall(makeCall({ url: '/api/policies' }), { fetch: customFetch })

    expect(obs).toEqual({
      callId: 'call_1',
      action: 'list_projects',
      args: {},
      ok: false,
      status: 200,
      error: 'Expected JSON from /api/policies, got HTML (SPA fallback). Set --api or app.apiBaseUrl.',
    })
  })

  it('rejects HTML document bodies even without a text/html content-type header', async () => {
    const customFetch = vi.fn().mockResolvedValue(mockResponse('  <html lang="en"><body>SPA</body></html>'))
    const obs = await executeCall(makeCall({ url: '/api/policies' }), { fetch: customFetch })

    expect(obs.ok).toBe(false)
    expect(obs.error).toContain('SPA fallback')
    expect(obs.data).toBeUndefined()
  })

  it('omits raw HTML body on HTTP error responses', async () => {
    const customFetch = vi.fn().mockResolvedValue(
      mockResponse('<!DOCTYPE html><html><body>Not Found</body></html>', {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        contentType: 'text/html',
      }),
    )
    const obs = await executeCall(makeCall(), { fetch: customFetch })

    expect(obs.ok).toBe(false)
    expect(obs.status).toBe(404)
    expect(obs.error).toBe('Not Found')
    expect(obs.data).toBeUndefined()
  })

  it('never throws on network failure', async () => {
    const customFetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    const obs = await executeCall(makeCall(), { fetch: customFetch })

    expect(obs).toEqual({
      callId: 'call_1',
      action: 'list_projects',
      args: {},
      ok: false,
      status: 0,
      error: 'Failed to fetch',
    })
  })
})

describe('truncateData', () => {
  it('truncates large arrays keeping leading items and remaining count marker', () => {
    const items = Array.from({ length: 400 }, (_, i) => ({
      id: `proj_${i}`,
      name: `Project Number ${i}`,
      description: 'A moderately long description for a B2B SaaS project record',
    }))

    const capped = truncateData(items) as unknown[]

    expect(Array.isArray(capped)).toBe(true)
    expect(capped.length).toBeLessThan(items.length)
    expect(capped[0]).toEqual(items[0])
    expect(String(capped.at(-1))).toMatch(/^\.\.\. \+\d+ more items$/)
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(MAX_RESPONSE_CHARS)
  })

  it('truncates large nested arrays inside an envelope object while preserving metadata', () => {
    const payload = {
      total: 400,
      page: 1,
      projects: Array.from({ length: 400 }, (_, i) => ({
        id: `proj_${i}`,
        name: `Project ${i}`,
        summary: 'Detailed summary text for project item',
      })),
    }

    const capped = truncateData(payload) as { total: number; page: number; projects: unknown[] }

    expect(capped.total).toBe(400)
    expect(capped.page).toBe(1)
    expect(Array.isArray(capped.projects)).toBe(true)
    expect(String(capped.projects.at(-1))).toMatch(/^\.\.\. \+\d+ more items$/)
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(MAX_RESPONSE_CHARS)
  })

  it('truncates huge strings within the 16_000 char budget', () => {
    const huge = 'x'.repeat(25_000)
    const capped = truncateData(huge) as string

    expect(typeof capped).toBe('string')
    expect(capped.endsWith('... (truncated)')).toBe(true)
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(MAX_RESPONSE_CHARS)
  })
})
