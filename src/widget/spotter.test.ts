import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  sendQuery: vi.fn(),
}))

import { sendQuery, SpotterRequestError } from './client'
import { createSpotter } from './spotter'
import { DOM_GOAL_STORAGE_KEY } from './dom-runner'
import type { DomDriver } from './dom-adapter'
import type { FlowEvent } from './flow-runner'
import type { ActReply, AgentQuery, CallReply, Choice, DomSnapshot, DomStepReply, DomStepRequest, NavigateReply, NavigateStep } from '../agent/types'

const step = (selector: string, description: string): NavigateStep => ({ selector, description, interactionType: 'click' })
const THREE_STEPS = [step('#one', 'First'), step('#two', 'Second'), step('#three', 'Third')]

let fakeLocation: { href: string; assign: ReturnType<typeof vi.fn>; reload?: ReturnType<typeof vi.fn> }
let spotter: ReturnType<typeof createSpotter>

function newSpotter() {
  return createSpotter(() => ({ location: fakeLocation, now: () => Date.now(), waitTimeoutMs: 30, domSettleMs: 0 }))
}

function tooltipText(): string | null {
  return document.querySelector('[data-spotter-tooltip]')?.textContent ?? null
}

function clickTarget(id: string): void {
  document.getElementById(id)!.click()
}

const navigate = (steps: NavigateStep[]): NavigateReply => ({ type: 'navigate', message: 'Here you go', steps, path: '/there', breadcrumb: ['There'] })
const run = (action: string): Choice => ({ label: action, reply: { type: 'run', action, args: {} } })

function type(text: string): void {
  const input = document.querySelector<HTMLInputElement>('[data-spotter-input]')!
  input.value = text
  document.querySelector<HTMLFormElement>('[data-spotter-form]')!.dispatchEvent(new Event('submit'))
}

function bubbles(): string[] {
  return [...document.querySelectorAll('[data-spotter-bubble]')].map((b) => b.textContent ?? '')
}

async function ask(steps: NavigateStep[]): Promise<void> {
  vi.mocked(sendQuery).mockResolvedValue(navigate(steps))
  type('take me there')
  await vi.waitFor(() => expect(sendQuery).toHaveBeenCalled())
}

async function offerChoices(choices: Choice[]): Promise<void> {
  vi.mocked(sendQuery).mockResolvedValueOnce({ type: 'offer', message: 'Which one?', choices })
  type('theme')
  await vi.waitFor(() => expect(document.querySelectorAll('[data-spotter-choice]')).toHaveLength(choices.length))
}

beforeEach(() => {
  sessionStorage.clear()
  document.body.innerHTML = '<button id="one">1</button><button id="two">2</button><button id="three">3</button>'
  fakeLocation = { href: 'https://app.test/', assign: vi.fn() }
  spotter = newSpotter()
})

