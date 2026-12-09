// End-to-end regression suite covering all real-world map & routing failure cases from docs/map_cases.md
// through createSpotterProxy + createSpotter (happy-dom) + onAnalytics + buildReport + formatQueryLog.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSpotterProxy, type RequestLike } from '../proxy'
import type { FlowLogEvent, QueryEvent, SpotterEvent } from '../proxy/analytics'
import { createSpotter } from '../widget/spotter'
import type { ChatClient, ChatMessage } from '../llm/client'
import type { AgentResponse, NavigateReply } from '../agent/types'
import type { FlowEvent } from '../widget/flow-runner'
import type { Graph, GraphAction, Page, Surface } from '../graph/schema'
import { formatQueryLog } from '../cli/dev/server'
import { buildReport } from '../cli/report/data'

const PROXY_URL = '/api/spotter'
const MODEL = 'gpt-4o-mini'
const WAIT_TIMEOUT_MS = 120
const STEP_NOT_FOUND = "I couldn't find that on this page, so I can't point to it. My map of the app may be out of date."
const MOCK_USAGE = {
  prompt_tokens: 1800,
  completion_tokens: 45,
  prompt_tokens_details: { cached_tokens: 1500 },
}

const SIDEBAR_PAGES = [
  '/rules',
  '/integrations',
  '/activity',
  '/suggestions',
  '/suggestions-all',
  '/metrics',
  '/policy-editor',
  '/ultrawatch',
  '/kg-viewer',
]

const NAVBAR_PAGES = [
  '/integrations',
  '/activity',
  '/suggestions',
  '/metrics',
  '/policy-editor',
  '/ultrawatch',
]

const NEW_POLICY_PAGES = [
  '/activity',
  '/integrations',
  '/metrics',
  '/policy-editor',
  '/ultrawatch',
]

type GraphOptions = {
  includeDarkAction?: boolean
  includeNavbarLogoutAction?: boolean
  profileDropdown?: boolean
  includeLinearForm?: boolean
  includeListPolicies?: boolean
}

