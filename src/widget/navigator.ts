import type { NavigateStep } from '../agent/types'
import { locate } from './locate'

const OVERLAY_PADDING = 4
const TOOLTIP_GAP = 8
const VIEWPORT_MARGIN = 8
const DEFAULT_TOOLTIP_WIDTH = 280
const DEFAULT_TOOLTIP_HEIGHT = 36
const SETTLE_DURATION_MS = 350
const OVERLAY_Z_INDEX = '999998'
const TOOLTIP_Z_INDEX = '999999'

export class NavigatorController {
  private overlay: HTMLElement | null = null
  private tooltip: HTMLElement | null = null
  private completeHandler: (() => void) | null = null
  private clickHandler: (() => void) | null = null
  private repositionHandler: (() => void) | null = null
  private keyHandler: ((event: KeyboardEvent) => void) | null = null
  private outsideClickHandler: ((event: MouseEvent) => void) | null = null
  private currentTarget: HTMLElement | null = null
  private rafId: number | null = null
  private settleTimer: ReturnType<typeof setTimeout> | null = null

  onComplete(handler: (() => void) | null): void {
    this.completeHandler = handler
  }

  highlightStep(step: NavigateStep): void {
    this.clear()
    const target = locate(step.selector)
    if (!target) return
    this.highlightElement(target, step.description)
  }

  highlightElement(target: HTMLElement, description: string): void {
    this.clear()
    this.currentTarget = target
    target.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    this.createHighlightElements(description)
    this.position()
    this.startSettleLoop()
    this.attachListeners(target)
  }

  clear(): void {
    this.overlay?.remove()
    this.tooltip?.remove()
    this.overlay = null
    this.tooltip = null

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer)
      this.settleTimer = null
    }

    if (this.currentTarget && this.clickHandler) {
      this.currentTarget.removeEventListener('click', this.clickHandler)
    }
    if (this.repositionHandler) {
      window.removeEventListener('scroll', this.repositionHandler, { capture: true })
      window.removeEventListener('resize', this.repositionHandler)
    }
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler, { capture: true })
    }
    if (this.outsideClickHandler) {
      document.removeEventListener('click', this.outsideClickHandler, { capture: true })
    }

    this.currentTarget = null
    this.clickHandler = null
    this.repositionHandler = null
    this.keyHandler = null
    this.outsideClickHandler = null
  }

  private createHighlightElements(description: string): void {
    this.overlay = document.createElement('div')
    this.overlay.setAttribute('data-spotter-overlay', '')
    Object.assign(this.overlay.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: OVERLAY_Z_INDEX,
    })
    document.body.appendChild(this.overlay)

    this.tooltip = document.createElement('div')
    this.tooltip.setAttribute('data-spotter-tooltip', '')
    this.tooltip.textContent = description
    Object.assign(this.tooltip.style, {
      position: 'fixed',
      zIndex: TOOLTIP_Z_INDEX,
    })
    document.body.appendChild(this.tooltip)
  }

  private attachListeners(target: HTMLElement): void {
    this.repositionHandler = () => this.position()
    window.addEventListener('scroll', this.repositionHandler, { capture: true, passive: true })
    window.addEventListener('resize', this.repositionHandler)

    this.keyHandler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') this.clear()
    }
    window.addEventListener('keydown', this.keyHandler, { capture: true })

    this.outsideClickHandler = (event: MouseEvent) => {
      if (!this.currentTarget) return
      if (event.target instanceof Node && this.currentTarget.contains(event.target)) return
      this.clear()
    }
    document.addEventListener('click', this.outsideClickHandler, { capture: true })

    this.clickHandler = () => {
      this.clear()
      this.completeHandler?.()
    }
    target.addEventListener('click', this.clickHandler, { once: true })
  }

  private position(): void {
    if (!this.currentTarget || !this.overlay || !this.tooltip) return
    if (!this.currentTarget.isConnected) {
      this.clear()
      return
    }

    const rect = this.currentTarget.getBoundingClientRect()
    Object.assign(this.overlay.style, {
      position: 'fixed',
      top: `${rect.top - OVERLAY_PADDING}px`,
      left: `${rect.left - OVERLAY_PADDING}px`,
      width: `${rect.width + OVERLAY_PADDING * 2}px`,
      height: `${rect.height + OVERLAY_PADDING * 2}px`,
    })

    const { width: vw, height: vh } = viewportSize()
    const tipRect = this.tooltip.getBoundingClientRect()
    const tipWidth = tipRect.width || DEFAULT_TOOLTIP_WIDTH
    const tipHeight = tipRect.height || DEFAULT_TOOLTIP_HEIGHT

    let top = rect.bottom + TOOLTIP_GAP
    if (vh > 0 && top + tipHeight + VIEWPORT_MARGIN > vh) {
      const above = rect.top - TOOLTIP_GAP - tipHeight
      if (above >= VIEWPORT_MARGIN) top = above
    }

    const maxTop = vh > 0 ? Math.max(VIEWPORT_MARGIN, vh - tipHeight - VIEWPORT_MARGIN) : top
    const maxLeft = vw > 0 ? Math.max(VIEWPORT_MARGIN, vw - tipWidth - VIEWPORT_MARGIN) : rect.left

    Object.assign(this.tooltip.style, {
      position: 'fixed',
      top: `${clamp(top, VIEWPORT_MARGIN, maxTop)}px`,
      left: `${clamp(rect.left, VIEWPORT_MARGIN, maxLeft)}px`,
    })
  }

  private startSettleLoop(): void {
    const startedAt = Date.now()
    if (typeof requestAnimationFrame === 'function') {
      const tick = () => {
        this.rafId = null
        if (!this.currentTarget) return
        this.position()
        if (Date.now() - startedAt < SETTLE_DURATION_MS) {
          this.rafId = requestAnimationFrame(tick)
        }
      }
      this.rafId = requestAnimationFrame(tick)
    }

    this.settleTimer = setTimeout(() => {
      this.settleTimer = null
      this.position()
    }, SETTLE_DURATION_MS)
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

function viewportSize(): { width: number; height: number } {
  return {
    width: window.innerWidth || document.documentElement.clientWidth,
    height: window.innerHeight || document.documentElement.clientHeight,
  }
}
