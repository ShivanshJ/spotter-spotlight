import { describe, it, expect } from 'vitest'
import { parseGraph } from '../graph/load'
import { loadConformanceGraph, readConformanceJson } from '../test-helpers/conformance'
import { runnableActions } from './actions'
import { formatGraphSlice, retrieveGraphSlice } from './retrieve'
import type { ActionManifest } from './types'
import { buildView } from './view'

const darkModeGraph = parseGraph({
  version: '1',
  pages: [
    { path: '/dashboard', title: 'Dashboard', description: 'Overview of your workspace' },
    { path: '/settings', title: 'Settings', description: 'Account settings hub' },
    {
      path: '/settings/appearance',
      title: 'Appearance',
      description: 'Choose the application theme',
      parent: '/settings',
      elements: [
        { id: 'light_theme', label: 'Light', role: 'button', description: 'Set the application theme to light' },
        { id: 'dark_theme', label: 'Dark', role: 'button', description: 'Set the application theme to dark' },
      ],
    },
  ],
  surfaces: [
    {
      id: 'app_shell',
      description: 'Global navigation sidebar',
      elements: [
        { id: 'dashboard_link', label: 'Dashboard', role: 'link', to: '/dashboard' },
        { id: 'settings_link', label: 'Settings', role: 'link', to: '/settings' },
      ],
    },
  ],
  actions: [
    {
      name: 'set_theme',
      description: 'Set the application theme',
      run: 'request',
      request: { method: 'PATCH', url: '/api/theme' },
      params: { theme: { type: 'string', enum: ['light', 'dark'], description: 'Target color theme' } },
      required: ['theme'],
    },
    {
      name: 'delete_workspace',
      description: 'Permanently delete the workspace',
      run: 'request',
      request: { method: 'DELETE', url: '/api/workspace' },
      confirm: true,
    },
  ],
})

