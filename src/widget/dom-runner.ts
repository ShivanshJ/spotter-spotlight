import { PATH } from '../graph/ids'
import { currentPathname } from '../graph/paths'
import { cutText } from '../agent/text'
import {
  MAX_DOM_STEPS,
  type ActMode,
  type DomSnapshot,
  type DomStepRecord,
  type DomStepReply,
  type DomStepRequest,
} from '../agent/types'
import type { DomDriver } from './dom-adapter'
import type { FlowLocation, FlowMode } from './flow-runner'

export const DOM_GOAL_STORAGE_KEY = 'spotter:dom-goal'
export const MAX_DOM_CONTENT_CHARS = 24_000

const MAX_DOM_SECTION_CHARS = 1000
const MAX_DOM_TITLE_CHARS = 500
const MAX_URL_CHARS = 2000
const MAX_RESULT_CHARS = 300
const MAX_GOAL_AGE_MS = 5 * 60 * 1000
const DEFAULT_SETTLE_MS = 150
const STEP_LIMIT_MESSAGE = 'Reached the maximum number of UI steps for this request.'
const INVALID_PATH_MESSAGE = 'Invalid target path.'
const FALLBACK_ERROR_MESSAGE = 'Something went wrong while controlling the page.'

export type DomGoal = { path: string; goal: string; mode: ActMode; startedAt: number }
export type DomRunnerOutcome = { ok: boolean; message: string; highlighted?: boolean }
export type DomStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface DomRunnerDeps {
  createDriver: () => DomDriver
  sendStep: (request: DomStepRequest) => Promise<DomStepReply>
  highlightElement: (target: HTMLElement, description: string) => void
  location: FlowLocation
  mode: FlowMode
  now?: () => number
  storage?: DomStorage
  settleMs?: number
  onStep?: (step: DomStepReply) => void
}

export interface DomRunner {
  start(goal: Omit<DomGoal, 'startedAt'>): Promise<DomRunnerOutcome | null>
  resume(): Promise<DomRunnerOutcome | null>
  cancel(): void
}

type ActionStep = Extract<DomStepReply, { op: 'click' | 'input' | 'select' | 'scroll' }>
type ElementState = Record<string, string | null>

type StepExecution =
  | { ok: true; record: DomStepRecord; disabled?: boolean; beforeState?: ElementState; target?: HTMLElement }
  | { ok: false; message: string }

interface ActiveRun {
  cancelled: boolean
  disposed: boolean
  driver: DomDriver
  cancelSettle: (() => void) | null
}

// Same rule as flow-runner.ts and currentPathname: a `#/` URL routes by its hash.
function isHashRouted(location: FlowLocation): boolean {
  try {
    return new URL(location.href).hash.startsWith('#/')
  } catch {
    return false
  }
}

function go(location: FlowLocation, path: string): void {
  location.assign(isHashRouted(location) ? `#${path}` : path)
}

function normalizePath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

function effectiveMode(widgetMode: FlowMode, goalMode: ActMode): ActMode {
  return widgetMode === 'guided' || goalMode === 'locate' ? 'locate' : 'do'
}

function capText(text: string, max: number): string {
  return text.length <= max ? text : cutText(text, max)
}

function capSnapshot(state: DomSnapshot): DomSnapshot {
  return {
    title: capText(state.title, MAX_DOM_TITLE_CHARS),
    header: capText(state.header, MAX_DOM_SECTION_CHARS),
    content: capText(state.content, MAX_DOM_CONTENT_CHARS),
    footer: capText(state.footer, MAX_DOM_SECTION_CHARS),
  }
}

function capRecord(record: DomStepRecord): DomStepRecord {
  return { ...record, result: capText(record.result, MAX_RESULT_CHARS) }
}

function isLocateOpener(el: HTMLElement): boolean {
  if (el.tagName.toUpperCase() === 'SUMMARY') return true
  if (el.getAttribute('role') === 'tab') return true
  if (el.hasAttribute('aria-expanded') || el.hasAttribute('aria-controls')) return true
  const hasPopup = el.getAttribute('aria-haspopup')
  return hasPopup !== null && hasPopup !== 'false'
}

