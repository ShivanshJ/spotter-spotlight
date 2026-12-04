import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./client', () => ({ sendQuery: vi.fn() }))

import { sendQuery } from './client'
import { createSpotter } from './spotter'
import type { FlowEvent } from './flow-runner'
import type { AgentQuery, Choice, NavigateReply, NavigateStep } from '../agent/types'

const step = (selector: string, description: string): NavigateStep => ({ selector, description, interactionType: 'click' })
const THREE_STEPS = [step('#one', 'First'), step('#two', 'Second'), step('#three', 'Third')]

let fakeLocation: { href: string; assign: ReturnType<typeof vi.fn> }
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
  it('tells the user in the chat', async () => {
    spotter.init({ proxyUrl: '/p', mode: 'guided' })
    await ask([step('#missing', 'Missing')])
    await vi.waitFor(() => expect(bubbles().at(-1)).toMatch(/couldn't find that on this page/))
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
