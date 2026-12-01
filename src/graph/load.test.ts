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
    expect(() => parseGraph({ version: '3', pages: [] })).toThrow()
  })
})