function locateFallback(
  driver: DomDriver,
  reply: ActionStep,
  fallbackMessage: string,
): { index: number; message: string } | null {
  if (reply.op === 'scroll') return null
  if (reply.op === 'click') {
    const element = driver.getElement(reply.index)
    if (element && isLocateOpener(element)) return null
  }
  return { index: reply.index, message: reply.reason ?? fallbackMessage }
}

function highlightAt(
  driver: DomDriver,
  highlightElement: DomRunnerDeps['highlightElement'],
  target: { index: number; message: string },
): DomRunnerOutcome {
  const element = driver.getElement(target.index)
  if (!element) return { ok: false, message: missingElementMessage(target.index) }
  highlightElement(element, target.message)
  return { ok: true, message: target.message, highlighted: true }
}

function isDomGoal(value: unknown): value is DomGoal {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.path === 'string' &&
    PATH.test(record.path) &&
    typeof record.goal === 'string' &&
    record.goal.length > 0 &&
    (record.mode === 'do' || record.mode === 'locate') &&
    typeof record.startedAt === 'number' &&
    Number.isFinite(record.startedAt)
  )
}

function parseGoal(raw: string | null): DomGoal | null {
  if (raw === null) return null
  const parsed: unknown = JSON.parse(raw)
  return isDomGoal(parsed) ? parsed : null
}

function attempt<T>(action: () => T, fallback: T): T {
  try {
    return action()
  } catch {
    return fallback
  }
}

function resolveStorage(storage?: DomStorage): DomStorage {
  return storage ?? sessionStorage
}

function saveGoal(storage: DomStorage | undefined, goal: DomGoal): void {
  attempt(() => resolveStorage(storage).setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify(goal)), undefined)
}

function loadGoal(storage: DomStorage | undefined): DomGoal | null {
  const raw = attempt(() => resolveStorage(storage).getItem(DOM_GOAL_STORAGE_KEY), null)
  if (raw === null) return null
  const goal = attempt(() => parseGoal(raw), null)
  if (!goal) clearGoal(storage)
  return goal
}

function clearGoal(storage: DomStorage | undefined): void {
  attempt(() => resolveStorage(storage).removeItem(DOM_GOAL_STORAGE_KEY), undefined)
}

function failureMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : FALLBACK_ERROR_MESSAGE
}

function missingElementMessage(index: number): string {
  return `Could not locate element [${index}] on this page.`
}

function notifyStep(handler: ((step: DomStepReply) => void) | undefined, step: DomStepReply): void {
  attempt(() => handler?.(step), undefined)
}

function disposeRun(run: ActiveRun): void {
  if (run.disposed) return
  run.disposed = true
  attempt(() => run.driver.dispose(), undefined)
}

function waitToSettle(run: ActiveRun, ms: number): Promise<void> {
  if (ms <= 0 || run.cancelled) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      run.cancelSettle = null
      resolve()
    }
    const timer = setTimeout(done, ms)
    run.cancelSettle = () => {
      clearTimeout(timer)
      done()
    }
  })
}

const STATE_ATTRS = ['aria-checked', 'aria-selected', 'aria-pressed', 'aria-expanded'] as const
const ENDS_SENTENCE = /[.!?]$/

function isDisabledElement(el: HTMLElement): boolean {
  const field = el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement
  return field.disabled === true || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true'
}

function elementLabel(el: HTMLElement): string {
  const label = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim()
  return cutText(label, 60)
}