function buildTanagramGraph(options: GraphOptions = {}): Graph {
  const actions: GraphAction[] = [
    {
      name: 'update_policy',
      description: 'Update whether a policy is enabled',
      run: 'request',
      readOnly: false,
      required: ['policy_id', 'enabled_status'],
      params: {
        policy_id: { type: 'string', description: 'Policy ID' },
        enabled_status: { type: 'boolean', description: 'Whether the policy is enabled' },
      },
      request: {
        method: 'PUT',
        url: '/api/policies/{policy_id}',
        body: { enabled_status: 'enabled_status' },
      },
    },
    {
      name: 'logout_button',
      description: 'Log out of your account',
      run: 'click',
      element: 'logout_button',
    },
  ]

  if (options.includeListPolicies) {
    actions.unshift({
      name: 'list_policies',
      description: 'List all compliance policies',
      run: 'request',
      readOnly: true,
      request: {
        method: 'GET',
        url: '/api/policies',
      },
    })
  }

  if (options.includeNavbarLogoutAction !== false) {
    actions.push({
      name: 'log_out_button',
      description: 'Log out from the navigation bar',
      run: 'click',
      element: 'log_out_button',
    })
  }

  if (options.includeDarkAction) {
    actions.push({
      name: 'dark_button',
      description: 'Switch the theme to dark mode',
      run: 'click',
      element: 'dark_button',
    })
  }

  if (options.includeLinearForm) {
    actions.push({
      name: 'create_linear_issue',
      description: 'Create a Linear issue',
      run: 'form',
      page: '/linear-test',
      element: 'linear_submit_button',
      required: ['title', 'description'],
      params: {
        title: { type: 'string', description: 'Issue title', element: 'title_input' },
        description: { type: 'string', description: 'Issue description', element: 'description_textarea' },
      },
    })
  }

  const pages: Page[] = [
    {
      path: '/rules',
      title: 'Rules',
      description: 'View and manage compliance rules and policies.',
      keywords: ['policies', 'rules'],
      elements: [
        {
          id: 'create_policy_cta',
          label: 'Add Rule',
          role: 'button',
          selector: '#add-rule-btn',
          reveals: true,
          description: 'Add a new rule or policy',
        },
      ],
    },
    { path: '/integrations', title: 'Integrations', description: 'Connected repositories and services.' },
    { path: '/activity', title: 'Activity', description: 'Recent policy checks and runs.' },
    { path: '/suggestions', title: 'Suggestions', description: 'Recommended rule improvements.' },
    { path: '/suggestions-all', title: 'All Suggestions', description: 'Full history of suggestions.' },
    { path: '/metrics', title: 'Metrics', description: 'Adoption and violation metrics.' },
    { path: '/policy-editor', title: 'Policy Editor', description: 'Edit policy definitions.' },
    { path: '/ultrawatch', title: 'Ultrawatch', description: 'Live alert monitoring.' },
    { path: '/kg-viewer', title: 'Knowledge Graph', description: 'Explore the codebase graph.' },
    { path: '/chart', title: 'Chart', description: 'Chart sandbox.' },
    { path: '/cli/scanner', title: 'CLI Scanner', description: 'Scanner CLI status.' },
    { path: '/cli/metrics', title: 'CLI Metrics', description: 'CLI performance metrics.' },
  ]

  if (options.includeLinearForm) {
    pages.push({
      path: '/linear-test',
      title: 'Linear Test',
      description: 'Create and test Linear issues.',
      elements: [
        {
          id: 'title_input',
          label: 'Title',
          role: 'textbox',
          selector: '#linearTitle',
          description: 'Issue title',
        },
        {
          id: 'description_textarea',
          label: 'Description',
          role: 'textbox',
          selector: '#linearDescription',
          description: 'Issue description',
        },
        {
          id: 'linear_submit_button',
          label: 'Create Issue',
          role: 'button',
          selector: '#linearSubmitButton',
          description: 'Submit Linear issue',
        },
      ],
    })
  }

  const sidebarSurface: Surface = options.profileDropdown
    ? {
        id: 'sidebar',
        description: 'Main application sidebar with user profile menu',
        on: SIDEBAR_PAGES,
        elements: [
          {
            id: 'user_profile_button',
            label: 'User Profile',
            role: 'button',
            selector: '#user-profile-button',
            opens: 'user_dropdown',
            description: 'Open user profile menu',
          },
        ],
      }
    : {
        id: 'sidebar',
        description: 'Main application sidebar with theme and account controls',
        on: SIDEBAR_PAGES,
        elements: [
          {
            id: 'user_profile_button',
            label: 'User Profile',
            role: 'button',
            selector: '#user-profile-button',
            reveals: true,
            description: 'Open user profile menu',
          },
          {
            id: 'dark_button',
            label: 'Dark',
            role: 'button',
            selector: 'role=button[name="Dark"]',
            description: 'Switch to dark theme',
          },
          {
            id: 'light_button',
            label: 'Light',
            role: 'button',
            selector: 'role=button[name="Light"]',
            description: 'Switch to light theme',
          },
          {
            id: 'system_button',
            label: 'System',
            role: 'button',
            selector: 'role=button[name="System"]',
            description: 'Use system theme',
          },
          {
            id: 'logout_button',
            label: 'Log out',
            role: 'button',
            selector: '#logout-button',
            description: 'Log out of your account',
          },
        ],
      }

  const surfaces: Surface[] = [
    sidebarSurface,
    ...(options.profileDropdown
      ? [
          {
            id: 'user_dropdown',
            description: 'User profile dropdown menu with theme, billing, and logout controls',
            elements: [
              {
                id: 'dark_button',
                label: 'Dark',
                role: 'button',
                selector: 'role=button[name="Dark"]',
                description: 'Switch to dark theme',
              },
              {
                id: 'light_button',
                label: 'Light',
                role: 'button',
                selector: 'role=button[name="Light"]',
                description: 'Switch to light theme',
              },
              {
                id: 'billing_button',
                label: 'Billing',
                role: 'button',
                selector: 'role=button[name="Billing"]',
                description: 'Open billing settings',
              },
              {
                id: 'logout_button',
                label: 'Log out',
                role: 'button',
                selector: '#logout-button',
                description: 'Log out of your account',
              },
            ],
          } satisfies Surface,
        ]
      : []),
    {
      id: 'navbar_ui',
      description: 'Legacy top navigation bar',
      on: NAVBAR_PAGES,
      elements: [
        {
          id: 'dark_button',
          label: 'Dark',
          role: 'button',
          selector: 'role=button[name="Dark"]',
          description: 'Switch to dark theme',
        },
        {
          id: 'log_out_button',
          label: 'LOG OUT',
          role: 'button',
          selector: 'role=button[name="LOG OUT"]',
          description: 'Sign out from top navbar',
        },
      ],
    },
    {
      id: 'new_policy_button',
      description: 'Floating create policy shortcut',
      on: NEW_POLICY_PAGES,
      elements: [
        {
          id: 'new_policy_icon_button',
          label: 'New Policy',
          role: 'button',
          selector: '#new-policy-icon-button',
          reveals: true,
          description: 'Create a new policy',
        },
      ],
    },
  ]

  return {
    version: '1',
    app: { name: 'Tanagram', description: 'Code policy and compliance platform' },
    pages,
    surfaces,
    actions,
  }
}

