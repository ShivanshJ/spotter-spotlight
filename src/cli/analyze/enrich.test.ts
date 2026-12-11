import { describe, it, expect } from 'vitest'
import { LLMTimeoutError } from '../../llm/client'
import { enrichApis, enrichRoutes, enrichSurface, toInsight, buildPagePrompt, buildSurfacePrompt } from './enrich'
import { SourceReader, type InspectedRoute } from './page-inspect'
import type { ApiCandidate } from './analyzers/apis'

function route(path: string, extra: Partial<InspectedRoute> = {}): InspectedRoute {
  return {
    path,
    componentFile: `/app${path}.tsx`,
    selectors: {},
    files: [],
    controls: [{ key: 'upgradePlanButton', selector: 'role=button[name="Upgrade plan"]', label: 'Upgrade plan', role: 'button' }],
    resourceOnly: false,
    forms: [],
    ...extra,
  }
}

function fakeClient(reply: (prompt: string) => unknown) {
  const prompts: string[] = []
  const systemPrompts: string[] = []
  return {
    prompts,
    systemPrompts,
    chat: {
      completions: {
        create: async (req: { messages: { role: string; content: string }[] }) => {
          systemPrompts.push(req.messages[0].content)
          const prompt = req.messages[1].content
          prompts.push(prompt)
          const value = reply(prompt)
          if (value instanceof Error) throw value
          return { choices: [{ message: { content: JSON.stringify(value) } }] }
        },
      },
    },
  } as never as { prompts: string[]; systemPrompts: string[]; chat: never }
}

const options = { rootDir: '/app', reader: new SourceReader() }