function disabledHint(el: HTMLElement): string {
  const direct = (el.getAttribute('title') || el.getAttribute('aria-description') || '').replace(/\s+/g, ' ').trim()
  if (direct) return cutText(direct, 120)
  const describedBy = el.getAttribute('aria-describedby')
  if (!describedBy) return ''
  const text = describedBy
    .split(/\s+/)
    .map(id => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ')
  return text ? cutText(text.replace(/\s+/g, ' '), 120) : ''
}

function readElementState(el: HTMLElement): ElementState {
  const state: ElementState = {}
  for (const attr of STATE_ATTRS) state[attr] = el.getAttribute(attr)
  if ('checked' in el && typeof (el as HTMLInputElement).checked === 'boolean') {
    state.checked = String((el as HTMLInputElement).checked)
  }
  return state
}

function describeStateChange(before: ElementState, after: ElementState): string {
  const changes: string[] = []
  for (const key of Object.keys(before)) {
    if (before[key] !== after[key] && after[key] !== null) {
      changes.push(`${key}: ${before[key] ?? 'unset'} → ${after[key]}`)
    }
  }
  return changes.join('; ')
}

function finishMessage(reply: ActionStep): string {
  if ('message' in reply && reply.message) return reply.message
  const base = reply.reason?.trim()
  if (!base) return 'Done.'
  return ENDS_SENTENCE.test(base) ? base : `${base}.`
}

async function performAction(driver: DomDriver, reply: ActionStep): Promise<StepExecution> {
  if (reply.op === 'scroll') {
    const result = await driver.scroll(reply.down)
    return {
      ok: true,
      record: {
        op: 'scroll',
        down: reply.down,
        ...(reply.reason ? { reason: reply.reason } : {}),
        result,
      },
    }
  }
  const element = driver.getElement(reply.index)
  if (!element) {
    return { ok: false, message: missingElementMessage(reply.index) }
  }
  if (isDisabledElement(element)) {
    const label = elementLabel(element)
    const hint = disabledHint(element)
    const namePart = label ? ` ("${label}")` : ''
    const hintPart = hint ? ` (${hint})` : ''
    return {
      ok: true,
      disabled: true,
      record: {
        op: reply.op,
        index: reply.index,
        ...(reply.reason ? { reason: reply.reason } : {}),
        result: `❌ Element [${reply.index}]${namePart} is disabled and cannot be interacted with${hintPart}.`,
      },
    }
  }
  if (reply.op === 'click') {
    const beforeState = readElementState(element)
    const result = await driver.click(reply.index)
    return {
      ok: true,
      beforeState,
      target: element,
      record: {
        op: 'click',
        index: reply.index,
        ...(reply.reason ? { reason: reply.reason } : {}),
        result,
      },
    }
  }
  if (reply.op === 'input') {
    const result = await driver.input(reply.index, reply.text)
    return {
      ok: true,
      record: {
        op: 'input',
        index: reply.index,
        text: reply.text,
        ...(reply.reason ? { reason: reply.reason } : {}),
        result,
      },
    }
  }
  const result = await driver.select(reply.index, reply.option)
  return {
    ok: true,
    record: {
      op: 'select',
      index: reply.index,
      option: reply.option,
      ...(reply.reason ? { reason: reply.reason } : {}),
      result,
    },
  }
}

export function createDomRunner(deps: DomRunnerDeps): DomRunner {
  const now = deps.now ?? (() => Date.now())
  const settleMs = deps.settleMs ?? DEFAULT_SETTLE_MS
  let current: ActiveRun | null = null

  function abortCurrent(): void {
    if (!current) return
    const run = current
    current = null
    run.cancelled = true
    run.cancelSettle?.()
    disposeRun(run)
  }

  async function execute(goal: DomGoal): Promise<DomRunnerOutcome | null> {
    abortCurrent()
    clearGoal(deps.storage)
    let driver: DomDriver
    try {
      driver = deps.createDriver()
    } catch (err) {
      return { ok: false, message: failureMessage(err) }
    }
    const run: ActiveRun = {
      cancelled: false,
      disposed: false,
      driver,
      cancelSettle: null,
    }
    current = run
    const mode = effectiveMode(deps.mode, goal.mode)
    const history: DomStepRecord[] = []

    try {
      let cachedState: DomSnapshot | null = null
      for (let step = 0; step < MAX_DOM_STEPS; step++) {
        const state = cachedState ?? (await run.driver.snapshot())
        cachedState = null
        if (run.cancelled) return null
        const beforeUrl = deps.location.href

        const request: DomStepRequest = {
          type: 'dom_step',
          goal: goal.goal,
          mode,
          url: capText(beforeUrl, MAX_URL_CHARS),
          state: capSnapshot(state),
          ...(history.length > 0 ? { history: history.map(capRecord) } : {}),
        }

        const reply = await deps.sendStep(request)
        if (run.cancelled) return null
        notifyStep(deps.onStep, reply)

        if (reply.op === 'done') return { ok: true, message: reply.message }
        if (reply.op === 'fail') return { ok: false, message: reply.message }
        if (reply.op === 'highlight') {
          return highlightAt(run.driver, deps.highlightElement, reply)
        }
        if (mode === 'locate') {
          const guarded = locateFallback(run.driver, reply, goal.goal)
          if (guarded) return highlightAt(run.driver, deps.highlightElement, guarded)
        }

        const outcome = await performAction(run.driver, reply)
        if (run.cancelled) return null
        if (!outcome.ok) return { ok: false, message: outcome.message }

        if (step < MAX_DOM_STEPS - 1 || ('doneAfter' in reply && reply.doneAfter === true)) {
          await waitToSettle(run, settleMs)
          if (run.cancelled) return null
        }

        const stateDiff =
          outcome.beforeState && outcome.target ? describeStateChange(outcome.beforeState, readElementState(outcome.target)) : ''
        const doneAfter = 'doneAfter' in reply && reply.doneAfter === true && !outcome.disabled
        if (stateDiff) {
          outcome.record.result = `Clicked [${reply.op === 'click' ? reply.index : ''}] — state changed: ${stateDiff}`
          if (doneAfter) return { ok: true, message: finishMessage(reply) }
        } else if (reply.op === 'click' && !outcome.disabled) {
          const afterState = await run.driver.snapshot()
          if (run.cancelled) return null
          cachedState = afterState
          const changed = afterState.content !== state.content || deps.location.href !== beforeUrl
          if (!changed) {
            outcome.record.result = `${outcome.record.result} (no visible DOM change — control may be disabled, already active, or require a prerequisite)`
          } else if (doneAfter) {
            return { ok: true, message: finishMessage(reply) }
          }
        } else if (doneAfter) {
          return { ok: true, message: finishMessage(reply) }
        }

        history.push(outcome.record)
      }
      return { ok: false, message: STEP_LIMIT_MESSAGE }
    } catch (err) {
      if (run.cancelled) return null
      return { ok: false, message: failureMessage(err) }
    } finally {
      if (!run.cancelled) clearGoal(deps.storage)
      disposeRun(run)
      if (current === run) current = null
    }
  }

  return {
    start(goal) {
      if (!PATH.test(goal.path)) {
        clearGoal(deps.storage)
        return Promise.resolve({ ok: false, message: INVALID_PATH_MESSAGE })
      }
      const fullGoal: DomGoal = { ...goal, startedAt: now() }
      if (normalizePath(goal.path) !== currentPathname(deps.location.href)) {
        abortCurrent()
        saveGoal(deps.storage, fullGoal)
        go(deps.location, goal.path)
        return Promise.resolve(null)
      }
      return execute(fullGoal)
    },

    resume() {
      if (current) return Promise.resolve(null)
      const saved = loadGoal(deps.storage)
      if (!saved) return Promise.resolve(null)
      if (now() - saved.startedAt > MAX_GOAL_AGE_MS) {
        clearGoal(deps.storage)
        return Promise.resolve(null)
      }
      if (normalizePath(saved.path) !== currentPathname(deps.location.href)) {
        clearGoal(deps.storage)
        return Promise.resolve(null)
      }
      return execute(saved)
    },

    cancel() {
      abortCurrent()
      clearGoal(deps.storage)
    },
  }
}
