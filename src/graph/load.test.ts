import { describe, it, expect } from 'vitest'
import { parseGraph } from './load'

describe('parseGraph', () => {
  it('parses v2 and fills defaults', () => {
    expect(parseGraph({ version: '2', pages: [{ path: '/' }] })).toEqual({ version: '2', pages: [{ path: '/' }], surfaces: [], actions: [] })
  })
  it('upgrades v1', () => {
    expect(parseGraph({ version: '1', routes: [{ path: '/a', description: 'A' }], actions: [] }).pages).toEqual([{ path: '/a', description: 'A' }])
  })
  it('rejects an unknown version', () => {
    expect(() => parseGraph({ version: '3', pages: [] })).toThrow('Unsupported graph version')
  })
  it('rejects a non-object', () => {
    expect(() => parseGraph(null)).toThrow('Unsupported graph version')
  })
  it('keeps unknown and x- fields', () => {
    const graph = parseGraph({ version: '2', 'x-team': 'a', pages: [{ path: '/', 'x-owner': 'b', elements: [{ id: 'e', label: 'E', 'x-k': 1 }] }] }) as Record<string, any>
    expect([graph['x-team'], graph.pages[0]['x-owner'], graph.pages[0].elements[0]['x-k']]).toEqual(['a', 'b', 1])
  })
})
