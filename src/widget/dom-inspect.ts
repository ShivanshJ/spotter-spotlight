import { cutText } from '../agent/text'

const MAX_LABEL_CHARS = 60
const MAX_HINT_CHARS = 120
const MAX_FOUND = 3
const MAX_FOUND_LABEL_CHARS = 200
const CANDIDATES = 'a, button, input, select, textarea, summary, [role], [tabindex], [aria-label], [title]'
const STATE_ATTRS = ['aria-checked', 'aria-selected', 'aria-pressed', 'aria-expanded'] as const

export function isDisabledElement(el: HTMLElement): boolean {
  const field = el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement
  return field.disabled === true || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true'
}

export function elementLabel(el: HTMLElement): string {
  return cleanText(el.getAttribute('aria-label') || el.textContent || '', MAX_LABEL_CHARS)
}

// What the page says about why a control is unavailable: a title, a description, or a tooltip it points to.
export function disabledHint(el: HTMLElement): string {
  const direct = cleanText(el.getAttribute('title') || el.getAttribute('aria-description') || '', MAX_HINT_CHARS)
  if (direct) return direct
  const describedBy = el.getAttribute('aria-describedby')
  if (!describedBy) return ''
  const text = describedBy
    .split(/\s+/)
    .map(id => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ')
  return cleanText(text, MAX_HINT_CHARS)
}

// Looks the whole page over, not just what the snapshot lists: disabled, hidden and off-screen controls too.
export function findControls(root: Document, text: string, skip: Element | null): string {
  const wanted = text.toLowerCase()
  const matches = [...root.querySelectorAll<HTMLElement>(CANDIDATES)]
    .filter(el => !skip?.contains(el) && searchableText(el).toLowerCase().includes(wanted))
    .slice(0, MAX_FOUND)
  if (matches.length === 0) return `Nothing on the page matches "${text}".`
  return matches.map(describeControl).join(' | ')
}

function searchableText(el: HTMLElement): string {
  const own = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('title'), el.textContent]
  const joined = cleanText(own.filter(Boolean).join(' '), MAX_FOUND_LABEL_CHARS + 1)
  return joined.length > MAX_FOUND_LABEL_CHARS ? '' : joined
}

function describeControl(el: HTMLElement): string {
  const role = el.getAttribute('role')
  const facts = [
    role ? `role=${role}` : '',
    ...STATE_ATTRS.flatMap(attr => (el.hasAttribute(attr) ? [`${attr}=${el.getAttribute(attr)}`] : [])),
    isDisabledElement(el) ? `disabled${disabledHint(el) ? ` (${disabledHint(el)})` : ''}` : '',
    el.getClientRects().length === 0 ? 'not rendered' : '',
  ].filter(Boolean)
  return `<${el.tagName.toLowerCase()}> "${elementLabel(el)}"${facts.length ? ` ${facts.join(', ')}` : ''}`
}

function cleanText(raw: string, max: number): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  return trimmed ? cutText(trimmed, max) : ''
}