describe('retrieveGraphSlice', () => {
  it('returns matching page, control, app shell route edge, route_from_current, and matching action', () => {
    const view = buildView(darkModeGraph, { url: 'https://app.com/dashboard' })
    const actions = runnableActions(view)
    const slice = retrieveGraphSlice(view, actions, 'Turn on dark mode')

    expect(slice).toEqual({
      matches: [
        {
          page: {
            path: '/settings/appearance',
            title: 'Appearance',
            description: 'Choose the application theme',
            parent: '/settings',
          },
          controls: [
            {
              id: 'dark_theme',
              label: 'Dark',
              role: 'button',
              description: 'Set the application theme to dark',
            },
          ],
          surfaces: [
            {
              id: 'app_shell',
              description: 'Global navigation sidebar',
              controls: [{ id: 'settings_link', label: 'Settings', role: 'link', to: '/settings' }],
            },
          ],
          route_from_current: [
            { label: 'Settings', to: '/settings' },
            { label: 'Appearance', to: '/settings/appearance' },
          ],
        },
      ],
      actions: [
        {
          name: 'set_theme',
          description: 'Set the application theme',
          run: 'request',
          readOnly: false,
          params: { theme: { type: 'string', enum: ['light', 'dark'], description: 'Target color theme' } },
          required: ['theme'],
        },
      ],
    })
  })

  it('retrieves controls beyond the 40-control summary cap', () => {
    const filler = Array.from({ length: 45 }, (_, i) => ({
      id: `item_${i}`,
      label: `Item ${i}`,
      role: 'button',
    }))
    const denseGraph = parseGraph({
      version: '1',
      pages: [
        {
          path: '/settings/appearance',
          title: 'Appearance',
          elements: [
            ...filler,
            { id: 'dark_theme', label: 'Dark mode', role: 'switch', description: 'Enable dark color scheme' },
          ],
        },
      ],
    })
    const view = buildView(denseGraph, { url: 'https://app.com/settings/appearance' })
    const slice = retrieveGraphSlice(view, runnableActions(view), 'dark mode')

    expect(slice.matches).toHaveLength(1)
    expect(slice.matches[0].controls.map(c => c.id)).toEqual(['dark_theme'])
    expect(slice.matches[0].route_from_current).toEqual([])
  })

  it('includes opener chains for opened surfaces when routing from another page', () => {
    const graph = loadConformanceGraph()
    const view = buildView(graph, { url: 'https://app.com/projects' })
    const manifest = readConformanceJson<ActionManifest[]>('manifest.json')
    const slice = retrieveGraphSlice(view, runnableActions(view, manifest), 'billing')

    expect(slice.matches[0].page.path).toBe('/settings/billing')
    expect(slice.matches[0].route_from_current).toEqual([
      { label: 'Account', opens: 'account_menu' },
      { label: 'Billing', to: '/settings/billing' },
    ])
    expect(slice.matches[0].surfaces).toEqual([
      {
        id: 'app_shell',
        description: 'Sidebar',
        controls: [{ id: 'account', label: 'Account', role: 'button', opens: 'account_menu' }],
      },
      {
        id: 'account_menu',
        controls: [{ id: 'billing_item', label: 'Billing', role: 'menuitem', to: '/settings/billing' }],
      },
    ])
  })

  it('attaches matched shared/opened surface controls on the current page without fanning out across all pages', () => {
    const graph = loadConformanceGraph()
    const view = buildView(graph, { url: 'https://app.com/settings' })
    const slice = retrieveGraphSlice(view, runnableActions(view), 'log out')

    expect(slice.actions.map(a => a.name)).toEqual(['log_out'])
    expect(slice.matches).toHaveLength(1)
    expect(slice.matches[0].page.path).toBe('/settings')
    expect(slice.matches[0].route_from_current).toEqual([])
    expect(slice.matches[0].surfaces).toEqual([
      {
        id: 'app_shell',
        description: 'Sidebar',
        controls: [{ id: 'account', label: 'Account', role: 'button', opens: 'account_menu' }],
      },
      {
        id: 'account_menu',
        controls: [{ id: 'log_out', label: 'Log out', role: 'menuitem' }],
      },
    ])
  })

  it('does not leak hidden or filtered pages, unseen links, or unrelated actions', () => {
    const graph = parseGraph({
      version: '1',
      pages: [
        { path: '/home', title: 'Home' },
        { path: '/admin', title: 'Admin billing', hidden: true },
        {
          path: '/settings/billing',
          title: 'Billing',
          elements: [
            { id: 'download_invoices', label: 'Download invoices', role: 'button' },
            { id: 'cancel_sub', label: 'Cancel subscription', role: 'button' },
          ],
        },
      ],
      surfaces: [
        {
          id: 'app_shell',
          elements: [
            { id: 'admin_link', label: 'Admin', role: 'link', to: '/admin' },
            { id: 'billing_link', label: 'Billing', role: 'link', to: '/settings/billing' },
          ],
        },
      ],
      actions: [
        { name: 'download_invoices', description: 'Download all invoices', page: '/settings/billing', element: 'download_invoices', run: 'click' },
        { name: 'cancel_subscription', description: 'Cancel your subscription', page: '/settings/billing', element: 'cancel_sub', run: 'click' },
      ],
    })
    const view = buildView(graph, { url: 'https://app.com/home', allow: p => p.path !== '/admin' })
    const slice = retrieveGraphSlice(view, runnableActions(view), 'download invoice')

    expect(slice.matches.map(m => m.page.path)).toEqual(['/settings/billing'])
    expect(slice.actions.map(a => a.name)).toEqual(['download_invoices'])
    expect(JSON.stringify(slice)).not.toContain('/admin')
  })

  it('finds multi-hop routes via link edges even when parent is not set', () => {
    const graph = parseGraph({
      version: '1',
      pages: [
        { path: '/dashboard', title: 'Dashboard' },
        {
          path: '/settings',
          title: 'Settings',
          elements: [{ id: 'appearance_tab', label: 'Appearance', role: 'tab', to: '/settings/appearance' }],
        },
        {
          path: '/settings/appearance',
          title: 'Appearance',
          elements: [{ id: 'dark_theme', label: 'Dark', role: 'button' }],
        },
      ],
      surfaces: [
        {
          id: 'app_shell',
          elements: [{ id: 'settings_link', label: 'Settings', role: 'link', to: '/settings' }],
        },
      ],
    })
    const view = buildView(graph, { url: 'https://app.com/dashboard' })
    const slice = retrieveGraphSlice(view, runnableActions(view), 'dark')

    expect(slice.matches[0].route_from_current).toEqual([
      { label: 'Settings', to: '/settings' },
      { label: 'Appearance', to: '/settings/appearance' },
    ])
  })

  it('includes page-level dialog opener control when a matched control lives in a page-opened dialog surface', () => {
    const graph = parseGraph({
      version: '1',
      pages: [
        { path: '/dashboard', title: 'Dashboard' },
        {
          path: '/alerts',
          title: 'Alerts',
          elements: [{ id: 'open_rule', label: 'Add rule', role: 'button', opens: 'rule_dialog' }],
        },
      ],
      surfaces: [
        {
          id: 'app_shell',
          elements: [{ id: 'alerts_link', label: 'Alerts', role: 'link', to: '/alerts' }],
        },
        {
          id: 'rule_dialog',
          description: 'New alert rule dialog',
          elements: [{ id: 'threshold_input', label: 'Threshold', role: 'spinbutton', description: 'Trigger threshold percent' }],
        },
      ],
    })
    const view = buildView(graph, { url: 'https://app.com/dashboard' })
    const slice = retrieveGraphSlice(view, runnableActions(view), 'threshold')

    expect(slice.matches).toHaveLength(1)
    expect(slice.matches[0].page.path).toBe('/alerts')
    expect(slice.matches[0].controls.map(c => c.id)).toEqual(['open_rule'])
    expect(slice.matches[0].surfaces).toEqual([
      {
        id: 'app_shell',
        controls: [{ id: 'alerts_link', label: 'Alerts', role: 'link', to: '/alerts' }],
      },
      {
        id: 'rule_dialog',
        description: 'New alert rule dialog',
        controls: [{ id: 'threshold_input', label: 'Threshold', role: 'spinbutton', description: 'Trigger threshold percent' }],
      },
    ])
  })

  it('normalizes plurals and returns an empty slice for unrelated or stop-word queries', () => {
    const view = buildView(darkModeGraph, { url: 'https://app.com/dashboard' })
    const actions = runnableActions(view)

    expect(retrieveGraphSlice(view, actions, 'what is the weather in paris')).toEqual({ matches: [], actions: [] })
    expect(retrieveGraphSlice(view, actions, 'where do I go')).toEqual({ matches: [], actions: [] })
    expect(formatGraphSlice({ matches: [], actions: [] })).toBe('')
  })
})
