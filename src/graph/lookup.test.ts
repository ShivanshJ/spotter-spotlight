import { describe, it, expect } from 'vitest'
import { findControlTo, findElement, isClickable, openerOf, selectorOf, surfacesOn, titleOf } from './lookup'
import { parseGraph } from './load'
import { readConformanceJson } from '../test-helpers/conformance'

const graph = parseGraph(readConformanceJson('graph.json'))
const page = (path: string) => graph.pages.find(p => p.path === path) ?? { path }

describe('titleOf', () => {
  it('uses the title, else the last static segment in words, else Home', () => {
    expect(titleOf({ path: '/x', title: 'Billing' })).toBe('Billing')
    expect(titleOf({ path: '/settings/display-options' })).toBe('Display options')
    expect(titleOf({ path: '/projects/:projectId' })).toBe('Projects')
    expect(titleOf({ path: '/' })).toBe('Home')
  })
})

describe('selectorOf and isClickable', () => {
  it('defaults to a role selector and escapes quotes', () => {
    expect(selectorOf({ id: 'a', label: 'Say "hi"', role: 'button' })).toBe('role=button[name="Say \\"hi\\""]')
    expect(selectorOf({ id: 'a', label: 'X', selector: '#x' })).toBe('#x')
    expect(selectorOf({ id: 'a', label: 'X' })).toBeUndefined()
  })
  it('clicks tabs, links, navigators, openers and revealers only', () => {
    expect(isClickable({ id: 'a', label: 'A', role: 'tab' })).toBe(true)
    expect(isClickable({ id: 'a', label: 'A', role: 'button', reveals: true })).toBe(true)
    expect(isClickable({ id: 'a', label: 'A', role: 'button', opens: 'menu' })).toBe(true)
    expect(isClickable({ id: 'a', label: 'A', role: 'menuitem', to: '/x' })).toBe(true)
    expect(isClickable({ id: 'a', label: 'Delete', role: 'button' })).toBe(false)
  })
})

describe('surfaces', () => {
  it('puts unopened surfaces everywhere and opened ones where their opener is', () => {
    expect(surfacesOn({ graph, page: page('/projects') }).map(s => s.id)).toEqual(['app_shell', 'account_menu'])
    const noShell = { ...graph, surfaces: graph.surfaces.map(s => (s.id === 'app_shell' ? { ...s, on: ['/settings'] } : s)) }
    expect(surfacesOn({ graph: noShell, page: page('/projects') }).map(s => s.id)).toEqual([])
  })
  it('matches on patterns', () => {
    const scoped = { ...graph, surfaces: [{ id: 's', on: ['/settings/*'], elements: [] }] }
    expect(surfacesOn({ graph: scoped, page: page('/settings/billing') }).map(s => s.id)).toEqual(['s'])
  })
  it('finds elements on the page first, then in present surfaces, with the opener', () => {
    expect(findElement({ graph, page: page('/settings/billing') }, 'change_plan')).toEqual({ element: graph.pages[1].elements![0] })
    const item = findControlTo({ graph, page: page('/projects') }, '/settings/billing')!
    expect(item.element.id).toBe('billing_item')
    expect(item.surface!.id).toBe('account_menu')
    expect(openerOf({ graph, page: page('/projects') }, 'account_menu')!.id).toBe('account')
  })
})
