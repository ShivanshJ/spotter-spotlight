import { createUI, type ChoicesHandle, type StepOutputDisplay, type UIController } from './ui'
import { currentPathname } from '../graph/paths'
import { NavigatorController } from './navigator'
import { sendDomStep, sendFlowEvent, sendQuery, SpotterRequestError } from './client'
import { createFlowStore } from './flow-store'
import { waitForElement } from './element-waiter'
import { createFlowRunner } from './flow-runner'
import type { FlowEvent, FlowLocation, FlowMode, FlowRunner } from './flow-runner'
import { createPageControllerDriver, type DomDriver } from './dom-adapter'
import { createDomRunner, type DomRunner, type DomRunnerOutcome } from './dom-runner'
import { createActionRegistry, type ActionRegistry, type BrowserAction } from './actions'
import { createConversation, matchReply, type Conversation } from './conversation'
import { executeCall, isSafeRelativeUrl, type RequestRunnerOptions } from './request-runner'
import {
  INVALID_DOM_STEP_REPLY,
  MAX_TOOL_ROUNDS,
  type ActReply,
  type AgentQuery,
  type AgentResponse,
  type CallReply,
  type CallRequest,
  type Choice,
  type DomStepReply,
  type NavigateReply,
  type ToolObservation,
  type Turn,
} from '../agent/types'

export interface SpotterInitOptions {
  proxyUrl: string
  sessionToken?: () => string | undefined
  role?: string
  onUnhandled?: (query: string) => void
  mode?: FlowMode
  onFlowEvent?: (event: FlowEvent) => void
  apiBaseUrl?: string
  fetch?: typeof fetch
  domDriver?: DomDriver
}

export interface SpotterEnvironment {
  location: FlowLocation
  now: () => number
  waitTimeoutMs?: number
  domSettleMs?: number
}

const STEP_NOT_FOUND = "I couldn't find that on this page, so I can't point to it. My map of the app may be out of date."
const UNREACHABLE = "Couldn't reach Spotter. Check your connection."
const DEFAULT_DONE_MESSAGE = 'Done.'
// Stops a request that keeps opening pages without getting anywhere.
const MAX_HOPS = 3
const PAGE_CHECK_MS = 100
const MAX_PAGE_CHECKS = 50

// `recovery` is the live UI attempt at a step the flow could not do.
type ActiveFlow = { query?: string; path?: string; recovery?: Promise<void> }
type LastDomStep = { reply: DomStepReply | null }

interface Instance {
  ui: UIController
  navigator: NavigatorController
  runner: FlowRunner
  domRunner: DomRunner
  location: FlowLocation
  activeFlow: ActiveFlow
  conversation: Conversation
  userSubmitted: boolean
}

type Reply = Choice['reply']
type NonCallResponse = Exclude<AgentResponse, CallReply>

export function createSpotter(getEnvironment: () => SpotterEnvironment) {
  let instance: Instance | null = null
  const registry = createActionRegistry()

  return {
    init(options: SpotterInitOptions): void {
      if (instance) return

      const env = getEnvironment()
      const navigator = new NavigatorController()
      const ui = createUI()
      const activeFlow: ActiveFlow = {}
      const conversation = createConversation()
      const lastDomStep: LastDomStep = { reply: null }
      const domRunner = buildDomRunner(options, { navigator, ui, lastDomStep }, env)
      const runner = buildRunner(options, { navigator, ui, activeFlow, conversation, domRunner, lastDomStep }, env)
      instance = { ui, navigator, runner, domRunner, location: env.location, activeFlow, conversation, userSubmitted: false }
      document.body.appendChild(ui.container)

      const chat = createChat(instance, options, registry)
      ui.onSubmit(chat.submit)
      showEarlierChat(instance)
      void resumeAfterLoad(instance, chat.resume)
    },

    action(action: BrowserAction): void {
      registry.register(action)
    },

    destroy(): void {
      instance?.runner.cancel()
      instance?.domRunner.cancel()
      instance?.navigator.clear()
      instance?.ui.destroy()
      instance = null
    },
  }
}

