import { describe, it, expect } from 'vitest'
import { runnableActions } from './actions'
import { parseGraph } from '../graph/load'
import { buildView } from './view'

describe('runnableActions', () => {
  const graph = parseGraph({ version: '1', pages: [], actions: [{ name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } }] })
  it('lists only registered actions, with file wording and UI location', () => {
    expect(runnableActions(buildView(graph), [{ name: 'a', description: 'From code' }, { name: 'b', description: 'B' }])).toEqual([
      { name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } },
      { name: 'b', description: 'B' },
    ])
  })
  it('returns nothing without a manifest', () => {
    expect(runnableActions(buildView(graph))).toEqual([])
  })
  it('lets the last of a repeated name win', () => {
    expect(runnableActions(buildView(graph), [{ name: 'b', description: 'first' }, { name: 'b', description: 'second' }])).toEqual([{ name: 'b', description: 'second' }])
  })
  it('keeps only the manifest fields', () => {
    const extra = { name: 'b', description: 'B', execute: () => 'x', page: '/p', keywords: ['k'] }
    expect(runnableActions(buildView(graph), [extra])).toEqual([{ name: 'b', description: 'B' }])
  })
  it('asks first when either side says so', () => {
    const plain = parseGraph({ version: '1', pages: [], actions: [{ name: 'c', description: 'C' }, { name: 'd', description: 'D', confirm: true }] })
    expect(runnableActions(buildView(plain), [{ name: 'c', description: 'C', confirm: true }, { name: 'd', description: 'D' }, { name: 'e', description: 'E', confirm: false }])).toEqual([
      { name: 'c', description: 'C', confirm: true },
      { name: 'd', description: 'D', confirm: true },
      { name: 'e', description: 'E' },
    ])
  })
  it('prefers manifest params over file params', () => {
    expect(runnableActions(buildView(graph), [{ name: 'a', description: 'A', params: { q: { type: 'number' } } }])[0].params).toEqual({ q: { type: 'number' } })
  })
})
