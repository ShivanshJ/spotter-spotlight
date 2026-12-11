import { beforeEach, describe, expect, it } from 'vitest'
import { findControls } from './dom-inspect'

beforeEach(() => {
  document.body.innerHTML = `
    <button id="add" disabled title="Connect GitHub first">Add Rule</button>
    <button role="radio" aria-checked="true">Dark</button>
    <div id="widget"><button>Add Rule (widget)</button></div>
    <section>Add Rule Add Rule ${'long text '.repeat(40)}<button>Save</button></section>
  `
})

describe('findControls', () => {
  it('reports each match with its state and the reason a disabled control gives', () => {
    const found = findControls(document, 'add rule', document.getElementById('widget'))
    expect(found).toContain('<button> "Add Rule" disabled (Connect GitHub first)')
    expect(found).not.toContain('widget')
  })

  it('shows the checked state of a control', () => {
    expect(findControls(document, 'dark', null)).toContain('role=radio, aria-checked=true')
  })

  it('says so when nothing matches', () => {
    expect(findControls(document, 'billing', null)).toBe('Nothing on the page matches "billing".')
  })
})
