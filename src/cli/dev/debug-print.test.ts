import { describe, it, expect } from 'vitest'
import { formatDebug, renderSections } from './debug-print'

describe('formatDebug', () => {
  it('prints Prompt, Request and Response sections with indented bodies', () => {
    const out = formatDebug({ prompt: 'line1\nline2', request: { model: 'm' }, host: 'h.com', response: '{}' })
    expect(out).toContain('▾ [1] Prompt\n      line1\n      line2')
    expect(out).toContain('"host": "h.com"')
    expect(out).toContain('▾ [3] Response\n      {}')
  })

  it('shows the error in place of the response', () => {
    expect(formatDebug({ prompt: 'p', error: 'boom' })).toContain('Error: boom')
  })
})

describe('renderSections', () => {
  const sections = [{ title: 'Prompt', body: 'a\nb', open: false }, { title: 'Request', body: 'c', open: true }]

  it('shows only the heading of a closed section', () => {
    expect(renderSections(sections)[0]).toBe('    ▸ [1] Prompt')
  })

  it('shows the body of an open section', () => {
    expect(renderSections(sections).slice(1)).toEqual(['    ▾ [2] Request', '      c'])
  })

  it('wraps long lines to the given width', () => {
    expect(renderSections([{ title: 'T', body: 'x'.repeat(30), open: true }], 20).length).toBeGreaterThan(2)
  })
})
