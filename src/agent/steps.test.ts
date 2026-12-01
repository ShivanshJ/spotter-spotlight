import { describe, it, expect } from 'vitest'
import { breadcrumb, navigateReply } from './steps'
import { buildView } from './view'
import { parseGraph } from '../graph/load'

describe('steps', () => {
  it('stops the parent chain after 3 parents and the breadcrumb after 2', () => {
    const pages = ['/a', '/a/b', '/a/b/c', '/a/b/c/d', '/a/b/c/d/e'].map((path, i, all) => ({ path, ...(i ? { parent: all[i - 1] } : {}) }))
    const view = buildView(parseGraph({ version: '1', pages }), { url: 'https://a.com/x' })
    const target = view.graph.pages[4]
    expect(navigateReply(view, { page: target }).steps.map(s => s.path)).toEqual(['/a/b', '/a/b/c', '/a/b/c/d', '/a/b/c/d/e'])
    expect(breadcrumb(view, target)).toEqual(['C', 'D', 'E'])
  })

  it('skips controls with no way to locate them', () => {
    const view = buildView(parseGraph({ version: '1', pages: [{ path: '/a', elements: [{ id: 'x', label: 'X', to: '/b' }] }, { path: '/b' }] }), { url: 'https://a.com/a' })
    expect(navigateReply(view, { page: view.graph.pages[1] }).steps).toEqual([
      { selector: 'a[href="/b"]', description: 'Go to B', interactionType: 'click', path: '/b' },
    ])
  })

  it('ignores an element id that is not on the page', () => {
    const view = buildView(parseGraph({ version: '1', pages: [{ path: '/a' }] }), { url: 'https://a.com/x' })
    expect(navigateReply(view, { page: view.graph.pages[0], elementId: 'nope' }).steps).toHaveLength(1)
  })
})
