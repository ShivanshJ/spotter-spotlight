import { describe, it, expect } from 'vitest'
import { summarizeView } from './summary'
import { buildView } from './view'
import { parseGraph } from '../graph/load'

const view = (graph: unknown) => buildView(parseGraph(graph), {})

describe('summarizeView', () => {
  it('says (none) for no pages and no actions, and omits the app and shared sections', () => {
    expect(summarizeView(view({ version: '2', pages: [] }), [])).toBe('Pages:\n  (none)\n\nActions:\n  (none)')
  })

  it('caps controls at 20 per page', () => {
    const elements = Array.from({ length: 22 }, (_, i) => ({ id: `c${i}`, label: `C${i}`, role: 'button' }))
    const text = summarizeView(view({ version: '2', pages: [{ path: '/a', elements }] }), [])
    expect(text).toContain('c19 "C19" (button); +2 more')
    expect(text).not.toContain('c20 "C20"')
  })

  it('marks optional params, confirm and keywords on actions', () => {
    const text = summarizeView(view({ version: '2', pages: [] }), [
      { name: 'resend', description: 'Resend an invoice', params: { id: { type: 'string' }, note: {} }, required: ['id'], confirm: true, keywords: ['email'] },
    ])
    expect(text).toContain('  - resend(id: string, note?: string): Resend an invoice (also: email) [asks first]')
  })

  it('drops the arrow when a control links to a page outside the view', () => {
    const text = summarizeView(view({ version: '2', pages: [{ path: '/a', elements: [{ id: 'x', label: 'X', role: 'link', to: '/hidden' }] }, { path: '/hidden', hidden: true }] }), [])
    expect(text).toContain('x "X" (link)')
  })

  it('writes where a scoped surface appears', () => {
    const text = summarizeView(view({ version: '2', pages: [{ path: '/a' }], surfaces: [{ id: 's', on: ['/a', '/b'], elements: [{ id: 'y', label: 'Y' }] }] }), [])
    expect(text).toContain('  s (on /a, /b):\n      controls: y "Y" (element)')
  })
})
