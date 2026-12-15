import { PATH } from '../graph/ids'
import { currentPathname } from '../graph/paths'
import { cutText, ensureSentence } from '../agent/text'
import {
  MAX_DOM_CONTENT_CHARS,
  MAX_DOM_STEPS,
  type ActMode,
  type DomSnapshot,
  type DomStepRecord,
  type DomStepReply,
  type DomStepRequest,
} from '../agent/types'
import type { DomDriver } from './dom-adapter'
import { createDomCache, domCacheKey, type CachedDomRun, type CachedDomStep, type DomCache } from './dom-cache'
import type { FlowLocation, FlowMode } from './flow-runner'
import { locateAll, selectorForElement } from './locate'

export const DOM_GOAL_STORAGE_KEY = 'spotter:dom-goal'
export { MAX_DOM_CONTENT_CHARS }

const MAX_DOM_SECTION_CHARS = 1000
const MAX_DOM_TITLE_CHARS = 500
const MAX_URL_CHARS = 2000
const MAX_RESULT_CHARS = 300
const MAX_GOAL_AGE_MS = 5 * 60 * 1000
const DEFAULT_SETTLE_MS = 150
const MAX_LOAD_CHECKS = 20
const MIN_DIFF_SNAPSHOT_CHARS = 1500
const MAX_DIFF_RATIO = 0.6
const PAGE_LOADED_RESULT = 'The page loaded again after this step.'
const STEP_LIMIT_MESSAGE = 'Reached the maximum number of UI steps for this request.'
const INVALID_PATH_MESSAGE = 'Invalid target path.'
const FALLBACK_ERROR_MESSAGE = 'Something went wrong while controlling the page.'
const LISTED_CONTROL_LINE = /^\s*\*?\[\d+\]/
const MAX_REPORTED_CONTROLS = 5
const STATE_ATTRS = ['aria-checked', 'aria-selected', 'aria-pressed', 'aria-expanded'] as const

// `history` is there once the task is under way, so a page load in the middle picks up at the same step.
export type DomGoal = {
  path: string
  pattern?: string
  graphVersion?: string
  goal: string
  mode: ActMode
  startedAt: number
  turnId?: string
  history?: DomStepRecord[]
}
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
  cache?: DomCache
  settleMs?: number
  onStep?: (step: DomStepReply) => void
}

export interface DomRunner {
  start(goal: Omit<DomGoal, 'startedAt' | 'history'>): Promise<DomRunnerOutcome | null>
  resume(): Promise<DomRunnerOutcome | null>
  cancel(): void
}

type ActionStep = Extract<DomStepReply, { op: 'click' | 'input' | 'select' | 'scroll' | 'find' }>
type ElementState = Record<string, string | null>

type ActionOutcome = {
  ok: true
  record: DomStepRecord
  beforeState?: ElementState
  target?: HTMLElement
  selector?: string | null
}

type StepExecution = ActionOutcome | { ok: false; message: string }
type PriorStepSnapshot = { content: string; url: string; op?: ActionStep['op'] }

interface ActiveRun {
  cancelled: boolean
  disposed: boolean
  driver: DomDriver
  cancelSettle: (() => void) | null
}