afterEach(() => {
  spotter.destroy()
  sessionStorage.clear()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('a step that cannot be found', () => {
  it('tells the user in the chat and reports flow_step_failed to proxyUrl', async () => {
    const customFetch = vi.fn().mockResolvedValue({ ok: true })
    spotter.init({ proxyUrl: '/p', mode: 'guided', fetch: customFetch })
    await ask([step('#missing', 'Missing')])
    await vi.waitFor(() => expect(bubbles().at(-1)).toMatch(/couldn't find that on this page/))
    expect(customFetch).toHaveBeenCalledWith('/p', expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
    }))
    const sent = JSON.parse(customFetch.mock.calls[0][1].body as string)
    expect(sent).toEqual({
      type: 'flow',
      event: 'flow_step_failed',
      url: 'https://app.test/',
      stepIndex: 0,
      totalSteps: 1,
      selector: '#missing',
      reason: 'selector_not_found',
      message: "I couldn't find that on this page, so I can't point to it. My map of the app may be out of date.",
      query: 'take me there',
      path: '/there',
    })
  })
})

describe('guided flow', () => {
  it('highlights each step in turn and reports completion', async () => {
    const events: FlowEvent[] = []
    spotter.init({ proxyUrl: '/p', mode: 'guided', onFlowEvent: (e) => events.push(e) })
    await ask(THREE_STEPS)

    await vi.waitFor(() => expect(tooltipText()).toBe('First'))
    clickTarget('one')
    await vi.waitFor(() => expect(tooltipText()).toBe('Second'))
    clickTarget('two')
    await vi.waitFor(() => expect(tooltipText()).toBe('Third'))
    clickTarget('three')
    await vi.waitFor(() => expect(events.map((e) => e.type)).toEqual(['flow_started', 'flow_completed']))
    expect(tooltipText()).toBeNull()
    expect(sessionStorage.getItem('spotter:flow')).toBeNull()
  })

  it('shows the navigate message', async () => {
    spotter.init({ proxyUrl: '/p', mode: 'guided' })
    await ask(THREE_STEPS)
    await vi.waitFor(() => expect(bubbles()).toEqual(['take me there', 'Here you go']))
  })
})

describe('resume after a page load', () => {
  function loadPage(href: string): void {
    document.querySelector('[data-spotter-root]')?.remove()
    fakeLocation = { ...fakeLocation, href }
    spotter = newSpotter()
  }

  it('brings back the open chat and what was said', async () => {
    spotter.init({ proxyUrl: '/p', mode: 'guided' })
    document.querySelector<HTMLElement>('[data-spotter-toggle]')!.click()
    await ask([step('#one', 'Light mode')])
    await vi.waitFor(() => expect(bubbles()).toContain('Here you go'))
    loadPage('https://app.test/there')
    spotter.init({ proxyUrl: '/p', mode: 'guided' })
    expect(bubbles()).toEqual(['take me there', 'Here you go'])
    expect(document.querySelector('[data-spotter-panel]')!.getAttribute('data-open')).toBe('true')
    vi.mocked(sendQuery).mockResolvedValue({ type: 'answer', message: 'Done.' })
    type('redo it')
    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Done.'))
    expect((vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery).history).toEqual([
      { role: 'user', text: 'take me there' },
      { role: 'assistant', text: 'Here you go\n[tried to go to /there, point at "Light mode"]' },
    ])
  })

  it('finishes a request that only starts with opening a page', async () => {
    const toRules: NavigateReply = { ...navigate([]), message: 'Opening Rules.', path: '/rules', next: 'add a rule named CPU', steps: [{ ...step('a[href="/rules"]', 'Go to Rules'), path: '/rules' }] }
    vi.mocked(sendQuery).mockResolvedValueOnce(toRules)
    spotter.init({ proxyUrl: '/p' })
    type('add a rule named CPU')
    await vi.waitFor(() => expect(fakeLocation.assign).toHaveBeenCalledWith('/rules'))
    expect(document.querySelector('[data-spotter-working]')).not.toBeNull()
    expect(sendQuery).toHaveBeenCalledTimes(1)

    loadPage('https://app.test/rules')
    let answer: (reply: { type: 'answer'; message: string }) => void = () => {}
    vi.mocked(sendQuery).mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    spotter.init({ proxyUrl: '/p' })
    await vi.waitFor(() => expect(sendQuery).toHaveBeenCalledTimes(2))
    expect(document.querySelector('[data-spotter-working]')).not.toBeNull()
    expect(vi.mocked(sendQuery).mock.calls[1][1]).toMatchObject({ query: 'add a rule named CPU', url: 'https://app.test/rules' })
    answer({ type: 'answer', message: 'Rule added.' })
    await vi.waitFor(() => expect(bubbles()).toEqual(['add a rule named CPU', 'Opening Rules.', 'Rule added.']))
  })

  it('does the request on the live page when a control is missing after the load', async () => {
    const domDriver: DomDriver = {
      snapshot: async () => ({ title: '', header: '', content: '[0]<button>Add Rule', footer: '' }),
      click: vi.fn(async () => 'Clicked'), input: vi.fn(), select: vi.fn(), scroll: vi.fn(),
      getElement: () => document.getElementById('one'), dispose: vi.fn(),
    }
    const steps: DomStepReply[] = [{ op: 'click', index: 0, doneAfter: false }, { op: 'done', message: 'The rule form is open.' }]
    const sent: DomStepRequest[] = []
    const customFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if (body.type !== 'dom_step') return new Response('{"ok":true}', { status: 200 })
      sent.push(body)
      return new Response(JSON.stringify(steps[sent.length - 1]), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const options = { proxyUrl: '/p', fetch: customFetch, domDriver }
    vi.mocked(sendQuery).mockResolvedValueOnce({ ...navigate([{ ...step('a[href="/rules"]', 'Go to Rules'), path: '/rules' }, step('#create-policy-cta', 'Add Rule')]), path: '/rules' })
    spotter.init(options)
    type('add a rule')
    await vi.waitFor(() => expect(fakeLocation.assign).toHaveBeenCalledWith('/rules'))

    loadPage('https://app.test/rules')
    spotter.init(options)
    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('The rule form is open.'))
    expect(sent[0].goal).toBe('add a rule')
    expect(domDriver.click).toHaveBeenCalledTimes(1)
  })

  it('finishes it without a page load, and stops after three pages', async () => {
    document.body.insertAdjacentHTML('beforeend', '<a href="/rules">Rules</a>')
    document.querySelector('a')!.addEventListener('click', event => {
      event.preventDefault()
      fakeLocation.href = 'https://app.test/rules'
    })
    vi.mocked(sendQuery).mockResolvedValue({ ...navigate([{ ...step('a[href="/rules"]', 'Go to Rules'), path: '/rules' }]), path: '/rules', next: 'add a rule' })
    spotter.init({ proxyUrl: '/p' })
    type('add a rule')
    await vi.waitFor(() => expect(sendQuery).toHaveBeenCalledTimes(4))
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('[data-spotter-input]')!.disabled).toBe(false))
    expect(sendQuery).toHaveBeenCalledTimes(4)
    expect(document.querySelector('[data-spotter-working]')).toBeNull()
  })

  it('carries on with the request after an API call loads another page', async () => {
    const apiFetch = vi.fn().mockResolvedValue(new Response('{"id":"r1"}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.mocked(sendQuery).mockResolvedValueOnce({
      type: 'call',
      message: 'Rule created.',
      calls: [{ id: 'call_1', action: 'create_rule', args: {}, method: 'POST', url: '/api/rules', readOnly: false, after: '/rules' }],
    })
    spotter.init({ proxyUrl: '/p', fetch: apiFetch })
    type('create a rule, then open it')
    await vi.waitFor(() => expect(fakeLocation.assign).toHaveBeenCalledWith('/rules'))

    loadPage('https://app.test/rules')
    vi.mocked(sendQuery).mockResolvedValueOnce({ type: 'answer', message: 'Here is your rule.' })
    spotter.init({ proxyUrl: '/p', fetch: apiFetch })
    await vi.waitFor(() => expect(bubbles()).toEqual(['create a rule, then open it', 'Rule created.', 'Here is your rule.']))
    expect(vi.mocked(sendQuery).mock.calls[1][1]).toMatchObject({
      query: 'create a rule, then open it',
      url: 'https://app.test/rules',
      history: [],
      observations: [{ action: 'create_rule', ok: true }],
    })
    expect(apiFetch).toHaveBeenCalledTimes(1)

    loadPage('https://app.test/rules')
    spotter.init({ proxyUrl: '/p', fetch: apiFetch })
    expect(sendQuery).toHaveBeenCalledTimes(2)
  })

  it('continues at the persisted index on init', async () => {
    spotter.init({ proxyUrl: '/p', mode: 'guided' })
    await ask(THREE_STEPS)
    await vi.waitFor(() => expect(tooltipText()).toBe('First'))
    clickTarget('one')
    await vi.waitFor(() => expect(tooltipText()).toBe('Second'))
    const persisted = sessionStorage.getItem('spotter:flow')!
    spotter.destroy()
    document.body.innerHTML = '<button id="one">1</button><button id="two">2</button><button id="three">3</button>'

    sessionStorage.setItem('spotter:flow', persisted)
    const events: FlowEvent[] = []
    spotter = newSpotter()
    spotter.init({ proxyUrl: '/p', mode: 'guided', onFlowEvent: (e) => events.push(e) })

    await vi.waitFor(() => expect(tooltipText()).toBe('Second'))
    clickTarget('two')
    await vi.waitFor(() => expect(tooltipText()).toBe('Third'))
    clickTarget('three')
    await vi.waitFor(() => expect(events.map((e) => e.type)).toEqual(['flow_completed']))
  })
})

