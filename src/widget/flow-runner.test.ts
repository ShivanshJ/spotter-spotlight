import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFlowRunner, type FlowEvent, type FlowRunnerDeps } from './flow-runner'
import { createFlowStore, type Flow } from './flow-store'
import type { NavigateStep } from '../agent/types'

const button = (id: string): NavigateStep => ({ selector: `#${id}`, description: `click ${id}`, interactionType: 'click' })

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
}

function fakeHighlighter() {
  let completeHandler: (() => void) | null = null
  let target: HTMLElement | null = null
  return {
    highlightStep: vi.fn((step: NavigateStep) => {
      target = document.querySelector<HTMLElement>(step.selector)
      target?.addEventListener('click', () => completeHandler?.(), { once: true })
    }),
    clear: vi.fn(),
    onComplete: (handler: () => void) => { completeHandler = handler },
  }
}

interface Harness {
  runner: ReturnType<typeof createFlowRunner>
  events: FlowEvent[]
  store: ReturnType<typeof createFlowStore>
  highlighter: ReturnType<typeof fakeHighlighter>
  location: { href: string; assign: ReturnType<typeof vi.fn> }
  clock: { now: number }
}

function build(overrides: Partial<FlowRunnerDeps> = {}): Harness {
  const events: FlowEvent[] = []
  const store = createFlowStore(memoryStorage())
  const highlighter = fakeHighlighter()
  const location = { href: 'https://app.test/', assign: vi.fn() }
  const clock = { now: 1000 }
  const runner = createFlowRunner({
    highlighter,
    store,
    waitForElement: async (selector) => document.querySelector<HTMLElement>(selector),
    location,
    mode: 'guided',
    onEvent: (event) => events.push(event),
    now: () => clock.now,
    ...overrides,
  })
  return { runner, events, store, highlighter, location, clock }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

async function begin(h: Harness, steps: NavigateStep[]): Promise<void> {
  void h.runner.start(steps)
  await tick()
}

async function resumeFlow(h: Harness): Promise<void> {
  void h.runner.resume()
  await tick()
}

beforeEach(() => {
  document.body.innerHTML = '<a href="/a">A</a><button id="b">B</button><button id="c">C</button>'
})
afterEach(() => { document.body.innerHTML = '' })

describe('guided mode', () => {
  it('emits flow_started and highlights the first step', async () => {
    const h = build()
    await begin(h, [button('b'), button('c')])
    expect(h.events).toEqual([{ type: 'flow_started', stepIndex: 0, totalSteps: 2 }])
    expect(h.highlighter.highlightStep).toHaveBeenCalledWith(button('b'))
  })

  it('advances one step per click and completes after the last', async () => {
    const h = build()
    await begin(h, [button('b'), button('c')])
    document.querySelector<HTMLElement>('#b')!.click()
    await tick()
    expect(h.highlighter.highlightStep).toHaveBeenLastCalledWith(button('c'))
    expect(h.store.load()?.index).toBe(1)
    document.querySelector<HTMLElement>('#c')!.click()
    await tick()
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 2, totalSteps: 2 })
    expect(h.store.load()).toBeNull()
  })

  it('persists the next index synchronously in the click capture phase', async () => {
    const h = build()
    await begin(h, [button('b'), button('c')])
    let indexSeenByAppHandler: number | undefined
    document.querySelector('#b')!.addEventListener('click', () => { indexSeenByAppHandler = h.store.load()?.index })
    document.querySelector<HTMLElement>('#b')!.click()
    expect(indexSeenByAppHandler).toBe(1)
  })
})