export function createDomRunner(deps: DomRunnerDeps): DomRunner {
  const now = deps.now ?? (() => Date.now())
  const settleMs = deps.settleMs ?? DEFAULT_SETTLE_MS
  const cache = deps.cache ?? createDomCache({ now })
  let current: ActiveRun | null = null

  function abortCurrent(): void {
    if (!current) return
    const run = current
    current = null
    run.cancelled = true
    run.cancelSettle?.()
    disposeRun(run)
  }

  async function execute(goal: DomGoal, firstSnapshot: (run: ActiveRun) => Promise<DomSnapshot>): Promise<DomRunnerOutcome | null> {
    abortCurrent()
    clearGoal(deps.storage)
    let driver: DomDriver
    try {
      driver = deps.createDriver()
    } catch (err) {
      return { ok: false, message: failureMessage(err) }
    }
    const run: ActiveRun = { cancelled: false, disposed: false, driver, cancelSettle: null }
    current = run
    const mode = effectiveMode(deps.mode, goal.mode)
    const history = [...(goal.history ?? [])]
    const canCache = mode === 'do' && !goal.history?.length
    const cacheKey = canCache
      ? domCacheKey({ pattern: goal.pattern ?? goal.path, goal: goal.goal, graphVersion: goal.graphVersion })
      : null
    const recordedSteps: CachedDomStep[] = []
    let cacheable = canCache

    try {
      let cachedState: DomSnapshot | null = await firstSnapshot(run)
      if (run.cancelled) return null

      if (cacheKey) {
        const entry = cache.lookup(cacheKey)
        if (entry) {
          const replayed = await replayCachedRun(run, entry, {
            location: deps.location,
            settleMs,
            initialSnapshot: cachedState,
          })
          if (replayed.cancelled) return null
          if (replayed.completed) {
            cache.record(cacheKey, { steps: entry.steps, message: entry.message })
            return { ok: true, message: entry.message }
          }
          cache.invalidate(cacheKey)
          history.push(...replayed.history)
          cachedState = replayed.nextSnapshot
          cacheable = false
        }
      }

      let lastSent: PriorStepSnapshot | null = null
      for (let step = history.length; step < MAX_DOM_STEPS; step++) {
        const state = cachedState ?? (await run.driver.snapshot())
        cachedState = null
        if (run.cancelled) return null
        const beforeUrl = deps.location.href
        const outgoingState = snapshotForStep(state, beforeUrl, lastSent)

        const reply = await deps.sendStep({
          type: 'dom_step',
          goal: goal.goal,
          mode,
          url: capText(beforeUrl, MAX_URL_CHARS),
          ...(goal.turnId ? { turnId: goal.turnId } : {}),
          state: capSnapshot(outgoingState),
          ...(history.length > 0 ? { history: history.map(capRecord) } : {}),
        })
        if (run.cancelled) return null
        attempt(() => deps.onStep?.(reply), undefined)

        const terminal = resolveTerminalReply(run.driver, deps.highlightElement, { reply, mode, goal: goal.goal })
        if (terminal) {
          if (cacheKey && cacheable && terminal.ok && reply.op === 'done' && recordedSteps.length > 0) {
            cache.record(cacheKey, { steps: recordedSteps, message: terminal.message })
          }
          return terminal
        }

        const actionReply = reply as ActionStep
        saveGoal(deps.storage, { ...goal, history: [...history, stepRecord(actionReply, PAGE_LOADED_RESULT)] })
        const outcome = await performAction(run.driver, actionReply)
        if (run.cancelled) return null
        if (!outcome.ok) return { ok: false, message: outcome.message }

        const settled = await finalizeAction(run, {
          reply: actionReply,
          outcome,
          beforeState: state,
          beforeUrl,
          currentUrl: () => deps.location.href,
          settleMs,
          isLastStep: step === MAX_DOM_STEPS - 1,
        })
        cacheable = recordStepForCache({ cacheable, reply: actionReply, outcome, appeared: settled.appeared, steps: recordedSteps })
        if (settled.done !== undefined) {
          if (cacheKey && cacheable && settled.done?.ok && recordedSteps.length > 0) {
            cache.record(cacheKey, { steps: recordedSteps, message: settled.done.message })
          }
          return settled.done
        }
        lastSent = { content: state.content, url: beforeUrl, op: actionReply.op }
        cachedState = settled.nextSnapshot
        history.push(outcome.record)
      }
      return { ok: false, message: STEP_LIMIT_MESSAGE }
    } catch (err) {
      return run.cancelled ? null : { ok: false, message: failureMessage(err) }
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
      return execute(fullGoal, run => run.driver.snapshot())
    },

    resume() {
      if (current) return Promise.resolve(null)
      const saved = loadGoal(deps.storage)
      if (!saved) return Promise.resolve(null)
      const stale = now() - saved.startedAt > MAX_GOAL_AGE_MS
      const underWay = saved.history !== undefined
      const wrongPage = !underWay && normalizePath(saved.path) !== currentPathname(deps.location.href)
      if (stale || wrongPage) {
        clearGoal(deps.storage)
        return Promise.resolve(null)
      }
      return execute(saved, run => renderedSnapshot(run, settleMs))
    },

    cancel() {
      abortCurrent()
      clearGoal(deps.storage)
    },
  }
}

type ReplayResult =
  | { cancelled: true }
  | { cancelled?: false; completed: true }
  | { cancelled?: false; completed: false; history: DomStepRecord[]; nextSnapshot: DomSnapshot }

