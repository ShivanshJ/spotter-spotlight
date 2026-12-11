// End-to-end live-DOM & API-first simulations: real createSpotterProxy + real createSpotter + real PageController in happy-dom.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../llm/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createLLMClient: vi.fn(),
}))

import { createLLMClient, type ChatClient, type ChatMessage } from '../llm/client'
import { createSpotterProxy } from '../proxy'
import { DOM_STEP_PROMPT } from '../agent/dom-step'
import { createSpotter } from '../widget/spotter'
import { DOM_GOAL_STORAGE_KEY } from '../widget/dom-runner'
import type { DomStepRequest } from '../agent/types'
import type { Graph } from '../graph/schema'

const PROXY_URL = '/api/spotter'
const SCRIPTED_LLM = { apiKey: 'scripted', model: 'scripted' }

const GRAPH: Graph = {
  version: '1',
  surfaces: [],
  pages: [
    { path: '/rules', title: 'Rules', description: 'Security detection rules.' },
    { path: '/workspaces', parent: '/rules', title: 'Workspaces', description: 'Workspace settings.' },
    { path: '/projects', parent: '/workspaces', title: 'Projects', description: 'Projects overview.' },
    { path: '/integrations', parent: '/projects', title: 'Integrations', description: 'Connected tools.' },
    { path: '/cli', parent: '/integrations', title: 'CLI', description: 'Command-line tooling.' },
    { path: '/cli/scanner', parent: '/cli', title: 'CLI Scanner', description: 'CLI vulnerability scans.' },
    { path: '/settings/billing', title: 'Billing', description: 'Subscription plan, invoices, and payment methods.' },
  ],
  actions: [
    {
      name: 'list_scans',
      description: 'List CLI scans',
      page: '/cli/scanner',
      run: 'request',
      readOnly: true,
      request: { method: 'GET', url: '/api/tk-scans' },
    },
  ],
}

function makeRect(box: { left: number; top: number; width: number; height: number }): DOMRect {
  return {
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
    right: box.left + box.width,
    bottom: box.top + box.height,
    toJSON: () => ({}),
  } as DOMRect
}

function stubGeometry(el: HTMLElement, rect: DOMRect): void {
  Object.defineProperty(el, 'offsetWidth', { value: rect.width, configurable: true })
  Object.defineProperty(el, 'offsetHeight', { value: rect.height, configurable: true })
  el.getBoundingClientRect = () => rect
  el.getClientRects = () => [rect] as unknown as DOMRectList
}

function findIndexForText(prompt: string, label: string): number {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`\\[(\\d+)\\][^\\n]*${escaped}`).exec(prompt)
  if (!match) throw new Error(`Expected snapshot to contain "${label}", got:\n${prompt}`)
  return Number(match[1])
}

function replyJson(content: unknown) {
  return { choices: [{ message: { content: JSON.stringify(content) } }] }
}

class LiveDomApp {
  readonly navigations: string[] = []
  readonly apiCalls: string[] = []
  readonly proxyBodies: Record<string, unknown>[] = []
  readonly domStepRequests: DomStepRequest[] = []
  changePlanClicks = 0

  private spotter: ReturnType<typeof createSpotter> | null = null
  private rects = new Map<HTMLElement, DOMRect>()

  constructor(private readonly llm: ChatClient) {}

