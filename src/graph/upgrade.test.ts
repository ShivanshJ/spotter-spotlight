import { describe, it, expect } from 'vitest'
import { upgradeV1, snakeCase, words } from './upgrade'
import { SpotterConfigSchema } from './v1'

const v1 = (routes: unknown[]) => SpotterConfigSchema.parse({ version: '1', routes, actions: [] })

describe('upgradeV1', () => {
  it('turns selectors into labeled elements, reading label and role from role selectors', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { billingButton: '#billing-button', saveButton: 'role=button[name="Save"]' } }]))
    expect(graph.pages[0].elements).toEqual([
      { id: 'billing_button', label: 'Billing button', selector: '#billing-button' },
      { id: 'save_button', label: 'Save', role: 'button', selector: 'role=button[name="Save"]' },
    ])
  })

  it('folds a page action into the element with the same selector', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { plan: '#plan' }, actions: [{ name: 'change_plan', description: 'Change it', selector: '#plan' }] }]))
    expect(graph.pages[0].elements).toEqual([{ id: 'change_plan', label: 'Plan', selector: '#plan', description: 'Change it' }])
  })

  it('maps reachableFrom, navigable and note', () => {
    const graph = upgradeV1(v1([
      { path: '/a/b', description: 'B', reachableFrom: ['/a', '/x'] },
      { path: '/c', description: 'C', navigable: false, note: 'why' },
      { path: '/d', description: 'D', navigable: true },
    ]))
    expect(graph.pages.map(p => [p.parent, p.hidden, p.hiddenReason])).toEqual([['/a', undefined, undefined], [undefined, true, 'why'], [undefined, false, undefined]])
  })

  it('drops top-level API actions and mcpServers', () => {
    const graph = upgradeV1(SpotterConfigSchema.parse({ version: '1', routes: [], actions: [{ intent: 'x', type: 'api', endpoint: 'GET /x', auth: 'session' }] }))
    expect(graph).toEqual({ version: '2', pages: [], surfaces: [], actions: [] })
  })

  it('keeps element ids unique', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { saveButton: '#a', 'save-button': '#b' } }]))
    expect(graph.pages[0].elements!.map(e => e.id)).toEqual(['save_button', 'save_button_2'])
  })
})

describe('upgradeV1 ids and labels', () => {
  it('names keys that snake-case to nothing control, then control_2', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { '!!': '#a', '??': '#b' } }]))
    expect(graph.pages[0].elements!.map(e => e.id)).toEqual(['control', 'control_2'])
  })

  it('keeps the old id when the action name is already taken on the page', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { plan: '#plan', change_plan: '#other' }, actions: [{ name: 'change_plan', description: 'D', selector: '#plan' }] }]))
    expect(graph.pages[0].elements!.map(e => e.id)).toEqual(['plan', 'change_plan'])
  })

  it('unescapes quotes in a role label', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { hi: 'role=button[name="Say \\"hi\\""]' } }]))
    expect(graph.pages[0].elements![0].label).toBe('Say "hi"')
  })
})

describe('naming helpers', () => {
  it('snake-cases camelCase and punctuation', () => {
    expect(snakeCase('billingButton')).toBe('billing_button')
    expect(snakeCase('Save & Close')).toBe('save_close')
  })
  it('turns an id into words', () => {
    expect(words('change_plan')).toBe('Change plan')
    expect(words('themeToggle')).toBe('Theme toggle')
  })
})
