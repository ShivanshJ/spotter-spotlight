import { PageController, getElementByIndex } from '@page-agent/page-controller'
import { inline } from '../agent/text'
import { disabledHint, findControls } from './dom-inspect'
import type { DomSnapshot } from '../agent/types'

const SCROLL_PAGES = 0.8
const PAGE_AGENT_IGNORE_ATTR = 'data-page-agent-ignore'
const DISABLED_CONTROLS = 'button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]'
const LISTED_CONTROL_LINE = /^\s*\*?\[\d+\]/
const MAX_DISABLED_LABEL_CHARS = 80

export interface DomDriver {
  snapshot(): Promise<DomSnapshot>
  click(index: number): Promise<string>
  input(index: number, text: string): Promise<string>
  select(index: number, option: string): Promise<string>
  scroll(down: boolean): Promise<string>
  getElement(index: number): HTMLElement | null
  find(text: string): string
  dispose(): void
}

type SelectorMap = Parameters<typeof getElementByIndex>[0]

type PageControllerLookup = {
  getElement?: (index: number) => HTMLElement | null
  selectorMap?: SelectorMap
}

function resolveElement(controller: PageController, index: number): HTMLElement | null {
  const lookup = controller as unknown as PageControllerLookup
  if (typeof lookup.getElement === 'function') {
    try {
      return lookup.getElement(index) ?? null
    } catch {
      return null
    }
  }
  if (!lookup.selectorMap) return null
  try {
    return getElementByIndex(lookup.selectorMap, index)
  } catch {
    return null
  }
}

export function createPageControllerDriver(exclude: () => Element | null): DomDriver {
  let fallbackExcluded: Element | null = null
  const controller = new PageController({
    enableMask: false,
    highlightOpacity: 0,
    highlightLabelOpacity: 0,
    interactiveBlacklist: [() => exclude() ?? (fallbackExcluded ??= document.createElement('div'))],
  })

  return {
    async snapshot(): Promise<DomSnapshot> {
      const excluded = exclude()
      const previousIgnore = excluded?.getAttribute(PAGE_AGENT_IGNORE_ATTR) ?? null
      if (excluded) excluded.setAttribute(PAGE_AGENT_IGNORE_ATTR, 'true')
      try {
        const state = await controller.getBrowserState()
        await controller.cleanUpHighlights()
        return {
          title: state.title,
          header: state.header,
          content: markDisabledControls(state.content, excluded),
          footer: state.footer,
        }
      } finally {
        if (excluded) {
          if (previousIgnore !== null) excluded.setAttribute(PAGE_AGENT_IGNORE_ATTR, previousIgnore)
          else excluded.removeAttribute(PAGE_AGENT_IGNORE_ATTR)
        }
      }
    },

    async click(index: number): Promise<string> {
      const result = await controller.clickElement(index)
      return result.message
    },

    async input(index: number, text: string): Promise<string> {
      const result = await controller.inputText(index, text)
      return result.message
    },

    async select(index: number, option: string): Promise<string> {
      const result = await controller.selectOption(index, option)
      return result.message
    },

    async scroll(down: boolean): Promise<string> {
      const result = await controller.scroll({ down, numPages: SCROLL_PAGES })
      return result.message
    },

    getElement(index: number): HTMLElement | null {
      return resolveElement(controller, index)
    },

    find(text: string): string {
      return findControls(document, text, exclude())
    },

    dispose(): void {
      controller.dispose()
    },
  }
}

// The snapshot leaves disabled controls out of its [index] list, so a greyed-out "Add Rule" reads as plain text.
// Marking them gives the agent the fact, and the page's own reason when it has one.
function markDisabledControls(content: string, excluded: Element | null): string {
  const marks = new Map<string, string>()
  for (const control of document.querySelectorAll<HTMLElement>(DISABLED_CONTROLS)) {
    if (excluded?.contains(control)) continue
    const label = inline(control.getAttribute('aria-label') || control.textContent || '')
    const hint = disabledHint(control)
    if (label && label.length <= MAX_DISABLED_LABEL_CHARS) marks.set(label, hint ? `disabled: ${hint}` : 'disabled')
  }
  if (marks.size === 0) return content
  return content
    .split('\n')
    .map(line => {
      const mark = marks.get(line.trim())
      return mark && !LISTED_CONTROL_LINE.test(line) ? `${line} (${mark})` : line
    })
    .join('\n')
}
