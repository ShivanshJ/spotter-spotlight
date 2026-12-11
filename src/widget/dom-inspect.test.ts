import { beforeEach, describe, expect, it } from 'vitest'
import { findControls } from './dom-inspect'

beforeEach(() => {
  document.body.innerHTML = `
    <button id="add" disabled title="Connect GitHub first">Add Rule</button>
    <div id="widget"><button>Add Rule (widget)</button></div>
    <section>Add Rule Add Rule ${'long text '.repeat(40)}<button>Save</button></section>
  `
})

describe('findControls', () => {
  it('returns matches as the page wrote them, so the model can read their state itself', () => {
    const found = findControls(document, 'add rule', document.getElementById('widget'))
    expect(found).toContain('<button id="add" disabled title="Connect GitHub first">Add Rule</button>')
    expect(found).not.toContain('widget')
  })

  it('says so when nothing matches', () => {
    expect(findControls(document, 'billing', null)).toBe('Nothing on the page matches "billing".')
  })
})
