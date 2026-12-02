import { describe, it, expect } from 'vitest'
import { respond, MODEL_FAILED } from './respond'
import { buildView } from './view'
import { parseGraph } from '../graph/load'

describe('respond', () => {
  it('turns a failed model call into an error with the cause', () => {
    const view = buildView(parseGraph({ version: '1', pages: [] }), {})
    expect(respond({ type: 'failed', error: '400 bad' }, { view, query: 'x', actions: [], fileActions: [] }))
      .toEqual({ response: { type: 'error', message: MODEL_FAILED }, error: '400 bad' })
  })
})
