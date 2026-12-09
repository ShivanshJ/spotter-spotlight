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
import { createConversation, matchReply } from './conversation'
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

type ActiveFlow = { query?: string; path?: string }

interface Instance {
  ui: UIController
  navigator: NavigatorController
  runner: FlowRunner
  domRunner: DomRunner
  location: FlowLocation
  activeFlow: ActiveFlow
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
      const lastDomStep: { reply: DomStepReply | null } = { reply: null }
      const domRunner = buildDomRunner(options, { navigator, ui, lastDomStep }, env)
      const runner = buildRunner(options, { navigator, ui, activeFlow, domRunner, lastDomStep }, env)
      instance = { ui, navigator, runner, domRunner, location: env.location, activeFlow, userSubmitted: false }
      document.body.appendChild(ui.container)

      ui.onSubmit(createChat(instance, options, registry))
      void runner.resume()
      void resumeDomGoal(instance)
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
  ui: UIController
  goal: string
  path: string
  mode: FlowMode
  lastDomStep: { reply: DomStepReply | null }
}

type LastDomStep = { reply: DomStepReply | null }

function readLastDomStep(slot: LastDomStep): DomStepReply | null {
  return slot.reply
}

async function recoverFlowWithDom(target: FlowRecoveryTarget): Promise<void> {
  const { domRunner, ui, goal, path, mode, lastDomStep } = target
  lastDomStep.reply = null
  const outcome = await domRunner.start({
    goal,
    mode: mode === 'guided' ? 'locate' : 'do',
    path,
  })
  if (!outcome) return
  if (outcome.ok) {
    ui.showMessage(outcome.message)
    return
  }
  const finalStep = readLastDomStep(lastDomStep)
  const hasSpecificReason = finalStep?.op === 'fail' && finalStep.message !== INVALID_DOM_STEP_REPLY
  ui.showMessage(hasSpecificReason ? outcome.message : STEP_NOT_FOUND)
}

function buildRunner(
  options: SpotterInitOptions,
  parts: Pick<Instance, 'navigator' | 'ui' | 'activeFlow' | 'domRunner'> & { lastDomStep: { reply: DomStepReply | null } },
  env: SpotterEnvironment,
): FlowRunner {
  const { navigator, ui, activeFlow, domRunner, lastDomStep } = parts
  const report = safely(options.onFlowEvent)
  const mode = options.mode ?? 'auto'
  return createFlowRunner({
    highlighter: navigator,
    store: createFlowStore(),
    waitForElement: (selector) => waitForElement(selector, { timeoutMs: env.waitTimeoutMs }),
    location: env.location,
    mode,
    onEvent: (event) => {
      if (event.type === 'flow_step_failed') {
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
        if (failedQuery) {
          void recoverFlowWithDom({
            domRunner,
            ui,
            goal: failedQuery,
            path: currentPathname(env.location.href) || '/',
            mode,
            lastDomStep,
          })
        } else {
          ui.showMessage(STEP_NOT_FOUND)
        }
      }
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
  parts: Pick<Instance, 'navigator' | 'ui'> & { lastDomStep: { reply: DomStepReply | null } },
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

async function resumeDomGoal(instance: Instance): Promise<void> {
  const outcome = await instance.domRunner.resume()
  if (!outcome || instance.userSubmitted) return
  if (outcome.ok) instance.ui.showMessage(outcome.message)
  else instance.ui.showError(outcome.message)
}

function createChat(instance: Instance, options: SpotterInitOptions, registry: ActionRegistry) {
  const { ui, navigator, runner, domRunner, location, activeFlow } = instance
  const conversation = createConversation()
  const runnerOptions: RequestRunnerOptions = {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.apiBaseUrl !== undefined ? { apiBaseUrl: options.apiBaseUrl } : {}),
  }
  let activeChoices: ChoicesHandle | null = null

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
      results.push(await executeCall(call, runnerOptions))
    }
    return results
  }

  function finishAct(outcome: DomRunnerOutcome | null, initialMessage: string): void {
    if (!outcome) {
      ui.clearWorking()
      return
    }
    if (!outcome.ok) {
      sayError(outcome.message)
      return
    }
    if (outcome.message === initialMessage) {
      ui.clearWorking()
      return
    }
    say(outcome.message)
  }

  async function runAct(response: ActReply): Promise<void> {
    runner.cancel()
    navigator.clear()
    say(response.message)
    ui.showWorking(actWorkingText(response))
    const outcome = await domRunner.start({
      path: response.path,
      goal: response.goal,
      mode: response.mode,
    })
    finishAct(outcome, response.message)
  }

  async function handleNonCall(response: NonCallResponse, query: string): Promise<void> {
    switch (response.type) {
      case 'navigate':
        domRunner.cancel()
        say(response.message)
        activeFlow.query = query
        activeFlow.path = response.path
        void runner.start(response.steps)
        return
      case 'run':
        say(await registry.run(response.action, response.args))
        return
      case 'act': return runAct(response)
      case 'offer': return offer(response.message, response.choices)
      case 'answer': return say(response.message)
      case 'unhandled': return unhandled(response.message, query)
      case 'error': return sayError(response.message)
    }
  }

  async function runCallLoop(initial: CallReply, baseQuery: AgentQuery): Promise<void> {
    const observations: ToolObservation[] = []
    let current: AgentResponse = initial
    let rounds = 0

    while (current.type === 'call') {
      if (current.calls.length === 0 || rounds >= MAX_TOOL_ROUNDS) {
        say(current.message ?? DEFAULT_DONE_MESSAGE)
        return
      }
      ui.showWorking(workingText(current))
      const batch = await executeBatch(current.calls)
      for (const obs of batch) ui.showStepOutput(formatStepOutput(obs))
      const post = afterAction(current, batch)
      if (post) {
        say(post.message)
        triggerAfter(location, post.after)
        return
      }
      observations.push(...batch)
      rounds += 1
      ui.showWorking()
      const nextQuery = { ...baseQuery, observations: [...observations] }
      current = options.fetch
        ? await sendQuery(options.proxyUrl, nextQuery, { fetchImpl: options.fetch })
        : await sendQuery(options.proxyUrl, nextQuery)
    }

    await handleNonCall(current, baseQuery.query)
  }

  async function dispatch(response: AgentResponse, query: AgentQuery): Promise<void> {
    if (response.type === 'call') {
      await runCallLoop(response, query)
      return
    }
    await handleNonCall(response, query.query)
  }

  async function perform(reply: Reply, query: AgentQuery): Promise<void> {
    try {
      await dispatch(reply, query)
    } catch (err) {
      sayError(transportError(err))
    }
  }

  function userSaid(text: string): void {
    instance.userSubmitted = true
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

  return async (text: string): Promise<void> => {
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
      const response = options.fetch
        ? await sendQuery(options.proxyUrl, body, { fetchImpl: options.fetch })
        : await sendQuery(options.proxyUrl, body)
      await dispatch(response, body)
    } catch (err) {
      sayError(transportError(err))
    }
  }
}

function workingText(reply: CallReply): string {
  if (reply.message) return reply.message
  const first = reply.calls[0]?.action
  return first ? `Working · ${first}...` : 'Working...'
}

function actWorkingText(reply: ActReply): string {
  return reply.goal ? `Working · ${reply.goal}...` : 'Working...'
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
  if (err instanceof SpotterRequestError) return err.message
  return UNREACHABLE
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