describe('toInsight', () => {
  it('keeps descriptions only for known control ids', () => {
    const insight = toInsight({
      navigable: true,
      title: ' Billing ',
      description: 'Change your plan.',
      controls: [
        { id: 'upgrade_plan_button', description: 'Upgrade or downgrade' },
        { id: 'no_such_control', description: 'Not real' },
      ],
    }, route('/billing'))
    expect(insight).toEqual({
      hidden: false,
      title: 'Billing',
      description: 'Change your plan.',
      keywords: [],
      controlDescriptions: { upgrade_plan_button: 'Upgrade or downgrade' },
      revealing: [],
      doing: {},
      formActions: [],
    })
  })

  it('marks controls the model says reveal more UI, with or without a description', () => {
    const controls = [
      { key: 'addRule', selector: '#add', label: 'Add rule', role: 'button' },
      { key: 'filters', selector: '#filters', label: 'Filters', role: 'button' },
      { key: 'save', selector: '#save', label: 'Save', role: 'button' },
      { key: 'more', selector: '#more', label: 'More', role: 'button' },
    ]
    const insight = toInsight({
      navigable: true,
      description: 'd',
      controls: [
        { id: 'add_rule', reveals: true },
        { id: 'filters', description: 'Filter the list', reveals: true },
        { id: 'save', description: 'Save changes', reveals: 'yes' },
        { id: 'more', description: '', reveals: true },
      ],
    }, route('/rules', { controls }))
    expect(insight).toMatchObject({
      revealing: ['add_rule', 'filters', 'more'],
      controlDescriptions: { filters: 'Filter the list', save: 'Save changes' },
    })
  })

  it('keeps what a click does, with or without a description', () => {
    const controls = [
      { key: 'logOut', selector: '#out', label: 'Log out', role: 'button' },
      { key: 'markAllRead', selector: '#read', label: 'Mark all read', role: 'button' },
    ]
    const insight = toInsight({
      navigable: true,
      description: 'd',
      controls: [
        { id: 'log_out', does: '  Log out of\nyour account ' },
        { id: 'mark_all_read', description: 'Clear the unread badge', does: 'Mark all notifications as read' },
      ],
    }, route('/inbox', { controls }))
    expect(insight).toMatchObject({
      doing: { log_out: 'Log out of your account', mark_all_read: 'Mark all notifications as read' },
      controlDescriptions: { mark_all_read: 'Clear the unread badge' },
    })
  })

  it('ignores a does that is not a non-empty string', () => {
    const controls = ['a', 'b', 'c', 'd'].map(key => ({ key, selector: `#${key}`, label: key, role: 'button' }))
    const insight = toInsight({
      navigable: true,
      description: 'd',
      controls: [{ id: 'a', does: true }, { id: 'b', does: ' \n ' }, { id: 'c', does: ['x'] }, { id: 'd', description: 'D', does: null }],
    }, route('/x', { controls }))
    expect(insight).toMatchObject({ doing: {}, controlDescriptions: { d: 'D' } })
  })

  it('drops does from a control that reveals more UI', () => {
    const controls = [{ key: 'menu', selector: '#menu', label: 'Menu', role: 'button' }]
    const insight = toInsight({ navigable: true, description: 'd', controls: [{ id: 'menu', reveals: true, does: 'Open the menu' }] }, route('/x', { controls }))
    expect(insight).toMatchObject({ revealing: ['menu'], doing: {} })
  })

  it('drops does from links and tabs', () => {
    const controls = [
      { key: 'teamLink', selector: '#team', label: 'Team', role: 'link', to: '/team' },
      { key: 'plansTab', selector: '#plans', label: 'Plans', role: 'tab' },
      { key: 'docs', selector: '#docs', label: 'Docs', role: 'button', to: '/docs' },
    ]
    const insight = toInsight({
      navigable: true,
      description: 'd',
      controls: ['team_link', 'plans_tab', 'docs'].map(id => ({ id, does: 'Go' })),
    }, route('/x', { controls }))
    expect(insight.doing).toEqual({})
  })

  it('drops does from a control the code marks as revealing more UI', () => {
    const controls = [{ key: 'menu', selector: '#menu', label: 'Menu', role: 'button', reveals: true }]
    const insight = toInsight({ navigable: true, description: 'd', controls: [{ id: 'menu', does: 'Open the menu' }] }, route('/x', { controls }))
    expect(insight.doing).toEqual({})
  })

  it('keeps at most 6 trimmed, unique keywords', () => {
    const insight = toInsight({ navigable: true, description: 'd', keywords: [' pay ', 'pay', '', 'a', 'b', 'c', 'd', 'e', 'f'] }, route('/billing'))
    expect(insight.keywords).toEqual(['pay', 'a', 'b', 'c', 'd', 'e'])
  })

  it('keeps at most 20 control descriptions', () => {
    const controls = Array.from({ length: 24 }, (_, n) => ({ key: `c${n}`, selector: `#c${n}`, label: `C${n}` }))
    const insight = toInsight({
      navigable: true,
      description: 'd',
      controls: controls.map(c => ({ id: c.key, description: 'x' })),
    }, route('/many', { controls }))
    expect(Object.keys(insight.controlDescriptions)).toHaveLength(20)
  })

  it('keeps at most 20 controls that reveal more UI', () => {
    const controls = Array.from({ length: 22 }, (_, n) => ({ key: `c${n}`, selector: `#c${n}`, label: `C${n}` }))
    const insight = toInsight({
      navigable: true,
      description: 'd',
      controls: controls.map(c => ({ id: c.key, reveals: true })),
    }, route('/many', { controls }))
    expect(insight.revealing).toHaveLength(20)
  })

  it('drops malformed keywords and control entries but keeps the rest', () => {
    const insight = toInsight({
      navigable: true,
      description: 'd',
      keywords: ['pay', 3, null, { word: 'x' }, '  '],
      controls: [
        { id: 'upgrade_plan_button', description: 'Upgrade' },
        { id: 'upgrade_plan_button' },
        { description: 'no id' },
        'junk',
        { id: 7, description: 'bad id' },
      ],
    }, route('/billing'))
    expect(insight).toMatchObject({ keywords: ['pay'], controlDescriptions: { upgrade_plan_button: 'Upgrade' } })
  })

  it('rejects a description that is empty after collapsing whitespace', () => {
    expect(() => toInsight({ navigable: true, description: ' \n\t ' }, route('/billing'))).toThrow()
  })

  it('writes the page title from the code when there is no model', async () => {
    const { insights } = await enrichRoutes([route('/billing', { pageTitle: 'Payments' })], null, options)
    expect(insights.get('/billing')).toMatchObject({ title: 'Payments', description: 'Payments: Upgrade plan' })
  })

  it('hides the page with the model\'s reason', () => {
    const insight = toInsight({ navigable: false, note: 'Paywall interstitial', description: 'Upgrade prompt' }, route('/paywall'))
    expect(insight).toMatchObject({ hidden: true, hiddenReason: 'Paywall interstitial' })
  })
})