describe('skipping and fallback', () => {
  it('persists the next index, then assigns the step path when its element is missing', async () => {
    const h = build()
    await begin(h, [{ selector: '#gone', description: 'Billing', interactionType: 'click', path: '/b' }, button('b')])
    expect(h.location.assign).toHaveBeenCalledWith('/b')
    expect(h.store.load()?.index).toBe(1)
    expect(h.highlighter.highlightStep).not.toHaveBeenCalled()
  })


  it('skips a step whose path is the current page', async () => {
    const h = build()
    h.location.href = 'https://app.test/b'
    await begin(h, [{ selector: '#gone', description: 'Billing', interactionType: 'click', path: '/b' }, button('b')])
    expect(h.highlighter.highlightStep).toHaveBeenCalledWith(button('b'))
  })

  it('follows hash routing: skips the current hash path and assigns a hash', async () => {
    const h = build()
    h.location.href = 'https://app.test/#/a'
    await begin(h, [
      { selector: '#gone', description: 'A', interactionType: 'click', path: '/a' },
      { selector: '#gone', description: 'C', interactionType: 'click', path: '/c' },
    ])
    expect(h.location.assign).toHaveBeenCalledWith('#/c')
  })

  it('highlights a final none step and completes without clicking it', async () => {
    const h = build()
    const clicks = vi.fn()
    document.querySelector('#b')!.addEventListener('click', clicks)
    const none: NavigateStep = { selector: '#b', description: 'B', interactionType: 'none' }
    await begin(h, [none])
    expect(h.highlighter.highlightStep).toHaveBeenCalledWith(none)
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 1, totalSteps: 1 })
    expect(clicks).not.toHaveBeenCalled()
  })

  it.each(['/\\evil.com', '//evil.com'])('never assigns %s, and fails the flow instead', async (path) => {
    const h = build()
    await begin(h, [{ selector: '#gone', description: 'x', interactionType: 'click', path }])
    expect(h.location.assign).not.toHaveBeenCalled()
    expect(h.events.at(-1)).toEqual({ type: 'flow_step_failed', stepIndex: 0, totalSteps: 1, selector: '#gone' })
  })

  it('emits flow_step_failed and clears the store when a step without a path has no element', async () => {
    const h = build()
    await begin(h, [button('missing'), button('b')])
    expect(h.events.at(-1)).toEqual({ type: 'flow_step_failed', stepIndex: 0, totalSteps: 2, selector: '#missing' })
    expect(h.store.load()).toBeNull()
    expect(h.location.assign).not.toHaveBeenCalled()
  })
})

describe('starting', () => {
  it('clears a highlight left by the previous flow', async () => {
    const h = build()
    await begin(h, [button('b')])
    expect(h.highlighter.clear).toHaveBeenCalledTimes(1)
  })
})

describe('auto mode', () => {
  it('highlights a none step and never clicks it', async () => {
    const h = build({ mode: 'auto' })
    const clicks = vi.fn()
    document.querySelector('#b')!.addEventListener('click', clicks)
    const none: NavigateStep = { selector: '#b', description: 'B', interactionType: 'none' }
    await begin(h, [none])
    expect(h.highlighter.highlightStep).toHaveBeenCalledWith(none)
    expect(clicks).not.toHaveBeenCalled()
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 1, totalSteps: 1 })
  })

  it('persists the next index, clicks for the user and completes', async () => {
    const clicked: string[] = []
    document.querySelector('#b')!.addEventListener('click', () => clicked.push('b'))
    document.querySelector('#c')!.addEventListener('click', () => clicked.push('c'))
    const h = build({ mode: 'auto' })
    let indexAtClick: number | undefined
    document.querySelector('#b')!.addEventListener('click', () => { indexAtClick = h.store.load()?.index })
    await begin(h, [button('b'), button('c')])
    expect(clicked).toEqual(['b', 'c'])
    expect(indexAtClick).toBe(1)
    expect(h.highlighter.highlightStep).not.toHaveBeenCalled()
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 2, totalSteps: 2 })
    expect(h.store.load()).toBeNull()
  })
})

describe('press steps', () => {
  const press = (id: string): NavigateStep => ({ selector: `#${id}`, description: `press ${id}`, interactionType: 'press' })

  it.each(['guided', 'auto'] as const)('clicks a press step in %s mode without waiting and completes', async (mode) => {
    const h = build({ mode })
    const clicks = vi.fn()
    document.querySelector('#b')!.addEventListener('click', clicks)
    await begin(h, [press('b')])
    expect(clicks).toHaveBeenCalledTimes(1)
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 1, totalSteps: 1 })
  })

  it('in guided mode, waits for the user on a click step, then presses the press step', async () => {
    const h = build()
    const pressClicks = vi.fn()
    document.querySelector('#c')!.addEventListener('click', pressClicks)
    await begin(h, [button('b'), press('c')])
    expect(pressClicks).not.toHaveBeenCalled()
    document.querySelector<HTMLElement>('#b')!.click()
    await tick()
    expect(pressClicks).toHaveBeenCalledTimes(1)
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 2, totalSteps: 2 })
  })

  it('persists the next index before pressing, so a reload never repeats the press', async () => {
    const h = build()
    let indexAtPress: number | undefined
    document.querySelector('#b')!.addEventListener('click', () => { indexAtPress = h.store.load()?.index })
    await begin(h, [press('b')])
    expect(indexAtPress).toBe(1)
  })

  it('emits flow_step_failed when a press step without a path has no element', async () => {
    const h = build()
    await begin(h, [press('missing')])
    expect(h.events.at(-1)).toEqual({ type: 'flow_step_failed', stepIndex: 0, totalSteps: 1, selector: '#missing' })
  })
})

