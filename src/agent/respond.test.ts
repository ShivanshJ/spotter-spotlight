import { describe, it, expect } from 'vitest'
import { checkArgs, respond, MODEL_FAILED } from './respond'
import { buildView } from './view'
import { parseGraph } from '../graph/load'

describe('checkArgs', () => {
  const action = { name: 'a', description: 'A', params: { n: { type: 'number' as const }, b: { type: 'boolean' as const }, s: {}, e: { enum: [1, 2] } }, required: ['n'] }
  it('coerces numbers and booleans, matches enums, drops unknown and object values', () => {
    expect(checkArgs(action, { n: '3', b: 'true', s: 5, e: '2', x: 1 })).toEqual({ args: { n: 3, b: true, s: '5', e: 2 } })
    expect(checkArgs(action, { n: 1, s: { a: 1 } })).toEqual({ args: { n: 1 } })
  })
  it('reports the first missing required param', () => {
    expect(checkArgs(action, { n: 'abc' })).toEqual({ missing: 'n' })
  })
})

describe('respond', () => {
  it('turns a failed model call into an error with the cause', () => {
    const view = buildView(parseGraph({ version: '1', pages: [] }), {})
    expect(respond({ type: 'failed', error: '400 bad' }, { view, query: 'x', actions: [], fileActions: [] }))
      .toEqual({ response: { type: 'error', message: MODEL_FAILED }, error: '400 bad' })
  })
})
