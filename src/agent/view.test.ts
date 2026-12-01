import { describe, it, expect } from 'vitest'
import { buildView, pageContext } from './view'
import { parseGraph } from '../graph/load'
import { surfacesOn } from '../graph/lookup'

describe('buildView', () => {
  it('fills to on elements and drops to that cannot be filled', () => {
    const graph = parseGraph({
      version: '2',
      pages: [
        { path: '/projects/:id', elements: [{ id: 'gear', label: 'Settings', role: 'link', to: '/projects/:id/settings' }] },
        { path: '/projects/:id/settings' },
      ],
      surfaces: [{ id: 'shell', elements: [{ id: 'x', label: 'X', role: 'link', to: '/teams/:teamId' }] }],
    })
    const view = buildView(graph, { url: 'https://a.com/projects/7' })
    expect(view.graph.pages[0].elements![0].to).toBe('/projects/7/settings')
    expect(view.graph.surfaces[0].elements[0].to).toBeUndefined()
  })

  it('keeps a surface whose only opener is on a page the user cannot see out of every page', () => {
    const graph = parseGraph({
      version: '2',
      pages: [{ path: '/a' }, { path: '/paywall', hidden: true, elements: [{ id: 'up', label: 'Upgrade', role: 'button', opens: 'upsell' }] }],
      surfaces: [{ id: 'upsell', elements: [{ id: 'buy', label: 'Buy', role: 'button' }] }],
    })
    const view = buildView(graph, {})
    expect(view.opened.has('upsell')).toBe(true)
    expect(surfacesOn(pageContext(view, view.graph.pages[0])).map(s => s.id)).toEqual([])
  })

  it('gives a page context with its pattern', () => {
    const graph = parseGraph({ version: '2', pages: [{ path: '/p/:id' }] })
    const view = buildView(graph, { url: 'https://a.com/p/3' })
    expect(pageContext(view, view.graph.pages[0]).pattern).toBe('/p/:id')
  })
})