describe('auto mode', () => {
  it('is the default, and clicks every step for the user', async () => {
    const clicked: string[] = []
    ;['one', 'two', 'three'].forEach((id) => document.getElementById(id)!.addEventListener('click', () => clicked.push(id)))
    const events: FlowEvent[] = []
    spotter.init({ proxyUrl: '/p', onFlowEvent: (e) => events.push(e) })
    await ask(THREE_STEPS)

    await vi.waitFor(() => expect(events.map((e) => e.type)).toEqual(['flow_started', 'flow_completed']))
    expect(clicked).toEqual(['one', 'two', 'three'])
  })
})

describe('missing step target', () => {
  it('navigates to the step path with location.assign', async () => {
    const steps = [{ ...step('#rewards', 'Rewards'), path: '/rewards' }, step('#two', 'Second')]
    spotter.init({ proxyUrl: '/p' })
    await ask(steps)
    await vi.waitFor(() => expect(fakeLocation.assign).toHaveBeenCalledWith('/rewards'))
    expect(JSON.parse(sessionStorage.getItem('spotter:flow')!).index).toBe(1)
  })
})

describe('destroy', () => {
  it('abandons an active flow', async () => {
    const events: FlowEvent[] = []
    spotter.init({ proxyUrl: '/p', mode: 'guided', onFlowEvent: (e) => events.push(e) })
    await ask(THREE_STEPS)
    await vi.waitFor(() => expect(tooltipText()).toBe('First'))
    spotter.destroy()
    expect(events.at(-1)?.type).toBe('flow_abandoned')
    expect(sessionStorage.getItem('spotter:flow')).toBeNull()
  })

  it('does not let a throwing onFlowEvent break the flow', async () => {
    spotter.init({ proxyUrl: '/p', mode: 'guided', onFlowEvent: () => { throw new Error('boom') } })
    await ask(THREE_STEPS)
    await vi.waitFor(() => expect(tooltipText()).toBe('First'))
  })
})

