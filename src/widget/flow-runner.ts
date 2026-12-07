import { inline } from '../agent/text'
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
  reload?: () => void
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
const COMBOBOX_OPTION_TIMEOUT_MS = 500

// Same rule as the server's currentPathname: a `#/` URL routes by its hash.
function isHashRouted(location: FlowLocation): boolean {
  return new URL(location.href).hash.startsWith('#/')
}

function go(location: FlowLocation, path: string): void {
  location.assign(isHashRouted(location) ? `#${path}` : path)
}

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

function isRadio(element: HTMLElement): boolean {
  return element.getAttribute('role') === 'radio' || (element instanceof HTMLInputElement && element.type === 'radio')
}

function isToggle(element: HTMLElement): boolean {
  const role = element.getAttribute('role')
  return role === 'switch' || role === 'checkbox' || (element instanceof HTMLInputElement && element.type === 'checkbox')
}

function toBoolean(value: FieldValue): boolean {
  if (typeof value === 'boolean') return value
  return String(value).trim().toLowerCase() === 'true'
}

function fillToggle(element: HTMLElement, value: FieldValue): void {
  if (isChecked(element) !== toBoolean(value)) element.click()
}

function fillRadio(element: HTMLElement, value: FieldValue): void {
  if (value !== false && !isChecked(element)) element.click()
}

function fillNativeSelect(select: HTMLSelectElement, text: string): void {
  const option = matchingOption(select, text)
  if (option) typeInto(select, option.value)
}

function findComboboxOption(doc: Document, text: string): HTMLElement | null {
  const wanted = inline(text).toLowerCase()
  const options = [...doc.querySelectorAll<HTMLElement>('[role="option"]')]
  return options.find((opt) =>
    inline(opt.textContent ?? '').toLowerCase() === wanted
    || inline(opt.getAttribute('data-value') ?? '').toLowerCase() === wanted
  ) ?? null
}

// Custom comboboxes often render their listbox asynchronously in a portal after the trigger click.
function waitForComboboxOption(doc: Document, text: string, timeoutMs = COMBOBOX_OPTION_TIMEOUT_MS): Promise<HTMLElement | null> {
  const existing = findComboboxOption(doc, text)
  if (existing) return Promise.resolve(existing)

  return new Promise((resolve) => {
    const finish = (option: HTMLElement | null) => {
      clearTimeout(timer)
      observer.disconnect()
      resolve(option)
    }
    const observer = new MutationObserver(() => {
      const found = findComboboxOption(doc, text)
      if (found) finish(found)
    })
    const timer = setTimeout(() => finish(null), timeoutMs)
    observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true, attributes: true, characterData: true })
  })
}

async function fillCombobox(element: HTMLElement, text: string): Promise<void> {
  element.click()
  const option = await waitForComboboxOption(element.ownerDocument, text)
  option?.click()
}

// Dispatches to the control-appropriate fill strategy: radio, checkbox/switch, native select,
// WAI-ARIA combobox, or text/number/date input.
async function fill(element: HTMLElement, value: FieldValue): Promise<void> {
  if (isRadio(element)) {
    fillRadio(element, value)
    return
  }
  if (typeof value === 'boolean' || isToggle(element)) {
    fillToggle(element, value)
    return
  }
  const text = String(value)
  if (element instanceof HTMLSelectElement) {
    fillNativeSelect(element, text)
    return
  }
  if (element.getAttribute('role') === 'combobox') {
    await fillCombobox(element, text)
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

  async function actForUser(run: Run, step: NavigateStep, element: HTMLElement): Promise<void> {
    persist(run, run.index + 1)
    if (step.interactionType === 'fill') await fill(element, step.value!)
    else element.click()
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