const CREATE_POLICY_MODAL = `
  <div role="dialog" data-modal="create_policy">
    <h2>Create Policy</h2>
    <p>Configure a new rule or policy.</p>
  </div>`

const USER_PROFILE_DROPDOWN = `
  <div role="menu" data-dropdown="user_profile">
    <button type="button" data-theme="dark">Dark</button>
    <button type="button" data-theme="light">Light</button>
    <button type="button" data-action="billing_clicked">Billing</button>
    <button id="logout-button" type="button" data-action="logout_clicked">Log out</button>
  </div>`

function renderSidebar(profileDropdown: boolean): string {
  if (profileDropdown) {
    return `
      <aside data-surface="sidebar">
        <button id="user-profile-button" type="button" data-opens-dropdown="user_profile">User Profile</button>
      </aside>`
  }
  return `
    <aside data-surface="sidebar">
      <button id="user-profile-button" type="button">User Profile</button>
      <button type="button" data-action="dark_clicked">Dark</button>
      <button type="button" data-action="light_clicked">Light</button>
      <button type="button" data-action="system_clicked">System</button>
      <button id="logout-button" type="button" data-action="logout_clicked">Log out</button>
    </aside>`
}

function renderNavbar(): string {
  return `
    <header data-surface="navbar_ui">
      <button type="button" data-action="navbar_logout_clicked">LOG OUT</button>
    </header>`
}

function renderPageBody(pathname: string): string {
  if (pathname === '/rules') {
    return '<main><h1>Rules</h1><button id="add-rule-btn" type="button" data-opens-modal="create_policy">Add Rule</button></main>'
  }
  if (pathname === '/integrations') {
    // Intentionally omits #new-policy-icon-button so stale-selector regression tests trigger STEP_NOT_FOUND.
    return '<main><h1>Integrations</h1></main>'
  }
  if (pathname === '/linear-test') {
    return `
      <main>
        <h1>Linear Test</h1>
        <form data-form="linear_issue">
          <label for="linearTitle">Title</label>
          <input id="linearTitle" name="title" type="text" required />
          <label for="linearDescription">Description</label>
          <textarea id="linearDescription" name="description" required></textarea>
          <button id="linearSubmitButton" type="submit">Create Issue</button>
        </form>
      </main>`
  }
  return `<main><h1>${pathname}</h1></main>`
}

type TanagramAppOptions = {
  profileDropdown?: boolean
}

class TanagramApp {
  readonly log: string[] = []
  readonly flowEvents: FlowEvent[] = []
  private spotter: ReturnType<typeof createSpotter> | null = null

  constructor(private readonly options: TanagramAppOptions = {}) {}

  get path(): string {
    return window.location.pathname
  }

  open(pathname: string): void {
    this.close()
    this.mount(pathname)
  }

  ask(question: string): void {
    const input = document.querySelector<HTMLInputElement>('[data-spotter-input]')!
    input.value = question
    document.querySelector<HTMLFormElement>('[data-spotter-form]')!.dispatchEvent(new Event('submit'))
  }

  messages(): string[] {
    return [...document.querySelectorAll('[data-spotter-bubble]')].map(bubble => bubble.textContent ?? '')
  }

  close(): void {
    this.spotter?.destroy()
    this.spotter = null
  }

  private mount(pathname: string): void {
    history.replaceState(null, '', pathname)
    document.body.innerHTML = '<div id="app"></div>'
    const root = document.getElementById('app')!
    root.addEventListener('click', event => this.handleClick(event))
    root.addEventListener('submit', event => this.handleSubmit(event))
    this.renderPage()
    this.spotter = createSpotter(() => ({
      location: { get href() { return window.location.href }, assign: url => this.load(url) },
      now: () => Date.now(),
      waitTimeoutMs: WAIT_TIMEOUT_MS,
    }))
    this.spotter.init({
      proxyUrl: PROXY_URL,
      onFlowEvent: event => { this.flowEvents.push(event) },
    })
  }

  // Unlike close(), a full page load must not destroy the widget or clear sessionStorage before resume().
  private load(url: string): void {
    const nextPath = new URL(url, window.location.href).pathname
    this.log.push(`load:${nextPath}`)
    setTimeout(() => this.mount(nextPath))
  }

  private renderPage(): void {
    const parts: string[] = []
    if (NAVBAR_PAGES.includes(this.path)) parts.push(renderNavbar())
    if (SIDEBAR_PAGES.includes(this.path)) parts.push(renderSidebar(this.options.profileDropdown === true))
    parts.push(renderPageBody(this.path))
    document.getElementById('app')!.innerHTML = parts.join('')
  }

