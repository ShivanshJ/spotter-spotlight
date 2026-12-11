import { PageController, getElementByIndex } from '@page-agent/page-controller'
import { findControls } from './dom-inspect'
import type { DomSnapshot } from '../agent/types'

const SCROLL_PAGES = 0.8
const PAGE_AGENT_IGNORE_ATTR = 'data-page-agent-ignore'
// Page-controller skips these, so a greyed-out button would read as plain text. Listing them lets it show their own attributes.
const UNLISTED_CONTROLS = ':disabled, [aria-disabled="true"]'
const SHOWN_ATTRIBUTES = ['aria-disabled', 'aria-selected', 'aria-pressed', 'href']
const INDEXED_LINE = /^(\s*\*?\[(\d+)\]<[\w-]+)/gm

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
  config: { interactiveWhitelist: Element[] }
  getElement?: (index: number) => HTMLElement | null
  selectorMap?: SelectorMap
}

function showUnlistedControls(controller: PageController): void {
  const { config } = controller as unknown as PageControllerLookup
  config.interactiveWhitelist = [...document.querySelectorAll(UNLISTED_CONTROLS)]
}

// The snapshot prints only attributes that have a value, so `disabled` and the like would be lost.
function showBareAttributes(content: string, elementAt: (index: number) => HTMLElement | null): string {
  return content.replace(INDEXED_LINE, (line, start: string, index: string) => {
    const bare = [...(elementAt(Number(index))?.attributes ?? [])].filter(({ name, value }) => value === '' && !/^(class|style)$/.test(name))
    return bare.length ? `${start} ${bare.map(({ name }) => name).join(' ')}` : line
  })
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
    includeAttributes: SHOWN_ATTRIBUTES,
    interactiveBlacklist: [() => exclude() ?? (fallbackExcluded ??= document.createElement('div'))],
  })

  return {
    async snapshot(): Promise<DomSnapshot> {
      const excluded = exclude()
      const previousIgnore = excluded?.getAttribute(PAGE_AGENT_IGNORE_ATTR) ?? null
      if (excluded) excluded.setAttribute(PAGE_AGENT_IGNORE_ATTR, 'true')
      try {
        showUnlistedControls(controller)
        const state = await controller.getBrowserState()
        await controller.cleanUpHighlights()
        return {
          title: state.title,
          header: state.header,
          content: showBareAttributes(state.content, index => resolveElement(controller, index)),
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
