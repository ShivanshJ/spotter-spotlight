import { describe, it, expect } from 'vitest'
import { parseRoleSelector, roleSelector } from './selector'

describe('role selectors', () => {
  it('round-trips names with quotes and backslashes', () => {
    const name = 'Say "hi" \\ bye'
    expect(roleSelector('button', name)).toBe('role=button[name="Say \\"hi\\" \\\\ bye"]')
    expect(parseRoleSelector(roleSelector('button', name))).toEqual({ role: 'button', name })
  })

  it('rejects anything else', () => {
    expect(parseRoleSelector('#save')).toBeNull()
    expect(parseRoleSelector('role=button')).toBeNull()
  })
})
