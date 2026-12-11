import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PageController } from '@page-agent/page-controller'
import { createPageControllerDriver, type DomDriver } from './dom-adapter'

function makeRect(box: { left: number; top: number; width: number; height: number }): DOMRect {
  return {
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
    right: box.left + box.width,
    bottom: box.top + box.height,
    toJSON: () => ({}),
  } as DOMRect
}

function stubGeometry(el: HTMLElement, rect: DOMRect): void {
  Object.defineProperty(el, 'offsetWidth', { value: rect.width, configurable: true })
  Object.defineProperty(el, 'offsetHeight', { value: rect.height, configurable: true })
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect)
  vi.spyOn(el, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList)
}

let driver: DomDriver | null = null

beforeEach(() => {
  document.title = 'Settings'
  document.body.innerHTML = `
    <main>
      <button id="dark-mode">Dark mode</button>
      <input id="email" type="text" placeholder="Email" />
    </main>
    <div id="spotter-widget">
      <button id="spotter-ask">Ask Spotter</button>
    </div>
  `

  const main = document.querySelector('main') as HTMLElement
  const darkBtn = document.getElementById('dark-mode') as HTMLElement
  const emailInput = document.getElementById('email') as HTMLElement
  const widgetRoot = document.getElementById('spotter-widget') as HTMLElement
  const widgetBtn = document.getElementById('spotter-ask') as HTMLElement

  const rects = new Map<HTMLElement, DOMRect>([
    [main, makeRect({ left: 0, top: 0, width: 800, height: 400 })],
    [darkBtn, makeRect({ left: 20, top: 20, width: 120, height: 36 })],
    [emailInput, makeRect({ left: 20, top: 80, width: 200, height: 36 })],
    [widgetRoot, makeRect({ left: 500, top: 20, width: 260, height: 120 })],
    [widgetBtn, makeRect({ left: 520, top: 40, width: 140, height: 36 })],
  ])

  for (const [el, rect] of rects) stubGeometry(el, rect)

  vi.spyOn(document, 'elementFromPoint').mockImplementation((x, y) => {
    const candidates = [darkBtn, emailInput, widgetBtn, widgetRoot, main]
    return (
      candidates.find((el) => {
        const r = rects.get(el)!
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
      }) ?? null
    )
  })
})

