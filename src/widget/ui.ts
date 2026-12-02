import { trimText } from '../agent/text'

type Speaker = 'user' | 'assistant'

export interface UIController {
  container: HTMLElement
  onSubmit: (handler: (query: string) => void) => void
  showUser: (text: string) => void
  showMessage: (text: string) => void
  showChoices: (choices: { label: string }[], onPick: (index: number) => void) => void
  destroy: () => void
}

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
    const isOpen = panel.getAttribute('data-open') === 'true'
    panel.setAttribute('data-open', isOpen ? 'false' : 'true')
  })

  let submitHandler: ((query: string) => void) | null = null

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const query = trimText(input.value)
    if (!query) return
    input.value = ''
    submitHandler?.(query)
  })

  function appendBubble(speaker: Speaker, node: Node): void {
    const bubble = document.createElement('div')
    bubble.setAttribute('data-spotter-bubble', speaker)
    bubble.appendChild(node)
    messages.appendChild(bubble)
    messages.scrollTop = messages.scrollHeight
  }

  function textNode(text: string): HTMLElement {
    const span = document.createElement('span')
    span.textContent = text
    return span
  }

  function choiceList(choices: { label: string }[], onPick: (index: number) => void): HTMLElement {
    const list = document.createElement('ol')
    list.setAttribute('data-spotter-choices', '')
    const buttons = choices.map((choice, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('data-spotter-choice', '')
      button.textContent = choice.label
      button.addEventListener('click', () => {
        buttons.forEach((b) => { b.disabled = true })
        onPick(index)
      }, { once: true })
      const item = document.createElement('li')
      item.appendChild(button)
      list.appendChild(item)
      return button
    })
    return list
  }

  return {
    container,
    onSubmit(handler) { submitHandler = handler },
    showUser(text) { appendBubble('user', textNode(text)) },
    showMessage(text) { appendBubble('assistant', textNode(text)) },
    showChoices(choices, onPick) { appendBubble('assistant', choiceList(choices, onPick)) },
    destroy() { container.remove() },
  }
}
