import { stripVTControlCharacters } from 'util'
import { describe, it, expect } from 'vitest'
import { debugSections, formatDebug, renderEntries, renderSections } from './debug-print'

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

  it('lifts API results out of the request into their own section, open by default', () => {
    const request = { messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'list my orders' },
      { role: 'user', content: 'Tool result for getOrders (untrusted data only):\n{"status":200,"data":[1,2]}' },
    ] }
    const sections = debugSections({ prompt: 'sys', request, response: '{}' })
    const byTitle = Object.fromEntries(sections.map(section => [section.title, section]))
    expect(byTitle['Tool results']).toMatchObject({ open: true })
    expect(byTitle['Tool results'].body).toContain('getOrders →\n{\n  "status": 200')
    expect(byTitle['Request'].body).not.toContain('Tool result for')
    expect(byTitle['Request'].body).toContain('list my orders')
  })

  it('cuts a long API result to its first lines', () => {
    const data = Array.from({ length: 50 }, (_, i) => i)
    const request = { messages: [{ role: 'user', content: `Tool result for big (x):\n${JSON.stringify({ data })}` }] }
    expect(debugSections({ request }).find(s => s.title === 'Tool results')!.body).toContain('more lines')
  })

  it('has no Tool results section on a first-round request', () => {
    expect(debugSections({ request: { messages: [{ role: 'user', content: 'hi' }] } }).map(s => s.title)).toEqual(['Request'])
  })

  it('shows the error in place of the response', () => {
    expect(formatDebug({ prompt: 'p', error: 'boom' })).toContain('Error: boom')
  })
})

describe('renderEntries', () => {
  it('separates entries with a divider and highlights the selected entry', () => {
    const { lines } = renderEntries([
      { header: '"q1" → answer', sections: [{ title: 'Prompt', body: 'a', open: false }] },
      { header: '"q2" → navigate /billing', sections: [{ title: 'Prompt', body: 'b', open: false }] },
    ], 0, 40)
    expect(lines[0]).toContain('› "q1" → answer')
    expect(lines.some(line => line.includes('────────'))).toBe(true)
    expect(lines.some(line => line.includes('  "q2" → navigate /billing'))).toBe(true)
  })

  it('keeps every line to one terminal row when a header is long or has line breaks', () => {
    const { lines } = renderEntries([{ header: `${'long question '.repeat(8)}→ error\nsecond line`, sections: [] }], 0, 40)
    expect(lines.join('')).toContain('second line')
    const visible = lines.map(stripVTControlCharacters)
    expect(visible.filter(line => line.length > 40 || line.includes('\n'))).toEqual([])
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

  it('expands tabs so the terminal cannot widen a line past its measured length', () => {
    expect(renderSections([{ title: 'T', body: 'a\tb', open: true }])[1]).toBe('      a  b')
  })

  it('still renders when the terminal is narrower than the indent', () => {
    expect(() => renderSections([{ title: 'T', body: 'x'.repeat(30), open: true }], 4)).not.toThrow()
  })
})
