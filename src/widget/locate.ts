import { inline } from '../agent/text'
import { ROLE } from '../graph/ids'
import { parseRoleSelector, roleSelector } from '../graph/selector'

const ROLE_ELEMENTS: Record<string, string> = {
  button: 'button, [role="button"], input[type="button"], input[type="submit"]',
  link: 'a[href], [role="link"]',
  menuitem: '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]',
  tab: '[role="tab"]',
  checkbox: 'input[type="checkbox"], [role="checkbox"]',
  radio: 'input[type="radio"], [role="radio"]',
  switch: '[role="switch"]',
  textbox: 'input:not([type]), input[type="text"], input[type="email"], input[type="search"], input[type="tel"], input[type="url"], input[type="date"], textarea, [role="textbox"]',
  combobox: 'select, [role="combobox"]',
  spinbutton: 'input[type="number"], [role="spinbutton"]',
}

const IMPLICIT_ROLES = ['button', 'link', 'checkbox', 'radio', 'combobox', 'spinbutton', 'textbox'] as const
const SAFE_ID = /^[A-Za-z][\w-]*$/
const FIELD = 'input:not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select'
const LABELED_CONTROL = '[role="combobox"], [role="switch"], [role="checkbox"], [role="radio"], [role="textbox"], [role="spinbutton"]'

function normalize(text: string | null | undefined): string {
  return inline(text ?? '').toLowerCase()
}

// Non-form ARIA controls like <div role="combobox"> have no .labels property, so fall back to label[for].
function labelsFor(el: HTMLElement): HTMLLabelElement[] {
  const native = (el as HTMLInputElement).labels
  if (native && native.length > 0) return [...native]
  if (!el.id) return []
  return [...el.ownerDocument.querySelectorAll<HTMLLabelElement>('label[for]')].filter((label) => label.htmlFor === el.id)
}

// A wrapping label's text leaves out the field inside it, so a select's options aren't part of its name.
function labelText(el: HTMLElement): string {
  return inline(labelsFor(el).map((label) => {
    const copy = label.cloneNode(true) as HTMLElement
    copy.querySelectorAll(`${FIELD}, ${LABELED_CONTROL}`).forEach((nested) => nested.remove())
    return copy.textContent ?? ''
  }).join(' '))
}

// A field is named by its label, then its placeholder, in the order the analyzer writes field labels;
// never by its value or options, which change as the user types.
function rawAccessibleName(el: HTMLElement): string {
  const labelledBy = el.getAttribute('aria-labelledby')
  const labelledText = labelledBy
    ? labelledBy.split(/[ \t\r\n]+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' ')
    : ''
  const named = el.getAttribute('aria-label') || labelledText
  if (named) return inline(named)
  if (el.matches(FIELD)) {
    return inline(labelText(el) || el.getAttribute('placeholder') || el.title || '')
  }
  const controlLabel = el.matches(LABELED_CONTROL) ? labelText(el) : ''
  const shown = controlLabel || el.textContent || (el as HTMLInputElement).value
  return inline(shown || el.title || '')
}

function accessibleName(el: HTMLElement): string {
  return normalize(rawAccessibleName(el))
}

function roleOfElement(el: HTMLElement): string | null {
  const explicit = inline(el.getAttribute('role') ?? '').toLowerCase()
  if (explicit && ROLE.test(explicit)) return explicit
  for (const role of IMPLICIT_ROLES) {
    if (el.matches(ROLE_ELEMENTS[role])) return role
  }
  return null
}

// Exact names only: auto mode clicks what this returns, so "Plan" must never press "Delete plan".
function allByRole(root: Document | Element, role: string, accessible: string): HTMLElement[] {
  const name = normalize(accessible)
  const candidates = [...root.querySelectorAll<HTMLElement>(ROLE_ELEMENTS[role] ?? `[role="${role}"]`)]
  return candidates.filter((el) => accessibleName(el) === name)
}

export function isValidSelector(selector: string, root: Document | Element = document): boolean {
  if (parseRoleSelector(selector)) return true
  try {
    root.querySelector(selector)
    return true
  } catch {
    return false
  }
}

export function locateAll(selector: string, root: Document | Element = document): HTMLElement[] {
  const role = parseRoleSelector(selector)
  if (role) return allByRole(root, role.role, role.name)
  try {
    return [...root.querySelectorAll<HTMLElement>(selector)]
  } catch {
    return []
  }
}

export function locate(selector: string, root: Document | Element = document): HTMLElement | null {
  return locateAll(selector, root)[0] ?? null
}

function resolvesUniquely(selector: string, el: HTMLElement, root: Document | Element): boolean {
  const matches = locateAll(selector, root)
  return matches.length === 1 && matches[0] === el
}

// Prefers a role+name selector matching the map grammar; falls back to a stable #id when unique.
export function selectorForElement(el: HTMLElement, root: Document | Element = el.ownerDocument): string | null {
  const role = roleOfElement(el)
  const name = rawAccessibleName(el)
  if (role && name) {
    const candidate = roleSelector(role, name)
    if (resolvesUniquely(candidate, el, root)) return candidate
  }
  if (el.id && SAFE_ID.test(el.id)) {
    const candidate = `#${el.id}`
    if (resolvesUniquely(candidate, el, root)) return candidate
  }
  return null
}