  start(initialPath: string): void {
    vi.mocked(createLLMClient).mockReturnValue(this.llm)
    const proxy = createSpotterProxy({ config: GRAPH, llm: SCRIPTED_LLM })

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === PROXY_URL) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        this.proxyBodies.push(body)
        if (body.type === 'dom_step') this.domStepRequests.push(body as unknown as DomStepRequest)
        let sent: unknown
        let status = 200
        const res = {
          json: (data: unknown) => { sent = data },
          status: (code: number) => { status = code; return res },
        }
        await proxy({ body }, res)
        return new Response(JSON.stringify(sent), { status, headers: { 'Content-Type': 'application/json' } })
      }
      if (url === '/api/tk-scans') {
        this.apiCalls.push(`${method} ${url}`)
        return new Response(
          JSON.stringify({ scans: [{ id: 'scan_1', target: 'api-repo', findings: 2 }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ error: `Unhandled fetch: ${method} ${url}` }), { status: 404 })
    })

    vi.spyOn(document, 'elementFromPoint').mockImplementation((x, y) => {
      let hit: HTMLElement | null = null
      let bestArea = Infinity
      for (const [el, rect] of this.rects) {
        if (!el.isConnected) continue
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          const area = rect.width * rect.height
          if (area <= bestArea) {
            bestArea = area
            hit = el
          }
        }
      }
      return hit
    })

    this.open(initialPath)
  }

  open(path: string): void {
    history.replaceState(null, '', path)
    this.rects.clear()
    document.body.innerHTML = '<div id="app"></div>'
    this.renderPage(path)
    this.layoutAll()

    this.spotter = createSpotter(() => ({
      location: {
        get href() { return window.location.href },
        assign: (url: string) => this.load(url),
      },
      now: () => Date.now(),
      waitTimeoutMs: 50,
      domSettleMs: 0,
    }))
    this.spotter.init({ proxyUrl: PROXY_URL })
    this.layoutAll()
  }

  ask(question: string): void {
    const input = document.querySelector<HTMLInputElement>('[data-spotter-input]')!
    input.value = question
    document.querySelector<HTMLFormElement>('[data-spotter-form]')!.dispatchEvent(new Event('submit'))
  }

  messages(): string[] {
    return [...document.querySelectorAll('[data-spotter-bubble]')].map((b) => b.textContent ?? '')
  }

  close(): void {
    this.spotter?.destroy()
    this.spotter = null
    this.rects.clear()
    delete document.documentElement.dataset.theme
    document.body.innerHTML = ''
    sessionStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  }

  private load(url: string): void {
    const nextPath = new URL(url, window.location.href).pathname
    this.navigations.push(nextPath)
    setTimeout(() => this.open(nextPath), 0)
  }

  private renderPage(path: string): void {
    const app = document.getElementById('app')!
    if (path === '/rules') {
      document.title = 'Rules'
      app.innerHTML = `
        <header>
          <button id="user-profile-button" type="button" aria-expanded="false">Profile</button>
          <div id="profile-menu-slot"></div>
        </header>
        <main><h1>Rules</h1></main>
      `
      const profileBtn = document.getElementById('user-profile-button')!
      profileBtn.addEventListener('click', () => {
        const slot = document.getElementById('profile-menu-slot')!
        if (slot.querySelector('#theme-dark')) return
        profileBtn.setAttribute('aria-expanded', 'true')
        slot.innerHTML = `
          <div role="menu">
            <button id="theme-light" type="button">Light</button>
            <button id="theme-dark" type="button">Dark</button>
          </div>
        `
        const darkBtn = document.getElementById('theme-dark')!
        darkBtn.addEventListener('click', () => {
          document.documentElement.dataset.theme = 'dark'
          darkBtn.setAttribute('aria-pressed', 'true')
        })
        this.layoutAll()
      })
      return
    }
    if (path === '/settings/billing') {
      document.title = 'Billing'
      app.innerHTML = `
        <main>
          <h1>Billing</h1>
          <button id="change-plan" type="button">Change plan</button>
        </main>
      `
      document.getElementById('change-plan')!.addEventListener('click', () => {
        this.changePlanClicks += 1
      })
      return
    }
    document.title = 'Not Found'
    app.innerHTML = '<main><h1>Not found</h1></main>'
  }

  private layoutAll(): void {
    this.rects.clear()
    const app = document.getElementById('app')
    if (app) {
      this.assignRect(app, makeRect({ left: 0, top: 0, width: 460, height: 600 }))
      for (const container of app.querySelectorAll<HTMLElement>('header, main, [role="menu"], #profile-menu-slot')) {
        this.assignRect(container, makeRect({ left: 0, top: 0, width: 460, height: 600 }))
      }
      const controls = [...app.querySelectorAll<HTMLElement>('button, a, input, select')]
      controls.forEach((el, index) => {
        this.assignRect(el, makeRect({ left: 20, top: 20 + index * 50, width: 180, height: 36 }))
      })
    }
    const widgetRoot = document.querySelector<HTMLElement>('[data-spotter-root]')
    if (widgetRoot) {
      this.assignRect(widgetRoot, makeRect({ left: 520, top: 20, width: 300, height: 400 }))
      const widgetControls = [...widgetRoot.querySelectorAll<HTMLElement>('button, input')]
      widgetControls.forEach((el, index) => {
        this.assignRect(el, makeRect({ left: 540, top: 40 + index * 50, width: 180, height: 36 }))
      })
    }
  }

  private assignRect(el: HTMLElement, rect: DOMRect): void {
    this.rects.set(el, rect)
    stubGeometry(el, rect)
  }
}

function scriptedLlm(handler: (messages: ChatMessage[]) => unknown): ChatClient {
  return {
    chat: {
      completions: {
        create: async ({ messages }) => replyJson(handler(messages)),
      },
    },
  }
}

let app: LiveDomApp | null = null

beforeEach(() => {
  sessionStorage.clear()
  delete document.documentElement.dataset.theme
})

afterEach(() => {
  app?.close()
  app = null
})

