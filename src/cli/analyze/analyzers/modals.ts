// Detects modal/dialog openers: boolean state setters, store/URL-driven modal calls,
// and compound-component triggers (<Dialog><DialogTrigger>...<MyDialog /></Dialog>).
import { matchesTag, type ComponentSemantics } from './semantics'

export type ElementSpan = {
  tag: string
  source: string
  start: number
  end: number
}

export type ModalSearch<T extends ElementSpan> = {
  content: string
  elements: readonly T[]
  component: string
  semantics: ComponentSemantics
}

export const AS_CHILD_ATTR = /(?:^|\s)asChild(?=[\s/=]|$)/

export function findDialogOpener<T extends ElementSpan>(search: ModalSearch<T>): T | undefined {
  return findBooleanOpener(search) ?? findNamedModalOpener(search) ?? findCompoundOpener(search)
}

export function isModalOpenerCall(source: string): boolean {
  return OPEN_SETTER.test(source) || NAMED_MODAL_CALL.test(source) || SEARCH_PARAM_MODAL_CALL.test(source)
}

// A call that sets (or toggles) the named state to true: `setInviteOpen(true)`, `setShowFilters(!showFilters)`, `setOpen(o => !o)`.
export function openSetter(name: string): RegExp {
  return new RegExp(String.raw`\bset${name}\(\s*(?:true\b|!|\w+\s*=>\s*!)`)
}

// Any open, show or visible state; not `setOpenedAt(true)`.
const OPEN_SETTER = openSetter(String.raw`(?:Is)?(?:\w*(?:Open|Show|Visible|Expanded)|Show\w*)`)

// Store/state modal openers such as `openModal('invite')`, `setModal('invite')`, `openDialog('rule')`, `setActiveModal('rule')`.
const NAMED_MODAL_CALL = /\b(?:open(?:Modal|Dialog|Sheet|Drawer)|set(?:Active|Open|Current)?(?:Modal|Dialog|Sheet|Drawer))\(\s*['"`]([^'"`]+)['"`]/

// URL search-param modal openers such as `setSearchParams({ modal: 'invite' })` or `setSearchParams('modal=invite')`.
const SEARCH_PARAM_MODAL_CALL = /\bsetSearchParams\([^)]*(?:\b(?:modal|dialog|sheet|drawer)\s*[:=]|\b['"`](?:modal|dialog|sheet|drawer)['"`])/

function findBooleanOpener<T extends ElementSpan>(search: ModalSearch<T>): T | undefined {
  const { content, elements, component } = search
  const guard = new RegExp(String.raw`\{\s*(\w+)\s*&&\s*<${component}\b`).exec(content)
  const prop = new RegExp(String.raw`<${component}\b[^>]*?\b(?:open|isOpen|show|visible)=\{\s*(\w+)\s*\}`).exec(content)
  const state = (guard ?? prop)?.[1]
  if (!state) return undefined
  const setter = openSetter(state.charAt(0).toUpperCase() + state.slice(1))
  return elements.find(el => setter.test(el.source))
}

function findNamedModalOpener<T extends ElementSpan>(search: ModalSearch<T>): T | undefined {
  const modalKey = extractNamedModalKey(search.content, search.component)
  if (!modalKey) return undefined
  const openerRe = namedModalOpenerRegex(modalKey)
  return search.elements.find(el => openerRe.test(el.source))
}

function findCompoundOpener<T extends ElementSpan>(search: ModalSearch<T>): T | undefined {
  const { content, elements, component, semantics } = search
  const compMatch = new RegExp(String.raw`<${component}(?=[\s>/<])`).exec(content)
  if (!compMatch) return undefined
  const compIndex = compMatch.index
  let enclosing: { container: T; close: number } | undefined
  for (const el of elements) {
    if (el.start >= compIndex || !matchesTag(el.tag, semantics.dialogContainers)) continue
    const close = findMatchingClose(content, el.tag, el.end)
    if (close !== -1 && close > compIndex) enclosing = { container: el, close }
  }
  if (!enclosing) return undefined
  const trigger = elements.find(
    el => el.start >= enclosing.container.end && el.start < enclosing.close && matchesTag(el.tag, semantics.dialogTriggers),
  )
  return trigger ? resolveAsChild(trigger, elements, content) : undefined
}

function extractNamedModalKey(content: string, component: string): string | undefined {
  const cmpGuard = new RegExp(
    String.raw`\{\s*(?:[\w.$]+(?:\([^)]*\))?)\s*===?\s*(['"\x60])([^'"\x60]+)\1\s*&&\s*<${component}\b`,
  ).exec(content)
  if (cmpGuard) return cmpGuard[2]
  const revGuard = new RegExp(
    String.raw`\{\s*(['"\x60])([^'"\x60]+)\1\s*===?\s*(?:[\w.$]+(?:\([^)]*\))?)\s*&&\s*<${component}\b`,
  ).exec(content)
  if (revGuard) return revGuard[2]
  const cmpProp = new RegExp(
    String.raw`<${component}\b[^>]*?\b(?:open|isOpen|show|visible)=\{\s*(?:[\w.$]+(?:\([^)]*\))?)\s*===?\s*(['"\x60])([^'"\x60]+)\1\s*\}`,
  ).exec(content)
  if (cmpProp) return cmpProp[2]
  const revProp = new RegExp(
    String.raw`<${component}\b[^>]*?\b(?:open|isOpen|show|visible)=\{\s*(['"\x60])([^'"\x60]+)\1\s*===?\s*(?:[\w.$]+(?:\([^)]*\))?)\s*\}`,
  ).exec(content)
  return revProp?.[2]
}

function namedModalOpenerRegex(modalKey: string): RegExp {
  const escaped = escapeRegex(modalKey)
  return new RegExp(
    String.raw`\b(?:open(?:Modal|Dialog|Sheet|Drawer)|set(?:Active|Open|Current)?(?:Modal|Dialog|Sheet|Drawer))\(\s*['"\x60]${escaped}['"\x60]|` +
      String.raw`\bsetSearchParams\([^)]*(?:['"\x60]${escaped}['"\x60]|=${escaped}(?:&|['"\x60]))`,
  )
}

function resolveAsChild<T extends ElementSpan>(trigger: T, elements: readonly T[], content: string): T {
  if (!AS_CHILD_ATTR.test(trigger.source)) return trigger
  const close = findMatchingClose(content, trigger.tag, trigger.end)
  if (close === -1) return trigger
  return elements.find(el => el.start >= trigger.end && el.start < close) ?? trigger
}

function findMatchingClose(content: string, tag: string, from: number): number {
  const escaped = escapeRegex(tag)
  const re = new RegExp(String.raw`<(\/?)${escaped}(?=[\s>/])`, 'g')
  re.lastIndex = from
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(content))) {
    if (m[1] === '/') {
      depth--
      if (depth === 0) return m.index
    } else {
      const tagEnd = content.indexOf('>', m.index)
      if (tagEnd !== -1 && content[tagEnd - 1] !== '/') depth++
    }
  }
  return -1
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
