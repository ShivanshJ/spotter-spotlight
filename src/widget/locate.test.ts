import { describe, it, expect, beforeEach } from 'vitest'
import { locate, locateAll, isValidSelector, selectorForElement } from './locate'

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
      <label for="threshold">Threshold</label><input id="threshold" type="number">
      <textarea id="notes" placeholder="Notes"></textarea>
      <span id="email-label">Email</span><input id="email" type="email" aria-labelledby="email-label">
      <label><input id="notify" type="checkbox"> Notify me</label>
      <label for="start">Start date</label><input id="start" type="date">
      <label for="tier-pro">Pro</label><input id="tier-pro" type="radio" name="tier">
      <div id="tier-free" role="radio" aria-checked="false">Free</div>
      <label for="alerts">Enable alerts</label><button id="alerts" role="switch" aria-checked="false"></button>
      <button id="dark" role="switch" aria-checked="true">Dark mode</button>
      <label for="plan">Plan</label><button id="plan" role="combobox">Select a plan</button>
      <label for="region">Region</label><div id="region" role="combobox">US East</div>
      <span id="role-label">Team role</span><button id="team-role" role="combobox" aria-labelledby="role-label">Viewer</button>`
  })

  it('names a number field by the label pointing at it', () => {
    expect(locate('role=spinbutton[name="Threshold"]')?.id).toBe('threshold')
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

  it('locates a date input as a textbox by its label', () => {
    expect(locate('role=textbox[name="Start date"]')?.id).toBe('start')
  })

  it('locates native and ARIA radio controls', () => {
    expect(locate('role=radio[name="Pro"]')?.id).toBe('tier-pro')
    expect(locate('role=radio[name="Free"]')?.id).toBe('tier-free')
  })

  it('locates role="switch" controls by label or text content', () => {
    expect(locate('role=switch[name="Enable alerts"]')?.id).toBe('alerts')
    expect(locate('role=switch[name="Dark mode"]')?.id).toBe('dark')
  })

  it('locates role="combobox" controls by label[for] and aria-labelledby', () => {
    expect(locate('role=combobox[name="Plan"]')?.id).toBe('plan')
    expect(locate('role=combobox[name="Region"]')?.id).toBe('region')
    expect(locate('role=combobox[name="Team role"]')?.id).toBe('team-role')
  })
})

describe('locateAll and selectorForElement', () => {
  it('returns all matching elements for duplicate labels and rejects ambiguous role selectors', () => {
    document.body.innerHTML = `
      <button id="first">Save</button>
      <button id="second">Save</button>
      <button>Save</button>`
    expect(locateAll('role=button[name="Save"]')).toHaveLength(3)
    expect(selectorForElement(document.getElementById('first')!)).toBe('#first')
    const anonymous = document.querySelectorAll('button')[2]!
    expect(selectorForElement(anonymous)).toBeNull()
  })

  it('builds a role selector when unique and falls back to #id for unnamed controls', () => {
    document.body.innerHTML = `
      <button id="add-rule">Add Rule</button>
      <button id="avatar-btn"><svg></svg></button>
      <div role="radio" aria-checked="false">Dark</div>`
    expect(selectorForElement(document.getElementById('add-rule')!)).toBe('role=button[name="Add Rule"]')
    expect(selectorForElement(document.getElementById('avatar-btn')!)).toBe('#avatar-btn')
    const radio = document.querySelector<HTMLElement>('[role="radio"]')!
    expect(selectorForElement(radio)).toBe('role=radio[name="Dark"]')
  })
})
