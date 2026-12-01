import { ROLE_PATTERN } from './ids'

// `role=<role>[name="<accessible name>"]`: matched by ARIA role and accessible name (see the widget's locate).
const ROLE_SELECTOR = new RegExp(`^role=(${ROLE_PATTERN})\\[name="((?:[^"\\\\]|\\\\.)*)"\\]$`)

export function roleSelector(role: string, name: string): string {
  return `role=${role}[name="${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`
}

export function parseRoleSelector(selector: string): { role: string; name: string } | null {
  const match = ROLE_SELECTOR.exec(selector)
  return match ? { role: match[1], name: match[2].replace(/\\(.)/g, '$1') } : null
}