describe('toInsight forms', () => {
  const controls = [
    { key: 'emailInput', selector: '[name="email"]', label: 'Email', role: 'textbox', required: true },
    { key: 'roleSelect', selector: '#role', label: 'Role', role: 'combobox', options: ['Admin', 'Member'] },
    { key: 'sendButton', selector: '#send', label: 'Send', role: 'button', submit: true },
  ]
  const team = route('/team', { controls, forms: [{ submit: 'sendButton', fields: ['emailInput', 'roleSelect'] }] })
  const insight = (forms: unknown[], extra: object = {}) => toInsight({ navigable: true, description: 'd', forms, ...extra }, team)

  it('turns a form the model names into params in field order, typed and required from the scan', () => {
    const forms = [{
      submit: 'send_button', name: 'Invite member', description: ' Invite a teammate ',
      params: { role_select: { param: 'role' }, email_input: { param: 'email', description: 'Their email' }, nope: { param: 'x' } },
    }]
    expect(insight(forms).formActions).toEqual([{
      submit: 'send_button',
      name: 'invite_member',
      description: 'Invite a teammate',
      params: {
        email: { type: 'string', description: 'Their email', element: 'email_input' },
        role: { type: 'string', enum: ['Admin', 'Member'], element: 'role_select' },
      },
      required: ['email'],
    }])
  })

  it('ignores a form the scan did not find, and one with no known field', () => {
    const forms = [
      { submit: 'role_select', name: 'a', description: 'A', params: { email_input: { param: 'email' } } },
      { submit: 'send_button', name: 'b', description: 'B', params: { nope: { param: 'x' } } },
    ]
    expect(insight(forms).formActions).toEqual([])
  })

  it("never makes a form's submit a click action", () => {
    expect(insight([], { controls: [{ id: 'send_button', does: 'Send the invite' }] }).doing).toEqual({})
  })
})

