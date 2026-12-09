import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { runnableActions } from '../../agent/actions'
import { buildMapSlice } from '../../agent/retrieve'
import { buildView } from '../../agent/view'
import type { Graph } from '../../graph/schema'
import { previewPathFor, renderMapPreview, writeMapPreview } from './preview'

const META = {
  configPath: '/workspace/app/spotter.config.json',
  generatedAt: '2026-12-07T21:48:00.000Z',
}

function healthyGraph(): Graph {
  return {
    version: '1',
    app: { name: 'Acme Console', description: 'Manage projects and billing' },
    surfaces: [
      {
        id: 'app_shell',
        description: 'Top navigation bar',
        on: ['/', '/projects', '/projects/:id'],
        elements: [
          {
            id: 'nav_projects',
            label: 'Projects Nav',
            role: 'link',
            selector: 'role=link[name="Projects Nav"]',
            to: '/projects',
          },
          {
            id: 'open_cmd',
            label: 'Quick Command',
            role: 'button',
            selector: 'role=button[name="Quick Command"]',
            opens: 'command_modal',
          },
        ],
      },
      {
        id: 'command_modal',
        description: 'Command palette dialog',
        elements: [
          {
            id: 'reveal_shortcuts',
            label: 'Keyboard Shortcuts',
            role: 'button',
            selector: 'role=button[name="Keyboard Shortcuts"]',
            reveals: true,
          },
        ],
      },
    ],
    pages: [
      {
        path: '/',
        title: 'Home',
        description: 'Workspace overview and quick start.',
        keywords: ['dashboard', 'overview'],
        elements: [
          {
            id: 'new_project',
            label: 'New Project',
            role: 'button',
            selector: 'role=button[name="New Project"]',
          },
        ],
      },
      {
        path: '/projects',
        title: 'Projects',
        description: 'Browse and filter all active projects.',
        keywords: ['repos', 'workspaces'],
        elements: [],
      },
      {
        path: '/projects/:id',
        title: 'Project Detail',
        description: 'Inspect deployments and settings for a single project.',
        parent: '/projects',
        elements: [
          {
            id: 'deploy_btn',
            label: 'Deploy Now',
            role: 'button',
            selector: 'role=button[name="Deploy Now"]',
          },
        ],
      },
      {
        path: '/cli/metrics',
        title: 'CLI Metrics',
        description: 'Internal CLI metrics view.',
        hidden: true,
        hiddenReason: 'name looks internal (/cli)',
      },
    ],
    actions: [
      {
        name: 'list_projects',
        description: 'List active projects in the workspace.',
        run: 'request',
        readOnly: true,
        returns: 'Array of project summaries',
        params: {
          status: { type: 'string', enum: ['active', 'archived'], description: 'Filter by status' },
          limit: { type: 'number' },
        },
        required: ['status'],
        request: { method: 'GET', url: '/api/projects' },
      },
      {
        name: 'delete_project',
        description: 'Permanently delete a project.',
        run: 'request',
        confirm: true,
        params: { id: { type: 'string', description: 'Project ID' } },
        required: ['id'],
        request: { method: 'DELETE', url: '/api/projects/:id', after: '/projects' },
      },
      {
        name: 'trigger_deploy',
        description: 'Trigger a manual deployment.',
        run: 'click',
        page: '/projects/:id',
        element: 'deploy_btn',
      },
      {
        name: 'create_project_form',
        description: 'Create a project via form.',
        run: 'form',
        page: '/',
        element: 'new_project',
        params: { name: { type: 'string', element: 'project_name_input' } },
        required: ['name'],
      },
    ],
  }
}

describe('previewPathFor', () => {
  it('maps default spotter.config.json to spotter-preview.html in the same directory', () => {
    expect(previewPathFor('/repo/spotter.config.json')).toBe('/repo/spotter-preview.html')
  })

  it('maps relative spotter.config.json to spotter-preview.html', () => {
    expect(previewPathFor('spotter.config.json')).toBe('spotter-preview.html')
  })

  it('maps custom .json config paths to .preview.html', () => {
    expect(previewPathFor('/tmp/foo.json')).toBe('/tmp/foo.preview.html')
    expect(previewPathFor('/tmp/webui.config.json')).toBe('/tmp/webui.config.preview.html')
  })

  it('appends .preview.html when output path does not end with .json', () => {
    expect(previewPathFor('/tmp/spotter.cfg')).toBe('/tmp/spotter.cfg.preview.html')
  })
})

