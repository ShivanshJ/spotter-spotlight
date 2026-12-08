import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createNdjsonLogger, emitEvent, noopAnalytics } from './analytics'
import type { AnalyticsHandler, SpotterEvent } from './analytics'

describe('analytics', () => {
  it('noopAnalytics does not throw', () => {
    const event: SpotterEvent = {
      type: 'query',
      query: 'dark mode',
      responseType: 'navigate',
      url: 'https://app.com',
    }
    expect(() => noopAnalytics(event)).not.toThrow()
  })

  it('AnalyticsHandler type accepts an event with optional role', () => {
    const handler: AnalyticsHandler = vi.fn()
    handler({ type: 'query', query: 'test', responseType: 'unhandled', url: 'https://app.com', role: 'admin' })
    expect(handler).toHaveBeenCalledOnce()
  })

  it('createNdjsonLogger appends one JSON line per event, in order', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-log-'))
    const file = path.join(dir, 'nested', 'events.ndjson')
    const log = createNdjsonLogger(file)
    const base = { type: 'query' as const, responseType: 'unhandled' as const, url: '/' }
    void log({ ...base, query: 'a' })
    await log({ ...base, query: 'b' })
    expect(fs.readFileSync(file, 'utf-8').trim().split('\n').map(l => JSON.parse(l).query)).toEqual(['a', 'b'])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('emitEvent swallows handler errors', async () => {
    await expect(emitEvent(() => { throw new Error('x') }, { type: 'query', query: 'q', responseType: 'error', url: '/' })).resolves.toBeUndefined()
  })

  it('accepts flow log events', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-flow-log-'))
    const file = path.join(dir, 'events.ndjson')
    const log = createNdjsonLogger(file)
    await log({
      type: 'flow',
      event: 'flow_step_failed',
      url: 'https://app.com/integrations',
      stepIndex: 0,
      totalSteps: 1,
      selector: '#missing',
      reason: 'selector_not_found',
    })
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8').trim())
    expect(parsed).toMatchObject({ type: 'flow', event: 'flow_step_failed', selector: '#missing' })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('accepts dom_step log events', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-dom-step-log-'))
    const file = path.join(dir, 'events.ndjson')
    const log = createNdjsonLogger(file)
    await log({
      type: 'dom_step',
      url: 'https://app.com/rules',
      goal: 'Switch to dark mode',
      mode: 'do',
      step: 1,
      op: 'click',
      index: 3,
      latencyMs: 145,
      model: 'gpt-4o-mini',
      usage: { promptTokens: 200, completionTokens: 20 },
    })
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8').trim())
    expect(parsed).toMatchObject({ type: 'dom_step', step: 1, op: 'click', index: 3 })
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
