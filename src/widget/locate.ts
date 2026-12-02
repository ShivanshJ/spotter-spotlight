import { inline } from '../agent/text'
import { parseRoleSelector } from '../graph/selector'

const ROLE_ELEMENTS: Record<string, string> = {
  button: 'button, [role="button"], input[type="button"], input[type="submit"]',
  link: 'a[href], [role="link"]',
  menuitem: '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]',
  tab: '[role="tab"]',
  checkbox: 'input[type="checkbox"], [role="checkbox"]',
  switch: '[role="switch"]',
}

function normalize(text: string | null | undefined): string {
  return inline(text ?? '').toLowerCase()
}

function accessibleName(el: HTMLElement): string {
  const labelledBy = el.getAttribute('aria-labelledby')
  const labelledText = labelledBy
    ? labelledBy.split(/[ \t\r\n]+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' ')
    : ''
  return normalize(
    el.getAttribute('aria-label') || labelledText || el.textContent || (el as HTMLInputElement).value || el.title
  )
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