async function replayCachedRun(
  run: ActiveRun,
  entry: CachedDomRun,
  ctx: { location: FlowLocation; settleMs: number; initialSnapshot: DomSnapshot },
): Promise<ReplayResult> {
  const history: DomStepRecord[] = []
  let prevState = ctx.initialSnapshot
  for (const step of entry.steps) {
    const matches = locateAll(step.selector)
    if (matches.length !== 1) return { completed: false, history, nextSnapshot: prevState }
    const el = matches[0]
    if (isDisabledElement(el)) return { completed: false, history, nextSnapshot: prevState }
    const beforeElState = readElementState(el)
    const beforeUrl = ctx.location.href
    if (!applyCachedAction(el, step)) return { completed: false, history, nextSnapshot: prevState }
    await waitToSettle(run, ctx.settleMs)
    if (run.cancelled) return { cancelled: true }
    const afterState = await run.driver.snapshot()
    if (run.cancelled) return { cancelled: true }
    const changes = controlChanges(prevState.content, afterState.content)
    const stateDiff = describeStateChange(beforeElState, readElementState(el))
    const movedOn = ctx.location.href !== beforeUrl
    const result = stateDiff
      ? `Replayed ${step.op} (${step.selector}) — state changed: ${stateDiff}`
      : `Replayed ${step.op} (${step.selector})${describeControlChanges(changes)}`
    history.push({
      op: step.op,
      ...(step.option !== undefined ? { option: step.option } : {}),
      ...(step.reason ? { reason: step.reason } : {}),
      result,
    })
    const afterControls = listedControls(afterState.content)
    if (step.appeared.length > 0 && !movedOn && !step.appeared.some(c => afterControls.includes(c))) {
      return { completed: false, history, nextSnapshot: afterState }
    }
    prevState = afterState
  }
  return { completed: true }
}

function applyCachedAction(el: HTMLElement, step: CachedDomStep): boolean {
  if (step.op === 'click') {
    el.click()
    return true
  }
  if (step.op === 'select' && step.option !== undefined && el instanceof HTMLSelectElement) {
    const wanted = step.option.trim().toLowerCase()
    const match = [...el.options].find(
      opt => opt.text.trim().toLowerCase() === wanted || opt.value.trim().toLowerCase() === wanted,
    )
    if (!match) return false
    el.value = match.value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }
  return false
}

function recordStepForCache(entry: {
  cacheable: boolean
  reply: ActionStep
  outcome: ActionOutcome
  appeared: string[]
  steps: CachedDomStep[]
}): boolean {
  if (!entry.cacheable) return false
  if (entry.reply.op === 'input') return false
  if (entry.reply.op !== 'click' && entry.reply.op !== 'select') return true
  if (!entry.outcome.selector) return false
  entry.steps.push({
    op: entry.reply.op,
    selector: entry.outcome.selector,
    ...(entry.reply.op === 'select' ? { option: entry.reply.option } : {}),
    ...(entry.reply.reason ? { reason: entry.reply.reason } : {}),
    appeared: entry.appeared,
  })
  return true
}

function snapshotForStep(state: DomSnapshot, currentUrl: string, prev: PriorStepSnapshot | null): DomSnapshot {
  if (!prev || prev.url !== currentUrl || prev.op === 'scroll' || prev.op === 'find') return state
  if (state.content.length < MIN_DIFF_SNAPSHOT_CHARS) return state
  const diff = buildControlDiff(prev.content, state.content)
  if (!diff || diff.length >= state.content.length * MAX_DIFF_RATIO) return state
  return { ...state, content: diff }
}

function buildControlDiff(before: string, after: string): string | null {
  const earlierSet = new Set(listedControls(before))
  const newLines = after
    .split('\n')
    .filter(line => LISTED_CONTROL_LINE.test(line) && !earlierSet.has(line.replace(LISTED_CONTROL_LINE, '').trim()))
  if (newLines.length === 0) return null
  const laterSet = new Set(listedControls(after))
  const gone = listedControls(before).filter(c => !laterSet.has(c))
  const lines = [
    'Changed controls since last step (use find if the control you need is elsewhere on the page):',
    ...newLines,
  ]
  if (gone.length > 0) lines.push(`Removed: ${gone.slice(0, MAX_REPORTED_CONTROLS).join('; ')}`)
  return lines.join('\n')
}