describe('chat', () => {
  function registerTheme(): ReturnType<typeof vi.fn> {
    const execute = vi.fn(() => 'Switched.')
    spotter.action({ name: 'set_theme', description: 'Change the theme', execute })
    spotter.action({ name: 'open_appearance', description: 'Open appearance', execute: () => 'Opened.' })
    return execute
  }

  it('runs a run reply through the registry and shows its result', async () => {
    const execute = registerTheme()
    spotter.init({ proxyUrl: '/p' })
    vi.mocked(sendQuery).mockResolvedValue({ type: 'run', action: 'set_theme', args: { mode: 'dark' } })
    type('dark mode')
    await vi.waitFor(() => expect(bubbles()).toEqual(['dark mode', 'Switched.']))
    expect(execute).toHaveBeenCalledWith({ mode: 'dark' })
  })

  it('resolves a typed number locally', async () => {
    registerTheme()
    spotter.init({ proxyUrl: '/p' })
    await offerChoices([run('set_theme'), run('open_appearance')])
    type('1')
    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Switched.'))
    expect(sendQuery).toHaveBeenCalledTimes(1)
  })

  it('runs a clicked choice', async () => {
    registerTheme()
    spotter.init({ proxyUrl: '/p' })
    await offerChoices([run('set_theme'), run('open_appearance')])
    document.querySelectorAll<HTMLButtonElement>('[data-spotter-choice]')[1].click()
    await vi.waitFor(() => expect(bubbles().slice(-2)).toEqual(['open_appearance', 'Opened.']))
    expect(sendQuery).toHaveBeenCalledTimes(1)
  })

  it('takes yes for a single choice', async () => {
    const execute = registerTheme()
    spotter.init({ proxyUrl: '/p' })
    await offerChoices([run('set_theme')])
    type('yes')
    await vi.waitFor(() => expect(execute).toHaveBeenCalled())
    expect(sendQuery).toHaveBeenCalledTimes(1)
  })

  it('cancels on no without asking the model', async () => {
    const execute = registerTheme()
    spotter.init({ proxyUrl: '/p' })
    await offerChoices([run('set_theme')])
    type('no')
    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('OK.'))
    expect(sendQuery).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
  })

  it('sends free text with the history and the manifest', async () => {
    registerTheme()
    spotter.init({ proxyUrl: '/p' })
    await offerChoices([run('set_theme'), run('open_appearance')])
    vi.mocked(sendQuery).mockResolvedValueOnce({ type: 'answer', message: 'Sure.' })
    type('something else')
    await vi.waitFor(() => expect(sendQuery).toHaveBeenCalledTimes(2))
    const body = vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery
    expect(body.history).toEqual([{ role: 'user', text: 'theme' }, { role: 'assistant', text: 'Which one?\n1. set_theme\n2. open_appearance' }])
    expect(body.actions?.map((a) => a.name)).toEqual(['set_theme', 'open_appearance'])
  })

  it('tells the agent what it did, so a follow-up can build on it', async () => {
    spotter.init({ proxyUrl: '/p', mode: 'guided' })
    await ask([step('#one', 'Light mode')])
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('[data-spotter-input]')!.disabled).toBe(false))
    type('redo it')
    await vi.waitFor(() => expect(sendQuery).toHaveBeenCalledTimes(2))
    expect((vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery).history).toEqual([
      { role: 'user', text: 'take me there' },
      { role: 'assistant', text: 'Here you go\n[tried to go to /there, point at "Light mode"]' },
    ])
  })

  it('tells the agent when what it tried failed', async () => {
    spotter.init({ proxyUrl: '/p', mode: 'guided', fetch: vi.fn().mockResolvedValue({ ok: true }) })
    await ask([step('#missing', 'Light mode')])
    await vi.waitFor(() => expect(bubbles().at(-1)).toMatch(/couldn't find that on this page/))
    type('redo it')
    await vi.waitFor(() => expect(sendQuery).toHaveBeenCalledTimes(2))
    expect((vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery).history).toEqual([
      { role: 'user', text: 'take me there' },
      { role: 'assistant', text: 'Here you go\n[tried to go to /there, point at "Light mode"]' },
      { role: 'assistant', text: expect.stringMatching(/couldn't find that on this page/) },
    ])
  })

  it('shows the message of an error response', async () => {
    spotter.init({ proxyUrl: '/p' })
    vi.mocked(sendQuery).mockResolvedValueOnce({ type: 'error', message: 'Try later.' })
    type('hello')
    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Try later.'))
  })

  it('lists an action registered before init in the manifest', async () => {
    spotter.action({ name: 'early', description: 'Early', execute: () => {} })
    spotter.init({ proxyUrl: '/p' })
    vi.mocked(sendQuery).mockResolvedValue({ type: 'answer', message: 'Hi' })
    type('hello')
    await vi.waitFor(() => expect(sendQuery).toHaveBeenCalled())
    expect((vi.mocked(sendQuery).mock.calls[0][1] as AgentQuery).actions).toEqual([{ name: 'early', description: 'Early' }])
  })

  it('shows it is working as soon as a message is sent or a choice is picked', async () => {
    const working = () => document.querySelector('[data-spotter-working]')
    let finish: (message: string) => void = () => {}
    spotter.action({ name: 'slow', description: 'Slow', execute: () => new Promise<string>(resolve => { finish = resolve }) })
    spotter.init({ proxyUrl: '/p' })
    vi.mocked(sendQuery).mockResolvedValueOnce({ type: 'offer', message: 'Which one?', choices: [run('slow')] })
    type('theme')
    expect(working()).not.toBeNull()
    await vi.waitFor(() => expect(document.querySelector('[data-spotter-choice]')).not.toBeNull())
    await vi.waitFor(() => expect(working()).toBeNull())
    document.querySelector<HTMLButtonElement>('[data-spotter-choice]')!.click()
    expect(working()).not.toBeNull()
    finish('Done.')
    await vi.waitFor(() => expect(working()).toBeNull())
  })

  it('runs a choice once when typed and then clicked', async () => {
    const execute = registerTheme()
    spotter.init({ proxyUrl: '/p' })
    await offerChoices([run('set_theme'), run('open_appearance')])
    type('1')
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
    document.querySelector<HTMLButtonElement>('[data-spotter-choice]')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('does not run a cancelled choice when clicked', async () => {
    const execute = registerTheme()
    spotter.init({ proxyUrl: '/p' })
    await offerChoices([run('set_theme')])
    type('no')
    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('OK.'))
    document.querySelector<HTMLButtonElement>('[data-spotter-choice]')!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(execute).not.toHaveBeenCalled()
  })

  it('keeps the history alternating when onUnhandled takes the reply', async () => {
    spotter.init({ proxyUrl: '/p', onUnhandled: vi.fn() })
    vi.mocked(sendQuery).mockResolvedValueOnce({ type: 'unhandled', query: 'weather', message: 'Nope.' })
    type('weather')
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('[data-spotter-input]')!.disabled).toBe(false))
    vi.mocked(sendQuery).mockResolvedValueOnce({ type: 'answer', message: 'Hi' })
    type('hello')
    await vi.waitFor(() => expect(sendQuery).toHaveBeenCalledTimes(2))
    expect((vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery).history).toEqual([
      { role: 'user', text: 'weather' },
      { role: 'assistant', text: 'Nope.' },
    ])
  })

  it('calls onUnhandled when set', async () => {
    const onUnhandled = vi.fn()
    spotter.init({ proxyUrl: '/p', onUnhandled })
    vi.mocked(sendQuery).mockResolvedValue({ type: 'unhandled', query: 'weather', message: 'Nope.' })
    type('weather')
    await vi.waitFor(() => expect(onUnhandled).toHaveBeenCalledWith('weather'))
    expect(bubbles()).toEqual(['weather'])
  })

  it('shows the unhandled message otherwise', async () => {
    spotter.init({ proxyUrl: '/p' })
    vi.mocked(sendQuery).mockResolvedValue({ type: 'unhandled', query: 'weather', message: 'Nope.' })
    type('weather')
    await vi.waitFor(() => expect(bubbles()).toEqual(['weather', 'Nope.']))
  })
})

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    text: () => Promise.resolve(JSON.stringify(data)),
    json: () => Promise.resolve(data),
  } as unknown as Response
}

