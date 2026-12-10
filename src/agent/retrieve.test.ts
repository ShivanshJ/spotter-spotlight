import { describe, it, expect } from 'vitest'
import { parseGraph } from '../graph/load'
import { loadConformanceGraph, readConformanceJson } from '../test-helpers/conformance'
import { runnableActions } from './actions'
import { buildMapSlice, buildSiteMap, retrieveGraphSlice, serializeMapSlice } from './retrieve'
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
        { id: 'dark_theme', label: 'Dark', role: 'button', description: 'Set the application theme to dark', selector: '#dark-theme' },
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

const noisyAppGraph = parseGraph({
  version: '1',
  pages: [
    {
      path: '/rules',
      title: 'Rules',
      description: 'Manage all your rules and create new ones here.',
      keywords: ['manage policies', 'add rule'],
      elements: [{ id: 'create_policy_cta', label: 'Add Rule', role: 'button', description: 'Create a new rule' }],
    },
    {
      path: '/d-2',
      title: 'Google Docs Clone',
      description: 'View and edit documents',
      elements: [
        { id: 'file_button', label: 'File', role: 'button' },
        { id: 'doc_tabs_add', label: 'doc-tabs-add', role: 'button' },
      ],
    },
    {
      path: '/puzzle',
      title: 'Tangram Fox Puzzle',
      description: 'Drag puzzle pieces',
      elements: [{ id: 'scatter_pieces_button', label: 'Scatter Pieces', role: 'button' }],
    },
  ],
  surfaces: [
    {
      id: 'policy_repositories_editor',
      description: 'Side panel for policy details and actions',
      on: ['/rules'],
      elements: [
        { id: 'write_button', label: 'Write', role: 'button', description: 'Switch to write mode in the Markdown editor' },
        { id: 'preview_button', label: 'Preview', role: 'button', description: 'Switch to preview mode in the Markdown editor' },
      ],
    },
    {
      id: 'repo_selector',
      description: 'Sidebar navigation for managing policies and rules',
      source: { file: 'app/components/sidebar/Sidebar.tsx' },
      on: ['/rules', '/d-2'],
      elements: [
        { id: 'user_profile_button', label: 'user-profile-button', role: 'button', opens: 'user_dropdown' },
        { id: 'visual_button', label: 'Visual', role: 'button', description: 'Switch to visual mode' },
        { id: 'source_button', label: 'Source', role: 'button', description: 'Switch to source mode' },
        { id: 'select_all_button', label: 'Select all', role: 'button' },
      ],
    },
    {
      id: 'user_dropdown',
      description: 'Left navigation for policies and user settings',
      source: { file: 'app/components/sidebar/Sidebar.tsx' },
      elements: [
        { id: 'dark_button', label: 'Dark', role: 'button', selector: 'role=button[name="Dark"]' },
        { id: 'light_button', label: 'Light', role: 'button' },
        { id: 'logout_button', label: 'Logout', role: 'button' },
      ],
    },
    {
      id: 'navbar_ui',
      description: 'Top navigation for app sections and user actions',
      on: ['/rules'],
      elements: [
        { id: 'dark_button', label: 'Dark', role: 'button' },
        { id: 'mining_started_button', label: 'Mining Started', role: 'button' },
      ],
    },
  ],
  actions: [
    {
      name: 'update_policy',
      description: 'Enable or disable a policy',
      run: 'request',
      request: { method: 'PATCH', url: '/api/policies/{policy_id}' },
      params: { policy_id: { type: 'string' }, enabled: { type: 'boolean' } },
      required: ['policy_id', 'enabled'],
    },
  ],
})