function resolveTerminalReply(
  driver: DomDriver,
  highlightElement: DomRunnerDeps['highlightElement'],
  step: { reply: DomStepReply; mode: ActMode; goal: string },
): DomRunnerOutcome | null {
  const { reply, mode, goal } = step
  if (reply.op === 'done') return { ok: true, message: reply.message }
  if (reply.op === 'fail') return { ok: false, message: reply.message }
  if (reply.op === 'highlight') return highlightAt(driver, highlightElement, reply)
  if (mode === 'locate') {
    const guarded = locateFallback(driver, reply, goal)
    if (guarded) return highlightAt(driver, highlightElement, guarded)
  }
  return null
}

// Right after a page load the app may still be rendering: wait until the page has content and stops changing.
async function renderedSnapshot(run: ActiveRun, settleMs: number): Promise<DomSnapshot> {
  let state = await run.driver.snapshot()
  for (let check = 0; check < MAX_LOAD_CHECKS && !run.cancelled; check++) {
    await waitToSettle(run, settleMs)
    if (run.cancelled) break
    const next = await run.driver.snapshot()
    if (next.content !== '' && next.content === state.content) return next
    state = next
  }
  return state
}

async function performAction(driver: DomDriver, reply: ActionStep): Promise<StepExecution> {
  if (reply.op === 'scroll') {
    return { ok: true, record: stepRecord(reply, await driver.scroll(reply.down)) }
  }
  if (reply.op === 'find') {
    return { ok: true, record: stepRecord(reply, driver.find(reply.text)) }
  }
  const element = driver.getElement(reply.index)
  if (!element) return { ok: false, message: missingElementMessage(reply.index) }
  const selector = reply.op === 'click' || reply.op === 'select' ? selectorForElement(element) : null
  if (reply.op === 'click') {
    const beforeState = readElementState(element)
    const result = await driver.click(reply.index)
    return { ok: true, beforeState, target: element, selector, record: stepRecord(reply, result) }
  }
  const result = reply.op === 'input'
    ? await driver.input(reply.index, reply.text)
    : await driver.select(reply.index, reply.option)
  return { ok: true, selector, record: stepRecord(reply, result) }
}

async function finalizeAction(
  run: ActiveRun,
  ctx: {
    reply: ActionStep
    outcome: ActionOutcome
    beforeState: DomSnapshot
    beforeUrl: string
    currentUrl: () => string
    settleMs: number
    isLastStep: boolean
  },
): Promise<{ done?: DomRunnerOutcome | null; nextSnapshot: DomSnapshot | null; appeared: string[] }> {
  const { reply, outcome } = ctx
  if (reply.op === 'find') return { nextSnapshot: ctx.beforeState, appeared: [] }
  const doneAfter = 'doneAfter' in reply && reply.doneAfter === true
  if (!ctx.isLastStep || doneAfter) {
    await waitToSettle(run, ctx.settleMs)
    if (run.cancelled) return { done: null, nextSnapshot: null, appeared: [] }
  }
  const done = doneAfter ? { ok: true, message: finishMessage(reply) } : undefined
  const stateDiff =
    outcome.beforeState && outcome.target ? describeStateChange(outcome.beforeState, readElementState(outcome.target)) : ''
  if (stateDiff) {
    outcome.record.result = `Clicked [${reply.op === 'click' ? reply.index : ''}] — state changed: ${stateDiff}`
    return { done, nextSnapshot: null, appeared: [] }
  }
  if (reply.op !== 'click') return { done, nextSnapshot: null, appeared: [] }
  const afterState = await run.driver.snapshot()
  if (run.cancelled) return { done: null, nextSnapshot: null, appeared: [] }
  const changes = controlChanges(ctx.beforeState.content, afterState.content)
  const movedOn = ctx.currentUrl() !== ctx.beforeUrl
  if (changes.appeared.length + changes.gone.length > 0 || movedOn) {
    outcome.record.result = `${outcome.record.result}${describeControlChanges(changes)}`
    return { done, nextSnapshot: afterState, appeared: changes.appeared }
  }
  outcome.record.result = `${outcome.record.result} No controls appeared or went away.`
  return { nextSnapshot: afterState, appeared: [] }
}

