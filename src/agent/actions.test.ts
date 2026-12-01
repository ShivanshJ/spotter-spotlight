import { describe, it, expect } from 'vitest'
import { runnableActions } from './actions'
import { parseGraph } from '../graph/load'

describe('runnableActions', () => {
  const graph = parseGraph({ version: '2', pages: [], actions: [{ name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } }] })
  it('lists only registered actions, with file wording and UI location', () => {
    expect(runnableActions(graph, [{ name: 'a', description: 'From code' }, { name: 'b', description: 'B' }])).toEqual([
      { name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } },
      { name: 'b', description: 'B' },
    ])
  })
  it('returns nothing without a manifest', () => {
    expect(runnableActions(graph)).toEqual([])
  })
})
