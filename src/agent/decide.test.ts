import { describe, it, expect } from 'vitest'
import { NOT_FOUND, parseDecision } from './decide'

describe('parseDecision', () => {
  it('reads go, with an optional element and label', () => {
    expect(parseDecision({ type: 'go', page: '/a' })).toEqual({ type: 'go', page: '/a' })
    expect(parseDecision({ type: 'go', page: '/a', element: 'tab', label: ' Open A ' })).toEqual({ type: 'go', page: '/a', element: 'tab', label: 'Open A' })
  })
  it('reads do with args defaulting to {}', () => {
    expect(parseDecision({ type: 'do', action: 'x' })).toEqual({ type: 'do', action: 'x', args: {} })
    expect(parseDecision({ type: 'do', action: 'x', args: [1] })).toEqual({ type: 'do', action: 'x', args: {} })
  })
  it('keeps up to 4 valid choices and drops the rest', () => {
    const choices = [{ type: 'go', page: '/a' }, { type: 'go' }, { type: 'nope' }, 'x', ...Array(5).fill({ type: 'do', action: 'y' })]
    const decision = parseDecision({ type: 'choose', message: 'Which?', choices })
    expect(decision).toMatchObject({ type: 'choose', message: 'Which?' })
    expect(decision.type === 'choose' && decision.choices.length).toBe(4)
  })
  it('defaults the choose message', () => {
    expect(parseDecision({ type: 'choose', choices: [] })).toEqual({ type: 'choose', message: 'Which one?', choices: [] })
  })
  it('reads say and off_topic', () => {
    expect(parseDecision({ type: 'say', message: 'Nope.' })).toEqual({ type: 'say', message: 'Nope.' })
    expect(parseDecision({ type: 'off_topic' })).toEqual({ type: 'off_topic' })
  })
  it('turns anything else into not found', () => {
    for (const raw of [null, 'x', {}, { type: 'navigate', routePath: '/a' }, { type: 'go' }, { type: 'say' }]) {
      expect(parseDecision(raw)).toEqual({ type: 'say', message: NOT_FOUND })
    }
  })
  it('truncates labels to 60 characters', () => {
    const decision = parseDecision({ type: 'go', page: '/a', label: 'x'.repeat(80) })
    expect(decision.type === 'go' && decision.label?.length).toBe(60)
  })
})
