import { PATH } from '../graph/ids'
import { currentPathname } from '../graph/paths'
import type { FieldValue, NavigateStep } from '../agent/types'
import type { FlowStore } from './flow-store'

export type FlowMode = 'guided' | 'auto'

export type FlowEvent = {
  type: 'flow_started' | 'flow_completed' | 'flow_step_failed' | 'flow_abandoned'
  stepIndex: number
  totalSteps: number
  selector?: string
}

export interface FlowHighlighter {
  highlightStep(step: NavigateStep): void
  clear(): void
  onComplete(handler: () => void): void
}

export interface FlowLocation {
  href: string
  assign(url: string): void
}

// Same rule as the server's currentPathname: a `#/` URL routes by its hash.
function isHashRouted(location: FlowLocation): boolean {
  return new URL(location.href).hash.startsWith('#/')
}

function go(location: FlowLocation, path: string): void {
  location.assign(isHashRouted(location) ? `#${path}` : path)
}

export interface FlowRunnerDeps {
  highlighter: FlowHighlighter
  store: FlowStore
  waitForElement: (selector: string) => Promise<HTMLElement | null>
  location: FlowLocation
  mode: FlowMode
  onEvent: (event: FlowEvent) => void
  now: () => number
}

export interface FlowRunner {
  start(steps: NavigateStep[]): Promise<void>
  resume(): Promise<void>
  cancel(): void
}

interface Run {
  steps: NavigateStep[]
  index: number
  startedAt: number
  cancelled: boolean
  release: (() => void) | null
}

const MAX_FLOW_AGE_MS = 5 * 60 * 1000

// A press or a fill is part of the action the user asked for, so Spotter does it even in guided mode.
function spotterActs(mode: FlowMode, step: NavigateStep): boolean {
  return mode === 'auto' || step.interactionType === 'press' || step.interactionType === 'fill'
}

// The native setter goes past the value property frameworks like React wrap, and the events tell
// them the value changed.
function typeInto(field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.dispatchEvent(new Event('change', { bubbles: true }))
}

function matchingOption(select: HTMLSelectElement, text: string): HTMLOptionElement | undefined {
  const wanted = text.toLowerCase()
  return [...select.options].find(option => option.text.toLowerCase() === wanted || option.value.toLowerCase() === wanted)
}

function isChecked(element: HTMLElement): boolean {
  return element instanceof HTMLInputElement ? element.checked : element.getAttribute('aria-checked') === 'true'
}

// A boolean checks or unchecks a checkbox, which is clicked only when its state differs. A select
// takes the option whose label or value matches; no match leaves it as it was.
function fill(element: HTMLElement, value: FieldValue): void {
  if (typeof value === 'boolean') {
    if (isChecked(element) !== value) element.click()
    return
  }
  const text = String(value)
  if (element instanceof HTMLSelectElement) {
    const option = matchingOption(element, text)
    if (option) typeInto(element, option.value)
    return
  }
  typeInto(element as HTMLInputElement | HTMLTextAreaElement, text)
}

export function createFlowRunner(deps: FlowRunnerDeps): FlowRunner {
  const { highlighter, store, location } = deps
  let current: Run | null = null

  function emit(run: Run, type: FlowEvent['type'], selector?: string): void {
    const event: FlowEvent = { type, stepIndex: run.index, totalSteps: run.steps.length }
    deps.onEvent(selector === undefined ? event : { ...event, selector })
  }

  function persist(run: Run, index: number): void {
    store.save({ steps: run.steps, index, startedAt: run.startedAt })
  }

  function finish(run: Run): void {
    if (current === run) current = null
    store.clear()
  }

  function complete(run: Run): void {
    run.index = run.steps.length
    emit(run, 'flow_completed')
    finish(run)
  }

  function fail(run: Run, step: NavigateStep): void {
    emit(run, 'flow_step_failed', step.selector)
    finish(run)
  }

  function actForUser(run: Run, step: NavigateStep, element: HTMLElement): Promise<void> {
    persist(run, run.index + 1)
    if (step.interactionType === 'fill') fill(element, step.value!)
    else element.click()
    return Promise.resolve()
  }

  function waitForUserClick(run: Run, step: NavigateStep, element: HTMLElement): Promise<void> {
    return new Promise((resolve) => {
      const persistNext = () => persist(run, run.index + 1)
      element.addEventListener('click', persistNext, { capture: true, once: true })
      run.release = () => {
        element.removeEventListener('click', persistNext, { capture: true })
        resolve()
      }
      highlighter.onComplete(resolve)
      highlighter.highlightStep(step)
    })
  }

  function interact(run: Run, step: NavigateStep, element: HTMLElement): Promise<void> {
    return spotterActs(deps.mode, step) ? actForUser(run, step, element) : waitForUserClick(run, step, element)
  }

  async function runStep(run: Run, step: NavigateStep): Promise<boolean> {
    const { path } = step
    if (path === currentPathname(location.href)) return true
    const element = await deps.waitForElement(step.selector)
    if (run.cancelled) return false
    if (element && step.interactionType === 'none') {
      highlighter.highlightStep(step)
      return true
    }
    if (element) {
      await interact(run, step, element)
      return true
    }
    if (path === undefined || !PATH.test(path)) {
      fail(run, step)
      return false
    }
    persist(run, run.index + 1)
    go(location, path)
    return false
  }

  async function execute(run: Run): Promise<void> {
    current = run
    while (run.index < run.steps.length) {
      const advanced = await runStep(run, run.steps[run.index])
      if (run.cancelled || !advanced) return
      run.index += 1
    }
    complete(run)
  }

  function newRun(steps: NavigateStep[], index: number, startedAt: number): Run {
    return { steps, index, startedAt, cancelled: false, release: null }
  }

  function abandon(run: Run): void {
    run.cancelled = true
    run.release?.()
    highlighter.clear()
    emit(run, 'flow_abandoned')
    finish(run)
  }

  return {
    start(steps) {
      highlighter.clear()
      if (steps.length === 0) return Promise.resolve()
      if (current) abandon(current)
      const run = newRun(steps, 0, deps.now())
      persist(run, 0)
      emit(run, 'flow_started')
      return execute(run)
    },

    resume() {
      const flow = store.load()
      if (!flow || current) return Promise.resolve()
      if (deps.now() - flow.startedAt > MAX_FLOW_AGE_MS) {
        store.clear()
        return Promise.resolve()
      }
      const run = newRun(flow.steps, flow.index, flow.startedAt)
      if (run.index >= run.steps.length) {
        complete(run)
        return Promise.resolve()
      }
      return execute(run)
    },

    cancel() {
      if (current) abandon(current)
    },
  }
}