describe('tool call loop', () => {
  it('chains multiple read API calls and renders only the final concise answer without raw JSON', async () => {
    const customFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse([{ id: 'proj_hindenburg', name: 'Hindenburg', status: 'active' }]))
      .mockResolvedValueOnce(jsonResponse({ id: 'proj_hindenburg', name: 'Hindenburg', owner: 'Ada', budget: 420000 }))

    const listCall: CallReply = {
      type: 'call',
      calls: [{ id: 'call_1', action: 'list_projects', args: {}, method: 'GET', url: '/api/projects', readOnly: true }],
    }
    const detailCall: CallReply = {
      type: 'call',
      calls: [{
        id: 'call_2',
        action: 'get_project_details',
        args: { project_id: 'proj_hindenburg' },
        method: 'GET',
        url: '/api/projects/details/proj_hindenburg',
        readOnly: true,
      }],
    }

    vi.mocked(sendQuery)
      .mockResolvedValueOnce(listCall)
      .mockResolvedValueOnce(detailCall)
      .mockResolvedValueOnce({ type: 'answer', message: 'Project Hindenburg is owned by Ada with a $420,000 budget.' })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('details on project Hindenburg')

    await vi.waitFor(() => expect(bubbles()).toEqual([
      'details on project Hindenburg',
      'Project Hindenburg is owned by Ada with a $420,000 budget.',
    ]))

    expect(customFetch).toHaveBeenCalledTimes(2)
    expect(customFetch).toHaveBeenNthCalledWith(1, '/api/projects', expect.objectContaining({ method: 'GET', credentials: 'include' }))
    expect(customFetch).toHaveBeenNthCalledWith(2, '/api/projects/details/proj_hindenburg', expect.objectContaining({ method: 'GET', credentials: 'include' }))

    expect(sendQuery).toHaveBeenCalledTimes(3)
    const round2 = vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery
    expect(round2.query).toBe('details on project Hindenburg')
    expect(round2.history).toEqual([])
    expect(round2.observations).toEqual([
      {
        callId: 'call_1',
        action: 'list_projects',
        args: {},
        ok: true,
        status: 200,
        data: [{ id: 'proj_hindenburg', name: 'Hindenburg', status: 'active' }],
      },
    ])

    const round3 = vi.mocked(sendQuery).mock.calls[2][1] as AgentQuery
    expect(round3.observations).toHaveLength(2)
    expect(round3.observations?.[1].action).toBe('get_project_details')
    expect(bubbles().join('\n')).not.toContain('proj_hindenburg')
  })

  it('executes direct write with after reload and skips follow-up query', async () => {
    fakeLocation.reload = vi.fn()
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: true }))
    const logoutCall: CallReply = {
      type: 'call',
      message: 'Signing you out.',
      calls: [{
        id: 'call_1',
        action: 'sign_out',
        args: {},
        method: 'POST',
        url: '/api/auth/logout',
        readOnly: false,
        after: 'reload',
      }],
    }
    vi.mocked(sendQuery).mockResolvedValueOnce(logoutCall)

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('sign out please')

    await vi.waitFor(() => expect(fakeLocation.reload).toHaveBeenCalledTimes(1))
    expect(customFetch).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({ method: 'POST', credentials: 'include' }))
    expect(sendQuery).toHaveBeenCalledTimes(1)
    expect(bubbles()).toEqual(['sign out please', 'Signing you out.'])
  })

  it('falls back to location.assign(href) on reload when location.reload is absent', async () => {
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: true }))
    vi.mocked(sendQuery).mockResolvedValueOnce({
      type: 'call',
      calls: [{
        id: 'call_1',
        action: 'sign_out',
        args: {},
        method: 'POST',
        url: '/api/auth/logout',
        readOnly: false,
        after: 'reload',
        message: 'Signed out.',
      }],
    })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('sign out')

    await vi.waitFor(() => expect(fakeLocation.assign).toHaveBeenCalledWith('https://app.test/'))
    expect(sendQuery).toHaveBeenCalledTimes(1)
    expect(bubbles()).toEqual(['sign out', 'Signed out.'])
  })

  it('navigates immediately when a write call succeeds with a relative after path', async () => {
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ ok: true }))
    vi.mocked(sendQuery).mockResolvedValueOnce({
      type: 'call',
      calls: [{
        id: 'call_1',
        action: 'sign_out',
        args: {},
        method: 'POST',
        url: '/api/auth/logout',
        readOnly: false,
        after: '/login',
      }],
    })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('sign out')

    await vi.waitFor(() => expect(fakeLocation.assign).toHaveBeenCalledWith('/login'))
    expect(sendQuery).toHaveBeenCalledTimes(1)
    expect(bubbles()).toEqual(['sign out', 'Done.'])
  })

  it('executes a confirmed DELETE call when user clicks Yes and sends follow-up observation', async () => {
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ deleted: true }))
    const deleteReply: CallReply = {
      type: 'call',
      calls: [{
        id: 'call_1',
        action: 'delete_project',
        args: { project_id: 'proj_hindenburg' },
        method: 'DELETE',
        url: '/api/projects/proj_hindenburg',
        readOnly: false,
      }],
    }

    vi.mocked(sendQuery)
      .mockResolvedValueOnce({
        type: 'offer',
        message: 'Delete project Hindenburg?',
        choices: [{ label: 'Yes', reply: deleteReply }],
      })
      .mockResolvedValueOnce({ type: 'answer', message: 'Project Hindenburg has been deleted.' })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('delete project Hindenburg')

    await vi.waitFor(() => expect(document.querySelectorAll('[data-spotter-choice]')).toHaveLength(1))
    document.querySelector<HTMLButtonElement>('[data-spotter-choice]')!.click()

    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Project Hindenburg has been deleted.'))
    expect(customFetch).toHaveBeenCalledWith('/api/projects/proj_hindenburg', expect.objectContaining({ method: 'DELETE', credentials: 'include' }))
    expect(sendQuery).toHaveBeenCalledTimes(2)
    const followUp = vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery
    expect(followUp.observations).toEqual([
      {
        callId: 'call_1',
        action: 'delete_project',
        args: { project_id: 'proj_hindenburg' },
        ok: true,
        status: 200,
        data: { deleted: true },
      },
    ])
  })

  it('uses custom options.fetch and options.apiBaseUrl for API calls', async () => {
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ clients: 14 }))
    vi.mocked(sendQuery)
      .mockResolvedValueOnce({
        type: 'call',
        calls: [{ id: 'call_1', action: 'list_clients', args: {}, method: 'GET', url: '/clients', readOnly: true }],
      })
      .mockResolvedValueOnce({ type: 'answer', message: 'You have 14 clients.' })

    spotter.init({ proxyUrl: '/p', fetch: customFetch, apiBaseUrl: 'https://api.acme.test/v2/' })
    type('how many clients do I have?')

    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('You have 14 clients.'))
    expect(customFetch).toHaveBeenCalledWith('https://api.acme.test/v2/clients', expect.objectContaining({
      method: 'GET',
      credentials: 'include',
    }))
  })

  it('stops cleanly after MAX_TOOL_ROUNDS when the proxy keeps returning calls', async () => {
    const customFetch = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({ step: 'more' })))
    vi.mocked(sendQuery).mockResolvedValue({
      type: 'call',
      message: 'Stopped.',
      calls: [{ id: 'call_loop', action: 'list_projects', args: {}, method: 'GET', url: '/api/projects', readOnly: true }],
    })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('loop forever')

    await vi.waitFor(() => expect(bubbles()).toEqual(['loop forever', 'Stopped.']))
    expect(customFetch).toHaveBeenCalledTimes(5)
    expect(sendQuery).toHaveBeenCalledTimes(6)
  })

  it('does not reload when a write call with after reload fails and sends the error observation', async () => {
    fakeLocation.reload = vi.fn()
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'Session expired' }, 500))
    vi.mocked(sendQuery)
      .mockResolvedValueOnce({
        type: 'call',
        calls: [{
          id: 'call_1',
          action: 'sign_out',
          args: {},
          method: 'POST',
          url: '/api/auth/logout',
          readOnly: false,
          after: 'reload',
        }],
      })
      .mockResolvedValueOnce({ type: 'answer', message: 'Sign out failed: Session expired.' })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('sign out please')

    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Sign out failed: Session expired.'))
    expect(fakeLocation.reload).not.toHaveBeenCalled()
    expect(fakeLocation.assign).not.toHaveBeenCalled()
    expect(sendQuery).toHaveBeenCalledTimes(2)
    const followUp = vi.mocked(sendQuery).mock.calls[1][1] as AgentQuery
    expect(followUp.observations?.[0]).toMatchObject({ ok: false, status: 500, error: 'Session expired' })
  })

  it('executes a confirmed call reply when the user types yes', async () => {
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ deleted: true }))
    const deleteReply: CallReply = {
      type: 'call',
      calls: [{
        id: 'call_1',
        action: 'delete_project',
        args: { project_id: 'proj_1' },
        method: 'DELETE',
        url: '/api/projects/proj_1',
        readOnly: false,
      }],
    }
    vi.mocked(sendQuery)
      .mockResolvedValueOnce({
        type: 'offer',
        message: 'Delete project?',
        choices: [{ label: 'Yes', reply: deleteReply }],
      })
      .mockResolvedValueOnce({ type: 'answer', message: 'Deleted.' })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('delete project')
    await vi.waitFor(() => expect(document.querySelectorAll('[data-spotter-choice]')).toHaveLength(1))

    type('yes')
    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Deleted.'))
    expect(customFetch).toHaveBeenCalledWith('/api/projects/proj_1', expect.objectContaining({ method: 'DELETE' }))
  })

  it('renders a collapsible step dropdown for each hop and clears Working when done', async () => {
    const customFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse([{ id: 'proj_hindenburg', name: 'Hindenburg' }]))
      .mockResolvedValueOnce(jsonResponse({ id: 'proj_hindenburg', status: 'at_risk' }))
    vi.mocked(sendQuery)
      .mockResolvedValueOnce({
        type: 'call',
        calls: [{ id: 'c1', action: 'list_projects', args: {}, method: 'GET', url: '/api/projects', readOnly: true }],
      })
      .mockResolvedValueOnce({
        type: 'call',
        calls: [{ id: 'c2', action: 'get_project_details', args: { project_id: 'proj_hindenburg' }, method: 'GET', url: '/api/projects/details/proj_hindenburg', readOnly: true }],
      })
      .mockResolvedValueOnce({ type: 'answer', message: 'Hindenburg is at risk.' })

    spotter.init({ proxyUrl: '/p', fetch: customFetch })
    type('status of Hindenburg')

    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Hindenburg is at risk.'))
    const steps = [...document.querySelectorAll<HTMLDetailsElement>('[data-spotter-step]')]
    expect(steps).toHaveLength(2)
    expect(steps.every(s => !s.open)).toBe(true)
    expect(steps[0].querySelector('[data-spotter-step-preview]')?.textContent).toContain('list_projects:')
    expect(steps[0].querySelector('[data-spotter-step-arrow]')?.textContent).toBe('>')
    expect(steps[0].querySelector('[data-spotter-step-body]')?.textContent).toContain('proj_hindenburg')
    expect(steps[1].querySelector('[data-spotter-step-body]')?.textContent).toContain('at_risk')
    expect(document.querySelector('[data-spotter-working]')).toBeNull()
  })

  it('displays proxy 400 and timeout errors directly in the chat UI', async () => {
    vi.mocked(sendQuery).mockRejectedValueOnce(new SpotterRequestError('Spotter request failed (400): bad prompt'))
    spotter.init({ proxyUrl: '/p' })
    type('hello')

    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Spotter request failed (400): bad prompt'))
    const lastBubble = [...document.querySelectorAll('[data-spotter-bubble="assistant"]')].at(-1)
    expect(lastBubble?.getAttribute('data-spotter-error')).toBe('true')
  })
})

