import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createDomRunner,
  DOM_GOAL_STORAGE_KEY,
  MAX_DOM_CONTENT_CHARS,
  type DomGoal,
  type DomRunnerDeps,
} from './dom-runner'
import { createDomCache } from './dom-cache'
import type { DomDriver } from './dom-adapter'
import {
  MAX_DOM_STEPS,
  type DomSnapshot,
  type DomStepReply,
  type DomStepRequest,
} from '../agent/types'

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
    raw: data,
  }
}

function makeSnapshot(content: string, title = 'App'): DomSnapshot {
  return { title, header: '', content, footer: '' }
}

interface FakeDriver extends DomDriver {
  snapshot: ReturnType<typeof vi.fn<() => Promise<DomSnapshot>>>
  click: ReturnType<typeof vi.fn<(index: number) => Promise<string>>>
  input: ReturnType<typeof vi.fn<(index: number, text: string) => Promise<string>>>
  select: ReturnType<typeof vi.fn<(index: number, option: string) => Promise<string>>>
  scroll: ReturnType<typeof vi.fn<(down: boolean) => Promise<string>>>
  getElement: ReturnType<typeof vi.fn<(index: number) => HTMLElement | null>>
  find: ReturnType<typeof vi.fn<(text: string) => string>>
  dispose: ReturnType<typeof vi.fn<() => void>>
}

function fakeDriver(elements: Record<number, HTMLElement> = {}): FakeDriver {
  return {
    snapshot: vi.fn(async () => makeSnapshot('[0]<button>OK</button>')),
    click: vi.fn(async (index: number) => `Clicked [${index}]`),
    input: vi.fn(async (index: number, text: string) => `Typed "${text}" into [${index}]`),
    select: vi.fn(async (index: number, option: string) => `Selected "${option}" in [${index}]`),
    scroll: vi.fn(async (down: boolean) => (down ? 'Scrolled down' : 'Scrolled up')),
    getElement: vi.fn((index: number) => elements[index] ?? null),
    find: vi.fn((text: string) => `Found ${text}`),
    dispose: vi.fn(),
  }
}