  private handleClick(event: Event): void {
    const target = event.target as HTMLElement
    const dropdownBtn = target.closest<HTMLElement>('[data-opens-dropdown]')
    if (dropdownBtn) {
      const name = dropdownBtn.dataset.opensDropdown!
      this.log.push(`opened_dropdown:${name}`)
      if (!document.querySelector(`[data-dropdown="${name}"]`)) {
        const container = dropdownBtn.closest('aside') ?? document.getElementById('app')!
        container.insertAdjacentHTML('beforeend', USER_PROFILE_DROPDOWN)
      }
    }

    const themeBtn = target.closest<HTMLElement>('[data-theme]')
    if (themeBtn) {
      const theme = themeBtn.dataset.theme!
      document.documentElement.dataset.theme = theme
      this.log.push(`theme:${theme}`)
    }

    const actionBtn = target.closest<HTMLElement>('[data-action]')
    if (actionBtn) this.log.push(actionBtn.dataset.action!)

    const modalBtn = target.closest<HTMLElement>('[data-opens-modal]')
    if (modalBtn) {
      this.log.push(`opened_modal:${modalBtn.dataset.opensModal}`)
      document.getElementById('app')!.insertAdjacentHTML('beforeend', CREATE_POLICY_MODAL)
    }
  }

  private handleSubmit(event: Event): void {
    event.preventDefault()
    const form = event.target as HTMLFormElement
    if (form.dataset.form === 'linear_issue') {
      const title = form.querySelector<HTMLInputElement>('#linearTitle')?.value ?? ''
      const description = form.querySelector<HTMLTextAreaElement>('#linearDescription')?.value ?? ''
      this.log.push(`linear_issue_created:${JSON.stringify({ title, description })}`)
    }
  }
}

type DecideContext = { systemPrompt: string; query: string; messages: ChatMessage[] }
type DecideFn = (ctx: DecideContext) => object

function lastUserMessage(messages: ChatMessage[]): string {
  return messages.filter(m => m.role === 'user').at(-1)?.content ?? ''
}

function createScriptedClient(decide: DecideFn): { client: ChatClient; prompts: string[] } {
  const prompts: string[] = []
  const client: ChatClient = {
    chat: {
      completions: {
        create: async ({ messages }) => {
          const systemPrompt = messages[0]?.content ?? ''
          prompts.push(systemPrompt)
          const decision = decide({ systemPrompt, query: lastUserMessage(messages), messages })
          return {
            choices: [{ message: { content: JSON.stringify(decision) } }],
            usage: MOCK_USAGE,
          }
        },
      },
    },
  }
  return { client, prompts }
}

type ProxyHandler = (req: RequestLike, res: { json(data: unknown): void; status(code: number): unknown }) => Promise<void>
type ApiCall = { method: string; url: string; body?: unknown }
type ApiMockResponse = { status?: number; body: unknown }
type ApiHandler = (call: ApiCall) => ApiMockResponse | undefined

type RoutingFetchOptions = {
  proxy: ProxyHandler
  apiCalls: ApiCall[]
  replies: AgentResponse[]
  apiHandler?: ApiHandler
}