type FlowRecoveryTarget = {
  domRunner: DomRunner
  say: (text: string) => void
  goal: string
  path: string
  mode: FlowMode
  lastDomStep: LastDomStep
}

// Separate read prevents TypeScript from narrowing slot.reply to null across an await.
function readLastDomStep(slot: LastDomStep): DomStepReply | null {
  return slot.reply
}

async function recoverFlowWithDom(target: FlowRecoveryTarget): Promise<void> {
  const { domRunner, say, goal, path, mode, lastDomStep } = target
  lastDomStep.reply = null
  const outcome = await domRunner.start({ goal, mode: mode === 'guided' ? 'locate' : 'do', path })
  if (!outcome) return
  if (outcome.ok) {
    say(outcome.message)
    return
  }
  const finalStep = readLastDomStep(lastDomStep)
  const hasSpecificReason = finalStep?.op === 'fail' && finalStep.message !== INVALID_DOM_STEP_REPLY
  say(hasSpecificReason ? outcome.message : STEP_NOT_FOUND)
}

function handleFlowStepFailed(
  event: FlowEvent,
  ctx: {
    options: SpotterInitOptions
    env: SpotterEnvironment
    activeFlow: ActiveFlow
    domRunner: DomRunner
    ui: UIController
    say: (text: string) => void
    mode: FlowMode
    lastDomStep: LastDomStep
  },
): void {
  const { options, env, activeFlow, domRunner, ui, say, mode, lastDomStep } = ctx
  const failedQuery = activeFlow.query
  sendFlowEvent(
    options.proxyUrl,
    {
      type: 'flow',
      event: 'flow_step_failed',
      url: env.location.href,
      stepIndex: event.stepIndex,
      totalSteps: event.totalSteps,
      ...(event.selector ? { selector: event.selector } : {}),
      reason: 'selector_not_found',
      message: STEP_NOT_FOUND,
      ...(failedQuery ? { query: failedQuery } : {}),
      ...(activeFlow.path ? { path: activeFlow.path } : {}),
    },
    options.fetch,
  )
  if (!failedQuery) {
    say(STEP_NOT_FOUND)
    return
  }
  ui.showWorking()
  activeFlow.recovery = recoverFlowWithDom({
    domRunner,
    say,
    goal: failedQuery,
    path: currentPathname(env.location.href) || '/',
    mode,
    lastDomStep,
  })
}

function buildRunner(
  options: SpotterInitOptions,
  parts: Pick<Instance, 'navigator' | 'ui' | 'activeFlow' | 'conversation' | 'domRunner'> & { lastDomStep: LastDomStep },
  env: SpotterEnvironment,
): FlowRunner {
  const { navigator, ui, activeFlow, conversation, domRunner, lastDomStep } = parts
  const report = safely(options.onFlowEvent)
  const mode = options.mode ?? 'auto'
  const say = (text: string) => {
    ui.showMessage(text)
    conversation.record({ role: 'assistant', text })
  }
  return createFlowRunner({
    highlighter: navigator,
    store: createFlowStore(),
    waitForElement: (selector) => waitForElement(selector, { timeoutMs: env.waitTimeoutMs }),
    location: env.location,
    mode,
    onEvent: (event) => {
      if (event.type === 'flow_step_failed') {
        handleFlowStepFailed(event, { options, env, activeFlow, domRunner, ui, say, mode, lastDomStep })
      }
      if (event.type === 'flow_step_failed' || event.type === 'flow_abandoned') conversation.takeInterrupted()
      if (event.type !== 'flow_started') {
        activeFlow.query = undefined
        activeFlow.path = undefined
      }
      report(event)
    },
    now: env.now,
  })
}

function buildDomRunner(
  options: SpotterInitOptions,
  parts: Pick<Instance, 'navigator' | 'ui'> & { lastDomStep: LastDomStep },
  env: SpotterEnvironment,
): DomRunner {
  const { navigator, ui, lastDomStep } = parts
  return createDomRunner({
    createDriver: () => options.domDriver ?? createPageControllerDriver(() => ui.container),
    sendStep: (request) => sendDomStep(options.proxyUrl, request, options.fetch),
    highlightElement: (target, description) => {
      navigator.onComplete(null)
      navigator.highlightElement(target, description)
    },
    location: env.location,
    mode: options.mode ?? 'auto',
    now: env.now,
    ...(env.domSettleMs !== undefined ? { settleMs: env.domSettleMs } : {}),
    onStep: (step) => {
      lastDomStep.reply = step
      const status = domStepWorkingText(step)
      if (status) ui.showWorking(status)
    },
  })
}

