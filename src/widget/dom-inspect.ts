import { cutText } from '../agent/text'

const MAX_FOUND = 3
const MAX_TEXT_CHARS = 200
const CANDIDATES = 'a, button, input, select, textarea, summary, [role], [tabindex], [aria-label], [title]'
const NOISY_ATTRIBUTE = /^(class|style|data-.*)$/

// Looks the whole page over, not just what the snapshot lists, and returns the elements as the page wrote them.
export function findControls(root: Document, text: string, skip: Element | null): string {
  const wanted = text.toLowerCase()
  const matches = [...root.querySelectorAll<HTMLElement>(CANDIDATES)]
    .filter(el => !skip?.contains(el) && shownText(el).toLowerCase().includes(wanted))
    .slice(0, MAX_FOUND)
  if (matches.length === 0) return `Nothing on the page matches "${text}".`
  return matches.map(describe).join(' | ')
}

function shownText(el: HTMLElement): string {
  const fields = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('title'), el.textContent]
  const joined = fields.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
  return joined.length > MAX_TEXT_CHARS ? '' : joined
}

function describe(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase()
  const attributes = [...el.attributes]
    .filter(({ name }) => !NOISY_ATTRIBUTE.test(name))
    .map(({ name, value }) => (value === '' ? name : `${name}="${value}"`))
  const open = [tag, ...attributes].join(' ')
  const label = cutText((el.textContent ?? '').replace(/\s+/g, ' ').trim(), MAX_TEXT_CHARS)
  const rendered = el.getClientRects().length > 0 ? '' : ' (not rendered)'
  return `<${open}>${label}</${tag}>${rendered}`
}
