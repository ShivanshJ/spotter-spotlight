import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  sendQuery: vi.fn(),
}))

import { sendQuery, SpotterRequestError } from './client'
import { createSpotter } from './spotter'
import type { FlowEvent } from './flow-runner'
import type { AgentQuery, CallReply, Choice, NavigateReply, NavigateStep } from '../agent/types'

const step = (selector: string, description: string): NavigateStep => ({ selector, description, interactionType: 'click' })
const THREE_STEPS = [step('#one', 'First'), step('#two', 'Second'), step('#three', 'Third')]

let fakeLocation: { href: string; assign: ReturnType<typeof vi.fn>; reload?: ReturnType<typeof vi.fn> }
let spotter: ReturnType<typeof createSpotter>

function newSpotter() {
  return createSpotter(() => ({ location: fakeLocation, now: () => Date.now(), waitTimeoutMs: 30 }))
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
