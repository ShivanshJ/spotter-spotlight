import { describe, it, expect, beforeEach } from 'vitest'
import { locate, isValidSelector } from './locate'

beforeEach(() => {
  document.body.innerHTML = `
    <button id="a">Upgrade plan</button>
    <div role="button" id="b"><svg></svg> Delete rule</div>
    <button id="c" aria-label="Close dialog">X</button>
    <div role="menuitem" id="d">Rename</div>
    <button id="e" data-testid="save">Save changes</button>
    <button id="f">Upgrade plan now</button>`
})

describe('locate', () => {
  it('never matches a partial name', () => {
    expect(locate('role=button[name="Plan"]')).toBeNull()
    expect(locate('role=button[name="Upgrade"]')).toBeNull()
  })

  it('finds buttons by their exact visible text, ignoring case', () => {
    expect(locate('role=button[name="Upgrade plan"]')?.id).toBe('a')
    expect(locate('role=button[name="upgrade PLAN now"]')?.id).toBe('f')
  })

  it('matches role="button" elements and trims icons from the name', () => {
    expect(locate('role=button[name="Delete rule"]')?.id).toBe('b')
  })

  it('uses aria-label as the accessible name', () => {
    expect(locate('role=button[name="Close dialog"]')?.id).toBe('c')
  })

  it('finds other roles', () => {
    expect(locate('role=menuitem[name="Rename"]')?.id).toBe('d')
  })

  it('still accepts CSS selectors', () => {
    expect(locate('[data-testid="save"]')?.id).toBe('e')
  })

  it('returns null when nothing matches or the selector is invalid', () => {
    expect(locate('role=button[name="Nope"]')).toBeNull()
    expect(locate('[[bad')).toBeNull()
    expect(isValidSelector('role=tab[name="Members"]')).toBe(true)
  })
})

describe('locate fields', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <label>Name <input id="name"></label>
      <label for="threshold">Threshold</label><input id="threshold" type="number">
      <label>Metric <select id="metric"><option>CPU</option><option>Memory</option></select></label>
      <textarea id="notes" placeholder="Notes"></textarea>
      <span id="email-label">Email</span><input id="email" type="email" aria-labelledby="email-label">
      <label><input id="notify" type="checkbox"> Notify me</label>`
  })

  it('names a text field by its wrapping label', () => {
    expect(locate('role=textbox[name="Name"]')?.id).toBe('name')
  })

  it('names a number field by the label pointing at it', () => {
    expect(locate('role=spinbutton[name="Threshold"]')?.id).toBe('threshold')
  })

  it('leaves the options out of a select inside its label', () => {
    expect(locate('role=combobox[name="Metric"]')?.id).toBe('metric')
  })

  it('names a field with no label by its placeholder', () => {
    expect(locate('role=textbox[name="Notes"]')?.id).toBe('notes')
  })

  it('names a field by aria-labelledby', () => {
    expect(locate('role=textbox[name="Email"]')?.id).toBe('email')
  })

  it('names a checkbox by the label text after it', () => {
    expect(locate('role=checkbox[name="Notify me"]')?.id).toBe('notify')
  })
})
