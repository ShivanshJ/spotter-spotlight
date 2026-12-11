import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createUI } from './ui'

beforeEach(() => {
  document.body.innerHTML = ''
  sessionStorage.clear()
})
afterEach(() => { document.body.innerHTML = '' })

describe('createUI', () => {
  it('mounts a container into the DOM', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    expect(document.querySelector('[data-spotter-root]')).not.toBeNull()
  })

  it('panel is hidden by default', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    const panel = document.querySelector<HTMLElement>('[data-spotter-panel]')
    expect(panel?.getAttribute('data-open')).toBeFalsy()
  })

  it('panel opens when toggle button is clicked', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    document.querySelector<HTMLElement>('[data-spotter-toggle]')?.click()
    const panel = document.querySelector<HTMLElement>('[data-spotter-panel]')
    expect(panel?.getAttribute('data-open')).toBe('true')
  })

  it('calls onSubmit with trimmed input when form is submitted', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    const onSubmit = vi.fn(async () => {})
    ui.onSubmit(onSubmit)

    const input = document.querySelector<HTMLInputElement>('[data-spotter-input]')!
    input.value = '  dark mode  '
    document.querySelector<HTMLFormElement>('[data-spotter-form]')?.dispatchEvent(new Event('submit'))

    expect(onSubmit).toHaveBeenCalledWith('dark mode')
  })

  it('clears input after submit', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.onSubmit(vi.fn(async () => {}))
    const input = document.querySelector<HTMLInputElement>('[data-spotter-input]')!
    input.value = 'test query'
    document.querySelector<HTMLFormElement>('[data-spotter-form]')?.dispatchEvent(new Event('submit'))
    expect(input.value).toBe('')
  })

  it('showMessage adds a message bubble to the panel', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.showMessage('I can only help with navigation.')
    expect(document.querySelector('[data-spotter-messages]')?.textContent).toContain('I can only help with navigation.')
  })

  it('marks user and assistant bubbles', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.showUser('take me to billing')
    ui.showMessage('Here you go')
    const speakers = [...document.querySelectorAll('[data-spotter-bubble]')].map((b) => b.getAttribute('data-spotter-bubble'))
    expect(speakers).toEqual(['user', 'assistant'])
  })

  it('renders choices in order', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.showChoices([{ label: 'One' }, { label: 'Two' }], vi.fn(async () => {}))
    const labels = [...document.querySelectorAll('[data-spotter-choices] [data-spotter-choice]')].map((b) => b.textContent)
    expect(labels).toEqual(['One', 'Two'])
  })

  it('picks a choice once, then disables the list', async () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    const onPick = vi.fn(async () => {})
    ui.showChoices([{ label: 'One' }, { label: 'Two' }], onPick)
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-spotter-choice]')]
    buttons[1].click()
    buttons[0].click()
    buttons[1].click()
    await Promise.resolve()
    expect(onPick.mock.calls).toEqual([[1]])
    expect(buttons.every((b) => b.disabled)).toBe(true)
  })

  it('disables a choice list through its handle', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.showChoices([{ label: 'One' }], vi.fn(async () => {})).disable()
    expect(document.querySelector<HTMLButtonElement>('[data-spotter-choice]')!.disabled).toBe(true)
  })

  it('marks the messages as a polite live log', () => {
    const ui = createUI()
    const messages = ui.container.querySelector('[data-spotter-messages]')!
    expect([messages.getAttribute('role'), messages.getAttribute('aria-live')]).toEqual(['log', 'polite'])
  })

  it('locks the form while a request is in flight, then refocuses the input', async () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    let finish = () => {}
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    ui.onSubmit(onSubmit)
    const input = document.querySelector<HTMLInputElement>('[data-spotter-input]')!
    const send = document.querySelector<HTMLButtonElement>('[data-spotter-form] button')!
    input.value = 'one'
    document.querySelector('[data-spotter-form]')!.dispatchEvent(new Event('submit'))
    expect([input.disabled, send.disabled]).toEqual([true, true])
    input.value = 'two'
    document.querySelector('[data-spotter-form]')!.dispatchEvent(new Event('submit'))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    finish()
    await vi.waitFor(() => expect(input.disabled).toBe(false))
    expect([send.disabled, document.activeElement]).toEqual([false, input])
  })

  it('shows and clears the working status indicator', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.showWorking('Working · list_projects...')
    expect(document.querySelector('[data-spotter-working]')?.textContent).toBe('Working · list_projects...')
    ui.showMessage('Done.')
    expect(document.querySelector('[data-spotter-working]')).toBeNull()
  })

  it('renders a collapsed light-gray step dropdown with truncated preview, right arrow, and expandable body', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.showStepOutput({
      label: 'list_projects',
      preview: '[{"id":"proj_hindenburg","name":"Hindenburg"}]',
      detail: '[\n  {\n    "id": "proj_hindenburg"\n  }\n]',
    })
    const details = document.querySelector<HTMLDetailsElement>('[data-spotter-step]')!
    expect(details.open).toBe(false)
    expect(details.querySelector('[data-spotter-step-preview]')?.textContent).toContain('list_projects:')
    expect(details.querySelector('[data-spotter-step-arrow]')?.textContent).toBe('>')
    expect(details.querySelector('[data-spotter-step-body]')?.textContent).toContain('"proj_hindenburg"')
  })

  it('marks error bubbles distinctly', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.showError('AI request failed (400): bad request')
    const bubble = document.querySelector('[data-spotter-bubble="assistant"]')
    expect(bubble?.getAttribute('data-spotter-error')).toBe('true')
    expect(bubble?.textContent).toBe('AI request failed (400): bad request')
  })

  it('destroy removes the container from DOM', () => {
    const ui = createUI()
    document.body.appendChild(ui.container)
    ui.destroy()
    expect(document.querySelector('[data-spotter-root]')).toBeNull()
  })

})