describe('live DOM act and API-first end-to-end simulations', () => {
  it('Scenario 1: executes an API action 5 pages away directly without navigating or running dom_step', async () => {
    let agentRound = 0
    const llm = scriptedLlm((messages) => {
      const system = messages[0].content
      expect(system).not.toBe(DOM_STEP_PROMPT)
      agentRound += 1
      if (agentRound === 1) {
        expect(system).toContain('list_scans')
        return { type: 'do', action: 'list_scans', args: {} }
      }
      const allText = messages.map((m) => m.content).join('\n')
      expect(allText).toContain('api-repo')
      return { type: 'say', message: 'You have 1 CLI scan: api-repo (2 findings).' }
    })

    app = new LiveDomApp(llm)
    app.start('/rules')
    app.ask('list my CLI scans')

    await vi.waitFor(() => expect(app!.messages().at(-1)).toBe('You have 1 CLI scan: api-repo (2 findings).'))
    expect(app.apiCalls).toEqual(['GET /api/tk-scans'])
    expect(app.navigations).toEqual([])
    expect(window.location.pathname).toBe('/rules')
    expect(app.domStepRequests).toHaveLength(0)
  })

  it('Scenario 2: opens a closed profile dropdown and switches to Dark mode via 2-step live DOM control', async () => {
    let domRound = 0
    const llm = scriptedLlm((messages) => {
      if (messages[0].content === DOM_STEP_PROMPT) {
        domRound += 1
        const userPrompt = messages[1].content
        expect(userPrompt).not.toContain('Ask Spotter')
        if (domRound === 1) {
          expect(userPrompt).not.toContain('Dark')
          const profileIndex = findIndexForText(userPrompt, 'Profile')
          expect(profileIndex).toBe(0)
          return { op: 'click', index: profileIndex, reason: 'Open profile menu' }
        }
        if (domRound === 2) {
          expect(userPrompt).toContain('Prior steps:')
          const darkIndex = findIndexForText(userPrompt, 'Dark')
          return { op: 'click', index: darkIndex, reason: 'Select Dark mode' }
        }
        expect(userPrompt).toContain('2. click')
        return { op: 'done', message: 'Switched to dark mode.' }
      }
      return {
        type: 'act',
        page: '/rules',
        goal: 'Switch to dark mode',
        mode: 'do',
        message: 'Switching to dark mode...',
      }
    })

    app = new LiveDomApp(llm)
    app.start('/rules')
    expect(document.getElementById('theme-dark')).toBeNull()
    expect(document.documentElement.dataset.theme).toBeUndefined()

    app.ask('switch to dark mode')

    await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'), { timeout: 5000 })
    await vi.waitFor(() => expect(app!.messages().at(-1)).toBe('Switched to dark mode.'), { timeout: 5000 })

    expect(app.domStepRequests).toHaveLength(3)
    expect(app.domStepRequests[0].state.content).not.toContain('Dark')
    expect(app.domStepRequests[1].state.content).toContain('Dark')
    expect(app.domStepRequests.every((r) => !r.state.content.includes('Ask Spotter'))).toBe(true)
    expect(app.navigations).toEqual([])
    expect(document.querySelector('[data-spotter-working]')).toBeNull()
  })

  it('Scenario 3: persists DomGoal across cross-page navigation and highlights Change plan without clicking it', async () => {
    const llm = scriptedLlm((messages) => {
      if (messages[0].content === DOM_STEP_PROMPT) {
        const userPrompt = messages[1].content
        expect(userPrompt).toContain('Mode: locate')
        expect(userPrompt).toContain('/settings/billing')
        const changePlanIndex = findIndexForText(userPrompt, 'Change plan')
        return {
          op: 'highlight',
          index: changePlanIndex,
          message: 'Click Change plan to update your subscription.',
        }
      }
      return {
        type: 'act',
        page: '/settings/billing',
        goal: 'Locate Change plan button',
        mode: 'locate',
        message: 'Opening Billing to show you where to change your plan.',
      }
    })

    app = new LiveDomApp(llm)
    app.start('/rules')
    app.ask('where do I change my plan?')

    await vi.waitFor(() => expect(document.querySelector('[data-spotter-tooltip]')?.textContent).toBe(
      'Click Change plan to update your subscription.',
    ), { timeout: 5000 })

    expect(window.location.pathname).toBe('/settings/billing')
    expect(app.navigations).toEqual(['/settings/billing'])
    expect(document.querySelector('[data-spotter-overlay]')).not.toBeNull()
    expect(app.changePlanClicks).toBe(0)
    expect(sessionStorage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(app.domStepRequests).toHaveLength(1)
    expect(app.domStepRequests[0].mode).toBe('locate')
    expect(app.messages()).toEqual([
      'where do I change my plan?',
      'Opening Billing to show you where to change your plan.',
      'Click Change plan to update your subscription.',
    ])
  })
})