function parseJsonBody(raw: BodyInit | null | undefined): unknown {
  if (typeof raw !== 'string' || raw.length === 0) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function createRoutingFetch({ proxy, apiCalls, replies, apiHandler }: RoutingFetchOptions): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === PROXY_URL) {
      let sent: unknown
      let statusCode = 200
      const res = {
        json: (data: unknown) => { sent = data },
        status: (code: number) => { statusCode = code; return res },
      }
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as { type?: unknown }
      await proxy({ body: reqBody }, res)
      if (reqBody.type !== 'flow') replies.push(sent as AgentResponse)
      return new Response(JSON.stringify(sent), { status: statusCode, headers: { 'Content-Type': 'application/json' } })
    }
    const body = parseJsonBody(init?.body)
    const call: ApiCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url,
      ...(body !== undefined ? { body } : {}),
    }
    apiCalls.push(call)
    const mocked = apiHandler?.(call)
    if (mocked) {
      return new Response(JSON.stringify(mocked.body), {
        status: mocked.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  }
}

function mapJsonOf(prompt: string): {
  pages: Array<{ path: string; elements?: Array<{ id: string; label: string }> }>
  surfaces: Array<{ id: string; pageCount?: number; elements?: Array<{ id: string }> }>
  actions: Array<{ name: string }>
  current?: { path: string; title?: string; surfaces?: string[] }
} {
  const marker = 'App map:\n'
  const start = prompt.indexOf(marker)
  if (start < 0) throw new Error('prompt lacks App map')
  return JSON.parse(prompt.slice(start + marker.length))
}

type SimulationOptions = {
  profileDropdown?: boolean
  apiHandler?: ApiHandler
}

type Harness = {
  app: TanagramApp
  events: SpotterEvent[]
  prompts: string[]
  apiCalls: ApiCall[]
  replies: AgentResponse[]
  cleanup: () => void
}

function setupSimulation(graph: Graph, decide: DecideFn, options: SimulationOptions = {}): Harness {
  const events: SpotterEvent[] = []
  const apiCalls: ApiCall[] = []
  const replies: AgentResponse[] = []
  const { client, prompts } = createScriptedClient(decide)
  const proxy = createSpotterProxy({
    config: graph,
    llm: { client, model: MODEL },
    onAnalytics: event => { events.push(event) },
  })
  vi.stubGlobal('fetch', createRoutingFetch({ proxy, apiCalls, replies, apiHandler: options.apiHandler }))
  const app = new TanagramApp({ profileDropdown: options.profileDropdown })
  return {
    app,
    events,
    prompts,
    apiCalls,
    replies,
    cleanup: () => {
      app.close()
      document.body.innerHTML = ''
      delete document.documentElement.dataset.theme
      vi.unstubAllGlobals()
    },
  }
}

describe('Tanagram real-world map & routing regressions (docs/map_cases.md)', () => {
  let activeHarness: Harness | null = null

  beforeEach(() => {
    sessionStorage.clear()
  })

  afterEach(() => {
    activeHarness?.cleanup()
    activeHarness = null
  })

  it('Case 1a: "switch to dark mode" without a dark action highlights sidebar control on /rules and logs enriched telemetry', async () => {
    const decision = {
      type: 'go',
      page: '/rules',
      element: 'dark_button',
      message: 'Use the Dark button in the sidebar on this page.',
    }
    activeHarness = setupSimulation(buildTanagramGraph({ includeDarkAction: false }), () => decision)
    const { app, events, prompts, apiCalls } = activeHarness

    app.open('/rules')
    app.ask('switch to dark mode')

    await vi.waitFor(() => {
      expect(document.querySelector('[data-spotter-overlay]')).not.toBeNull()
    })

    const systemPrompt = prompts[0]
    const map = mapJsonOf(systemPrompt)
    expect(systemPrompt).not.toContain('dark mode on')
    expect(systemPrompt).not.toContain('change_theme')
    expect(systemPrompt).toContain('Never repurpose an unrelated action')
    expect(map.surfaces.find(s => s.id === 'sidebar')?.pageCount).toBe(9)
    expect(map.surfaces.find(s => s.id === 'sidebar')?.elements?.some(e => e.id === 'dark_button')).toBe(true)
    expect(map.actions).toEqual([])
    expect(map.current).toEqual({ path: '/rules', title: 'Rules', surfaces: ['sidebar'] })

    expect(app.path).toBe('/rules')
    expect(document.querySelector('[data-spotter-tooltip]')?.textContent).toBe('Switch to dark theme')
    expect(app.log).toEqual([])
    expect(apiCalls).toEqual([])

    const queryEvent = events.find((e): e is QueryEvent => e.type === 'query')
    expect(queryEvent).toBeDefined()
    expect(queryEvent?.traceId).toBeTruthy()
    expect(queryEvent?.model).toBe(MODEL)
    expect(queryEvent?.usage).toEqual({
      promptTokens: 1800,
      completionTokens: 45,
      cachedTokens: 1500,
    })
    expect(queryEvent?.decision).toEqual(decision)
  })

  it('Case 1b: "switch to dark mode" with duplicate-surface dark_button click action clicks Dark in place on /rules and /integrations', async () => {
    activeHarness = setupSimulation(buildTanagramGraph({ includeDarkAction: true }), () => ({
      type: 'do',
      action: 'dark_button',
      args: {},
      message: 'Switching to dark mode.',
    }))
    const { app, prompts } = activeHarness

    app.open('/rules')
    app.ask('switch to dark mode')
    await vi.waitFor(() => expect(app.log).toEqual(['dark_clicked']))
    expect(app.path).toBe('/rules')
    expect(mapJsonOf(prompts[0]).actions.map(a => a.name)).toContain('dark_button')

    app.log.length = 0
    app.open('/integrations')
    app.ask('switch to dark mode')
    await vi.waitFor(() => expect(app.log).toEqual(['dark_clicked']))
    expect(app.path).toBe('/integrations')
    expect(mapJsonOf(prompts[1]).actions.map(a => a.name)).toContain('dark_button')
  })

  it('Case 2: "can we create a policy" from /rules clicks create_policy_cta in place and opens modal without leaving /rules', async () => {
    activeHarness = setupSimulation(buildTanagramGraph(), () => ({
      type: 'go',
      page: '/rules',
      element: 'create_policy_cta',
      message: 'Click Add Rule on this page to create a policy.',
    }))
    const { app, prompts } = activeHarness

    app.open('/rules')
    app.ask('can we create a policy')

    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"][data-modal="create_policy"]')).not.toBeNull()
    })

    const map = mapJsonOf(prompts[0])
    expect(map.current).toEqual({ path: '/rules', title: 'Rules', surfaces: ['sidebar'] })
    const rulesPage = map.pages.find(p => p.path === '/rules')
    expect(rulesPage?.elements?.some(e => e.id === 'create_policy_cta' && e.label === 'Add Rule')).toBe(true)

    expect(app.log).toEqual(['opened_modal:create_policy'])
    expect(app.path).toBe('/rules')
    expect(app.messages()).toEqual([
      'can we create a policy',
      'Click Add Rule on this page to create a policy.',
    ])
  })

  it('Case 3: stale #new-policy-icon-button on /integrations shows STEP_NOT_FOUND, beacons flow_step_failed, formats CLI log, and counts in buildReport', async () => {
    const assistantMessage = "Let's create a new policy from the Integrations page."
    activeHarness = setupSimulation(buildTanagramGraph(), () => ({
      type: 'go',
      page: '/integrations',
      element: 'new_policy_icon_button',
      message: assistantMessage,
    }))
    const { app, events } = activeHarness

    app.open('/integrations')
    expect(document.querySelector('#new-policy-icon-button')).toBeNull()
    app.ask('can we create a policy')

    await vi.waitFor(() => {
      expect(events.some(e => e.type === 'flow' && e.event === 'flow_step_failed')).toBe(true)
    })

    expect(app.messages()).toContain(assistantMessage)
    expect(app.messages()).toContain(STEP_NOT_FOUND)

    const flowEvent = events.find((e): e is FlowLogEvent => e.type === 'flow')
    expect(flowEvent).toMatchObject({
      type: 'flow',
      event: 'flow_step_failed',
      selector: '#new-policy-icon-button',
      reason: 'selector_not_found',
      query: 'can we create a policy',
      path: '/integrations',
      stepIndex: 0,
      totalSteps: 1,
    })

    const cliLine = formatQueryLog(flowEvent!)
    expect(cliLine).toContain('flow_step_failed')
    expect(cliLine).toContain('#new-policy-icon-button')

    const report = buildReport(events)
    expect(report.flowFailures).toBe(1)
    expect(report.total).toBe(1)
  })

  it('Case 4: "logout" exposes only logout_button on /rules, clicks in place, and prefixes dev logs with current pathname on /rules and /integrations', async () => {
    activeHarness = setupSimulation(buildTanagramGraph(), ({ systemPrompt }) => {
      const onRules = mapJsonOf(systemPrompt).current?.path === '/rules'
      return {
        type: 'do',
        action: onRules ? 'logout_button' : 'log_out_button',
        args: {},
        message: 'Logging you out.',
      }
    })
    const { app, events, prompts } = activeHarness

    app.open('/rules')
    app.ask('logout')
    await vi.waitFor(() => expect(app.log).toEqual(['logout_clicked']))

    const rulesActions = mapJsonOf(prompts[0]).actions.map(a => a.name)
    expect(rulesActions).toContain('logout_button')
    expect(rulesActions).not.toContain('log_out_button')
    expect(app.path).toBe('/rules')

    const rulesEvent = events.filter((e): e is QueryEvent => e.type === 'query')[0]
    expect(formatQueryLog(rulesEvent).startsWith('[/rules] ')).toBe(true)

    app.log.length = 0
    app.open('/integrations')
    app.ask('logout')
    await vi.waitFor(() => expect(app.log).toEqual(['navbar_logout_clicked']))
    expect(app.path).toBe('/integrations')

    const integrationsEvent = events.filter((e): e is QueryEvent => e.type === 'query')[1]
    expect(formatQueryLog(integrationsEvent).startsWith('[/integrations] ')).toBe(true)
  })

  it('Case 5: prefix before "User is on:" is byte-for-byte identical across /rules and /metrics for prompt caching', async () => {
    const graph = buildTanagramGraph({ includeNavbarLogoutAction: false, includeDarkAction: false })
    activeHarness = setupSimulation(graph, () => ({
      type: 'say',
      message: 'All set.',
    }))
    const { app, prompts, events } = activeHarness

    app.open('/rules')
    app.ask('hello there')
    await vi.waitFor(() => expect(events).toHaveLength(1))

    app.open('/metrics')
    app.ask('hello there')
    await vi.waitFor(() => expect(events).toHaveLength(2))

    const marker = ',"current":'
    const rulesParts = prompts[0].split(marker)
    const metricsParts = prompts[1].split(marker)

    expect(rulesParts).toHaveLength(2)
    expect(metricsParts).toHaveLength(2)
    expect(rulesParts[1].includes('\n')).toBe(false)
    expect(metricsParts[1].includes('\n')).toBe(false)

    expect(rulesParts[0]).toBe(metricsParts[0])
    expect(rulesParts[1]).toContain('"/rules"')
    expect(metricsParts[1]).toContain('"/metrics"')
    expect(rulesParts[1]).not.toBe(metricsParts[1])
  })
})