// Loading text and polling change a page without the click doing anything, so only controls count as a change.
// Compared without their index numbers, so a page that is just numbered differently is not a change.
function controlChanges(before: string, after: string): { appeared: string[]; gone: string[] } {
  const earlier = listedControls(before)
  const later = listedControls(after)
  return { appeared: later.filter(c => !earlier.includes(c)), gone: earlier.filter(c => !later.includes(c)) }
}

function listedControls(content: string): string[] {
  return content.split('\n').filter(line => LISTED_CONTROL_LINE.test(line)).map(line => line.replace(LISTED_CONTROL_LINE, '').trim())
}

function describeControlChanges({ appeared, gone }: { appeared: string[]; gone: string[] }): string {
  const list = (controls: string[]) => controls.slice(0, MAX_REPORTED_CONTROLS).join('; ')
  return [appeared.length ? ` New controls: ${list(appeared)}.` : '', gone.length ? ` Controls gone: ${list(gone)}.` : ''].join('')
}

function stepRecord(reply: ActionStep, result: string): DomStepRecord {
  const reason = reply.reason ? { reason: reply.reason } : {}
  switch (reply.op) {
    case 'scroll': return { op: 'scroll', down: reply.down, ...reason, result }
    case 'find': return { op: 'find', text: reply.text, ...reason, result }
    case 'click': return { op: 'click', index: reply.index, ...reason, result }
    case 'input': return { op: 'input', index: reply.index, text: reply.text, ...reason, result }
    case 'select': return { op: 'select', index: reply.index, option: reply.option, ...reason, result }
  }
}

function isDisabledElement(el: HTMLElement): boolean {
  const field = el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement
  return field.disabled === true || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true'
}

// Same rule as flow-runner.ts and currentPathname: a `#/` URL routes by its hash.
function isHashRouted(location: FlowLocation): boolean {
  return attempt(() => new URL(location.href).hash.startsWith('#/'), false)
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
  if (el.tagName.toUpperCase() === 'SUMMARY' || el.getAttribute('role') === 'tab') return true
  if (el.hasAttribute('aria-expanded') || el.hasAttribute('aria-controls')) return true
  const hasPopup = el.getAttribute('aria-haspopup')
  return hasPopup !== null && hasPopup !== 'false'
}

function locateFallback(
  driver: DomDriver,
  reply: ActionStep,
  fallbackMessage: string,
): { index: number; message: string } | null {
  if (reply.op === 'scroll' || reply.op === 'find') return null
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
  return base ? ensureSentence(base) : 'Done.'
}

function isDomGoal(value: unknown): value is DomGoal {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.path === 'string' &&
    PATH.test(record.path) &&
    (record.pattern === undefined || typeof record.pattern === 'string') &&
    (record.graphVersion === undefined || typeof record.graphVersion === 'string') &&
    typeof record.goal === 'string' &&
    record.goal.length > 0 &&
    (record.mode === 'do' || record.mode === 'locate') &&
    typeof record.startedAt === 'number' &&
    Number.isFinite(record.startedAt) &&
    (record.turnId === undefined || typeof record.turnId === 'string') &&
    (record.history === undefined || Array.isArray(record.history))
  )
}

function attempt<T>(action: () => T, fallback: T): T {
  try {
    return action()
  } catch {
    return fallback
  }
}

function saveGoal(storage: DomStorage | undefined, goal: DomGoal): void {
  attempt(() => (storage ?? sessionStorage).setItem(DOM_GOAL_STORAGE_KEY, JSON.stringify(goal)), undefined)
}

function loadGoal(storage: DomStorage | undefined): DomGoal | null {
  const raw = attempt(() => (storage ?? sessionStorage).getItem(DOM_GOAL_STORAGE_KEY), null)
  if (raw === null) return null
  const goal = attempt(() => {
    const parsed: unknown = JSON.parse(raw)
    return isDomGoal(parsed) ? parsed : null
  }, null)
  if (!goal) clearGoal(storage)
  return goal
}

function clearGoal(storage: DomStorage | undefined): void {
  attempt(() => (storage ?? sessionStorage).removeItem(DOM_GOAL_STORAGE_KEY), undefined)
}

function failureMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : FALLBACK_ERROR_MESSAGE
}

function missingElementMessage(index: number): string {
  return `Could not locate element [${index}] on this page.`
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