function makeDomDriver(elements: Record<number, HTMLElement> = {}, content = '[0]<button>One</button>') {
  const snapshot: DomSnapshot = { title: 'App', header: '', content, footer: '' }
  return {
    snapshot: vi.fn(async () => snapshot),
    click: vi.fn(async (index: number) => `Clicked [${index}]`),
    input: vi.fn(async (index: number, text: string) => `Typed "${text}" into [${index}]`),
    select: vi.fn(async (index: number, option: string) => `Selected "${option}" in [${index}]`),
    scroll: vi.fn(async (down: boolean) => (down ? 'Scrolled down' : 'Scrolled up')),
    getElement: vi.fn((index: number) => elements[index] ?? null),
    dispose: vi.fn(),
  } satisfies DomDriver
}

function actReply(overrides: Partial<ActReply> = {}): ActReply {
  return {
    type: 'act',
    path: '/',
    goal: 'Switch to dark mode',
    mode: 'do',
    message: 'Switching to dark mode...',
    breadcrumb: ['Home'],
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('live DOM act runner', () => {
  it('shows initial message and working state during ActReply, runs DomRunner, and displays final done message', async () => {
    const step1 = deferred<Response>()
    const customFetch = vi.fn().mockReturnValueOnce(step1.promise)
    const driver = makeDomDriver({ 0: document.getElementById('one')! })
    vi.mocked(sendQuery).mockResolvedValueOnce(actReply())

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    type('switch to dark mode')

    await vi.waitFor(() => expect(customFetch).toHaveBeenCalledTimes(1))
    expect(document.querySelector('[data-spotter-working]')).not.toBeNull()
    expect(bubbles()).toEqual(['switch to dark mode', 'Switching to dark mode...'])

    const sent = JSON.parse(customFetch.mock.calls[0][1].body as string) as DomStepRequest
    expect(sent).toMatchObject({ type: 'dom_step', goal: 'Switch to dark mode', mode: 'do', url: 'https://app.test/' })

    const doneReply: DomStepReply = { op: 'done', message: 'Switched to dark mode.' }
    step1.resolve(jsonResponse(doneReply))

    await vi.waitFor(() => expect(bubbles()).toEqual([
      'switch to dark mode',
      'Switching to dark mode...',
      'Switched to dark mode.',
    ]))
    expect(document.querySelector('[data-spotter-working]')).toBeNull()
    expect(driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('does not duplicate the chat bubble when ActReply and done messages are identical', async () => {
    const customFetch = vi.fn().mockResolvedValueOnce(jsonResponse({ op: 'done', message: 'Switched to dark mode.' }))
    const driver = makeDomDriver({ 0: document.getElementById('one')! })
    vi.mocked(sendQuery).mockResolvedValueOnce(actReply({ message: 'Switched to dark mode.' }))

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    type('dark mode')

    await vi.waitFor(() => expect(driver.dispose).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(document.querySelector('[data-spotter-working]')).toBeNull())
    expect(bubbles()).toEqual(['dark mode', 'Switched to dark mode.'])
  })

  it('highlights the resolved element via NavigatorController on highlight reply', async () => {
    const target = document.getElementById('one')!
    const customFetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ op: 'highlight', index: 0, message: 'Click here to change plan.' }),
    )
    const driver = makeDomDriver({ 0: target })
    vi.mocked(sendQuery).mockResolvedValueOnce(actReply({ mode: 'locate', message: 'Looking for that control.' }))

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    type('where is button one')

    await vi.waitFor(() => expect(tooltipText()).toBe('Click here to change plan.'))
    expect(document.querySelector('[data-spotter-overlay]')).not.toBeNull()
    expect(bubbles()).toEqual(['where is button one', 'Looking for that control.', 'Click here to change plan.'])
    expect(document.querySelector('[data-spotter-working]')).toBeNull()
  })

  it('shows error styling when DomRunner finishes with a fail reply', async () => {
    const customFetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ op: 'fail', message: 'Could not find the Dark mode toggle.' }),
    )
    const driver = makeDomDriver()
    vi.mocked(sendQuery).mockResolvedValueOnce(actReply())

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    type('dark mode')

    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Could not find the Dark mode toggle.'))
    const lastBubble = [...document.querySelectorAll('[data-spotter-bubble="assistant"]')].at(-1)
    expect(lastBubble?.getAttribute('data-spotter-error')).toBe('true')
    expect(document.querySelector('[data-spotter-working]')).toBeNull()
  })

  it('resumes a persisted DomGoal automatically on init and shows its outcome', async () => {
    const target = document.getElementById('two')!
    fakeLocation.href = 'https://app.test/settings/billing'
    sessionStorage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({
      path: '/settings/billing',
      goal: 'Locate Change plan button',
      mode: 'locate',
      startedAt: Date.now(),
    }))
    const customFetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ op: 'highlight', index: 0, message: 'Here is Change plan.' }),
    )
    const driver = makeDomDriver({ 0: target }, '[0]<button>Change plan</button>')

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })

    await vi.waitFor(() => expect(tooltipText()).toBe('Here is Change plan.'))
    expect(bubbles()).toEqual(['Here is Change plan.'])
    expect(sessionStorage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
  })

  it('shows an error bubble when a resumed DomGoal fails', async () => {
    fakeLocation.href = 'https://app.test/settings/billing'
    sessionStorage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({
      path: '/settings/billing',
      goal: 'Locate Change plan button',
      mode: 'locate',
      startedAt: Date.now(),
    }))
    const customFetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ op: 'fail', message: 'Change plan button is not on this page.' }),
    )
    const driver = makeDomDriver()

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })

    await vi.waitFor(() => expect(bubbles()).toEqual(['Change plan button is not on this page.']))
    const lastBubble = [...document.querySelectorAll('[data-spotter-bubble="assistant"]')].at(-1)
    expect(lastBubble?.getAttribute('data-spotter-error')).toBe('true')
  })

  it('cancels an active DomRunner run when destroy is called', async () => {
    const pendingStep = deferred<Response>()
    const customFetch = vi.fn().mockReturnValueOnce(pendingStep.promise)
    const driver = makeDomDriver({ 0: document.getElementById('one')! })
    vi.mocked(sendQuery).mockResolvedValueOnce(actReply())

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    type('dark mode')

    await vi.waitFor(() => expect(customFetch).toHaveBeenCalledTimes(1))
    spotter.destroy()

    expect(driver.dispose).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()

    pendingStep.resolve(jsonResponse({ op: 'done', message: 'Should be ignored' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector('[data-spotter-root]')).toBeNull()
  })

  it('cancels an active guided FlowRunner and clears spotter:flow when starting an act', async () => {
    const events: FlowEvent[] = []
    const customFetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ op: 'highlight', index: 1, message: 'Here is button two.' }),
    )
    const driver = makeDomDriver({ 1: document.getElementById('two')! })

    spotter.init({ proxyUrl: '/p', mode: 'guided', fetch: customFetch, domDriver: driver, onFlowEvent: (e) => events.push(e) })
    await ask(THREE_STEPS)
    await vi.waitFor(() => expect(tooltipText()).toBe('First'))
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('[data-spotter-input]')!.disabled).toBe(false))
    expect(sessionStorage.getItem('spotter:flow')).not.toBeNull()

    vi.mocked(sendQuery).mockResolvedValueOnce(actReply({ mode: 'locate', message: 'Finding button two.' }))
    type('where is button two')

    await vi.waitFor(() => expect(tooltipText()).toBe('Here is button two.'))
    expect(events.map((e) => e.type)).toEqual(['flow_started', 'flow_abandoned'])
    expect(sessionStorage.getItem('spotter:flow')).toBeNull()
  })

  it('cancels an in-flight resumed DomRunner when the user submits a new query', async () => {
    const resumedStep = deferred<Response>()
    const newQuery = deferred<NavigateReply>()
    const customFetch = vi.fn().mockReturnValueOnce(resumedStep.promise)
    const driver = makeDomDriver({ 0: document.getElementById('one')! })
    fakeLocation.href = 'https://app.test/settings'
    sessionStorage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({
      path: '/settings',
      goal: 'Enable dark mode',
      mode: 'do',
      startedAt: Date.now(),
    }))
    vi.mocked(sendQuery).mockReturnValueOnce(newQuery.promise)

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    await vi.waitFor(() => expect(customFetch).toHaveBeenCalledTimes(1))

    type('take me somewhere else')
    expect(driver.dispose).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-spotter-working]')).not.toBeNull()

    resumedStep.resolve(jsonResponse({ op: 'done', message: 'Stale resumed message.' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector('[data-spotter-working]')).not.toBeNull()
    expect(bubbles()).toEqual(['take me somewhere else'])

    newQuery.resolve(navigate([]))
    await vi.waitFor(() => expect(bubbles()).toEqual(['take me somewhere else', 'Here you go']))
  })

  it('recovers via live DOM when a static flow step selector is not found', async () => {
    const customFetch = vi.fn()
      .mockResolvedValueOnce({ ok: true } as Response)
      .mockResolvedValueOnce(jsonResponse({ op: 'click', index: 0, reason: 'Open menu' }))
      .mockResolvedValueOnce(jsonResponse({ op: 'done', message: 'Switched to dark mode.' }))
    const driver = makeDomDriver({ 0: document.getElementById('one')! })

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    vi.mocked(sendQuery).mockResolvedValueOnce(navigate([step('#missing', 'Dark')]))
    type('switch to dark mode')

    await vi.waitFor(() => expect(bubbles().at(-1)).toBe('Switched to dark mode.'))
    expect(driver.click).toHaveBeenCalledWith(0)
    const firstSent = JSON.parse(customFetch.mock.calls[0][1].body as string)
    expect(firstSent).toMatchObject({ type: 'flow', event: 'flow_step_failed', selector: '#missing' })
    const secondSent = JSON.parse(customFetch.mock.calls[1][1].body as string)
    expect(secondSent).toMatchObject({ type: 'dom_step', goal: 'switch to dark mode', mode: 'do' })
  })

  it('shows the specific dom_step failure reason instead of generic STEP_NOT_FOUND during flow recovery', async () => {
    const customFetch = vi.fn()
      .mockResolvedValueOnce({ ok: true } as Response)
      .mockResolvedValueOnce(jsonResponse({ op: 'fail', message: 'The Add Rule button is disabled until you connect a repository.' }))
    const driver = makeDomDriver({ 0: document.getElementById('one')! })

    spotter.init({ proxyUrl: '/p', fetch: customFetch, domDriver: driver })
    vi.mocked(sendQuery).mockResolvedValueOnce(navigate([step('#missing', 'Add Rule')]))
    type('add rule modal')

    await vi.waitFor(() =>
      expect(bubbles().at(-1)).toBe('The Add Rule button is disabled until you connect a repository.'),
    )
  })
})