describe('Multi-step browser & API simulations', () => {
  let activeHarness: Harness | null = null

  beforeEach(() => {
    sessionStorage.clear()
  })

  afterEach(() => {
    activeHarness?.cleanup()
    activeHarness = null
  })

  it('Multi-step Case A: opens closed profile dropdown then clicks Dark to mutate theme state on /rules', async () => {
    const graph = buildTanagramGraph({ includeDarkAction: true, profileDropdown: true })
    activeHarness = setupSimulation(
      graph,
      () => ({
        type: 'do',
        action: 'dark_button',
        args: {},
        message: 'Opening your profile menu and switching to dark mode.',
      }),
      { profileDropdown: true },
    )
    const { app, events, replies } = activeHarness

    app.open('/rules')
    expect(document.querySelector('[data-dropdown="user_profile"]')).toBeNull()
    expect(document.querySelector('[data-theme="dark"]')).toBeNull()
    expect(document.querySelector('#logout-button')).toBeNull()

    app.ask('switch to dark mode')

    await vi.waitFor(() => {
      expect(app.flowEvents.some(e => e.type === 'flow_completed')).toBe(true)
    })

    const reply = replies[0] as NavigateReply
    expect(reply.type).toBe('navigate')
    expect(reply.steps).toHaveLength(2)
    expect(reply.steps[0]).toMatchObject({ selector: '#user-profile-button', interactionType: 'click' })
    expect(reply.steps[1]).toMatchObject({ selector: 'role=button[name="Dark"]', interactionType: 'press' })

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(app.log).toEqual(['opened_dropdown:user_profile', 'theme:dark'])
    expect(app.path).toBe('/rules')
    expect(events.some(e => e.type === 'flow' && e.event === 'flow_step_failed')).toBe(false)
    expect(app.flowEvents.some(e => e.type === 'flow_step_failed')).toBe(false)
  })

  it('Multi-step Case B: opens closed profile dropdown then clicks logout without leaving /rules', async () => {
    const graph = buildTanagramGraph({ includeDarkAction: true, profileDropdown: true })
    activeHarness = setupSimulation(
      graph,
      () => ({
        type: 'do',
        action: 'logout_button',
        args: {},
        message: 'Opening your profile menu to log out.',
      }),
      { profileDropdown: true },
    )
    const { app, events, replies } = activeHarness

    app.open('/rules')
    expect(document.querySelector('#logout-button')).toBeNull()

    app.ask('logout')

    await vi.waitFor(() => {
      expect(app.flowEvents.some(e => e.type === 'flow_completed')).toBe(true)
    })

    const reply = replies[0] as NavigateReply
    expect(reply.type).toBe('navigate')
    expect(reply.steps).toHaveLength(2)
    expect(reply.steps[0]).toMatchObject({ selector: '#user-profile-button', interactionType: 'click' })
    expect(reply.steps[1]).toMatchObject({ selector: '#logout-button', interactionType: 'press' })

    expect(app.log).toEqual(['opened_dropdown:user_profile', 'logout_clicked'])
    expect(app.path).toBe('/rules')
    expect(events.some(e => e.type === 'flow' && e.event === 'flow_step_failed')).toBe(false)
    expect(app.flowEvents.some(e => e.type === 'flow_step_failed')).toBe(false)
  })

  it('Multi-step Case C: navigates from /rules to /linear-test, fills title and description, and submits form', async () => {
    const graph = buildTanagramGraph({ includeLinearForm: true })
    activeHarness = setupSimulation(graph, () => ({
      type: 'do',
      action: 'create_linear_issue',
      args: {
        title: 'Fix dark mode',
        description: 'Open dropdown first',
      },
      message: 'Taking you to Linear Test to create the issue.',
    }))
    const { app, events, replies } = activeHarness

    app.open('/rules')
    app.ask('create a linear issue titled Fix dark mode with description Open dropdown first')

    await vi.waitFor(() => {
      expect(app.flowEvents.some(e => e.type === 'flow_completed')).toBe(true)
    })

    const reply = replies[0] as NavigateReply
    expect(reply.type).toBe('navigate')
    expect(reply.path).toBe('/linear-test')
    expect(reply.steps).toHaveLength(4)
    expect(reply.steps[0]).toMatchObject({ path: '/linear-test', interactionType: 'click' })
    expect(reply.steps[1]).toMatchObject({ selector: '#linearTitle', interactionType: 'fill', value: 'Fix dark mode' })
    expect(reply.steps[2]).toMatchObject({ selector: '#linearDescription', interactionType: 'fill', value: 'Open dropdown first' })
    expect(reply.steps[3]).toMatchObject({ selector: '#linearSubmitButton', interactionType: 'press' })

    expect(app.path).toBe('/linear-test')
    expect((document.querySelector('#linearTitle') as HTMLInputElement).value).toBe('Fix dark mode')
    expect((document.querySelector('#linearDescription') as HTMLTextAreaElement).value).toBe('Open dropdown first')
    expect(app.log).toEqual([
      'load:/linear-test',
      'linear_issue_created:{"title":"Fix dark mode","description":"Open dropdown first"}',
    ])
    expect(events.some(e => e.type === 'flow' && e.event === 'flow_step_failed')).toBe(false)
  })

  it('Multi-step Case D: chains GET /api/policies -> PUT /api/policies/pol_42 -> final confirmation across 3 rounds', async () => {
    const graph = buildTanagramGraph({ includeListPolicies: true })
    activeHarness = setupSimulation(
      graph,
      ({ messages }) => {
        const toolMessages = messages.filter(m => m.role === 'user' && m.content.startsWith('Tool result for '))
        if (toolMessages.length === 0) {
          return {
            type: 'do',
            action: 'list_policies',
            args: {},
            message: 'Looking up policies.',
          }
        }
        if (toolMessages.length === 1) {
          const listResult = toolMessages[0].content
          expect(listResult).toContain('Tool result for list_policies')
          expect(listResult).toContain('pol_42')
          return {
            type: 'do',
            action: 'update_policy',
            args: { policy_id: 'pol_42', enabled_status: false },
            message: 'Disabling the PII logging policy.',
          }
        }
        expect(toolMessages[1].content).toContain('Tool result for update_policy')
        return {
          type: 'say',
          message: 'Disabled the PII logging policy.',
        }
      },
      {
        apiHandler: call => {
          if (call.method === 'GET' && call.url === '/api/policies') {
            return { body: [{ id: 'pol_42', name: 'PII logging policy', enabled_status: true }] }
          }
          if (call.method === 'PUT' && call.url === '/api/policies/pol_42') {
            return { body: { id: 'pol_42', name: 'PII logging policy', enabled_status: false } }
          }
          return undefined
        },
      },
    )
    const { app, events, apiCalls } = activeHarness

    app.open('/rules')
    app.ask('disable the PII logging policy')

    await vi.waitFor(() => {
      expect(app.messages()).toContain('Disabled the PII logging policy.')
    })

    expect(apiCalls).toEqual([
      { method: 'GET', url: '/api/policies' },
      { method: 'PUT', url: '/api/policies/pol_42', body: { enabled_status: false } },
    ])

    const queryEvents = events.filter((e): e is QueryEvent => e.type === 'query')
    expect(queryEvents).toHaveLength(3)
    expect(queryEvents[0]).toMatchObject({
      responseType: 'call',
      actionName: 'list_policies',
      requestUrl: 'GET /api/policies',
    })
    expect(queryEvents[1]).toMatchObject({
      round: 2,
      responseType: 'call',
      actionName: 'update_policy',
      actionArgs: { policy_id: 'pol_42', enabled_status: false },
      requestUrl: 'PUT /api/policies/pol_42',
      toolResults: [{ action: 'list_policies', ok: true, status: 200 }],
    })
    expect(queryEvents[2]).toMatchObject({
      round: 3,
      responseType: 'answer',
      message: 'Disabled the PII logging policy.',
      toolResults: [
        { action: 'list_policies', ok: true, status: 200 },
        { action: 'update_policy', ok: true, status: 200 },
      ],
    })
    expect(app.messages()).toEqual([
      'disable the PII logging policy',
      'Disabled the PII logging policy.',
    ])
  })
})
