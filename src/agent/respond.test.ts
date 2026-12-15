import { describe, it, expect } from 'vitest'
import { NOT_FOUND, parseDecision } from './decide'
import { respond, MODEL_TIMED_OUT } from './respond'
import { buildView, type View } from './view'
import { runnableActions } from './actions'
import { parseGraph } from '../graph/load'
import { loadConformanceGraph } from '../test-helpers/conformance'

const go = (page: string, element: string) => ({ type: 'go' as const, page, element })
const respondIn = (view: View, decision: ReturnType<typeof go>) => respond(decision, { view, query: 'x', actions: [], fileActions: [] })

describe('respond', () => {
  it('turns a failed model call into a visible error with the cause, status, or timeout', () => {
    const view = buildView(parseGraph({ version: '1', pages: [] }), {})
    const ctx = { view, query: 'x', actions: [], fileActions: [] }
    expect(respond({ type: 'failed', error: '400 bad' }, ctx))
      .toEqual({ response: { type: 'error', message: 'AI request failed: 400 bad' }, error: '400 bad' })
    expect(respond({ type: 'failed', error: '400 invalid model', status: 400 }, ctx))
      .toEqual({ response: { type: 'error', message: 'AI request failed (400): invalid model' }, error: '400 invalid model' })
    expect(respond({ type: 'failed', error: 'LLM request timed out after 20s', timedOut: true }, ctx))
      .toEqual({ response: { type: 'error', message: MODEL_TIMED_OUT }, error: 'LLM request timed out after 20s' })
    expect(respond({ type: 'failed', error: 'Invalid key sk-1234567890abcdef and Bearer secret_tok', status: 401 }, ctx).response)
      .toEqual({ type: 'error', message: 'AI request failed (401): Invalid key [redacted] and [redacted]' })
  })
  it('navigates as usual when the user is on a page the view leaves out', () => {
    const options = { url: 'https://app.com/alerts', allow: (p: { path: string }) => p.path !== '/alerts' }
    const responded = respondIn(buildView(loadConformanceGraph(), options), go('/reports', 'add_rule_button'))
    expect(responded).toMatchObject({ routePath: '/reports', response: { path: '/reports', message: 'Taking you to Reports.' } })
  })
  it('navigates as usual when the in-place control shares its id with another control on the page', () => {
    const graph = parseGraph({
      version: '1',
      pages: [
        { path: '/a', elements: [{ id: 'add', label: 'Something else', role: 'button' }] },
        { path: '/b', elements: [{ id: 'add', label: 'Add', role: 'button' }] },
      ],
      surfaces: [{ id: 'shell', elements: [{ id: 'add', label: 'Add', role: 'button' }] }],
    })
    const responded = respondIn(buildView(graph, { url: 'https://app.com/a' }), go('/b', 'add'))
    expect(responded).toMatchObject({ routePath: '/b', response: { path: '/b', message: 'Taking you to B.' } })
  })
  describe('with a message from the model', () => {
    const graph = parseGraph({
      version: '1',
      pages: [{ path: '/rules', elements: [{ id: 'add', label: 'Add Rule', role: 'button', selector: '#add' }] }],
    })
    const view = buildView(graph, { url: 'https://app.com/rules' })
    const said = (decision: object) => respond({ type: 'go', page: '/rules', ...decision }, { view, query: 'x', actions: [], fileActions: [] })

    it('says it instead of the fixed text', () => {
      expect(said({ element: 'add', message: "You're on Rules. Add Rule is in the toolbar." }))
        .toMatchObject({ response: { type: 'navigate', message: "You're on Rules. Add Rule is in the toolbar." } })
    })
    it('keeps the fixed text when the control it describes is not in the map', () => {
      expect(said({ element: 'made_up', message: 'Add Rule is highlighted.' }))
        .toMatchObject({ response: { message: "You're already on Rules." } })
    })
  })

  describe('surface id fallback and dynamic concrete navigation', () => {
    it('resolves a surface id to its sole locatable control instead of dropping it', () => {
      const graph = parseGraph({
        version: '1',
        pages: [{ path: '/metrics', title: 'Metrics' }],
        surfaces: [{
          id: 'filter_file_paths',
          on: ['/metrics'],
          elements: [{ id: 'enter_regex', label: 'Enter regex pattern', role: 'textbox' }],
        }],
      })
      const view = buildView(graph, { url: 'https://app.com/metrics' })
      const res = respond(
        { type: 'go', page: '/metrics', element: 'filter_file_paths', message: "Here's the regex input." },
        { view, query: 'highlight something', actions: [], fileActions: [] },
      )
      expect(res).toMatchObject({
        routePath: '/metrics',
        element: 'enter_regex',
        response: { type: 'navigate', message: "Here's the regex input.", steps: [{ selector: 'role=textbox[name="Enter regex pattern"]' }] },
      })
    })

    it('navigates to a concrete path matching an allowed dynamic route discovered via API', () => {
      const graph = parseGraph({
        version: '1',
        pages: [{ path: '/dashboard' }, { path: '/projects/:projectId', title: 'Project' }],
        actions: [{
          name: 'list_projects',
          description: 'List projects',
          run: 'request',
          request: { method: 'GET', url: '/api/projects' },
        }],
      })
      const view = buildView(graph, { url: 'https://app.com/dashboard' })
      const res = respond(
        { type: 'go', page: '/projects/proj_hindenburg', message: 'Opening Project Hindenburg.' },
        { view, query: 'open project hindenburg', actions: graph.actions, fileActions: graph.actions },
      )
      expect(res).toMatchObject({
        routePath: '/projects/:projectId',
        response: { type: 'navigate', path: '/projects/proj_hindenburg', message: 'Opening Project Hindenburg.' },
      })
    })
  })

  describe('choose shorthand and missing required args', () => {
    it('infers go, do and act types for choices that omit type', () => {
      const decision = parseDecision({
        type: 'choose',
        message: 'Which page?',
        choices: [
          { label: 'Metrics', page: '/metrics' },
          { label: 'Run', action: 'run_it' },
          { label: 'Toggle', page: '/rules', goal: 'Toggle theme' },
        ],
      })
      expect(decision).toMatchObject({ type: 'choose', choices: [{ type: 'go' }, { type: 'do' }, { type: 'act' }] })
    })

    it('parses choose shorthand without type and preserves the clarifying question when choices lack required args', () => {
      const graph = parseGraph({
        version: '1',
        pages: [{ path: '/rules', title: 'Rules' }],
        actions: [
          {
            name: 'create_mine_policies',
            description: 'Create suggested policies for a repository',
            run: 'request',
            params: { repository_id: { type: 'string' } },
            required: ['repository_id'],
            request: { method: 'POST', url: '/api/suggested-policies/mine-policies/{repository_id}' },
          },
          {
            name: 'get_mine_policies',
            description: 'Retrieve suggested policies for a repository',
            run: 'request',
            readOnly: true,
            params: { repository_id: { type: 'string' } },
            required: ['repository_id'],
            request: { method: 'GET', url: '/api/suggested-policies/mine-policies/{repository_id}' },
          },
        ],
      })
      const decision = parseDecision({
        choose: 'Would you like to create or retrieve suggested policies for a repository?',
        choices: [
          { type: 'do', action: 'create_mine_policies', args: { repository_id: '' }, label: 'Create' },
          { type: 'do', action: 'get_mine_policies', args: { repository_id: '' }, label: 'Retrieve' },
        ],
      })
      const view = buildView(graph, { url: 'https://app.com/rules' })
      const res = respond(decision, { view, query: 'can you mine policies', actions: graph.actions, fileActions: graph.actions })
      expect(res).toEqual({
        response: {
          type: 'answer',
          message: 'Would you like to create or retrieve suggested policies for a repository?',
        },
      })
    })
  })

  describe('request actions', () => {
    const graph = parseGraph({
      version: '1',
      pages: [{ path: '/dashboard' }, { path: '/projects/:projectId' }],
      actions: [
        {
          name: 'get_project_details',
          description: 'Get details for a project',
          run: 'request',
          readOnly: true,
          page: '/projects/:projectId',
          params: { project_id: { type: 'string' }, verbose: { type: 'boolean' } },
          required: ['project_id'],
          request: { method: 'GET', url: '/api/projects/details/{project_id}' },
          returns: 'Project details',
        },
        {
          name: 'set_theme',
          description: 'Change theme',
          run: 'request',
          params: { theme: { enum: ['light', 'dark'] } },
          required: ['theme'],
          request: { method: 'PATCH', url: '/api/preferences', staticBody: { source: 'chat' } },
        },
        {
          name: 'delete_project',
          description: 'Delete a project',
          run: 'request',
          confirm: true,
          params: { project_id: { type: 'string' } },
          required: ['project_id'],
          request: { method: 'DELETE', url: '/api/projects/{project_id}' },
        },
      ],
    })
    const view = buildView(graph, { url: 'https://app.com/dashboard' })

    it('builds a GET CallReply with encoded path params and query params', () => {
      const res = respond(
        { type: 'do', action: 'get_project_details', args: { project_id: 'proj 1', verbose: true } },
        { view, query: 'details', actions: graph.actions, fileActions: graph.actions },
      )
      expect(res).toMatchObject({
        actionName: 'get_project_details',
        response: {
          type: 'call',
          calls: [{
            id: 'call_1',
            action: 'get_project_details',
            method: 'GET',
            url: '/api/projects/details/proj%201?verbose=true',
            readOnly: true,
          }],
        },
      })
    })

    it('builds a PATCH CallReply merging staticBody with dynamic args', () => {
      const res = respond(
        { type: 'do', action: 'set_theme', args: { theme: 'dark' }, message: 'Switching to dark mode.' },
        { view, query: 'dark mode on', actions: graph.actions, fileActions: graph.actions },
      )
      expect(res.response).toEqual({
        type: 'call',
        message: 'Switching to dark mode.',
        calls: [{
          id: 'call_1',
          action: 'set_theme',
          args: { theme: 'dark' },
          method: 'PATCH',
          url: '/api/preferences',
          body: { source: 'chat', theme: 'dark' },
          readOnly: false,
          message: 'Switching to dark mode.',
        }],
      })
    })

    it('wraps a confirm request action in an offer', () => {
      const res = respond(
        { type: 'do', action: 'delete_project', args: { project_id: 'p1' } },
        { view, query: 'delete p1', actions: graph.actions, fileActions: graph.actions },
      )
      expect(res.response).toMatchObject({
        type: 'offer',
        message: 'Delete a project?',
        choices: [{ label: 'Yes', reply: { type: 'call', calls: [{ method: 'DELETE', url: '/api/projects/p1' }] } }],
      })
    })

    it('rejects path traversal params like ".."', () => {
      const res = respond(
        { type: 'do', action: 'get_project_details', args: { project_id: '..' } },
        { view, query: 'hack', actions: graph.actions, fileActions: graph.actions },
      )
      expect(res.response.type).toBe('answer')
    })

    it('stops issuing calls once MAX_TOOL_ROUNDS observations have been collected', () => {
      const observations = Array.from({ length: 5 }, (_, i) => ({
        callId: `call_${i + 1}`,
        action: 'get_project_details',
        args: { project_id: 'p1' },
        ok: true,
        status: 200,
      }))
      const res = respond(
        { type: 'do', action: 'get_project_details', args: { project_id: 'p1' } },
        { view, query: 'details', actions: graph.actions, fileActions: graph.actions, observations },
      )
      expect(res.response.type).toBe('answer')
    })
  })

  describe('do fallback to on-page control', () => {
    it('points at a matching control on the current page when model uses a control id as a do action with no args', () => {
      const localGraph = parseGraph({
        version: '1',
        pages: [{ path: '/rules', title: 'Rules' }],
        surfaces: [{
          id: 'sidebar',
          on: ['/rules'],
          elements: [{ id: 'dark_button', label: 'Dark', role: 'button' }],
        }],
      })
      const localView = buildView(localGraph, { url: 'https://app.com/rules' })
      const res = respond(
        { type: 'do', action: 'dark_button', args: {}, message: 'Use the Dark button in the sidebar.' },
        { view: localView, query: 'switch to dark mode', actions: [], fileActions: [] },
      )
      expect(res.routePath).toBe('/rules')
      expect(res.element).toBe('dark_button')
      expect(res.response).toEqual({
        type: 'navigate',
        message: 'Use the Dark button in the sidebar.',
        path: '/rules',
        breadcrumb: ['Rules'],
        steps: [{ selector: 'role=button[name="Dark"]', description: 'Dark', interactionType: 'none' }],
      })
    })

    it('resolves a dotted surface.element id to the specified surface and its opener chain', () => {
      const localGraph = parseGraph({
        version: '1',
        pages: [{ path: '/rules', title: 'Rules' }],
        surfaces: [
          {
            id: 'navbar_ui',
            on: ['/rules'],
            elements: [{ id: 'dark_button', label: 'Dark', role: 'button', selector: '#nav-dark' }],
          },
          {
            id: 'repo_selector',
            on: ['/rules'],
            elements: [{ id: 'user_profile_button', label: 'Profile', role: 'button', opens: 'user_dropdown' }],
          },
          {
            id: 'user_dropdown',
            elements: [{ id: 'dark_button', label: 'Dark', role: 'button', selector: '#menu-dark' }],
          },
        ],
      })
      const localView = buildView(localGraph, { url: 'https://app.com/rules' })
      const res = respond(
        { type: 'go', page: '/rules', element: 'user_dropdown.dark_button', message: 'Use Dark in the profile menu.' },
        { view: localView, query: 'switch to dark mode', actions: [], fileActions: [] },
      )
      expect(res.element).toBe('dark_button')
      expect(res.response).toEqual({
        type: 'navigate',
        message: 'Use Dark in the profile menu.',
        path: '/rules',
        breadcrumb: ['Rules'],
        steps: [
          { selector: 'role=button[name="Profile"]', description: 'Profile', interactionType: 'click' },
          { selector: '#menu-dark', description: 'Dark', interactionType: 'none' },
        ],
      })
    })
  })

  describe('act decisions and API-first precedence', () => {
    const graph = parseGraph({
      version: '1',
      pages: [
        { path: '/rules', title: 'Rules' },
        { path: '/settings', title: 'Settings' },
        { path: '/settings/billing', title: 'Billing', parent: '/settings' },
        { path: '/projects/:projectId', title: 'Project' },
      ],
      actions: [
        {
          name: 'download_invoice',
          description: 'Download invoice',
          run: 'request',
          readOnly: true,
          page: '/settings/billing',
          params: { invoice_id: { type: 'string' } },
          required: ['invoice_id'],
          request: { method: 'GET', url: '/api/billing/invoices/{invoice_id}' },
        },
      ],
    })

    it('parses an act decision and resolves it to an ActReply on a visible page', () => {
      const view = buildView(graph, { url: 'https://app.com/rules' })
      const decision = parseDecision({
        type: 'act',
        page: '/rules',
        goal: 'Switch to dark mode',
        mode: 'do',
        message: 'Switching to dark mode.',
      })
      const res = respond(decision, { view, query: 'switch to dark mode', actions: [], fileActions: [] })
      expect(res).toEqual({
        routePath: '/rules',
        response: {
          type: 'act',
          path: '/rules',
          goal: 'Switch to dark mode',
          mode: 'do',
          message: 'Switching to dark mode.',
          breadcrumb: ['Rules'],
        },
      })
    })

    it('defaults omitted mode to do, caps goal length, and preserves locate mode', () => {
      const longGoal = `  ${'a'.repeat(300)}  `
      const parsedDefault = parseDecision({ type: 'act', page: '/rules', goal: longGoal })
      expect(parsedDefault).toEqual({
        type: 'act',
        page: '/rules',
        goal: 'a'.repeat(240),
        mode: 'do',
      })
      const parsedLocate = parseDecision({ type: 'act', page: '/rules', goal: 'Find dark mode toggle', mode: 'locate' })
      expect(parsedLocate).toEqual({
        type: 'act',
        page: '/rules',
        goal: 'Find dark mode toggle',
        mode: 'locate',
      })
      const view = buildView(graph, { url: 'https://app.com/rules' })
      const res = respond(parsedLocate, { view, query: 'where is dark mode', actions: [], fileActions: [] })
      expect(res).toEqual({
        routePath: '/rules',
        response: {
          type: 'act',
          path: '/rules',
          goal: 'Find dark mode toggle',
          mode: 'locate',
          message: 'Find dark mode toggle.',
          breadcrumb: ['Rules'],
        },
      })
    })

    it('rejects act targeting a hidden, denied, or unknown page with NOT_FOUND', () => {
      const view = buildView(graph, {
        url: 'https://app.com/rules',
        allow: p => p.path !== '/settings/billing' && p.path !== '/projects/:projectId',
      })
      const ctx = { view, query: 'act', actions: [], fileActions: [] }
      expect(respond(parseDecision({ type: 'act', page: '/settings/billing', goal: 'Open billing modal' }), ctx))
        .toEqual({ response: { type: 'answer', message: NOT_FOUND } })
      expect(respond(parseDecision({ type: 'act', page: '/unknown', goal: 'Click button' }), ctx))
        .toEqual({ response: { type: 'answer', message: NOT_FOUND } })
      expect(respond(parseDecision({ type: 'act', page: '/projects/p1', goal: 'Open archive dialog' }), ctx))
        .toEqual({ response: { type: 'answer', message: NOT_FOUND } })
    })

    it('supports dynamic record path resolution for act decisions', () => {
      const view = buildView(graph, { url: 'https://app.com/rules' })
      const decision = parseDecision({
        type: 'act',
        page: '/projects/p1',
        goal: 'Open settings drawer',
        mode: 'do',
        message: 'Opening settings drawer on the project page.',
      })
      const res = respond(decision, { view, query: 'open project settings drawer', actions: [], fileActions: [] })
      expect(res).toEqual({
        routePath: '/projects/:projectId',
        response: {
          type: 'act',
          path: '/projects/p1',
          pattern: '/projects/:projectId',
          goal: 'Open settings drawer',
          mode: 'do',
          message: 'Opening settings drawer on the project page.',
          breadcrumb: ['Project'],
        },
      })
    })

    it('deduplicates identical act choices in choose while preserving distinct modes', () => {
      const view = buildView(graph, { url: 'https://app.com/rules' })
      const decision = parseDecision({
        type: 'choose',
        message: 'Which one?',
        choices: [
          { type: 'act', page: '/rules', goal: 'Switch to dark mode', mode: 'do', label: 'Switch now' },
          { type: 'act', page: '/rules', goal: 'switch to dark mode', mode: 'do', label: 'Duplicate' },
          { type: 'act', page: '/rules', goal: 'Switch to dark mode', mode: 'locate', label: 'Show me where' },
        ],
      })
      const res = respond(decision, { view, query: 'dark mode', actions: [], fileActions: [] })
      expect(res.response).toMatchObject({
        type: 'offer',
        choices: [
          { label: 'Switch now', reply: { type: 'act', path: '/rules', mode: 'do' } },
          { label: 'Show me where', reply: { type: 'act', path: '/rules', mode: 'locate' } },
        ],
      })
    })

    it('resolves a request API action on another page directly to CallReply without navigating or returning ActReply', () => {
      const view = buildView(graph, { url: 'https://app.com/rules' })
      const actions = runnableActions(view)
      const res = respond(
        parseDecision({ type: 'do', action: 'download_invoice', args: { invoice_id: 'inv_42' }, message: 'Fetching invoice.' }),
        { view, query: 'download invoice inv_42', actions, fileActions: graph.actions },
      )
      expect(res.actionName).toBe('download_invoice')
      expect(res.response).toEqual({
        type: 'call',
        message: 'Fetching invoice.',
        calls: [{
          id: 'call_1',
          action: 'download_invoice',
          args: { invoice_id: 'inv_42' },
          method: 'GET',
          url: '/api/billing/invoices/inv_42',
          readOnly: true,
          message: 'Fetching invoice.',
        }],
      })
    })
  })
})
