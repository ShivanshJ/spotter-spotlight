import { describe, it, expect, beforeEach } from 'vitest'
import { createConversation, matchReply } from './conversation'
import type { Choice } from '../agent/types'

const run = (action: string): Choice => ({ label: action, reply: { type: 'run', action, args: {} } })

describe('matchReply', () => {
  const two = [run('Change to dark mode'), run('Open Appearance')]
  it('picks by number and by exact label, ignoring case and trailing punctuation', () => {
    expect(matchReply('2', two)).toEqual({ kind: 'choice', choice: two[1] })
    expect(matchReply(' change to DARK mode! ', two)).toEqual({ kind: 'choice', choice: two[0] })
  })
  it('takes yes words only when one choice is offered', () => {
    expect(matchReply('yes', [two[0]])).toEqual({ kind: 'choice', choice: two[0] })
    expect(matchReply('go ahead', [two[0]])).toEqual({ kind: 'choice', choice: two[0] })
    expect(matchReply('yes', two)).toEqual({ kind: 'none' })
  })
  it('cancels on no words', () => {
    expect(matchReply('never mind', two)).toEqual({ kind: 'cancel' })
  })
  it('passes anything else to the model, and handles no offer', () => {
    expect(matchReply('3', two)).toEqual({ kind: 'none' })
    expect(matchReply('dark mode please', two)).toEqual({ kind: 'none' })
    expect(matchReply('1', [])).toEqual({ kind: 'none' })
  })
})

describe('createConversation', () => {
  beforeEach(() => { sessionStorage.clear() })

  it('adds the earlier user message to the latest request, so a follow-up keeps its meaning', () => {
    const c = createConversation()
    expect(c.latestRequest()).toBe('')
    c.record({ role: 'user', text: 'light mode' })
    c.record({ role: 'assistant', text: 'Opening settings.' })
    expect(c.latestRequest()).toBe('light mode')
    c.record({ role: 'user', text: 'redo it' })
    expect(c.latestRequest()).toBe('redo it (earlier in this chat the user asked: light mode)')
  })

  it('keeps the last 40 turns and the pending offer', () => {
    const c = createConversation()
    for (let i = 0; i < 42; i++) c.record({ role: 'user', text: `t${i}` })
    expect(c.history()).toHaveLength(40)
    expect(c.history()[0].text).toBe('t2')
    c.setOffer([run('a')])
    expect(c.offer()).toHaveLength(1)
    c.clearOffer()
    expect(c.offer()).toEqual([])
  })
  it('adds what Spotter did to its next reply only', () => {
    const c = createConversation()
    c.note('go to /settings')
    c.record({ role: 'user', text: 'light mode' })
    c.record({ role: 'assistant', text: 'Here it is.' })
    c.record({ role: 'assistant', text: 'Anything else?' })
    expect(c.history().map(t => t.text)).toEqual(['light mode', 'Here it is.\n[go to /settings]', 'Anything else?'])
  })
})