describe('enrichRoutes', () => {
  it('without a key, uses rules and name hints and writes placeholders', async () => {
    const { insights } = await enrichRoutes(
      [route('/billing'), route('/paywall'), route('/api/x'), route('/rules/:id'), route('/docs/*')],
      null,
      options
    )
    expect(insights.get('/billing')).toEqual({ hidden: false, description: 'Billing: Upgrade plan', keywords: [], controlDescriptions: {}, revealing: [], doing: {}, formActions: [] })
    expect(insights.get('/paywall')?.hidden).toBe(true)
    expect(insights.get('/api/x')?.hiddenReason).toBe('API endpoint')
    expect(insights.get('/rules/:id')).toMatchObject({ hidden: false, description: 'Rules: Upgrade plan' })
    expect(insights.get('/docs/*')?.hidden).toBe(true)
  })

  it('without a key or controls, writes the placeholder', async () => {
    const { insights } = await enrichRoutes([route('/rules/:id', { controls: [] })], null, options)
    expect(insights.get('/rules/:id')?.description).toBe('Rules detail page')
  })

  it('tells the model when a page is for one record', () => {
    const prompt = buildPagePrompt(route('/projects/:projectId/settings'), [], options)
    expect(prompt).toContain('one specific record (:projectId)')
    expect(buildPagePrompt(route('/billing'), [], options)).not.toContain('specific record')
  })

  it('asks the model about each page that no rule settles', async () => {
    const client = fakeClient(prompt => ({
      navigable: !prompt.startsWith('Path: /paywall'),
      note: 'Interstitial',
      title: 'T',
      description: `About ${prompt.split('\n')[0]}`,
    }))
    const { insights, failures } = await enrichRoutes(
      [route('/billing'), route('/paywall'), route('/api/x')],
      { apiKey: 'k' },
      { ...options, client: client as never }
    )
    expect(failures).toEqual([])
    expect(client.prompts).toHaveLength(2)
    expect(insights.get('/billing')).toMatchObject({ hidden: false, description: 'About Path: /billing' })
    expect(insights.get('/paywall')).toMatchObject({ hidden: true, hiddenReason: 'Interstitial' })
    expect(insights.get('/api/x')?.hiddenReason).toBe('API endpoint')
  })

  it('says when the model refused access', async () => {
    const authError = Object.assign(new Error('401'), { status: 401 })
    const denied = await enrichRoutes([route('/a')], { apiKey: 'bad' }, { ...options, client: fakeClient(() => authError) as never })
    const ok = await enrichRoutes([route('/a')], { apiKey: 'k' }, { ...options, client: fakeClient(() => ({ navigable: true, description: 'd' })) as never })
    expect([denied.accessDenied, ok.accessDenied]).toEqual([true, false])
  })

  it('falls back to placeholders and stops calling after an auth error', async () => {
    const authError = Object.assign(new Error('401 Incorrect API key'), { status: 401 })
    const client = fakeClient(() => authError)
    const routes = [route('/a'), route('/b'), route('/c')]
    const { insights, failures } = await enrichRoutes(routes, { apiKey: 'bad' }, { ...options, client: client as never, concurrency: 1 })
    expect(client.prompts).toHaveLength(1)
    expect(failures).toHaveLength(3)
    expect(failures[0].error).toBe('401 Incorrect API key')
    expect(insights.get('/b')?.description).toBe('B: Upgrade plan')
  })

  it('instructs the model on modal openers, single-value option buttons, and non-navigable demo/tester routes', async () => {
    const client = fakeClient(() => ({ navigable: true, description: 'Settings page' }))
    await enrichRoutes([route('/settings')], { apiKey: 'k' }, { ...options, client: client as never })
    const system = client.systemPrompts[0]
    expect(system).toContain('New Policy')
    expect(system).toContain('Add Rule')
    expect(system).toContain('Switch to dark mode')
    expect(system).toContain('binary toggles')
    expect(system).toContain('Create a new policy')
    expect(system).toContain('demo, clone, sandbox, playground, or mock pages')
    expect(system).toContain('JSON-override or debug fixtures')
  })
})