describe('retrieveGraphSlice (pruned JSON sub-graph)', () => {
  it('prunes unrelated pages, controls, actions, selectors, and source metadata while keeping parent and opener surfaces', () => {
    const view = buildView(noisyAppGraph, { url: 'https://app.com/rules' })
    const slice = retrieveGraphSlice(view, runnableActions(view), ['switch to dark mode'])

    expect(slice).toEqual({
      pages: [],
      surfaces: [
        {
          id: 'repo_selector',
          description: 'Sidebar navigation for managing policies and rules',
          on: ['/rules', '/d-2'],
          elements: [{ id: 'user_profile_button', label: 'user-profile-button', role: 'button', opens: 'user_dropdown' }],
        },
        {
          id: 'user_dropdown',
          description: 'Left navigation for policies and user settings',
          elements: [{ id: 'dark_button', label: 'Dark', role: 'button' }],
        },
        {
          id: 'navbar_ui',
          description: 'Top navigation for app sections and user actions',
          on: ['/rules'],
          elements: [{ id: 'dark_button', label: 'Dark', role: 'button' }],
        },
      ],
      actions: [],
      current: { path: '/rules', title: 'Rules', surfaces: ['repo_selector', 'navbar_ui'] },
    })
    const serialized = serializeMapSlice(slice!)
    expect(serialized).not.toContain('/puzzle')
    expect(serialized).not.toContain('update_policy')
    expect(serialized).not.toContain('"selector":')
    expect(serialized).not.toContain('Sidebar.tsx')
  })

  it('prunes weak partial page matches like Google Docs Clone when a strong page match exists', () => {
    const view = buildView(noisyAppGraph, { url: 'https://app.com/rules' })
    const slice = retrieveGraphSlice(view, runnableActions(view), ['add rule'])

    expect(slice?.pages.map(p => p.path)).toEqual(['/rules'])
    expect(slice?.pages[0].elements?.map(e => e.id)).toEqual(['create_policy_cta'])
  })

  it('returns matching page, control, app shell link edge, matching action, and trailing current', () => {
    const view = buildView(darkModeGraph, { url: 'https://app.com/dashboard' })
    const slice = retrieveGraphSlice(view, runnableActions(view), ['Turn on dark mode'])

    expect(slice).toEqual({
      pages: [
        {
          path: '/settings/appearance',
          title: 'Appearance',
          description: 'Choose the application theme',
          parent: '/settings',
          elements: [
            {
              id: 'dark_theme',
              label: 'Dark',
              role: 'button',
              description: 'Set the application theme to dark',
            },
          ],
        },
      ],
      surfaces: [
        {
          id: 'app_shell',
          description: 'Global navigation sidebar',
          everyPage: true,
          elements: [{ id: 'settings_link', label: 'Settings', role: 'link', to: '/settings' }],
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
      current: { path: '/dashboard', title: 'Dashboard', surfaces: ['app_shell'] },
    })
  })

  it('retrieves controls beyond the 40-control cap', () => {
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
    const slice = retrieveGraphSlice(view, runnableActions(view), ['dark mode'])

    expect(slice?.pages).toHaveLength(1)
    expect(slice?.pages[0].elements?.map(e => e.id)).toEqual(['dark_theme'])
  })

  it('includes opener chains for opened surfaces when routing from another page', () => {
    const graph = loadConformanceGraph()
    const view = buildView(graph, { url: 'https://app.com/projects' })
    const manifest = readConformanceJson<ActionManifest[]>('manifest.json')
    const slice = retrieveGraphSlice(view, runnableActions(view, manifest), ['billing'])

    expect(slice?.pages.map(p => p.path)).toEqual(['/settings/billing', '/settings'])
    expect(slice?.surfaces).toEqual([
      {
        id: 'app_shell',
        description: 'Sidebar',
        everyPage: true,
        elements: [{ id: 'account', label: 'Account', role: 'button', opens: 'account_menu' }],
      },
      {
        id: 'account_menu',
        elements: [{ id: 'billing_item', label: 'Billing', role: 'menuitem', to: '/settings/billing' }],
      },
    ])
  })

  it('includes owning page when a matched surface is not present on the current page', () => {
    const graph = parseGraph({
      version: '1',
      pages: [
        { path: '/settings/billing', title: 'Billing' },
        { path: '/metrics', title: 'Metrics' },
        { path: '/ultrawatch', title: 'Ultrawatch' },
      ],
      surfaces: [
        {
          id: 'left_nav',
          description: 'Left navigation for metrics and alert rules',
          on: ['/metrics', '/ultrawatch'],
          elements: [{ id: 'add_rule_button', label: 'Add Rule', role: 'button', opens: 'rule_dialog', reveals: true }],
        },
        {
          id: 'rule_dialog',
          description: 'New alert rule dialog',
          elements: [{ id: 'threshold_input', label: 'Threshold', role: 'spinbutton' }],
        },
      ],
    })
    const view = buildView(graph, { url: 'https://app.com/settings/billing' })
    const slice = retrieveGraphSlice(view, runnableActions(view), ['threshold'])

    expect(slice?.pages.map(p => p.path)).toEqual(['/metrics', '/ultrawatch'])
    expect(slice?.surfaces.map(s => s.id)).toEqual(['left_nav', 'rule_dialog'])
  })

  it('includes page-level dialog opener control when a matched control lives in a page-opened dialog', () => {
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
    const slice = retrieveGraphSlice(view, runnableActions(view), ['threshold'])

    expect(slice?.pages).toEqual([
      {
        path: '/alerts',
        title: 'Alerts',
        elements: [{ id: 'open_rule', label: 'Add rule', role: 'button', opens: 'rule_dialog' }],
      },
    ])
    expect(slice?.surfaces.map(s => s.id)).toEqual(['app_shell', 'rule_dialog'])
  })

  it('returns null when nothing matches the query', () => {
    const view = buildView(darkModeGraph, { url: 'https://app.com/dashboard' })
    expect(retrieveGraphSlice(view, runnableActions(view), ['what is the weather in paris'])).toBeNull()
    expect(retrieveGraphSlice(view, runnableActions(view), ['where do I go'])).toBeNull()
  })
})

describe('buildSiteMap', () => {
  it('outlines pages, shared surfaces and runnable actions without controls', () => {
    const view = buildView(loadConformanceGraph(), { url: 'https://app.com/projects', allow: p => !p.path.startsWith('/settings') })
    const lines = buildSiteMap(view, runnableActions(view)).split('\n')
    expect(lines).toEqual(expect.arrayContaining(['- /projects: Projects', '- app_shell: Sidebar', 'Actions: log_out']))
    expect(lines.join()).not.toMatch(/billing|projects_link/)
  })
})

describe('buildMapSlice', () => {
  it('falls back to a compact index (no inline controls) on 0 hits with a page-independent prefix before current', () => {
    const viewA = buildView(noisyAppGraph, { url: 'https://app.com/rules' })
    const viewB = buildView(noisyAppGraph, { url: 'https://app.com/puzzle' })
    const jsonA = serializeMapSlice(buildMapSlice(viewA, runnableActions(viewA), { query: 'hello there' }))
    const jsonB = serializeMapSlice(buildMapSlice(viewB, runnableActions(viewB), { query: 'hello there' }))

    expect(jsonA).not.toContain('scatter_pieces_button')
    expect(jsonA).toContain('"/rules"')
    expect(jsonA).toContain('"update_policy"')
    const marker = ',"current":'
    expect(jsonA.split(marker)[0]).toBe(jsonB.split(marker)[0])
  })

  it('falls back to the last user turn in history for short follow-ups', () => {
    const view = buildView(noisyAppGraph, { url: 'https://app.com/rules' })
    const slice = buildMapSlice(view, runnableActions(view), {
      query: 'yes do that',
      history: [
        { role: 'user', text: 'dark mode' },
        { role: 'assistant', text: 'Which one?' },
      ],
    })
    expect(slice.surfaces.some(s => s.id === 'user_dropdown')).toBe(true)
    expect(slice.pages).toEqual([])
  })

  it('retains all runnable actions and record_pages during multi-step tool observation turns', () => {
    const apiGraph = parseGraph({
      version: '1',
      pages: [
        { path: '/dashboard', title: 'Dashboard' },
        { path: '/projects/:projectId', title: 'Project', description: 'Project detail view' },
      ],
      actions: [
        {
          name: 'list_projects',
          description: 'List all projects',
          run: 'request',
          readOnly: true,
          request: { method: 'GET', url: '/api/projects' },
        },
        {
          name: 'get_project_metrics',
          description: 'Fetch metrics for one project',
          run: 'request',
          readOnly: true,
          request: { method: 'GET', url: '/api/projects/{id}/metrics' },
          params: { id: { type: 'string' } },
          required: ['id'],
        },
      ],
    })
    const view = buildView(apiGraph, { url: 'https://app.com/dashboard' })
    const slice = buildMapSlice(view, runnableActions(view), {
      query: 'status of Hindenburg',
      observations: [{ callId: 'call_1', action: 'list_projects', args: {}, ok: true, status: 200, data: [{ id: 'p1', name: 'Hindenburg' }] }],
    })
    expect(slice.actions.map(a => a.name)).toEqual(['list_projects', 'get_project_metrics'])
    expect(slice.record_pages?.map(p => p.path)).toEqual(['/projects/:projectId'])
  })

  it('never leaks hidden or filtered pages or unimplemented actions in either pruned or fallback slices', () => {
    const graph = loadConformanceGraph()
    const view = buildView(graph, { url: 'https://app.com/projects', allow: p => p.path !== '/settings/billing' })
    const pruned = serializeMapSlice(buildMapSlice(view, runnableActions(view), { query: 'billing' }))
    const fallback = serializeMapSlice(buildMapSlice(view, runnableActions(view), { query: 'hello there' }))

    expect(pruned).not.toContain('/settings/billing')
    expect(pruned).not.toContain('change_theme')
    expect(fallback).not.toContain('/settings/billing')
    expect(fallback).not.toContain('change_theme')
  })
})