describe('fill steps', () => {
  const fill = (value: NavigateStep['value']): NavigateStep => ({ selector: '#f', description: 'Field', interactionType: 'fill', value })

  it.each([
    ['a text input', '<input id="f">', 'High CPU'],
    ['a number input', '<input id="f" type="number">', 80],
    ['a date input', '<input id="f" type="date">', '2026-05-01'],
    ['a textarea', '<textarea id="f"></textarea>', 'CPU above 80'],
  ])('types into %s and fires input and change', async (_kind, html, value) => {
    document.body.innerHTML = html
    const events: string[] = []
    const field = document.querySelector<HTMLInputElement>('#f')!
    field.addEventListener('input', () => events.push(`input:${field.value}`))
    field.addEventListener('change', () => events.push('change'))
    await begin(build(), [fill(value)])
    expect(events).toEqual([`input:${value}`, 'change'])
  })

  it.each([['its label', 'memory'], ['its value', 'MEM']])('picks the select option matching %s, ignoring case', async (_by, value) => {
    document.body.innerHTML = '<select id="f"><option value="cpu">CPU</option><option value="mem">Memory</option></select>'
    await begin(build(), [fill(value)])
    expect(document.querySelector<HTMLSelectElement>('#f')!.value).toBe('mem')
  })

  it.each([[false, true, 1], [true, true, 0]])('clicks a checkbox that is checked=%s for %s only when the state differs', async (checked, value, clicks) => {
    document.body.innerHTML = `<input id="f" type="checkbox" ${checked ? 'checked' : ''}>`
    const clicked = vi.fn()
    document.querySelector('#f')!.addEventListener('click', clicked)
    await begin(build(), [fill(value)])
    expect(clicked).toHaveBeenCalledTimes(clicks)
  })

  it.each([
    [false, true, 1],
    [true, true, 0],
    [true, false, 1],
    [false, false, 0],
  ])('clicks a role="switch" with aria-checked=%s for %s only when state differs', async (checked, value, clicks) => {
    document.body.innerHTML = `<button id="f" role="switch" aria-checked="${checked}"></button>`
    const clicked = vi.fn()
    document.querySelector('#f')!.addEventListener('click', clicked)
    await begin(build(), [fill(value)])
    expect(clicked).toHaveBeenCalledTimes(clicks)
  })

  it.each([
    ['native radio unchecked', '<input id="f" type="radio">', 1],
    ['native radio checked', '<input id="f" type="radio" checked>', 0],
    ['ARIA radio unchecked', '<div id="f" role="radio" aria-checked="false">Pro</div>', 1],
    ['ARIA radio checked', '<div id="f" role="radio" aria-checked="true">Pro</div>', 0],
  ])('handles %s by clicking only when not already checked', async (_label, html, clicks) => {
    document.body.innerHTML = html
    const clicked = vi.fn()
    document.querySelector('#f')!.addEventListener('click', clicked)
    await begin(build(), [fill(true)])
    expect(clicked).toHaveBeenCalledTimes(clicks)
  })

  it.each([
    ['option text', 'enterprise'],
    ['data-value', 'ENT'],
  ])('opens a WAI-ARIA combobox, picks matching option by %s, then submits', async (_by, value) => {
    document.body.innerHTML = '<button id="f" role="combobox">Select plan</button><button id="submit">Save</button>'
    const log: string[] = []
    document.querySelector('#f')!.addEventListener('click', () => {
      log.push('open')
      const listbox = document.createElement('div')
      listbox.setAttribute('role', 'listbox')
      listbox.innerHTML = '<div role="option" data-value="pro">Pro</div><div role="option" data-value="ent">Enterprise</div>'
      listbox.querySelectorAll('[role="option"]').forEach((opt) => {
        opt.addEventListener('click', () => log.push(`select:${opt.getAttribute('data-value')}`))
      })
      document.body.appendChild(listbox)
    })
    document.querySelector('#submit')!.addEventListener('click', () => log.push('submit'))

    const h = build()
    await h.runner.start([
      fill(value),
      { selector: '#submit', description: 'Save', interactionType: 'press' },
    ])
    expect(log).toEqual(['open', 'select:ent', 'submit'])
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 2, totalSteps: 2 })
  })

  it('waits for an async-rendered combobox popover before clicking the option and advancing', async () => {
    document.body.innerHTML = '<button id="f" role="combobox">Select region</button><button id="submit">Save</button>'
    const log: string[] = []
    document.querySelector('#f')!.addEventListener('click', () => {
      log.push('open')
      setTimeout(() => {
        const listbox = document.createElement('div')
        listbox.setAttribute('role', 'listbox')
        listbox.innerHTML = '<div role="option" data-value="eu-west">EU West</div>'
        listbox.querySelector('[role="option"]')!.addEventListener('click', () => log.push('select:eu-west'))
        document.body.appendChild(listbox)
      }, 10)
    })
    document.querySelector('#submit')!.addEventListener('click', () => log.push('submit'))

    const h = build()
    await h.runner.start([
      fill('EU West'),
      { selector: '#submit', description: 'Save', interactionType: 'press' },
    ])
    expect(log).toEqual(['open', 'select:eu-west', 'submit'])
    expect(h.events.at(-1)).toEqual({ type: 'flow_completed', stepIndex: 2, totalSteps: 2 })
  })

  it('in guided mode, fills without waiting for the user, then waits on the next click step', async () => {
    document.body.innerHTML = '<input id="f"><button id="b">B</button>'
    const h = build()
    await begin(h, [fill('High CPU'), button('b')])
    expect(document.querySelector<HTMLInputElement>('#f')!.value).toBe('High CPU')
    expect(h.highlighter.highlightStep).toHaveBeenCalledOnce()
    expect(h.highlighter.highlightStep).toHaveBeenCalledWith(button('b'))
  })
})