describe('enrichSurface', () => {
  const logOut = { key: 'logOut', selector: 'role=button[name="Log out"]', label: 'Log out', role: 'button' }
  const shell = { controls: [logOut], forms: [], pages: ['/a'], files: [] }

  it('asks the model about the shell controls and keeps descriptions and what a click does', async () => {
    const client = fakeClient(() => ({ controls: [{ id: 'log_out', description: 'Sign out', does: 'Log out of your account' }] }))
    const { notes, error } = await enrichSurface(shell, { apiKey: 'k' }, { ...options, client: client as never })
    expect(error).toBeUndefined()
    expect(client.prompts[0]).toContain('- log_out: button "Log out"')
    expect(notes).toEqual({ controlDescriptions: { log_out: 'Sign out' }, revealing: [], doing: { log_out: 'Log out of your account' }, formActions: [] })
  })

  it('keeps which shared controls open more UI', async () => {
    const client = fakeClient(() => ({ controls: [{ id: 'log_out', reveals: true }] }))
    const { notes } = await enrichSurface(shell, { apiKey: 'k' }, { ...options, client: client as never })
    expect(notes.revealing).toEqual(['log_out'])
  })

  it('keeps a non-empty description of the surface', async () => {
    const answer = (description: unknown) => enrichSurface(shell, { apiKey: 'k' }, { ...options, client: fakeClient(() => ({ description, controls: [] })) as never })
    const notes = await Promise.all(['  Left navigation\n', '  ', 42].map(async d => (await answer(d)).notes.description))
    expect(notes).toEqual(['Left navigation', undefined, undefined])
  })

  it('without a key, asks nothing and notes nothing', async () => {
    const client = fakeClient(() => ({}))
    const { notes } = await enrichSurface(shell, null, { ...options, client: client as never })
    expect(client.prompts).toHaveLength(0)
    expect(notes).toEqual({ controlDescriptions: {}, revealing: [], doing: {}, formActions: [] })
  })

  it('reports a failed call and notes nothing', async () => {
    const client = fakeClient(() => new Error('boom'))
    const { notes, error } = await enrichSurface(shell, { apiKey: 'k' }, { ...options, client: client as never })
    expect(error).toBe('boom')
    expect(notes.doing).toEqual({})
  })

  it('shows the surface code with its controls', () => {
    const reader = { read: () => 'export function UserMenu() {}' } as never as SourceReader
    const prompt = buildSurfacePrompt({ ...shell, files: ['/app/src/UserMenu.tsx'] }, { rootDir: '/app', reader })
    expect(prompt).toContain('--- src/UserMenu.tsx\nexport function UserMenu() {}')
  })

  it('names the pages that show the surface', () => {
    const reader = { read: () => '' } as never as SourceReader
    const prompt = buildSurfacePrompt({ ...shell, pages: ['/metrics', '/ultrawatch'] }, { rootDir: '/app', reader })
    expect(prompt).toMatch(/^Shown on: \/metrics, \/ultrawatch\n/)
  })

  it('splits source budget fairly across files so a huge first file does not starve a smaller second file', () => {
    const huge = `export function Big() {\n${'a'.repeat(4000)}\n}`
    const small = 'export function Small() { return <button id="logout-button">Logout</button> }'
    const files: Record<string, string> = {
      '/app/src/Big.tsx': huge,
      '/app/src/Small.tsx': small,
    }
    const reader = { read: (f: string) => files[f] ?? '' } as never as SourceReader
    const maxSourceChars = 1200
    const prompt = buildSurfacePrompt(
      { ...shell, files: ['/app/src/Big.tsx', '/app/src/Small.tsx'] },
      { rootDir: '/app', reader, maxSourceChars },
    )
    const code = prompt.split('\n\nCode:\n')[1]
    const bigIndex = code.indexOf('--- src/Big.tsx\n')
    const smallIndex = code.indexOf('--- src/Small.tsx\n')
    expect(bigIndex).toBe(0)
    expect(smallIndex).toBeGreaterThan(bigIndex)
    expect(code).toContain('/* ...truncated */')
    expect(code).toContain(small)
    const bodies = code.split('\n\n').map(section => section.slice(section.indexOf('\n') + 1))
    expect(bodies.reduce((sum, body) => sum + body.length, 0)).toBeLessThanOrEqual(maxSourceChars)
  })
})

describe('buildPagePrompt', () => {
  it('lists the controls and the other routes', () => {
    const prompt = buildPagePrompt(route('/billing'), ['/billing', '/team'], options)
    expect(prompt).toContain('Path: /billing')
    expect(prompt).toContain('Other routes: /team')
    expect(prompt).toContain('- upgrade_plan_button: button "Upgrade plan"')
  })

  it('shows where a link goes', () => {
    const controls = [{ key: 'teamLink', selector: 'role=link[name="Team"]', label: 'Team', role: 'link', to: '/team' }]
    expect(buildPagePrompt(route('/billing', { controls }), [], options)).toContain('- team_link: link "Team" → /team')
  })
})