describe('renderMapPreview', () => {
  it('renders KPI counts and estimated prompt tokens matching runtime summary', () => {
    const graph = healthyGraph()
    const html = renderMapPreview(graph, META)
    const view = buildView(graph)
    const expectedChars = JSON.stringify(buildMapSlice(view, runnableActions(view), { query: '' })).length
    const expectedTokens = Math.ceil(expectedChars / 4)

    expect(html).toContain('Acme Console')
    expect(html).toContain('<div class="tile-label">Visible Pages</div><div class="tile-value">3</div>')
    expect(html).toContain('<div class="tile-label">Hidden Pages</div><div class="tile-value">1</div>')
    expect(html).toContain('<div class="tile-label">Surfaces</div><div class="tile-value">2</div>')
    expect(html).toContain('<div class="tile-label">Read APIs</div><div class="tile-value">1</div>')
    expect(html).toContain('<div class="tile-label">Write APIs</div><div class="tile-value">1</div>')
    expect(html).toContain(`~${expectedTokens.toLocaleString('en-US')}`)
    expect(html).toContain(`${expectedChars.toLocaleString('en-US')} chars`)
  })

  it('renders zero script tags and zero external CDN links', () => {
    const html = renderMapPreview(healthyGraph(), META)

    expect(html).not.toMatch(/<script\b/i)
    expect(html).not.toMatch(/https?:\/\//i)
  })

  it('renders Read/Write API badges, confirm/after badges, params, returns, and UI actions', () => {
    const html = renderMapPreview(healthyGraph(), META)

    expect(html).toContain('[read]')
    expect(html).toContain('[write]')
    expect(html).toContain('[click]')
    expect(html).toContain('[form]')
    expect(html).toContain('GET')
    expect(html).toContain('DELETE')
    expect(html).toContain('/api/projects')
    expect(html).toContain('/api/projects/:id')
    expect(html).toContain('badge-warn">confirm</span>')
    expect(html).toContain('after: /projects')
    expect(html).toContain('Array of project summaries')
    expect(html).toContain('&quot;active&quot; | &quot;archived&quot;')
    expect(html).toContain('badge-req">required</span>')
    expect(html).toContain('project_name_input')
  })

  it('renders route hierarchy tree with nesting and dynamic route badges', () => {
    const html = renderMapPreview(healthyGraph(), META)

    expect(html).toContain('Route Hierarchy')
    expect(html).toContain('<ul class="tree tree-root">')
    expect(html).toContain('/projects/:id')
    expect(html).toContain('badge-info">dynamic</span>')
  })

  it('handles cyclic parent references without infinite recursion', () => {
    const graph: Graph = {
      version: '1',
      surfaces: [],
      actions: [],
      pages: [
        { path: '/alpha', title: 'Alpha', description: 'Alpha workspace view.', parent: '/beta' },
        { path: '/beta', title: 'Beta', description: 'Beta workspace view.', parent: '/alpha' },
      ],
    }
    const html = renderMapPreview(graph, META)

    expect(html).toContain('/alpha')
    expect(html).toContain('/beta')
  })

  it('renders page cards, shared surfaces, controls tables, and hidden pages list', () => {
    const html = renderMapPreview(healthyGraph(), META)

    expect(html).toContain('dashboard')
    expect(html).toContain('nav_projects')
    expect(html).toContain('to: /projects')
    expect(html).toContain('opens: command_modal')
    expect(html).toContain('reveals')
    expect(html).toContain('surface')
    expect(html).toContain('app_shell')
    expect(html).toContain('opened by control')
    expect(html).toContain('/cli/metrics')
    expect(html).toContain('name looks internal (/cli)')
  })

  it('omits Map Health Warnings banner when graph has no issues', () => {
    const html = renderMapPreview(healthyGraph(), META)

    expect(html).not.toContain('Map Health Warnings')
  })

  it('detects placeholder descriptions, duplicate labels, and roleless non-interactive elements', () => {
    const graph: Graph = {
      version: '1',
      surfaces: [
        {
          id: 'shell',
          elements: [
            { id: 'save_nav', label: 'Save', role: 'button', selector: 'role=button[name="Save"]' },
            { id: 'mystery_box', label: 'Status Badge', selector: '[data-testid="status"]' },
          ],
        },
      ],
      pages: [
        {
          path: '/billing',
          title: 'Billing',
          description: 'Billing page',
          elements: [
            { id: 'save_billing', label: 'save', role: 'button', selector: 'role=button[name="save"]' },
            { id: 'go_home', label: 'Back Home', to: '/' },
          ],
        },
      ],
      actions: [],
    }

    const html = renderMapPreview(graph, META)

    expect(html).toContain('Map Health Warnings (3)')
    expect(html).toContain('1 visible page with placeholder description')
    expect(html).toContain('/billing')
    expect(html).toContain('1 duplicate control label across visible pages and surfaces')
    expect(html).toContain('&quot;save&quot; (×2)')
    expect(html).toContain('1 non-interactive element with no role')
    expect(html).toContain('surface shell#mystery_box')
    expect(html).not.toContain('/billing#go_home')
  })

  it('escapes HTML and script payloads across all graph fields', () => {
    const xss = '<script>alert("xss")</script>'
    const graph: Graph = {
      version: '1',
      app: { name: `App ${xss}`, description: `Desc ${xss}` },
      surfaces: [
        {
          id: 'shell',
          description: `Surf ${xss}`,
          elements: [
            { id: 'btn_1', label: `Lbl ${xss}`, role: 'button', selector: `button[title="${xss}"]` },
          ],
        },
      ],
      pages: [
        {
          path: '/xss',
          title: `Title ${xss}`,
          description: `PageDesc ${xss}`,
          keywords: [xss],
          elements: [],
        },
        {
          path: '/hidden',
          hidden: true,
          hiddenReason: `Reason ${xss}`,
        },
      ],
      actions: [
        {
          name: 'bad_api',
          description: `ActionDesc ${xss}`,
          run: 'request',
          returns: `Returns ${xss}`,
          request: { method: 'GET', url: `/api/items?q=${xss}` },
        },
      ],
    }

    const html = renderMapPreview(graph, { configPath: `/tmp/${xss}.json`, generatedAt: META.generatedAt })

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('alert("xss")')
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
  })
})

describe('writeMapPreview', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-preview-'))
  })

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true })
  })

  it('writes self-contained HTML to previewPathFor(outputPath) and returns the path', async () => {
    const outputPath = path.join(tmpDir, 'spotter.config.json')
    const written = await writeMapPreview(healthyGraph(), outputPath)

    expect(written).toBe(path.join(tmpDir, 'spotter-preview.html'))
    const contents = await fsp.readFile(written, 'utf8')
    expect(contents).toContain('<!doctype html>')
    expect(contents).toContain('Acme Console')
  })
})