describe('resume', () => {
  const steps = [button('b'), button('c')]
  const persisted = (index: number, startedAt = 1000): Flow => ({ steps, index, startedAt })

  it('is a no-op without a persisted flow', async () => {
    const h = build()
    await resumeFlow(h)
    expect(h.events).toEqual([])
    expect(h.highlighter.highlightStep).not.toHaveBeenCalled()
  })

  it('continues at the stored index without emitting flow_started', async () => {
    const h = build()
    h.store.save(persisted(1))
    await resumeFlow(h)
    expect(h.highlighter.highlightStep).toHaveBeenCalledTimes(1)
    expect(h.highlighter.highlightStep).toHaveBeenCalledWith(button('c'))
    expect(h.events).toEqual([])
  })

  it('treats an index past the end as completed', async () => {
    const h = build()
    h.store.save(persisted(2))
    await resumeFlow(h)
    expect(h.events).toEqual([{ type: 'flow_completed', stepIndex: 2, totalSteps: 2 }])
    expect(h.store.load()).toBeNull()
  })

  it('ignores and clears a flow older than five minutes', async () => {
    const h = build()
    h.store.save(persisted(0, 1000))
    h.clock.now = 1000 + 5 * 60 * 1000 + 1
    await resumeFlow(h)
    expect(h.highlighter.highlightStep).not.toHaveBeenCalled()
    expect(h.events).toEqual([])
    expect(h.store.load()).toBeNull()
  })
})

describe('cancel', () => {
  it('emits flow_abandoned, clears state and stops advancing', async () => {
    const h = build()
    await begin(h, [button('b'), button('c')])
    h.runner.cancel()
    expect(h.events.at(-1)).toEqual({ type: 'flow_abandoned', stepIndex: 0, totalSteps: 2 })
    expect(h.store.load()).toBeNull()
    expect(h.highlighter.clear).toHaveBeenCalled()
    document.querySelector<HTMLElement>('#b')!.click()
    await tick()
    expect(h.highlighter.highlightStep).toHaveBeenCalledTimes(1)
  })

  it('does nothing when no flow is active', () => {
    const h = build()
    h.runner.cancel()
    expect(h.events).toEqual([])
  })

  it('does not emit abandoned after a flow completed', async () => {
    const h = build({ mode: 'auto' })
    await begin(h, [button('b')])
    h.runner.cancel()
    expect(h.events.map((e) => e.type)).toEqual(['flow_started', 'flow_completed'])
  })
})

describe('start while a flow is active', () => {
  it('abandons the previous flow and starts the new one', async () => {
    const h = build()
    await begin(h, [button('b')])
    await begin(h, [button('c')])
    expect(h.events.map((e) => e.type)).toEqual(['flow_started', 'flow_abandoned', 'flow_started'])
    expect(h.highlighter.highlightStep).toHaveBeenLastCalledWith(button('c'))
  })
})