async function resumeAfterLoad(instance: Instance, resumeChat: () => Promise<void>): Promise<void> {
  await resumeDomGoal(instance)
  await instance.runner.resume()
  await resumeChat()
}

async function resumeDomGoal(instance: Instance): Promise<void> {
  instance.ui.showWorking()
  const outcome = await instance.domRunner.resume()
  if (instance.userSubmitted) return
  if (!outcome) return instance.ui.clearWorking()
  if (outcome.ok) instance.ui.showMessage(outcome.message)
  else instance.ui.showError(outcome.message)
  instance.conversation.record({ role: 'assistant', text: outcome.message })
}

// After a page load: the chat is shown again, and a flow that fails can still be retried for the same request.
function showEarlierChat({ ui, conversation, activeFlow }: Instance): void {
  for (const { role, text } of conversation.shown()) {
    if (role === 'assistant') {
      ui.showMessage(text)
      continue
    }
    ui.showUser(text)
    activeFlow.query = text
  }
}

function createChat(instance: Instance, options: SpotterInitOptions, registry: ActionRegistry) {
  const { ui, navigator, runner, domRunner, location, activeFlow, conversation } = instance
  const runnerOptions: RequestRunnerOptions = {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.apiBaseUrl !== undefined ? { apiBaseUrl: options.apiBaseUrl } : {}),
  }
  let activeChoices: ChoicesHandle | null = null
  let requestNumber = 0
  let hops = 0

  function clearOffer(): void {
    conversation.clearOffer()
    activeChoices?.disable()
    activeChoices = null
  }

  function say(text: string): void {
    ui.showMessage(text)
    conversation.record({ role: 'assistant', text })
  }

  function sayError(text: string): void {
    ui.showError(text)
    conversation.record({ role: 'assistant', text })
  }

  function queryProxy(body: AgentQuery): Promise<AgentResponse> {
    return options.fetch
      ? sendQuery(options.proxyUrl, body, { fetchImpl: options.fetch })
      : sendQuery(options.proxyUrl, body)
  }

  function buildQuery(text: string, history: Turn[]): AgentQuery {
    return {
      query: text,
      url: location.href,
      sessionToken: options.sessionToken?.(),
      role: options.role,
      history,
      actions: registry.manifest(),
    }
  }

  async function executeBatch(calls: CallRequest[]): Promise<ToolObservation[]> {
    const results: ToolObservation[] = []
    for (const call of calls) {
      const result = await executeCall(call, runnerOptions)
      conversation.note(`do ${result.action} ${JSON.stringify(result.args)}: ${result.ok ? 'succeeded' : 'failed'}`)
      results.push(result)
    }
    return results
  }

  function finishAct(outcome: DomRunnerOutcome | null, initialMessage: string): void {
    if (!outcome) return ui.clearWorking()
    if (!outcome.ok) return sayError(outcome.message)
    if (outcome.message === initialMessage) return ui.clearWorking()
    say(outcome.message)
  }

  async function runAct(response: ActReply): Promise<void> {
    runner.cancel()
    navigator.clear()
    conversation.note(`tried to act on ${response.path} in mode ${response.mode}: ${response.goal}`)
    say(response.message)
    ui.showWorking(workingLabel(response.goal))
    const outcome = await domRunner.start({ path: response.path, goal: response.goal, mode: response.mode })
    finishAct(outcome, response.message)
  }

  async function runNavigate(response: NavigateReply, query: AgentQuery): Promise<void> {
    const mode = options.mode ?? 'auto'
    domRunner.cancel()
    runner.cancel()
    conversation.note(navigateNote(response, mode))
    say(response.message)
    activeFlow.query = query.query
    activeFlow.path = response.path
    activeFlow.recovery = undefined
    if (response.next) pauseRequest({ ...query, query: response.next, history: conversation.history() }, response.path)
    const arrived = runner.start(response.steps).then(resume)
    if (mode === 'guided') return
    ui.showWorking()
    await arrived
    await activeFlow.recovery
  }

  function pauseRequest(query: AgentQuery, path?: string): void {
    if (hops >= MAX_HOPS) return
    conversation.interrupt({
      query: query.query,
      history: query.history ?? [],
      observations: query.observations ?? [],
      hops: hops + 1,
      ...(path !== undefined ? { path } : {}),
    })
  }

  async function handleNonCall(response: NonCallResponse, query: AgentQuery): Promise<void> {
    switch (response.type) {
      case 'navigate': return runNavigate(response, query)
      case 'run':
        conversation.note(`tried to do ${response.action} ${JSON.stringify(response.args)}`)
        say(await registry.run(response.action, response.args))
        return
      case 'act': return runAct(response)
      case 'offer': return offer(response.message, response.choices)
      case 'answer': return say(response.message)
      case 'unhandled': return unhandled(response.message, query.query)
      case 'error': return sayError(response.message)
    }
  }

  async function runCallLoop(initial: CallReply, baseQuery: AgentQuery): Promise<void> {
    const observations = [...(baseQuery.observations ?? [])]
    let current: AgentResponse = initial
    let rounds = observations.length

    while (current.type === 'call') {
      if (current.calls.length === 0 || rounds >= MAX_TOOL_ROUNDS) {
        say(current.message ?? DEFAULT_DONE_MESSAGE)
        return
      }
      ui.showWorking(current.message ?? workingLabel(current.calls[0]?.action))
      const batch = await executeBatch(current.calls)
      for (const obs of batch) ui.showStepOutput(formatStepOutput(obs))
      observations.push(...batch)
      const post = afterAction(current, batch)
      if (post) {
        pauseRequest({ ...baseQuery, observations })
        say(post.message)
        triggerAfter(location, post.after)
        return
      }
      rounds += 1
      ui.showWorking()
      current = await queryProxy({ ...baseQuery, observations: [...observations] })
    }

    await handleNonCall(current, { ...baseQuery, observations })
  }

  async function dispatch(response: AgentResponse, query: AgentQuery): Promise<void> {
    if (response.type === 'call') return runCallLoop(response, query)
    return handleNonCall(response, query)
  }

  async function perform(reply: Reply, query: AgentQuery): Promise<void> {
    ui.showWorking()
    try {
      await dispatch(reply, query)
    } catch (err) {
      sayError(transportError(err))
    }
  }

  function userSaid(text: string): void {
    instance.userSubmitted = true
    requestNumber += 1
    hops = 0
    conversation.takeInterrupted()
    domRunner.cancel()
    conversation.record({ role: 'user', text })
    clearOffer()
  }

  async function pick(choice: Choice): Promise<void> {
    if (!conversation.offer().includes(choice)) return
    const query = buildQuery(choice.label, conversation.history())
    ui.showUser(choice.label)
    userSaid(choice.label)
    return perform(choice.reply, query)
  }

  function offer(message: string, choices: Choice[]): void {
    ui.showMessage(message)
    conversation.record({ role: 'assistant', text: offerText(message, choices) })
    conversation.setOffer(choices)
    activeChoices = ui.showChoices(choices, i => pick(choices[i]))
  }

  function unhandled(message: string, query: string): void {
    if (!options.onUnhandled) return say(message)
    ui.clearWorking()
    conversation.record({ role: 'assistant', text: message })
    options.onUnhandled(query)
  }

  async function resume(): Promise<void> {
    const turn = conversation.interrupted()
    if (!turn) return
    const request = requestNumber
    const isCurrent = () => request === requestNumber
    ui.showWorking()
    try {
      if (turn.path !== undefined && !(await reachesPage(location, turn.path))) return
      if (!isCurrent()) return
      conversation.takeInterrupted()
      hops = turn.hops
      const query = { ...buildQuery(turn.query, turn.history), observations: turn.observations }
      const response = await queryProxy(query)
      if (isCurrent()) await dispatch(response, query)
    } catch (err) {
      if (isCurrent()) sayError(transportError(err))
    } finally {
      if (isCurrent()) ui.clearWorking()
    }
  }

  async function submit(text: string): Promise<void> {
    ui.showUser(text)
    const historyBefore = conversation.history()
    const match = matchReply(text, conversation.offer())
    if (match.kind === 'choice') {
      userSaid(text)
      return perform(match.choice.reply, buildQuery(text, historyBefore))
    }
    if (match.kind === 'cancel') {
      userSaid(text)
      return say('OK.')
    }
    const body = buildQuery(text, historyBefore)
    userSaid(text)
    ui.showWorking()
    try {
      await dispatch(await queryProxy(body), body)
    } catch (err) {
      sayError(transportError(err))
    }
  }

  return { submit, resume }
}