function build(overrides: Partial<DomRunnerDeps> = {}) {
  const button0 = document.createElement('button')
  const button1 = document.createElement('button')
  const input2 = document.createElement('input')
  const select3 = document.createElement('select')
  const elements: Record<number, HTMLElement> = { 0: button0, 1: button1, 2: input2, 3: select3 }

  const driver = fakeDriver(elements)
  const createDriver = vi.fn(() => driver)
  const sendStep = vi.fn<(request: DomStepRequest) => Promise<DomStepReply>>()
  const highlightElement = vi.fn<(target: HTMLElement, description: string) => void>()
  const location = { href: 'https://app.test/dashboard', assign: vi.fn() }
  const storage = memoryStorage()
  const clock = { now: 1_000_000 }
  const onStep = vi.fn<(step: DomStepReply) => void>()

  const runner = createDomRunner({
    createDriver,
    sendStep,
    highlightElement,
    location,
    mode: 'auto',
    now: () => clock.now,
    storage,
    settleMs: 0,
    onStep,
    ...overrides,
  })

  return {
    runner,
    driver,
    createDriver,
    sendStep,
    highlightElement,
    location,
    storage,
    clock,
    onStep,
    elements,
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('DomRunner core loop', () => {
  it('runs a 2-step click -> click -> done sequence with updated snapshots and history', async () => {
    const h = build()
    const snap0 = makeSnapshot('[0]<button>Avatar</button>')
    const snap1 = makeSnapshot('[0]<button>Avatar</button>\n[1]<button>Sign out</button>')
    const snap2 = makeSnapshot('Signed out screen')

    h.driver.snapshot
      .mockResolvedValueOnce(snap0)
      .mockResolvedValueOnce(snap1)
      .mockResolvedValueOnce(snap2)

    h.sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open profile menu' })
      .mockResolvedValueOnce({ op: 'click', index: 1, reason: 'Click sign out' })
      .mockResolvedValueOnce({ op: 'done', message: 'Signed you out.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Sign out', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Signed you out.' })
    expect(h.driver.click).toHaveBeenNthCalledWith(1, 0)
    expect(h.driver.click).toHaveBeenNthCalledWith(2, 1)
    expect(h.sendStep).toHaveBeenCalledTimes(3)

    expect(h.sendStep.mock.calls[0][0]).toEqual({
      type: 'dom_step',
      goal: 'Sign out',
      mode: 'do',
      url: 'https://app.test/dashboard',
      state: snap0,
    })
    expect(h.sendStep.mock.calls[1][0]).toEqual({
      type: 'dom_step',
      goal: 'Sign out',
      mode: 'do',
      url: 'https://app.test/dashboard',
      state: snap1,
      history: [
        {
          op: 'click',
          index: 0,
          reason: 'Open profile menu',
          result: 'Clicked [0] New controls: <button>Sign out</button>.',
        },
      ],
    })
    expect(h.sendStep.mock.calls[2][0]).toEqual({
      type: 'dom_step',
      goal: 'Sign out',
      mode: 'do',
      url: 'https://app.test/dashboard',
      state: snap2,
      history: [
        {
          op: 'click',
          index: 0,
          reason: 'Open profile menu',
          result: 'Clicked [0] New controls: <button>Sign out</button>.',
        },
        {
          op: 'click',
          index: 1,
          reason: 'Click sign out',
          result: 'Clicked [1] Controls gone: <button>Avatar</button>; <button>Sign out</button>.',
        },
      ],
    })
    expect(h.onStep).toHaveBeenCalledTimes(3)
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('lets the agent look at the page with find, then carry on with the same snapshot', async () => {
    const h = build()
    const snap = makeSnapshot('[0]<button>Avatar</button>\n*[1]<button disabled>Add Rule />')
    h.driver.snapshot.mockResolvedValue(snap)
    h.driver.find.mockReturnValue('<button disabled title="Connect GitHub first">Add Rule</button>')
    h.sendStep
      .mockResolvedValueOnce({ op: 'find', text: 'add rule', reason: 'Check the button' })
      .mockResolvedValueOnce({ op: 'fail', message: 'Add Rule is unavailable until GitHub is connected.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'add a rule', mode: 'do' })

    expect(outcome).toEqual({ ok: false, message: 'Add Rule is unavailable until GitHub is connected.' })
    expect(h.driver.find).toHaveBeenCalledWith('add rule')
    expect(h.driver.click).not.toHaveBeenCalled()
    expect(h.sendStep.mock.calls[1][0].history).toEqual([
      { op: 'find', text: 'add rule', reason: 'Check the button', result: '<button disabled title="Connect GitHub first">Add Rule</button>' },
    ])
  })

  it('handles input, select, scroll, and highlight', async () => {
    const h = build()
    h.sendStep
      .mockResolvedValueOnce({ op: 'input', index: 2, text: 'hello@acme.io', reason: 'Enter email' })
      .mockResolvedValueOnce({ op: 'select', index: 3, option: 'Dark', reason: 'Pick theme' })
      .mockResolvedValueOnce({ op: 'scroll', down: true, reason: 'Reveal save button' })
      .mockResolvedValueOnce({ op: 'highlight', index: 1, message: 'Click Save to finish.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Update settings', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Click Save to finish.', highlighted: true })
    expect(h.driver.input).toHaveBeenCalledWith(2, 'hello@acme.io')
    expect(h.driver.select).toHaveBeenCalledWith(3, 'Dark')
    expect(h.driver.scroll).toHaveBeenCalledWith(true)
    expect(h.highlightElement).toHaveBeenCalledWith(h.elements[1], 'Click Save to finish.')
    expect(h.sendStep.mock.calls[3][0].history).toEqual([
      { op: 'input', index: 2, text: 'hello@acme.io', reason: 'Enter email', result: 'Typed "hello@acme.io" into [2]' },
      { op: 'select', index: 3, option: 'Dark', reason: 'Pick theme', result: 'Selected "Dark" in [3]' },
      { op: 'scroll', down: true, reason: 'Reveal save button', result: 'Scrolled down' },
    ])
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('returns { ok: false, message } when planner replies fail', async () => {
    const h = build()
    h.sendStep.mockResolvedValueOnce({ op: 'fail', message: 'No dark mode toggle on this page.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Enable dark mode', mode: 'do' })

    expect(outcome).toEqual({ ok: false, message: 'No dark mode toggle on this page.' })
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('out-of-range index and driver errors (Review Focus #3)', () => {
  it('clears persisted storage and returns ok: false without throwing when highlight index is out of range', async () => {
    const h = build()
    h.storage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({
      path: '/dashboard',
      goal: 'Find missing control',
      mode: 'locate',
      startedAt: h.clock.now,
    }))
    h.sendStep.mockResolvedValueOnce({ op: 'highlight', index: 99, message: 'Here it is' })

    const outcome = await h.runner.resume()

    expect(outcome).toEqual({ ok: false, message: expect.stringContaining('99') })
    expect(h.highlightElement).not.toHaveBeenCalled()
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('clears persisted storage and returns ok: false without throwing when click index has null element', async () => {
    const h = build()
    h.storage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({
      path: '/dashboard',
      goal: 'Click missing',
      mode: 'do',
      startedAt: h.clock.now,
    }))
    h.sendStep.mockResolvedValueOnce({ op: 'click', index: 42 })

    const outcome = await h.runner.resume()

    expect(outcome).toEqual({ ok: false, message: expect.stringContaining('42') })
    expect(h.driver.click).not.toHaveBeenCalled()
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('clears persisted storage and returns ok: false without throwing when driver.click throws', async () => {
    const h = build()
    h.storage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({
      path: '/dashboard',
      goal: 'Click broken',
      mode: 'do',
      startedAt: h.clock.now,
    }))
    h.driver.click.mockRejectedValueOnce(new Error('Element detached from DOM'))
    h.sendStep.mockResolvedValueOnce({ op: 'click', index: 0 })

    const outcome = await h.runner.resume()

    expect(outcome).toEqual({ ok: false, message: 'Element detached from DOM' })
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('returns ok: false without throwing when sendStep rejects', async () => {
    const h = build()
    h.sendStep.mockRejectedValueOnce(new Error('Spotter request timed out.'))

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Sign out', mode: 'do' })

    expect(outcome).toEqual({ ok: false, message: 'Spotter request timed out.' })
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('cross-page reload persistence & expiry (Review Focus #4)', () => {
  it('saves DomGoal and navigates when goal.path differs from current pathname, then resume runs and clears storage', async () => {
    const h = build()
    h.location.href = 'https://app.test/home'

    const startOutcome = await h.runner.start({ path: '/settings', goal: 'Enable dark mode', mode: 'do' })

    expect(startOutcome).toBeNull()
    expect(h.location.assign).toHaveBeenCalledWith('/settings')
    expect(h.createDriver).not.toHaveBeenCalled()
    expect(h.sendStep).not.toHaveBeenCalled()

    const persisted = JSON.parse(h.storage.getItem(DOM_GOAL_STORAGE_KEY)!) as DomGoal
    expect(persisted).toEqual({
      path: '/settings',
      goal: 'Enable dark mode',
      mode: 'do',
      startedAt: h.clock.now,
    })

    h.location.href = 'https://app.test/settings'
    h.sendStep.mockResolvedValueOnce({ op: 'done', message: 'Dark mode enabled.' })

    const resumeOutcome = await h.runner.resume()

    expect(resumeOutcome).toEqual({ ok: true, message: 'Dark mode enabled.' })
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(h.sendStep).toHaveBeenCalledTimes(1)
    expect(h.sendStep.mock.calls[0][0].url).toBe('https://app.test/settings')
  })

  it('carries on from the same step when its own click loads another page', async () => {
    const h = build()
    h.sendStep.mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open rules' })
    h.driver.click.mockReturnValueOnce(new Promise(() => {}))
    void h.runner.start({ path: '/dashboard', goal: 'Add a rule', mode: 'do' })
    await vi.waitFor(() => expect(h.driver.click).toHaveBeenCalled())

    const loaded = build()
    loaded.storage.setItem(DOM_GOAL_STORAGE_KEY, h.storage.getItem(DOM_GOAL_STORAGE_KEY)!)
    loaded.location.href = 'https://app.test/rules'
    loaded.sendStep.mockResolvedValueOnce({ op: 'done', message: 'Rule added.' })
    expect(await loaded.runner.resume()).toEqual({ ok: true, message: 'Rule added.' })
    expect(loaded.sendStep.mock.calls[0][0].history).toEqual([
      { op: 'click', index: 0, reason: 'Open rules', result: 'The page loaded again after this step.' },
    ])
  })

  it('waits for a page that is still rendering before its first step', async () => {
    const h = build()
    const page = (content: string) => ({ title: '', header: '', content, footer: '' })
    h.driver.snapshot.mockResolvedValue(page('[0]<button>Add rule'))
    h.driver.snapshot.mockResolvedValueOnce(page('')).mockResolvedValueOnce(page('')).mockResolvedValueOnce(page('Loading'))
    h.storage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({ path: '/dashboard', goal: 'Add a rule', mode: 'do', startedAt: h.clock.now }))
    h.sendStep.mockResolvedValueOnce({ op: 'done', message: 'Done.' })
    await h.runner.resume()
    expect(h.sendStep.mock.calls[0][0].state.content).toBe('[0]<button>Add rule')
  })

  it('uses hash routing when current location is hash-routed', async () => {
    const h = build()
    h.location.href = 'https://app.test/#/home'

    const outcome = await h.runner.start({ path: '/settings', goal: 'Open billing', mode: 'do' })

    expect(outcome).toBeNull()
    expect(h.location.assign).toHaveBeenCalledWith('#/settings')
  })

  it('discards goals older than 5 minutes without running', async () => {
    const h = build()
    const expired: DomGoal = {
      path: '/dashboard',
      goal: 'Stale goal',
      mode: 'do',
      startedAt: h.clock.now - (5 * 60 * 1000 + 1),
    }
    h.storage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify(expired))

    const outcome = await h.runner.resume()

    expect(outcome).toBeNull()
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(h.createDriver).not.toHaveBeenCalled()
    expect(h.sendStep).not.toHaveBeenCalled()
  })

  it('ignores and clears corrupt JSON in storage on resume()', async () => {
    const h = build()
    h.storage.setItem(DOM_GOAL_STORAGE_KEY, '{not valid json')

    const outcome = await h.runner.resume()

    expect(outcome).toBeNull()
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(h.createDriver).not.toHaveBeenCalled()
  })

  it('rejects unsafe target paths without navigating or persisting', async () => {
    const h = build()
    h.location.href = 'https://app.test/home'

    const outcome = await h.runner.start({ path: '//evil.com/phish', goal: 'Redirect', mode: 'do' })

    expect(outcome).toEqual({ ok: false, message: expect.any(String) })
    expect(h.location.assign).not.toHaveBeenCalled()
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
  })

  it('clears persisted goal and returns null on resume() when landed route differs from saved.path', async () => {
    const h = build()
    h.location.href = 'https://app.test/login'
    h.storage.setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify({
      path: '/settings/billing',
      goal: 'Change plan',
      mode: 'do',
      startedAt: h.clock.now,
    }))

    const outcome = await h.runner.resume()

    expect(outcome).toBeNull()
    expect(h.storage.getItem(DOM_GOAL_STORAGE_KEY)).toBeNull()
    expect(h.createDriver).not.toHaveBeenCalled()
    expect(h.sendStep).not.toHaveBeenCalled()
  })
})

describe('client-side payload capping', () => {
  it('caps oversized snapshot fields, url, and history results before calling sendStep', async () => {
    const h = build()
    h.location.href = `https://app.test/dashboard?q=${'x'.repeat(3000)}`
    h.driver.snapshot.mockResolvedValue({
      title: 'T'.repeat(800),
      header: 'H'.repeat(2000),
      content: 'C'.repeat(100_000),
      footer: 'F'.repeat(2000),
    })
    h.driver.click.mockResolvedValueOnce('R'.repeat(600))
    h.sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Click once' })
      .mockResolvedValueOnce({ op: 'done', message: 'Done.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Check caps', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Done.' })
    const firstReq = h.sendStep.mock.calls[0][0]
    expect(firstReq.state.content).toHaveLength(MAX_DOM_CONTENT_CHARS)
    expect(firstReq.state.header).toHaveLength(1000)
    expect(firstReq.state.footer).toHaveLength(1000)
    expect(firstReq.state.title).toHaveLength(500)
    expect(firstReq.url).toHaveLength(2000)

    const secondReq = h.sendStep.mock.calls[1][0]
    expect(secondReq.history?.[0].result).toHaveLength(300)
  })
})

describe('guided / locate mode (Review Focus #5)', () => {
  it('sends mode locate when widget mode is guided even if goal.mode is do', async () => {
    const h = build({ mode: 'guided' })
    h.sendStep.mockResolvedValueOnce({ op: 'highlight', index: 0, message: 'Click here.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Open menu', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Click here.', highlighted: true })
    expect(h.sendStep.mock.calls[0][0].mode).toBe('locate')
  })

  it('sends mode locate when goal.mode is locate even if widget mode is auto', async () => {
    const h = build({ mode: 'auto' })
    h.sendStep.mockResolvedValueOnce({ op: 'highlight', index: 0, message: 'Here is delete.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Delete account', mode: 'locate' })

    expect(outcome).toEqual({ ok: true, message: 'Here is delete.', highlighted: true })
    expect(h.sendStep.mock.calls[0][0].mode).toBe('locate')
  })

  it('highlights regular buttons instead of clicking them in locate mode', async () => {
    const h = build({ mode: 'guided' })
    h.sendStep.mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Delete account button' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Delete account', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Delete account button', highlighted: true })
    expect(h.driver.click).not.toHaveBeenCalled()
    expect(h.highlightElement).toHaveBeenCalledWith(h.elements[0], 'Delete account button')
  })

  it('allows clicking menu and disclosure openers in locate mode before highlighting the revealed control', async () => {
    const h = build({ mode: 'auto' })
    h.elements[0].setAttribute('aria-expanded', 'false')
    h.elements[1].setAttribute('aria-haspopup', 'menu')
    h.sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Expand menu' })
      .mockResolvedValueOnce({ op: 'click', index: 1, reason: 'Open submenu' })
      .mockResolvedValueOnce({ op: 'highlight', index: 2, message: 'Here is the setting.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Find setting', mode: 'locate' })

    expect(outcome).toEqual({ ok: true, message: 'Here is the setting.', highlighted: true })
    expect(h.driver.click).toHaveBeenNthCalledWith(1, 0)
    expect(h.driver.click).toHaveBeenNthCalledWith(2, 1)
    expect(h.highlightElement).toHaveBeenCalledWith(h.elements[2], 'Here is the setting.')
  })

  it('highlights inputs and selects without mutating the DOM in locate mode', async () => {
    const h = build({ mode: 'auto' })
    h.sendStep.mockResolvedValueOnce({ op: 'input', index: 2, text: 'secret', reason: 'API key field' })

    const inputOutcome = await h.runner.start({ path: '/dashboard', goal: 'Find API key field', mode: 'locate' })

    expect(inputOutcome).toEqual({ ok: true, message: 'API key field', highlighted: true })
    expect(h.driver.input).not.toHaveBeenCalled()
    expect(h.highlightElement).toHaveBeenCalledWith(h.elements[2], 'API key field')

    h.sendStep.mockResolvedValueOnce({ op: 'select', index: 3, option: 'Dark' })
    const selectOutcome = await h.runner.start({ path: '/dashboard', goal: 'Pick theme selector', mode: 'locate' })

    expect(selectOutcome).toEqual({ ok: true, message: 'Pick theme selector', highlighted: true })
    expect(h.driver.select).not.toHaveBeenCalled()
    expect(h.highlightElement).toHaveBeenCalledWith(h.elements[3], 'Pick theme selector')
  })
})

describe('hard step cap, cancellation, and settle delay', () => {
  it('enforces MAX_DOM_STEPS client-side hard stop', async () => {
    const h = build()
    h.sendStep.mockResolvedValue({ op: 'click', index: 0, reason: 'Keep clicking' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Loop forever', mode: 'do' })

    expect(outcome).toEqual({ ok: false, message: expect.any(String) })
    expect(h.sendStep).toHaveBeenCalledTimes(MAX_DOM_STEPS)
    expect(h.driver.click).toHaveBeenCalledTimes(MAX_DOM_STEPS)
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('cancel() aborts an in-flight loop cleanly and calls driver.dispose()', async () => {
    const h = build()
    let resolveStep!: (reply: DomStepReply) => void
    h.sendStep.mockReturnValueOnce(new Promise<DomStepReply>((resolve) => {
      resolveStep = resolve
    }))

    const runPromise = h.runner.start({ path: '/dashboard', goal: 'In flight', mode: 'do' })
    await vi.waitFor(() => expect(h.sendStep).toHaveBeenCalledTimes(1))

    h.runner.cancel()
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)

    resolveStep({ op: 'click', index: 0 })
    const outcome = await runPromise

    expect(outcome).toBeNull()
    expect(h.driver.click).not.toHaveBeenCalled()
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('waits settleMs after DOM mutation before taking the next snapshot', async () => {
    vi.useFakeTimers()
    const h = build({ settleMs: 150 })
    h.sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Toggle dropdown' })
      .mockResolvedValueOnce({ op: 'done', message: 'Opened.' })

    const runPromise = h.runner.start({ path: '/dashboard', goal: 'Open dropdown', mode: 'do' })

    await vi.advanceTimersByTimeAsync(100)
    expect(h.driver.click).toHaveBeenCalledTimes(1)
    expect(h.driver.snapshot).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(50)
    const outcome = await runPromise

    expect(outcome).toEqual({ ok: true, message: 'Opened.' })
    expect(h.driver.snapshot).toHaveBeenCalledTimes(2)
  })

  it('aborts cleanly if cancel() is called during settleMs wait', async () => {
    vi.useFakeTimers()
    const h = build({ settleMs: 150 })
    h.sendStep.mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open menu' })

    const runPromise = h.runner.start({ path: '/dashboard', goal: 'Open menu', mode: 'do' })

    await vi.advanceTimersByTimeAsync(50)
    expect(h.driver.click).toHaveBeenCalledTimes(1)

    h.runner.cancel()
    const outcome = await runPromise

    expect(outcome).toBeNull()
    expect(h.driver.snapshot).toHaveBeenCalledTimes(1)
    expect(h.sendStep).toHaveBeenCalledTimes(1)
    expect(h.driver.dispose).toHaveBeenCalledTimes(1)
  })

  it('preserves newly persisted cross-page goal when an earlier in-flight run is cancelled', async () => {
    const h = build()
    let resolveStep!: (reply: DomStepReply) => void
    h.sendStep.mockReturnValueOnce(new Promise<DomStepReply>((resolve) => {
      resolveStep = resolve
    }))

    const firstRun = h.runner.start({ path: '/dashboard', goal: 'Old goal', mode: 'do' })
    await vi.waitFor(() => expect(h.sendStep).toHaveBeenCalledTimes(1))

    h.clock.now = 2_000_000
    const secondOutcome = await h.runner.start({ path: '/settings', goal: 'New goal', mode: 'locate' })

    expect(secondOutcome).toBeNull()
    expect(h.location.assign).toHaveBeenCalledWith('/settings')

    resolveStep({ op: 'done', message: 'Old finished late' })
    expect(await firstRun).toBeNull()

    const persisted = JSON.parse(h.storage.getItem(DOM_GOAL_STORAGE_KEY)!) as DomGoal
    expect(persisted).toEqual({
      path: '/settings',
      goal: 'New goal',
      mode: 'locate',
      startedAt: 2_000_000,
    })
  })
})

describe('DomRunner state feedback and doneAfter', () => {
  it('reports post-click aria-checked transitions instead of stale pre-click text', async () => {
    const h = build()
    const darkRadio = h.elements[0]
    darkRadio.textContent = 'Dark'
    darkRadio.setAttribute('role', 'radio')
    darkRadio.setAttribute('aria-checked', 'false')
    h.driver.click.mockImplementationOnce(async () => {
      darkRadio.setAttribute('aria-checked', 'true')
      return '✅ Clicked element ([0]<button role=radio aria-checked=false>Dark />).'
    })
    h.driver.snapshot
      .mockResolvedValueOnce(makeSnapshot('[0]<button role=radio aria-checked=false>Dark</button>'))
      .mockResolvedValueOnce(makeSnapshot('[0]<button role=radio aria-checked=true>Dark</button>'))
    h.sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Select Dark' })
      .mockResolvedValueOnce({ op: 'done', message: 'Switched to dark mode.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Switch to dark mode', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Switched to dark mode.' })
    const history = h.sendStep.mock.calls[1][0].history ?? []
    expect(history[0].result).toContain('aria-checked: false → true')
  })

  it('finishes immediately without another LLM call when doneAfter is true and state changes', async () => {
    const h = build()
    const darkRadio = h.elements[0]
    darkRadio.setAttribute('aria-checked', 'false')
    h.driver.click.mockImplementationOnce(async () => {
      darkRadio.setAttribute('aria-checked', 'true')
      return 'Clicked [0]'
    })
    h.sendStep.mockResolvedValueOnce({
      op: 'click',
      index: 0,
      reason: 'Select Dark',
      doneAfter: true,
      message: 'Switched to dark mode.',
    })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'Switch to dark mode', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Switched to dark mode.' })
    expect(h.sendStep).toHaveBeenCalledTimes(1)
  })

  it('does not finish early on doneAfter when clicking caused no DOM or state change', async () => {
    const h = build()
    const sameSnap = makeSnapshot('[0]<button>Add Rule</button>')
    h.driver.snapshot.mockResolvedValue(sameSnap)
    h.sendStep
      .mockResolvedValueOnce({
        op: 'click',
        index: 0,
        reason: 'Open modal',
        doneAfter: true,
        message: 'Opened modal.',
      })
      .mockResolvedValueOnce({ op: 'fail', message: 'Clicking Add Rule did not open a modal.' })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'add rule modal', mode: 'do' })

    expect(h.sendStep).toHaveBeenCalledTimes(2)
    expect(outcome).toEqual({ ok: false, message: 'Clicking Add Rule did not open a modal.' })
    expect(h.sendStep.mock.calls[1][0].history?.[0].result).toContain('No controls appeared or went away')
  })

  it('does not count a text-only change as success when no control appeared or went', async () => {
    const h = build()
    h.driver.snapshot
      .mockResolvedValueOnce(makeSnapshot('[0]<button>Add Rule</button>\nClock 10:01'))
      .mockResolvedValueOnce(makeSnapshot('[0]<button>Add Rule</button>\nClock 10:02'))
    h.sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open modal', doneAfter: true, message: 'Opened.' })
      .mockResolvedValueOnce({ op: 'fail', message: 'Nothing opened.' })

    await h.runner.start({ path: '/dashboard', goal: 'add rule modal', mode: 'do' })

    expect(h.sendStep).toHaveBeenCalledTimes(2)
    expect(h.sendStep.mock.calls[1][0].history?.[0].result).toContain('No controls appeared or went away')
  })

  it('finishes a doneAfter click when a new control appears', async () => {
    const h = build()
    h.driver.snapshot
      .mockResolvedValueOnce(makeSnapshot('[0]<button>Add Rule</button>'))
      .mockResolvedValueOnce(makeSnapshot('[0]<button>Add Rule</button>\n[1]<input>Rule name</input>'))
    h.sendStep.mockResolvedValueOnce({
      op: 'click',
      index: 0,
      reason: 'Open modal',
      doneAfter: true,
      message: 'Opened the Add Rule modal.',
    })

    const outcome = await h.runner.start({ path: '/dashboard', goal: 'add rule modal', mode: 'do' })

    expect(outcome).toEqual({ ok: true, message: 'Opened the Add Rule modal.' })
    expect(h.sendStep).toHaveBeenCalledTimes(1)
  })
})

describe('replay cache and control diffs', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  function setupThemeDom() {
    document.body.innerHTML = `<button id="profile-btn">Account</button><div id="menu"></div>`
    const profileBtn = document.getElementById('profile-btn')!
    const menu = document.getElementById('menu')!
    let darkClicks = 0
    const openMenu = () => {
      menu.innerHTML = '<button id="dark-btn" role="radio" aria-checked="false">Dark</button>'
      const darkBtn = document.getElementById('dark-btn')!
      darkBtn.addEventListener('click', () => {
        darkClicks += 1
        darkBtn.setAttribute('aria-checked', 'true')
      })
    }
    profileBtn.addEventListener('click', openMenu)
    const snapshotContent = () => {
      const darkBtn = document.getElementById('dark-btn')
      if (!darkBtn) return '[0]<button>Account</button>'
      return `[0]<button>Account</button>\n[1]<button role=radio aria-checked=${darkBtn.getAttribute('aria-checked')}>${darkBtn.textContent}</button>`
    }
    const driver = fakeDriver()
    driver.snapshot.mockImplementation(async () => makeSnapshot(snapshotContent()))
    driver.getElement.mockImplementation((index: number) => {
      if (index === 0) return document.getElementById('profile-btn')
      if (index === 1) return document.getElementById('dark-btn')
      return null
    })
    driver.click.mockImplementation(async (index: number) => {
      const el = driver.getElement(index)
      el?.click()
      return `Clicked [${index}]`
    })
    return { driver, menu, getDarkClicks: () => darkClicks }
  }

  it('replays a repeated act run with zero model calls after succeeding twice', async () => {
    const cacheStorage = memoryStorage()
    const cache = createDomCache({ storage: cacheStorage })
    const { driver, menu, getDarkClicks } = setupThemeDom()
    const sendStep = vi.fn<DomRunnerDeps['sendStep']>()
    const loc = { href: 'https://app.test/policies/42', assign: vi.fn() }
    const runner = createDomRunner({
      createDriver: () => driver,
      sendStep,
      highlightElement: vi.fn(),
      location: loc,
      mode: 'auto',
      storage: memoryStorage(),
      cache,
      settleMs: 0,
    })

    for (let run = 0; run < 2; run++) {
      menu.innerHTML = ''
      sendStep
        .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open account menu' })
        .mockResolvedValueOnce({ op: 'click', index: 1, reason: 'Select dark mode', doneAfter: true, message: 'Switched to dark mode.' })
      const outcome = await runner.start({ path: '/policies/42', pattern: '/policies/:id', graphVersion: 'v1', goal: 'switch to dark mode', mode: 'do' })
      expect(outcome).toEqual({ ok: true, message: 'Switched to dark mode.' })
    }
    expect(sendStep).toHaveBeenCalledTimes(4)
    expect(getDarkClicks()).toBe(2)

    menu.innerHTML = ''
    loc.href = 'https://app.test/policies/99'
    sendStep.mockClear()
    const replayed = await runner.start({ path: '/policies/99', pattern: '/policies/:id', graphVersion: 'v1', goal: 'Switch to dark mode', mode: 'do' })
    expect(replayed).toEqual({ ok: true, message: 'Switched to dark mode.' })
    expect(sendStep).not.toHaveBeenCalled()
    expect(getDarkClicks()).toBe(3)

    menu.innerHTML = ''
    sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open account menu' })
      .mockResolvedValueOnce({ op: 'click', index: 1, reason: 'Select dark mode', doneAfter: true, message: 'Switched to dark mode.' })
    await runner.start({ path: '/policies/99', pattern: '/policies/:id', graphVersion: 'v2', goal: 'switch to dark mode', mode: 'do' })
    expect(sendStep).toHaveBeenCalledTimes(2)
  })

  it('self-heals mid-replay by handing completed steps to the live agent without restarting', async () => {
    const cacheStorage = memoryStorage()
    const cache = createDomCache({ storage: cacheStorage })
    const { driver, menu } = setupThemeDom()
    const sendStep = vi.fn<DomRunnerDeps['sendStep']>()
    const runner = createDomRunner({
      createDriver: () => driver,
      sendStep,
      highlightElement: vi.fn(),
      location: { href: 'https://app.test/rules', assign: vi.fn() },
      mode: 'auto',
      storage: memoryStorage(),
      cache,
      settleMs: 0,
    })

    for (let run = 0; run < 2; run++) {
      menu.innerHTML = ''
      sendStep
        .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open account menu' })
        .mockResolvedValueOnce({ op: 'click', index: 1, reason: 'Select dark mode', doneAfter: true, message: 'Switched to dark mode.' })
      await runner.start({ path: '/rules', goal: 'switch to dark mode', mode: 'do' })
    }

    menu.innerHTML = ''
    const profileBtn = document.getElementById('profile-btn')!
    const clone = profileBtn.cloneNode(true) as HTMLElement
    profileBtn.replaceWith(clone)
    clone.addEventListener('click', () => {
      menu.innerHTML = '<button id="dark-btn" role="radio" aria-checked="false">Night</button>'
      document.getElementById('dark-btn')!.addEventListener('click', e => {
        ;(e.currentTarget as HTMLElement).setAttribute('aria-checked', 'true')
      })
    })

    sendStep.mockClear()
    sendStep.mockResolvedValueOnce({
      op: 'click',
      index: 1,
      reason: 'Select night mode',
      doneAfter: true,
      message: 'Switched to night mode.',
    })
    const outcome = await runner.start({ path: '/rules', goal: 'switch to dark mode', mode: 'do' })
    expect(outcome).toEqual({ ok: true, message: 'Switched to night mode.' })
    expect(sendStep).toHaveBeenCalledTimes(1)
    expect(sendStep.mock.calls[0][0].history).toHaveLength(1)
    expect(sendStep.mock.calls[0][0].history?.[0].result).toContain('Replayed click')
  })

  it('skips caching runs that include input steps', async () => {
    document.body.innerHTML = `<input id="rule-name" aria-label="Rule name" /><button id="save-btn">Save</button>`
    const inputEl = document.getElementById('rule-name') as HTMLInputElement
    const saveBtn = document.getElementById('save-btn')!
    const driver = fakeDriver({ 0: inputEl, 1: saveBtn })
    driver.snapshot.mockResolvedValue(makeSnapshot('[0]<input>Rule name</input>\n[1]<button>Save</button>'))
    const cache = createDomCache({ storage: memoryStorage() })
    const sendStep = vi.fn<DomRunnerDeps['sendStep']>()
    const runner = createDomRunner({
      createDriver: () => driver,
      sendStep,
      highlightElement: vi.fn(),
      location: { href: 'https://app.test/rules', assign: vi.fn() },
      mode: 'auto',
      storage: memoryStorage(),
      cache,
      settleMs: 0,
    })

    for (let run = 0; run < 3; run++) {
      sendStep
        .mockResolvedValueOnce({ op: 'input', index: 0, text: `Rule ${run}`, reason: 'Type name' })
        .mockResolvedValueOnce({ op: 'click', index: 1, reason: 'Save' })
        .mockResolvedValueOnce({ op: 'done', message: 'Saved.' })
      await runner.start({ path: '/rules', goal: 'create a rule', mode: 'do' })
    }
    expect(sendStep).toHaveBeenCalledTimes(9)
  })

  it('sends only changed controls on step 2+ for large snapshots', async () => {
    const h = build()
    const filler = Array.from({ length: 60 }, (_, i) => `[${i}]<button>Row action item number ${i}</button>`).join('\n')
    const afterOpen = `${filler}\n[60]<button role=radio>Light</button>\n[61]<button role=radio>Dark</button>`
    h.driver.snapshot
      .mockResolvedValueOnce(makeSnapshot(filler))
      .mockResolvedValueOnce(makeSnapshot(afterOpen))
    h.sendStep
      .mockResolvedValueOnce({ op: 'click', index: 0, reason: 'Open menu' })
      .mockResolvedValueOnce({ op: 'done', message: 'Done.' })

    await h.runner.start({ path: '/dashboard', goal: 'switch to dark mode', mode: 'do' })

    expect(h.sendStep).toHaveBeenCalledTimes(2)
    expect(h.sendStep.mock.calls[0][0].state.content).toBe(filler)
    const step2Content = h.sendStep.mock.calls[1][0].state.content
    expect(step2Content).toContain('Changed controls since last step')
    expect(step2Content).toContain('[60]<button role=radio>Light</button>')
    expect(step2Content).toContain('[61]<button role=radio>Dark</button>')
    expect(step2Content).not.toContain('Row action item number 10')
    expect(step2Content.length).toBeLessThan(afterOpen.length / 4)
  })
})
