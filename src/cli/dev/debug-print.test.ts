import { describe, it, expect } from 'vitest'
import { formatDebug, renderEntries, renderSections } from './debug-print'

describe('formatDebug', () => {
  it('prints Prompt, Request, Response and Widget Reply sections with indented bodies', () => {
    const out = formatDebug({
      prompt: 'line1\nline2',
      request: { model: 'm' },
      host: 'h.com',
      response: '{}',
      reply: { type: 'answer', message: 'Hi' },
    })
    expect(out).toContain('▾ [1] Prompt\n      line1\n      line2')
    expect(out).toContain('"host": "h.com"')
    expect(out).toContain('▾ [3] Response\n      {}')
    expect(out).toContain('▾ [4] Widget Reply\n      {\n        "type": "answer"')
  })

  it('shows the error in place of the response', () => {
    expect(formatDebug({ prompt: 'p', error: 'boom' })).toContain('Error: boom')
  })
})

describe('renderEntries', () => {
  it('separates entries with a divider and highlights the selected entry', () => {
    const lines = renderEntries([
      { header: '"q1" → answer', sections: [{ title: 'Prompt', body: 'a', open: false }] },
      { header: '"q2" → navigate /billing', sections: [{ title: 'Prompt', body: 'b', open: false }] },
    ], 0, 40)
    expect(lines[0]).toContain('› "q1" → answer')
    expect(lines.some(line => line.includes('────────'))).toBe(true)
    expect(lines.some(line => line.includes('  "q2" → navigate /billing'))).toBe(true)
  })

  it('windows output to the given height so the selected entry stays visible', () => {
    const entries = ['q1', 'q2', 'q3'].map(header => ({ header, sections: [{ title: 'Prompt', body: 'a\nb\nc', open: true }] }))
    const lines = renderEntries(entries, 0, 40, 5)
    expect(lines).toHaveLength(5)
    expect(lines[0]).toContain('› q1')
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
