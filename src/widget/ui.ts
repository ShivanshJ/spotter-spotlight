import { inline, trimText } from '../agent/text'
import { loadSession, saveSession } from './session'

type Speaker = 'user' | 'assistant'

export interface ChoicesHandle {
  disable: () => void
}

export interface StepOutputDisplay {
  label: string
  preview: string
  detail: string
  failed?: boolean
}

export interface UIController {
  container: HTMLElement
  onSubmit: (handler: (query: string) => Promise<void>) => void
  showUser: (text: string) => void
  showMessage: (text: string) => void
  showError: (text: string) => void
  showWorking: (text?: string) => void
  clearWorking: () => void
  showStepOutput: (step: StepOutputDisplay) => void
  showChoices: (choices: { label: string }[], onPick: (index: number) => Promise<void>) => ChoicesHandle
  destroy: () => void
}

const DEFAULT_WORKING_TEXT = 'Working...'
const STEP_ARROW = '>'
const OPEN_KEY = 'spotter:open'

export function createUI(): UIController {
  const container = document.createElement('div')
  container.setAttribute('data-spotter-root', '')

  const toggle = document.createElement('button')
  toggle.setAttribute('data-spotter-toggle', '')
  toggle.textContent = '✦ Ask Spotter'

  const panel = document.createElement('div')
  panel.setAttribute('data-spotter-panel', '')

  const messages = document.createElement('div')
  messages.setAttribute('data-spotter-messages', '')
  messages.setAttribute('role', 'log')
  messages.setAttribute('aria-live', 'polite')

  const form = document.createElement('form')
  form.setAttribute('data-spotter-form', '')

  const input = document.createElement('input')
  input.setAttribute('data-spotter-input', '')
  input.placeholder = 'Ask anything...'
  input.autocomplete = 'off'

  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.textContent = '→'

  form.appendChild(input)
  form.appendChild(submit)
  panel.appendChild(messages)
  panel.appendChild(form)
  container.appendChild(toggle)
  container.appendChild(panel)

  toggle.addEventListener('click', () => {
    setOpen(panel.getAttribute('data-open') !== 'true')
    saveSession(OPEN_KEY, panel.getAttribute('data-open') === 'true')
  })
  if (loadSession(OPEN_KEY, isTrue)) setOpen(true)

  function setOpen(open: boolean): void {
    panel.setAttribute('data-open', String(open))
  }

  let submitHandler: ((query: string) => Promise<void>) | null = null
  let workingEl: HTMLElement | null = null

  async function oneAtATime(task: () => Promise<void>): Promise<void> {
    input.disabled = true
    submit.disabled = true
    try {
      await task()
    } finally {
      clearWorking()
      input.disabled = false
      submit.disabled = false
      input.focus()
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const query = trimText(input.value)
    if (!query || input.disabled || !submitHandler) return
    input.value = ''
    const handler = submitHandler
    void oneAtATime(() => handler(query))
  })

  function scrollToBottom(): void {
    messages.scrollTop = messages.scrollHeight
  }

  function clearWorking(): void {
    workingEl?.remove()
    workingEl = null
  }

  function showWorking(text = DEFAULT_WORKING_TEXT): void {
    if (!workingEl) {
      workingEl = document.createElement('div')
      workingEl.setAttribute('data-spotter-working', '')
      workingEl.setAttribute('role', 'status')
    }
    workingEl.textContent = text
    messages.appendChild(workingEl)
    scrollToBottom()
  }

  function appendBubble(speaker: Speaker, node: Node): HTMLElement {
    clearWorking()
    const bubble = document.createElement('div')
    bubble.setAttribute('data-spotter-bubble', speaker)
    bubble.appendChild(node)
    messages.appendChild(bubble)
    scrollToBottom()
    return bubble
  }

  function showError(text: string): void {
    const bubble = appendBubble('assistant', textNode(text))
    bubble.setAttribute('data-spotter-error', 'true')
  }

  function showStepOutput(step: StepOutputDisplay): void {
    const details = buildStepElement(step)
    if (workingEl && workingEl.parentNode === messages) {
      messages.insertBefore(details, workingEl)
    } else {
      messages.appendChild(details)
    }
    scrollToBottom()
  }

  function choiceList(choices: { label: string }[], onPick: (index: number) => Promise<void>): { list: HTMLElement; handle: ChoicesHandle } {
    const list = document.createElement('ol')
    list.setAttribute('data-spotter-choices', '')
    const buttons = choices.map((choice, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('data-spotter-choice', '')
      button.textContent = choice.label
      button.addEventListener('click', () => {
        if (input.disabled) return
        disable()
        void oneAtATime(() => onPick(index))
      })
      const item = document.createElement('li')
      item.appendChild(button)
      list.appendChild(item)
      return button
    })
    function disable(): void {
      buttons.forEach((b) => { b.disabled = true })
    }
    return { list, handle: { disable } }
  }

  return {
    container,
    onSubmit(handler) { submitHandler = handler },
    showUser(text) { appendBubble('user', textNode(text)) },
    showMessage(text) { appendBubble('assistant', textNode(text)) },
    showError,
    showWorking,
    clearWorking,
    showStepOutput,
    showChoices(choices, onPick) {
      const { list, handle } = choiceList(choices, onPick)
      appendBubble('assistant', list)
      return handle
    },
    destroy() {
      clearWorking()
      container.remove()
    },
  }
}

function isTrue(value: unknown): value is true {
  return value === true
}

function textNode(text: string): HTMLElement {
  const span = document.createElement('span')
  span.textContent = text
  return span
}

function buildStepElement(step: StepOutputDisplay): HTMLDetailsElement {
  const details = document.createElement('details')
  details.setAttribute('data-spotter-step', '')
  if (step.failed) details.setAttribute('data-spotter-step-failed', 'true')

  const summary = document.createElement('summary')
  summary.setAttribute('data-spotter-step-summary', '')

  const preview = document.createElement('span')
  preview.setAttribute('data-spotter-step-preview', '')
  preview.textContent = inline(`${step.label}: ${step.preview}`)

  const arrow = document.createElement('span')
  arrow.setAttribute('data-spotter-step-arrow', '')
  arrow.setAttribute('aria-hidden', 'true')
  arrow.textContent = STEP_ARROW

  summary.appendChild(preview)
  summary.appendChild(arrow)

  const body = document.createElement('pre')
  body.setAttribute('data-spotter-step-body', '')
  body.textContent = step.detail

  details.appendChild(summary)
  details.appendChild(body)
  return details
}
