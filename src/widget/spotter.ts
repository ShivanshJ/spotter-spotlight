import { createUI } from './ui'
import { NavigatorController } from './navigator'
import { sendQuery } from './client'
import { createFlowStore } from './flow-store'
import { waitForElement } from './element-waiter'
import { createFlowRunner } from './flow-runner'
import type { FlowEvent, FlowLocation, FlowMode, FlowRunner } from './flow-runner'
import { createActionRegistry, type ActionRegistry, type BrowserAction } from './actions'
import type { ChoicesHandle } from './ui'
import { createConversation, matchReply } from './conversation'
import type { AgentQuery, AgentResponse, Choice, NavigateReply, RunReply } from '../agent/types'

export interface SpotterInitOptions {
  proxyUrl: string
  sessionToken?: () => string | undefined
  role?: string
  onUnhandled?: (query: string) => void
  mode?: FlowMode
  onFlowEvent?: (event: FlowEvent) => void
}

export interface SpotterEnvironment {
  location: FlowLocation
  now: () => number
  waitTimeoutMs?: number
}

interface Instance {
  ui: ReturnType<typeof createUI>
  navigator: NavigatorController
  runner: FlowRunner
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

const STEP_NOT_FOUND = "I couldn't find that on this page, so I can't point to it. My map of the app may be out of date."

function buildRunner(options: SpotterInitOptions, parts: Pick<Instance, 'navigator' | 'ui'>, env: SpotterEnvironment): FlowRunner {
  const { navigator, ui } = parts
  const report = safely(options.onFlowEvent)
  return createFlowRunner({
    highlighter: navigator,
    store: createFlowStore(),
    waitForElement: (selector) => waitForElement(selector, { timeoutMs: env.waitTimeoutMs }),
    location: env.location,
    mode: options.mode ?? 'auto',
    onEvent: (event) => {
      if (event.type === 'flow_step_failed') ui.showMessage(STEP_NOT_FOUND)
      report(event)
    },
    now: env.now,
  })
}

type Reply = NavigateReply | RunReply

// The model sees what the user saw, so a later "the second one" can be read from history.
function offerText(message: string, choices: Choice[]): string {
  return [message, ...choices.map((choice, i) => `${i + 1}. ${choice.label}`)].join('\n')
}

function createChat(instance: Instance, options: SpotterInitOptions, registry: ActionRegistry) {
  const { ui, runner } = instance
  const conversation = createConversation()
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

  async function perform(reply: Reply): Promise<void> {
    if (reply.type === 'navigate') {
      say(reply.message)
      void runner.start(reply.steps)
      return
    }
    say(await registry.run(reply.action, reply.args))
  }

  function userSaid(text: string): void {
    conversation.record({ role: 'user', text })
    clearOffer()
  }

  async function pick(choice: Choice): Promise<void> {
    if (!conversation.offer().includes(choice)) return
    ui.showUser(choice.label)
    userSaid(choice.label)
    return perform(choice.reply)
  }

  function offer(message: string, choices: Choice[]): void {
    ui.showMessage(message)
    conversation.record({ role: 'assistant', text: offerText(message, choices) })
    conversation.setOffer(choices)
    activeChoices = ui.showChoices(choices, i => pick(choices[i]))
  }

  function unhandled(message: string, query: string): void {
    if (!options.onUnhandled) return say(message)
    conversation.record({ role: 'assistant', text: message })
    options.onUnhandled(query)
  }

  async function handle(response: AgentResponse, query: string): Promise<void> {
    switch (response.type) {
      case 'navigate':
      case 'run': return perform(response)
      case 'offer': return offer(response.message, response.choices)
      case 'answer': return say(response.message)
      case 'unhandled': return unhandled(response.message, query)
      case 'error': return say(response.message)
    }
  }

  return async (text: string): Promise<void> => {
    ui.showUser(text)
    const match = matchReply(text, conversation.offer())
    if (match.kind === 'choice') {
      userSaid(text)
      return perform(match.choice.reply)
    }
    if (match.kind === 'cancel') {
      userSaid(text)
      return say('OK.')
    }
    const body: AgentQuery = {
      query: text,
      url: window.location.href,
      sessionToken: options.sessionToken?.(),
      role: options.role,
      history: conversation.history(),
      actions: registry.manifest(),
    }
    userSaid(text)
    try {
      await handle(await sendQuery(options.proxyUrl, body), text)
    } catch {
      say("Couldn't reach Spotter. Check your connection.")
    }
  }
}

export function createSpotter(getEnvironment: () => SpotterEnvironment) {
  let instance: Instance | null = null
  const registry = createActionRegistry()

  return {
    init(options: SpotterInitOptions): void {
      if (instance) return

      const navigator = new NavigatorController()
      const ui = createUI()
      const runner = buildRunner(options, { navigator, ui }, getEnvironment())
      instance = { ui, navigator, runner }
      document.body.appendChild(ui.container)

      ui.onSubmit(createChat(instance, options, registry))
      void runner.resume()
    },

    action(action: BrowserAction): void {
      registry.register(action)
    },

    destroy(): void {
      instance?.runner.cancel()
      instance?.navigator.clear()
      instance?.ui.destroy()
      instance = null
    },
  }
}