afterEach(() => {
  driver?.dispose()
  driver = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function captureControllerInstance(): { current: any } {
  const ref: { current: any } = { current: null }
  const setRef = (instance: PageController) => {
    ref.current = instance
  }
  const originalGetBrowserState = PageController.prototype.getBrowserState
  vi.spyOn(PageController.prototype, 'getBrowserState').mockImplementation(function (this: PageController) {
    setRef(this)
    return originalGetBrowserState.call(this)
  })
  return ref
}

describe('createPageControllerDriver', () => {
  it('configures PageController without mask or visible highlights, excludes widgetRoot, and cleans up highlights', async () => {
    const captured = captureControllerInstance()
    const cleanUpSpy = vi.spyOn(PageController.prototype, 'cleanUpHighlights')

    const widgetRoot = document.getElementById('spotter-widget')!
    driver = createPageControllerDriver(() => widgetRoot)

    const snap = await driver.snapshot()

    expect(snap).toEqual({
      title: 'Settings',
      header: expect.any(String),
      content: expect.any(String),
      footer: expect.any(String),
    })
    expect(snap.content).toContain('Dark mode')
    expect(snap.content).not.toContain('Ask Spotter')
    expect(cleanUpSpy).toHaveBeenCalledTimes(1)

    expect(captured.current).not.toBeNull()
    expect(captured.current.config.enableMask).toBe(false)
    expect(captured.current.config.highlightOpacity).toBe(0)
    expect(captured.current.config.highlightLabelOpacity).toBe(0)
    expect(document.querySelectorAll('.playwright-highlight-label')).toHaveLength(0)
    expect(widgetRoot.hasAttribute('data-page-agent-ignore')).toBe(false)
  })

  it('marks disabled controls in the snapshot text, with the reason the page gives', async () => {
    const main = document.querySelector('main') as HTMLElement
    const addRule = document.createElement('button')
    addRule.disabled = true
    addRule.textContent = 'Add Rule'
    addRule.title = 'Connect GitHub first'
    main.appendChild(addRule)
    stubGeometry(addRule, makeRect({ left: 20, top: 140, width: 120, height: 36 }))
    driver = createPageControllerDriver(() => document.getElementById('spotter-widget'))

    const snap = await driver.snapshot()

    expect(snap.content).toContain('Add Rule (disabled: Connect GitHub first)')
    expect(snap.content).toMatch(/\[\d+\][^\n]*Dark mode/)
  })

  it('handles exclude returning null without pushing null into interactiveBlacklist', async () => {
    const captured = captureControllerInstance()

    driver = createPageControllerDriver(() => null)
    const snap = await driver.snapshot()

    expect(snap.content).toContain('Dark mode')
    const blacklist = captured.current.config.interactiveBlacklist ?? []
    for (const entry of blacklist) {
      const resolved = typeof entry === 'function' ? entry() : entry
      expect(resolved).not.toBeNull()
      expect(resolved).toBeInstanceOf(Element)
    }
  })

  it('getElement returns the indexed HTMLElement via selectorMap fallback and null for out-of-range indexes', async () => {
    const widgetRoot = document.getElementById('spotter-widget')!
    driver = createPageControllerDriver(() => widgetRoot)

    expect(driver.getElement(0)).toBeNull()

    await driver.snapshot()

    const darkBtn = document.getElementById('dark-mode')
    const emailInput = document.getElementById('email')
    expect(driver.getElement(0)).toBe(darkBtn)
    expect(driver.getElement(1)).toBe(emailInput)
    expect(driver.getElement(999)).toBeNull()
    expect(driver.getElement(-1)).toBeNull()
  })

  it('getElement prefers an upstream public PageController.getElement method when present', async () => {
    const target = document.getElementById('dark-mode')!
    const captured = captureControllerInstance()

    driver = createPageControllerDriver(() => null)
    await driver.snapshot()

    const upstreamGetElement = vi.fn((idx: number) => {
      if (idx === 7) return target
      if (idx === 99) throw new Error('Out of range')
      return null
    })
    captured.current.getElement = upstreamGetElement

    expect(driver.getElement(7)).toBe(target)
    expect(driver.getElement(42)).toBeNull()
    expect(driver.getElement(99)).toBeNull()
    expect(upstreamGetElement).toHaveBeenCalledWith(7)
    expect(upstreamGetElement).toHaveBeenCalledWith(42)
    expect(upstreamGetElement).toHaveBeenCalledWith(99)
  })

  it('delegates click, input, select, scroll, and dispose to PageController', async () => {
    const clickSpy = vi
      .spyOn(PageController.prototype, 'clickElement')
      .mockResolvedValue({ success: true, message: 'Clicked 0' })
    const inputSpy = vi
      .spyOn(PageController.prototype, 'inputText')
      .mockResolvedValue({ success: true, message: 'Typed hello' })
    const selectSpy = vi
      .spyOn(PageController.prototype, 'selectOption')
      .mockResolvedValue({ success: true, message: 'Selected Dark' })
    const scrollSpy = vi
      .spyOn(PageController.prototype, 'scroll')
      .mockResolvedValue({ success: true, message: 'Scrolled down' })
    const disposeSpy = vi.spyOn(PageController.prototype, 'dispose')

    driver = createPageControllerDriver(() => null)

    expect(await driver.click(0)).toBe('Clicked 0')
    expect(clickSpy).toHaveBeenCalledWith(0)

    expect(await driver.input(1, 'hello')).toBe('Typed hello')
    expect(inputSpy).toHaveBeenCalledWith(1, 'hello')

    expect(await driver.select(2, 'Dark')).toBe('Selected Dark')
    expect(selectSpy).toHaveBeenCalledWith(2, 'Dark')

    expect(await driver.scroll(true)).toBe('Scrolled down')
    expect(scrollSpy).toHaveBeenCalledWith(expect.objectContaining({ down: true, numPages: expect.any(Number) }))

    driver.dispose()
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })
})
