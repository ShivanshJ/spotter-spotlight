import { describe, it, expect } from 'vitest'
import { claimId, elementId, snakeCase, words } from './ids'

describe('ids', () => {
  it('snake-cases camelCase and punctuation', () => {
    expect(snakeCase('billingButton')).toBe('billing_button')
    expect(snakeCase('Save & Close')).toBe('save_close')
  })

  it('turns an id into words', () => {
    expect(words('change_plan')).toBe('Change plan')
    expect(words('themeToggle')).toBe('Theme toggle')
  })

  it('falls back to control for keys without letters or digits', () => {
    expect(elementId('保存')).toBe('control')
  })

  it('claims unique ids', () => {
    const taken = new Set<string>()
    expect([claimId('save', taken), claimId('save', taken), claimId('save', taken)]).toEqual(['save', 'save_2', 'save_3'])
  })
})