// A clicked link changes the page a moment later, or unloads this one before it ever does.
async function reachesPage(location: FlowLocation, path: string): Promise<boolean> {
  for (let check = 0; check < MAX_PAGE_CHECKS; check++) {
    if (currentPathname(location.href) === path) return true
    await new Promise(resolve => setTimeout(resolve, PAGE_CHECK_MS))
  }
  return false
}

function workingLabel(detail: string | undefined): string {
  return detail ? `Working · ${detail}...` : 'Working...'
}

function domStepWorkingText(step: DomStepReply): string | null {
  if (step.op === 'done' || step.op === 'fail' || step.op === 'highlight') return null
  return step.reason ? `Working · ${step.reason}` : 'Working...'
}

function formatStepOutput(obs: ToolObservation): StepOutputDisplay {
  const label = obs.ok ? obs.action : `${obs.action} (${obs.status || 'error'})`
  const value = obs.ok ? obs.data : (obs.error ?? obs.data ?? `HTTP ${obs.status}`)
  const compact = typeof value === 'string' ? value : (safeJson(value, false) || (obs.ok ? 'OK' : 'Failed'))
  const pretty = typeof value === 'string' ? value : (safeJson(value, true) || compact)
  return { label, preview: compact, detail: pretty, failed: !obs.ok }
}

