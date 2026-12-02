import { describe, it, expect } from 'vitest'
import { breadcrumb } from './steps'
import { buildView } from './view'
import type { Graph } from '../graph/schema'

describe('breadcrumb', () => {
  it('ends on a graph that was not parsed and has a parent cycle', () => {
    const graph: Graph = { version: '1', surfaces: [], actions: [], pages: [{ path: '/a', parent: '/b' }, { path: '/b', parent: '/a' }] }
    const view = buildView(graph, { url: 'https://a.com/x' })
    expect(breadcrumb(view, view.graph.pages[0])).toEqual(['A', 'B', 'A'])
  })
})
