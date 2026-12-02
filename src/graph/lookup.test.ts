import { describe, it, expect } from 'vitest'
import { findBySelector, findControlTo, findElement, isClickable, openedSurfaces, openerLocated, selectorOf, surfacesOn, titleOf } from './lookup'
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
    expect(selectorOf({ id: 'a', label: 'a\\b', role: 'button' })).toBe('role=button[name="a\\\\b"]')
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
    expect(openerLocated({ graph, page: page('/projects') }, 'account_menu')!.element.id).toBe('account')
  })
  it('finds a control by its selector, on the page or in a present surface', () => {
    expect(findBySelector({ graph, page: page('/alerts') }, 'role=button[name="Add rule"]')!.element.id).toBe('add_rule_button')
    expect(findBySelector({ graph, page: page('/alerts') }, 'role=button[name="Account"]')!.surface!.id).toBe('app_shell')
    expect(findBySelector({ graph, page: page('/projects') }, 'role=button[name="Add rule"]')).toBeNull()
  })
  it('does not match a param entry against a sibling page', () => {
    const scoped = { ...graph, surfaces: [{ id: 's', on: ['/projects/:projectId'], elements: [] }] }
    expect(surfacesOn({ graph: scoped, page: page('/projects/new'), pattern: '/projects/new' }).map(s => s.id)).toEqual([])
    expect(surfacesOn({ graph: scoped, page: page('/projects/:projectId') }).map(s => s.id)).toEqual(['s'])
  })
  it('lets on alone decide, so an opener does not pull in a surface with on', () => {
    const g = { ...graph, surfaces: [
      { id: 'shell', elements: [{ id: 'o', label: 'O', role: 'button', opens: 'menu' }] },
      { id: 'menu', on: ['/settings'], elements: [] },
    ] }
    expect(surfacesOn({ graph: g, page: page('/projects') }).map(s => s.id)).toEqual(['shell'])
  })
  it('uses a view-wide opened set for surfaces whose opener is not in the graph passed in', () => {
    const g = { ...graph, pages: [], surfaces: [{ id: 'menu', elements: [] }] }
    expect(surfacesOn({ graph: g, page: { path: '/x' } }).map(s => s.id)).toEqual(['menu'])
    expect(surfacesOn({ graph: g, page: { path: '/x' }, opened: new Set(['menu']) }).map(s => s.id)).toEqual([])
  })
  it('collects every opened surface id', () => {
    expect([...openedSurfaces(graph)]).toEqual(['account_menu'])
  })
  it('follows surfaces that open surfaces', () => {
    const g = { ...graph, surfaces: [
      { id: 'a', elements: [{ id: 'oa', label: 'A', role: 'button', opens: 'b' }] },
      { id: 'b', elements: [{ id: 'ob', label: 'B', role: 'button', opens: 'c' }] },
      { id: 'c', elements: [] },
    ] }
    expect(surfacesOn({ graph: g, page: { path: '/x' } }).map(s => s.id)).toEqual(['a', 'b', 'c'])
  })
  it('prefers the page element when ids collide', () => {
    const g = { ...graph, surfaces: [{ id: 's', elements: [{ id: 'dup', label: 'Surface', role: 'button' }] }] }
    const p = { path: '/x', elements: [{ id: 'dup', label: 'Page', role: 'button' }] }
    expect(findElement({ graph: g, page: p }, 'dup')!.element.label).toBe('Page')
  })
  it('finds an opener together with the surface it sits in', () => {
    const g = { ...graph, surfaces: [
      { id: 'shell', elements: [{ id: 'menu_button', label: 'Menu', role: 'button', opens: 'menu' }] },
      { id: 'menu', elements: [{ id: 'more', label: 'More', role: 'menuitem', opens: 'sub' }] },
      { id: 'sub', elements: [] },
    ] }
    const context = { graph: g, page: { path: '/x' } }
    expect(openerLocated(context, 'sub')!.surface!.id).toBe('menu')
    expect(openerLocated(context, 'shell')).toBeNull()
  })
  it('does not find an element that has no selector and no role', () => {
    const p = { path: '/x', elements: [{ id: 'bare', label: 'Bare' }, { id: 'ok', label: 'Ok', role: 'button' }] }
    expect(findElement({ graph, page: p }, 'bare')).toBeNull()
    expect(findElement({ graph, page: p }, 'ok')!.element.id).toBe('ok')
  })
  it('skips elements with no selector and no role', () => {
    const g = { ...graph, surfaces: [{ id: 's', elements: [{ id: 'bare', label: 'Bare', to: '/t', opens: 'm' }, { id: 'm', label: 'M', role: 'link', to: '/t' }] }, { id: 'm', elements: [] }] }
    const context = { graph: g, page: { path: '/x' } }
    expect(findControlTo(context, '/t')!.element.id).toBe('m')
    expect(openerLocated(context, 'm')).toBeNull()
  })
})
