import { inline } from '../agent/text'
import { parseRoleSelector } from '../graph/selector'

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
function accessibleName(el: HTMLElement): string {
  const labelledBy = el.getAttribute('aria-labelledby')
  const labelledText = labelledBy
    ? labelledBy.split(/[ \t\r\n]+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' ')
    : ''
  const named = el.getAttribute('aria-label') || labelledText
  if (named) return normalize(named)
  if (el.matches(FIELD)) {
    return normalize(labelText(el) || el.getAttribute('placeholder') || el.title)
  }
  const controlLabel = el.matches(LABELED_CONTROL) ? labelText(el) : ''
  const shown = controlLabel || el.textContent || (el as HTMLInputElement).value
  return normalize(shown || el.title)
}

// Exact names only: auto mode clicks what this returns, so "Plan" must never press "Delete plan".
function byRole(root: Document | Element, role: string, accessible: string): HTMLElement | null {
  const name = normalize(accessible)
  const candidates = [...root.querySelectorAll<HTMLElement>(ROLE_ELEMENTS[role] ?? `[role="${role}"]`)]
  return candidates.find((el) => accessibleName(el) === name) ?? null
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

export function locate(selector: string, root: Document | Element = document): HTMLElement | null {
  const role = parseRoleSelector(selector)
  if (role) return byRole(root, role.role, role.name)
  try {
    return root.querySelector<HTMLElement>(selector)
  } catch {
    return null
  }
}