function safeJson(value: unknown, pretty: boolean): string {
  if (value === undefined) return ''
  try {
    return JSON.stringify(value, null, pretty ? 2 : undefined) ?? ''
  } catch {
    return String(value)
  }
}

function transportError(err: unknown): string {
  return err instanceof SpotterRequestError ? err.message : UNREACHABLE
}

function afterAction(reply: CallReply, observations: ToolObservation[]): { after: string; message: string } | null {
  const lastCall = reply.calls.at(-1)
  const lastObs = observations.at(-1)
  if (!lastCall || !lastObs || !lastObs.ok || lastCall.readOnly || !lastCall.after) return null
  const { after } = lastCall
  if (after !== 'reload' && !isSafeRelativeUrl(after)) return null
  return { after, message: reply.message ?? lastCall.message ?? DEFAULT_DONE_MESSAGE }
}

function triggerAfter(location: FlowLocation, after: string): void {
  if (after === 'reload') {
    if (location.reload) location.reload()
    else location.assign(location.href)
    return
  }
  location.assign(after)
}

function navigateNote(reply: NavigateReply, mode: FlowMode): string {
  const clickVerb = mode === 'guided' ? 'point at' : 'click'
  const verbs = { none: 'point at', click: clickVerb, press: 'click', fill: 'fill in' }
  const steps = reply.steps.map(step => `${verbs[step.interactionType]} "${step.description}"`)
  return [`tried to go to ${reply.path}`, ...steps].join(', ')
}

// The model sees what the user saw, so a later "the second one" can be read from history.
function offerText(message: string, choices: Choice[]): string {
  return [message, ...choices.map((choice, i) => `${i + 1}. ${choice.label}`)].join('\n')
}

function safely(handler: ((event: FlowEvent) => void) | undefined): (event: FlowEvent) => void {
  return (event) => {
    try {
      handler?.(event)
    } catch {
      return
    }
  }
}
