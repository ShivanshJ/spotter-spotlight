import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NavigatorController } from './navigator'

function makeRect(overrides: Partial<DOMRect> = {}): DOMRect {
  const left = overrides.left ?? 100
  const top = overrides.top ?? 200
  const width = overrides.width ?? 120
  const height = overrides.height ?? 40
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: overrides.right ?? left + width,
    bottom: overrides.bottom ?? top + height,
    toJSON: () => ({}),
  } as DOMRect
}

let nav: NavigatorController

beforeEach(() => {
  document.body.innerHTML = `
    <div id="scroller">
      <button data-testid="dark-mode"><span>Toggle dark mode</span></button>
    </div>
    <button id="other">Other</button>
    <a href="/rewards">Rewards</a>
  `
  nav = new NavigatorController()
})

afterEach(() => {
  nav.clear()
  document.body.innerHTML = ''
  document.querySelectorAll('[data-spotter-overlay], [data-spotter-tooltip]').forEach((el) => el.remove())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('NavigatorController', () => {
  it('creates a fixed highlight overlay positioned from live getBoundingClientRect', () => {
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(makeRect({ left: 50, top: 80, width: 140, height: 32 }))

    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Toggle dark mode', interactionType: 'click' })
    const overlay = document.querySelector<HTMLElement>('[data-spotter-overlay]')!

    expect(overlay).not.toBeNull()
    expect(overlay.style.position).toBe('fixed')
    expect(overlay.style.top).toBe('76px')
    expect(overlay.style.left).toBe('46px')
    expect(overlay.style.width).toBe('148px')
    expect(overlay.style.height).toBe('40px')
  })

  it('creates a fixed tooltip with the step description clamped inside the viewport', () => {
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true })
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(makeRect({ left: 360, top: 270, width: 30, height: 24 }))

    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Toggle dark mode', interactionType: 'click' })
    const tooltip = document.querySelector<HTMLElement>('[data-spotter-tooltip]')!

    expect(tooltip.textContent).toContain('Toggle dark mode')
    expect(tooltip.style.position).toBe('fixed')
    const left = parseFloat(tooltip.style.left)
    const top = parseFloat(tooltip.style.top)
    expect(left).toBeGreaterThanOrEqual(8)
    expect(left).toBeLessThanOrEqual(400 - 8)
    expect(top).toBeGreaterThanOrEqual(8)
    expect(top).toBeLessThan(270)
  })

  it('clamps tooltip left when target is partially off-screen to the left', () => {
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(makeRect({ left: -20, top: 40, width: 100, height: 30 }))

    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Toggle dark mode', interactionType: 'click' })
    const tooltip = document.querySelector<HTMLElement>('[data-spotter-tooltip]')!

    expect(parseFloat(tooltip.style.left)).toBe(8)
  })

  it('repositions on nested container scroll and window resize', () => {
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    let rect = makeRect({ left: 100, top: 200, width: 100, height: 30 })
    vi.spyOn(btn, 'getBoundingClientRect').mockImplementation(() => rect)

    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Toggle', interactionType: 'click' })
    const overlay = document.querySelector<HTMLElement>('[data-spotter-overlay]')!
    expect(overlay.style.top).toBe('196px')

    rect = makeRect({ left: 100, top: 120, width: 100, height: 30 })
    document.getElementById('scroller')!.dispatchEvent(new Event('scroll'))
    expect(overlay.style.top).toBe('116px')

    rect = makeRect({ left: 40, top: 60, width: 100, height: 30 })
    window.dispatchEvent(new Event('resize'))
    expect(overlay.style.top).toBe('56px')
    expect(overlay.style.left).toBe('36px')
  })

  it('repositions during the smooth-scroll settle window', () => {
    vi.useFakeTimers()
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    let rect = makeRect({ left: 50, top: 600, width: 100, height: 30 })
    vi.spyOn(btn, 'getBoundingClientRect').mockImplementation(() => rect)

    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Toggle', interactionType: 'click' })
    const overlay = document.querySelector<HTMLElement>('[data-spotter-overlay]')!
    expect(overlay.style.top).toBe('596px')

    rect = makeRect({ left: 50, top: 240, width: 100, height: 30 })
    vi.advanceTimersByTime(360)
    expect(overlay.style.top).toBe('236px')
  })

  it('removes overlay and tooltip on clear and stops listening for scroll/resize', () => {
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    const rectSpy = vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(makeRect())

    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Toggle', interactionType: 'click' })
    nav.clear()

    expect(document.querySelector('[data-spotter-overlay]')).toBeNull()
    expect(document.querySelector('[data-spotter-tooltip]')).toBeNull()

    const callsAfterClear = rectSpy.mock.calls.length
    window.dispatchEvent(new Event('resize'))
    document.getElementById('scroller')!.dispatchEvent(new Event('scroll'))
    expect(rectSpy.mock.calls.length).toBe(callsAfterClear)
  })

  it('does nothing silently if selector matches no element', () => {
    expect(() =>
      nav.highlightStep({ selector: '[data-testid="nonexistent"]', description: 'Missing', interactionType: 'click' })
    ).not.toThrow()
  })

  it('calls onComplete when highlighted element or its child is clicked', () => {
    const onComplete = vi.fn()
    nav.onComplete(onComplete)
    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Click me', interactionType: 'click' })

    const innerSpan = document.querySelector<HTMLElement>('[data-testid="dark-mode"] span')!
    innerSpan.click()

    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-spotter-overlay]')).toBeNull()
  })

  it('dismisses on Escape without calling onComplete', () => {
    const onComplete = vi.fn()
    nav.onComplete(onComplete)
    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Click me', interactionType: 'click' })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(document.querySelector('[data-spotter-overlay]')).toBeNull()
    expect(document.querySelector('[data-spotter-tooltip]')).toBeNull()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('dismisses when clicking outside the target without calling onComplete', () => {
    const onComplete = vi.fn()
    nav.onComplete(onComplete)
    nav.highlightStep({ selector: '[data-testid="dark-mode"]', description: 'Click me', interactionType: 'click' })

    document.getElementById('other')!.click()

    expect(document.querySelector('[data-spotter-overlay]')).toBeNull()
    expect(document.querySelector('[data-spotter-tooltip]')).toBeNull()
    expect(onComplete).not.toHaveBeenCalled()
  })
})

describe('NavigatorController.highlightElement', () => {
  it('attaches overlay and tooltip for the given element and description', () => {
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue(makeRect({ left: 60, top: 90, width: 120, height: 36 }))

    nav.highlightElement(btn, 'Click Dark')

    const overlay = document.querySelector<HTMLElement>('[data-spotter-overlay]')!
    const tooltip = document.querySelector<HTMLElement>('[data-spotter-tooltip]')!
    expect(overlay).not.toBeNull()
    expect(overlay.style.top).toBe('86px')
    expect(overlay.style.left).toBe('56px')
    expect(overlay.style.width).toBe('128px')
    expect(overlay.style.height).toBe('44px')
    expect(tooltip).not.toBeNull()
    expect(tooltip.textContent).toBe('Click Dark')
  })

  it('tracks scroll and resize events to reposition the overlay', () => {
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!
    let rect = makeRect({ left: 100, top: 200, width: 100, height: 30 })
    vi.spyOn(btn, 'getBoundingClientRect').mockImplementation(() => rect)

    nav.highlightElement(btn, 'Click Dark')
    const overlay = document.querySelector<HTMLElement>('[data-spotter-overlay]')!
    expect(overlay.style.top).toBe('196px')

    rect = makeRect({ left: 100, top: 140, width: 100, height: 30 })
    document.getElementById('scroller')!.dispatchEvent(new Event('scroll'))
    expect(overlay.style.top).toBe('136px')

    rect = makeRect({ left: 30, top: 70, width: 100, height: 30 })
    window.dispatchEvent(new Event('resize'))
    expect(overlay.style.top).toBe('66px')
    expect(overlay.style.left).toBe('26px')
  })

  it('clears on Escape without calling onComplete', () => {
    const onComplete = vi.fn()
    nav.onComplete(onComplete)
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!

    nav.highlightElement(btn, 'Click Dark')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(document.querySelector('[data-spotter-overlay]')).toBeNull()
    expect(document.querySelector('[data-spotter-tooltip]')).toBeNull()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('clears on outside click without calling onComplete', () => {
    const onComplete = vi.fn()
    nav.onComplete(onComplete)
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!

    nav.highlightElement(btn, 'Click Dark')
    document.getElementById('other')!.click()

    expect(document.querySelector('[data-spotter-overlay]')).toBeNull()
    expect(document.querySelector('[data-spotter-tooltip]')).toBeNull()
    expect(onComplete).not.toHaveBeenCalled()
  })

  it('clears and invokes onComplete when the target element is clicked', () => {
    const onComplete = vi.fn()
    nav.onComplete(onComplete)
    const btn = document.querySelector<HTMLElement>('[data-testid="dark-mode"]')!

    nav.highlightElement(btn, 'Click Dark')
    btn.click()

    expect(document.querySelector('[data-spotter-overlay]')).toBeNull()
    expect(document.querySelector('[data-spotter-tooltip]')).toBeNull()
    expect(onComplete).toHaveBeenCalledTimes(1)
  })
})
