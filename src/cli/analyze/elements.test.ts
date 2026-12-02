import { describe, it, expect } from 'vitest'
import { isGenerated, labelSummary, placeholderDescription, toElements } from './elements'
import type { Control } from './analyzers/extract'

const control = (key: string, extra: Partial<Control> = {}): Control => ({
  key,
  selector: `role=button[name="${key}"]`,
  label: key,
  role: 'button',
  ...extra,
})

describe('toElements', () => {
  it('makes snake_case ids that are unique on the page', () => {
    const ids = toElements([control('upgradePlan'), control('upgrade-plan'), control('!!!')]).map(e => e.id)
    expect(ids).toEqual(['upgrade_plan', 'upgrade_plan_2', 'control'])
  })

  it('carries over link targets, reveal hints and descriptions', () => {
    const [element] = toElements([control('billingLink', { role: 'link', to: '/billing', reveals: true })], { billing_link: 'Open billing' })
    expect(element).toEqual({
      id: 'billing_link',
      label: 'billingLink',
      role: 'link',
      selector: 'role=button[name="billingLink"]',
      description: 'Open billing',
      to: '/billing',
      reveals: true,
    })
  })
})

describe('labelSummary', () => {
  it('names the page and at most 5 unique labels', () => {
    expect(labelSummary({ path: '/billing' }, ['a', 'b', 'a', '', 'c', 'd', 'e', 'f'])).toBe('Billing: a, b, c, d, e')
  })

  it('falls back to the placeholder without labels', () => {
    expect(labelSummary({ path: '/settings/billing' }, [])).toBe(placeholderDescription('/settings/billing'))
  })
})

describe('isGenerated', () => {
  it('treats placeholders and label summaries as generated', () => {
    expect(isGenerated({ path: '/billing' })).toBe(true)
    expect(isGenerated({ path: '/billing', description: 'Billing page' })).toBe(true)
    expect(isGenerated({ path: '/billing', description: 'Billing: Pay', elements: [{ id: 'pay', label: 'Pay' }] })).toBe(true)
  })

  it('treats a written description as reviewed', () => {
    expect(isGenerated({ path: '/billing', description: 'Change your plan' })).toBe(false)
  })
})