describe('enrichApis', () => {
  const candidates: ApiCandidate[] = [
    {
      method: 'GET',
      url: '/api/projects/details/{project_id}',
      pathParams: ['project_id'],
      queryParams: [],
      bodyParams: [],
      pages: ['/projects/:projectId'],
      sourceFile: '/app/src/api/projects.ts',
      snippet: 'fetch(`/api/projects/details/${projectId}`)',
    },
    {
      method: 'POST',
      url: '/api/auth/logout',
      pathParams: [],
      queryParams: [],
      bodyParams: [],
      pages: [],
      sourceFile: '/app/src/api/auth.ts',
    },
    {
      method: 'DELETE',
      url: '/api/projects/{project_id}',
      pathParams: ['project_id'],
      queryParams: [],
      bodyParams: [],
      pages: ['/projects/:projectId'],
      sourceFile: '/app/src/api/projects.ts',
    },
    {
      method: 'GET',
      url: '/api/health',
      pathParams: [],
      queryParams: [],
      bodyParams: [],
      pages: [],
      sourceFile: '/app/src/api/health.ts',
    },
  ]

  it('produces deterministic fallback actions when llmConfig is null and skips noise endpoints', async () => {
    const { actions, error } = await enrichApis(candidates, null, options)
    expect(error).toBeUndefined()
    expect(actions).toEqual([
      {
        name: 'get_projects_details',
        description: 'GET /api/projects/details/{project_id}',
        run: 'request',
        readOnly: true,
        page: '/projects/:projectId',
        request: { method: 'GET', url: '/api/projects/details/{project_id}' },
        params: { project_id: { type: 'string' } },
        required: ['project_id'],
      },
      {
        name: 'sign_out',
        description: 'Sign out of your account',
        keywords: ['log out', 'logout', 'sign out'],
        run: 'request',
        readOnly: false,
        request: { method: 'POST', url: '/api/auth/logout', after: 'reload' },
      },
      {
        name: 'delete_projects',
        description: 'DELETE /api/projects/{project_id}',
        run: 'request',
        readOnly: false,
        confirm: true,
        page: '/projects/:projectId',
        request: { method: 'DELETE', url: '/api/projects/{project_id}' },
        params: { project_id: { type: 'string' } },
        required: ['project_id'],
      },
    ])
  })

  it('enriches API candidates in one LLM call while preserving deterministic URLs and path params', async () => {
    const client = fakeClient(() => ({
      actions: [
        {
          index: 0,
          name: 'get_project_details',
          description: 'Get details for a project by ID',
          readOnly: true,
          params: {},
          returns: 'Project with id, name, owner, and status',
        },
        {
          index: 1,
          name: 'sign_out',
          description: 'Sign out of your account',
          keywords: ['logout', 'log out'],
          readOnly: false,
        },
        {
          index: 2,
          name: 'delete_project',
          description: 'Delete a project permanently',
          readOnly: false,
          params: { project_id: { type: 'string', description: 'Project ID' } },
          required: ['project_id'],
        },
      ],
    }))
    const { actions, error } = await enrichApis(candidates, { apiKey: 'k' }, { ...options, client: client as never })
    expect(error).toBeUndefined()
    expect(client.prompts).toHaveLength(1)
    expect(actions).toEqual([
      {
        name: 'get_project_details',
        description: 'Get details for a project by ID',
        run: 'request',
        readOnly: true,
        page: '/projects/:projectId',
        request: { method: 'GET', url: '/api/projects/details/{project_id}' },
        params: { project_id: { type: 'string' } },
        required: ['project_id'],
        returns: 'Project with id, name, owner, and status',
      },
      {
        name: 'sign_out',
        description: 'Sign out of your account',
        keywords: ['logout', 'log out'],
        run: 'request',
        readOnly: false,
        request: { method: 'POST', url: '/api/auth/logout', after: 'reload' },
      },
      {
        name: 'delete_project',
        description: 'Delete a project permanently',
        run: 'request',
        readOnly: false,
        confirm: true,
        page: '/projects/:projectId',
        request: { method: 'DELETE', url: '/api/projects/{project_id}' },
        params: { project_id: { type: 'string', description: 'Project ID' } },
        required: ['project_id'],
      },
    ])
  })

  it('falls back to deterministic actions when the LLM call fails', async () => {
    const client = fakeClient(() => new Error('rate limited'))
    const { actions, error } = await enrichApis(candidates, { apiKey: 'k' }, { ...options, client: client as never })
    expect(error).toBe('rate limited')
    expect(actions.map(a => a.name)).toEqual(['get_projects_details', 'sign_out', 'delete_projects'])
  })

  it('batches more than 12 API candidates across multiple calls and deduplicates action names', async () => {
    const many: ApiCandidate[] = Array.from({ length: 15 }, (_, i) => ({
      method: 'GET',
      url: `/api/items/${i}`,
      pathParams: [],
      queryParams: [],
      bodyParams: [],
      pages: [],
      sourceFile: '/app/src/api/items.ts',
    }))
    const client = fakeClient(prompt => {
      const matches = [...prompt.matchAll(/^\[(\d+)\] GET \/api\/items\/(\d+)/gm)]
      return {
        actions: matches.map(m => ({
          index: Number(m[1]),
          name: Number(m[2]) === 0 || Number(m[2]) === 12 ? 'list_items' : `get_item_${m[2]}`,
          description: `Get item ${m[2]}`,
          readOnly: true,
        })),
      }
    })

    const { actions, error } = await enrichApis(many, { apiKey: 'k' }, { ...options, client: client as never })
    expect(error).toBeUndefined()
    expect(client.prompts).toHaveLength(2)
    expect(actions).toHaveLength(15)
    expect(actions[0].name).toBe('list_items')
    expect(actions[12].name).toBe('list_items_2')
  })

  it('falls back only for the failing batch while keeping enriched results from healthy batches', async () => {
    const many: ApiCandidate[] = Array.from({ length: 14 }, (_, i) => ({
      method: 'GET',
      url: `/api/widgets/${i}`,
      pathParams: [],
      queryParams: [],
      bodyParams: [],
      pages: [],
      sourceFile: '/app/src/api/widgets.ts',
    }))
    const client = fakeClient(prompt => {
      if (prompt.includes('/api/widgets/12')) return new Error('batch 2 failed')
      const matches = [...prompt.matchAll(/^\[(\d+)\] GET \/api\/widgets\/(\d+)/gm)]
      return {
        actions: matches.map(m => ({
          index: Number(m[1]),
          name: `fetch_widget_${m[2]}`,
          description: `Fetch widget ${m[2]}`,
          readOnly: true,
        })),
      }
    })

    const { actions, error } = await enrichApis(many, { apiKey: 'k' }, { ...options, client: client as never, concurrency: 1 })
    expect(error).toBe('batch 2 failed')
    expect(actions).toHaveLength(14)
    expect(actions[0].name).toBe('fetch_widget_0')
    expect(actions[12].description).toBe('GET /api/widgets/12')
  })

  it('retries once on LLMTimeoutError before succeeding', async () => {
    let attempts = 0
    const client = fakeClient(() => {
      attempts += 1
      if (attempts === 1) return new LLMTimeoutError(60_000)
      return {
        actions: [{ index: 0, name: 'get_project_details', description: 'Get project details', readOnly: true }],
      }
    })

    const { actions, error } = await enrichApis(
      [candidates[0]],
      { apiKey: 'k' },
      { ...options, client: client as never },
    )
    expect(attempts).toBe(2)
    expect(error).toBeUndefined()
    expect(actions.map(a => a.name)).toEqual(['get_project_details'])
  })
})
