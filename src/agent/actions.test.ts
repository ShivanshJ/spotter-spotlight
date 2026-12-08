import { describe, it, expect } from 'vitest'
import { pressTarget, runnableActions } from './actions'
import { parseGraph } from '../graph/load'
import { buildView } from './view'

describe('runnableActions', () => {
  const graph = parseGraph({ version: '1', pages: [], actions: [{ name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } }] })
  it('lists only registered actions, with file wording and UI location', () => {
    expect(runnableActions(buildView(graph), [{ name: 'a', description: 'From code' }, { name: 'b', description: 'B' }])).toEqual([
      { name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } },
      { name: 'b', description: 'B' },
    ])
  })
  it('returns nothing without a manifest', () => {
    expect(runnableActions(buildView(graph))).toEqual([])
  })
  it('lets the last of a repeated name win', () => {
    expect(runnableActions(buildView(graph), [{ name: 'b', description: 'first' }, { name: 'b', description: 'second' }])).toEqual([{ name: 'b', description: 'second' }])
  })
  it('keeps only the manifest fields', () => {
    const extra = { name: 'b', description: 'B', execute: () => 'x', page: '/p', keywords: ['k'] }
    expect(runnableActions(buildView(graph), [extra])).toEqual([{ name: 'b', description: 'B' }])
  })
  it('asks first when either side says so', () => {
    const plain = parseGraph({ version: '1', pages: [], actions: [{ name: 'c', description: 'C' }, { name: 'd', description: 'D', confirm: true }] })
    expect(runnableActions(buildView(plain), [{ name: 'c', description: 'C', confirm: true }, { name: 'd', description: 'D' }, { name: 'e', description: 'E', confirm: false }])).toEqual([
      { name: 'c', description: 'C', confirm: true },
      { name: 'd', description: 'D', confirm: true },
      { name: 'e', description: 'E' },
    ])
  })
  it('prefers manifest params over file params', () => {
    expect(runnableActions(buildView(graph), [{ name: 'a', description: 'A', params: { q: { type: 'number' } } }])[0].params).toEqual({ q: { type: 'number' } })
  })
})

describe('surfacePressTarget with duplicate control ids across surfaces', () => {
  const sharedThemeGraph = parseGraph({
    version: '1',
    pages: [
      { path: '/rules', title: 'Rules' },
      { path: '/integrations', title: 'Integrations' },
      { path: '/other', title: 'Other' },
    ],
    surfaces: [
      {
        id: 'sidebar',
        on: ['/rules', '/integrations'],
        elements: [{ id: 'dark_button', label: 'Dark', role: 'button' }],
      },
      {
        id: 'navbar_ui',
        on: ['/integrations'],
        elements: [{ id: 'dark_button', label: 'Dark', role: 'button' }],
      },
    ],
    actions: [
      { name: 'dark_mode', description: 'Switch to dark mode', element: 'dark_button', run: 'click' },
    ],
  })

  it('presses in place when only one holding surface is present on the current page', () => {
    const view = buildView(sharedThemeGraph, { url: 'https://app.com/rules' })
    const target = pressTarget(view, sharedThemeGraph.actions[0])
    expect(target?.located.surface?.id).toBe('sidebar')
    expect(target?.page).toBeUndefined()
    expect(runnableActions(view).map(a => a.name)).toEqual(['dark_mode'])
  })

  it('presses in place when multiple directly-present surfaces share the exact same selector', () => {
    const view = buildView(sharedThemeGraph, { url: 'https://app.com/integrations' })
    const target = pressTarget(view, sharedThemeGraph.actions[0])
    expect(target?.located.surface?.id).toBe('sidebar')
    expect(runnableActions(view).map(a => a.name)).toEqual(['dark_mode'])
  })

  it('is not runnable on a page where none of the holding surfaces are present', () => {
    const view = buildView(sharedThemeGraph, { url: 'https://app.com/other' })
    expect(pressTarget(view, sharedThemeGraph.actions[0])).toBeNull()
    expect(runnableActions(view)).toEqual([])
  })

  it('rejects duplicate ids on the same page when selectors differ', () => {
    const conflicting = parseGraph({
      version: '1',
      pages: [{ path: '/integrations', title: 'Integrations' }],
      surfaces: [
        { id: 'sidebar', on: ['/integrations'], elements: [{ id: 'action_btn', label: 'Save', role: 'button' }] },
        { id: 'navbar_ui', on: ['/integrations'], elements: [{ id: 'action_btn', label: 'Delete', role: 'button' }] },
      ],
      actions: [{ name: 'run_btn', description: 'Run', element: 'action_btn', run: 'click' }],
    })
    const view = buildView(conflicting, { url: 'https://app.com/integrations' })
    expect(pressTarget(view, conflicting.actions[0])).toBeNull()
  })

  it('rejects duplicate ids across opened surfaces on the same page even with identical labels', () => {
    const openedConflict = parseGraph({
      version: '1',
      pages: [
        {
          path: '/a',
          elements: [
            { id: 'open_one', label: 'One', role: 'button', opens: 'menu_one' },
            { id: 'open_two', label: 'Two', role: 'button', opens: 'menu_two' },
          ],
        },
      ],
      surfaces: [
        { id: 'menu_one', elements: [{ id: 'delete', label: 'Delete', role: 'menuitem' }] },
        { id: 'menu_two', elements: [{ id: 'delete', label: 'Delete', role: 'menuitem' }] },
      ],
      actions: [{ name: 'delete_item', description: 'Delete', element: 'delete', run: 'click' }],
    })
    const view = buildView(openedConflict, { url: 'https://app.com/a' })
    expect(pressTarget(view, openedConflict.actions[0])).toBeNull()
  })
})
