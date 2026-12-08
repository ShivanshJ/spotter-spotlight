// The runtime half of the simulation: the demo app's pages as DOM fixtures, the widget mounted on them,
// fetch routed to the proxy in-process, and scripted models standing in for the enrich and agent LLMs.
// The fixtures carry the same labels and roles as `demo-app/`, so the selectors `analyze` writes find them.
import { createSpotter } from '../widget/spotter'
import type { FlowEvent } from '../widget/flow-runner'
import type { ChatClient, ChatMessage } from '../llm/client'
import type { RequestLike } from '../proxy'

const SHELL = `
  <header>
    <nav>
      <a href="/notifications">Notifications</a>
      <a href="/settings/billing">Billing</a>
      <a href="/admin">Admin</a>
    </nav>
    <div class="user-menu"><button data-call="logout">Log out</button></div>
  </header>`

const LEFT_NAV = `
  <aside>
    <a href="/metrics">Metrics</a>
    <a href="/ultrawatch">Ultrawatch</a>
    <button data-modal="add_rule">Add Rule</button>
  </aside>`

const PAGES: Record<string, string> = {
  '/metrics': `${LEFT_NAV}<h1>Metrics</h1>`,
  '/ultrawatch': `${LEFT_NAV}<h1>Ultrawatch</h1>`,
  '/notifications': '<h1>Notifications</h1><button data-call="markAllRead">Mark all as read</button>',
  '/settings/billing': '<h1>Billing</h1>',
  '/admin': '<h1>Admin</h1>',
}

const RULE_DIALOG = `
  <div class="modal" role="dialog">
    <h2>New alert rule</h2>
    <form>
      <label>Name <input required></label>
      <label>Metric <select required><option>CPU</option><option>Memory</option></select></label>
      <label>Threshold <input type="number" required></label>
      <button type="submit">Create rule</button>
    </form>
  </div>`
const WAIT_TIMEOUT_MS = 500

type ProxyHandler = (req: RequestLike, res: { json(data: unknown): void; status(code: number): unknown }) => Promise<void>

export type DemoAppOptions = { proxyUrl: string; role: string }

// The demo app as the widget sees it. Its links route in place like a React Router <Link> (pushState and
// re-render); the widget's own `location.assign` is a full page load, so the widget is mounted again and
// resumes its flow from session storage, as it would in a browser. `log` records what the app did.
export class DemoApp {
  readonly log: string[] = []
  readonly flowEvents: FlowEvent[] = []
  private spotter: ReturnType<typeof createSpotter> | null = null

  constructor(private readonly options: DemoAppOptions) {}

  get path(): string {
    return window.location.pathname
  }

  // A full page load at `path`: a fresh document body and a freshly mounted widget.
  open(path: string): void {
    history.replaceState(null, '', path)
    document.body.innerHTML = '<div id="app"></div>'
    document.getElementById('app')!.addEventListener('click', event => this.handleClick(event))
    document.getElementById('app')!.addEventListener('submit', event => this.handleSubmit(event))
    this.renderPage()
    this.spotter = createSpotter(() => ({
      location: { get href() { return window.location.href }, assign: url => this.load(url) },
      now: () => Date.now(),
      waitTimeoutMs: WAIT_TIMEOUT_MS,
    }))
    this.spotter.init({
      proxyUrl: this.options.proxyUrl,
      role: this.options.role,
      onFlowEvent: event => { this.flowEvents.push(event) },
    })
  }

  // Types into the chat box and sends it, as a user would.
  ask(question: string): void {
    const input = document.querySelector<HTMLInputElement>('[data-spotter-input]')!
    input.value = question
    document.querySelector<HTMLFormElement>('[data-spotter-form]')!.dispatchEvent(new Event('submit'))
  }

  // The chat bubbles, user and assistant, in order.
  messages(): string[] {
    return [...document.querySelectorAll('[data-spotter-bubble]')].map(bubble => bubble.textContent ?? '')
  }

  close(): void {
    this.spotter?.destroy()
    this.spotter = null
  }

  // Unlike close(), a page load never destroys the widget: that would abandon the flow it is in the middle of.
  private load(url: string): void {
    const path = new URL(url, window.location.href).pathname
    this.log.push(`load:${path}`)
    setTimeout(() => this.open(path))
  }

  private navigate(path: string): void {
    history.pushState(null, '', path)
    this.log.push(`navigate:${path}`)
    this.renderPage()
  }

  private renderPage(): void {
    document.getElementById('app')!.innerHTML = SHELL + (PAGES[this.path] ?? '<h1>Not found</h1>')
  }

  // The app's click handlers, delegated from the root: links route, buttons call the API or open a modal.
  private handleClick(event: Event): void {
    const target = event.target as HTMLElement
    const link = target.closest<HTMLAnchorElement>('a[href]')
    const call = target.closest<HTMLElement>('[data-call]')
    const modal = target.closest<HTMLElement>('[data-modal]')
    if (link) {
      event.preventDefault()
      this.navigate(link.getAttribute('href')!)
    }
    if (call) this.log.push(call.dataset.call!)
    if (modal) {
      this.log.push(`openedModal:${modal.dataset.modal}`)
      target.closest('aside')!.insertAdjacentHTML('beforeend', RULE_DIALOG)
    }
  }

  // The rule dialog's submit handler, reading what was typed into its fields, as the app's would.
  private handleSubmit(event: Event): void {
    event.preventDefault()
    const form = event.target as HTMLFormElement
    const [name, threshold] = [...form.querySelectorAll('input')].map(input => input.value)
    const metric = form.querySelector('select')!.value
    this.log.push(`createRule:${JSON.stringify({ name, metric, threshold: Number(threshold) })}`)
  }
}

// The widget's fetch, answered by the proxy handler in-process: no server, no port.
export function fetchThroughProxy(handler: ProxyHandler): typeof fetch {
  return async (_url, init) => {
    let sent: unknown
    const res = { json: (data: unknown) => { sent = data }, status: () => res }
    await handler({ body: JSON.parse(String(init?.body)) }, res)
    return new Response(JSON.stringify(sent), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
}

function reply(content: unknown): { choices: { message: { content: string } }[] } {
  return { choices: [{ message: { content: JSON.stringify(content) } }] }
}

function userText(messages: ChatMessage[]): string {
  return messages.filter(m => m.role === 'user').at(-1)?.content ?? ''
}

const SHELL_REPLY = {
  controls: [
    { id: 'log_out_button', description: 'Sign out of the app', does: 'Log out of your account' },
    { id: 'notifications_link', description: 'Open your notifications' },
    { id: 'billing_link', description: 'Open billing' },
  ],
}

const LEFT_NAV_REPLY = {
  description: 'Left navigation for metrics and alert rules',
  controls: [
    { id: 'add_rule_button', description: 'Create an alert rule', reveals: true },
    { id: 'metrics_link', description: 'Open metrics' },
  ],
}

const PAGE_REPLIES: Record<string, object> = {
  '/metrics': {
    navigable: true, title: 'Metrics', description: 'Charts of CPU, memory and requests for every service.',
    keywords: ['graphs', 'dashboards'],
  },
  '/ultrawatch': {
    navigable: true, title: 'Ultrawatch', description: 'Alert rules and the incidents they raised.',
    keywords: ['alerts', 'monitoring'],
  },
  '/notifications': {
    navigable: true, title: 'Notifications', description: 'Your notifications: read them or mark them all as read.',
    keywords: ['inbox', 'unread'],
    controls: [{ id: 'mark_all_as_read_button', description: 'Clear unread notifications', does: 'Mark all notifications as read' }],
  },
  '/settings/billing': {
    navigable: true, title: 'Billing', description: 'Your plan, invoices and payment method.', keywords: ['pay', 'invoice'],
  },
  '/admin': {
    navigable: true, title: 'Admin', description: 'Manage users and organization settings.', keywords: ['users'],
  },
}

const RULE_DIALOG_FORM = '- submit create_rule_button, fields: name_input required, metric_select (CPU | Memory) required, threshold_input required'

const RULE_DIALOG_REPLY = {
  description: 'New alert rule dialog',
  controls: [],
  forms: [{
    submit: 'create_rule_button',
    name: 'add_rule',
    description: 'Add an alert rule',
    params: {
      name_input: { param: 'name', description: 'Rule name' },
      metric_select: { param: 'metric' },
      threshold_input: { param: 'threshold', description: 'Alert above this value' },
    },
  }],
}

// The rule dialog's reply needs its form in the prompt, as a model would.
function ruleDialogReply(prompt: string): object {
  if (!prompt.includes(RULE_DIALOG_FORM)) throw new Error('the rule dialog prompt lacks its form')
  return RULE_DIALOG_REPLY
}

// A surface call (the app shell, the left nav, the rule dialog) is recognised by its `Shown on:` line and told apart by its code.
function surfaceReply(prompt: string): object {
  if (prompt.includes('--- src/RuleDialog.tsx')) return ruleDialogReply(prompt)
  return prompt.includes('--- src/LeftNav.tsx') ? LEFT_NAV_REPLY : SHELL_REPLY
}

// What a model would answer `analyze`: one call per page, by its `Path:` line, and one per surface.
export function scriptedEnricher(): ChatClient {
  return {
    chat: {
      completions: {
        create: async ({ messages }) => {
          const prompt = userText(messages)
          if (prompt.startsWith('Shown on: ')) return reply(surfaceReply(prompt))
          const path = /^Path: (\S+)/.exec(prompt)?.[1]
          if (!path || !PAGE_REPLIES[path]) throw new Error(`no scripted enrich reply for ${path ?? prompt.slice(0, 40)}`)
          return reply(PAGE_REPLIES[path])
        },
      },
    },
  }
}

// `needs`: text the prompt must contain for the decision to be a fair answer; `absent`: text it must not.
export type AgentScript = { question: string; needs: string[]; absent?: string[]; decision: object }

const NOT_SCRIPTED = { type: 'say', message: 'The scripted agent has no answer for that.' }

// The agent model. It answers each scripted question with its decision only when the prompt holds what that
// decision needs, so prompt building is tested too; anything amiss is listed in `mistakes` for the test to check.
export function scriptedAgent(scripts: AgentScript[]): { client: ChatClient; mistakes: string[]; prompts: string[] } {
  const mistakes: string[] = []
  const prompts: string[] = []
  const missing = (script: AgentScript, prompt: string): string[] => [
    ...script.needs.filter(text => !prompt.includes(text)).map(text => `"${script.question}": prompt lacks ${text}`),
    ...(script.absent ?? []).filter(text => prompt.includes(text)).map(text => `"${script.question}": prompt has ${text}`),
  ]
  const decide = (messages: ChatMessage[]): object => {
    const prompt = messages[0].content
    const question = userText(messages)
    prompts.push(prompt)
    const script = scripts.find(s => s.question === question)
    const problems = script ? missing(script, prompt) : [`"${question}" is not scripted`]
    mistakes.push(...problems)
    return script && problems.length === 0 ? script.decision : NOT_SCRIPTED
  }
  return { client: { chat: { completions: { create: async ({ messages }) => reply(decide(messages)) } } }, mistakes, prompts }
}
