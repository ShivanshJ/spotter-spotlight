import { describe, it, expect } from 'vitest'
import { createActionRegistry } from './actions'

describe('action registry', () => {
  it('builds a manifest without execute', () => {
    const r = createActionRegistry()
    r.register({ name: 'a', description: 'A', params: { x: {} }, execute: () => {} })
    expect(r.manifest()).toEqual([{ name: 'a', description: 'A', params: { x: {} } }])
  })
  it('replies with the returned string, else Done., and reports failures', async () => {
    const r = createActionRegistry()
    r.register({ name: 'msg', description: 'M', execute: async () => 'Switched.' })
    r.register({ name: 'plain', description: 'P', execute: () => 42 })
    r.register({ name: 'boom', description: 'B', execute: () => { throw new Error('nope') } })
    expect(await r.run('msg', {})).toBe('Switched.')
    expect(await r.run('plain', {})).toBe('Done.')
    expect(await r.run('boom', {})).toBe("That didn't work: nope")
    expect(await r.run('missing', {})).toBe("That action isn't available on this page.")
  })
  it('rejects an action without name, description or execute', () => {
    const r = createActionRegistry()
    expect(() => r.register({ name: '', description: 'x', execute: () => {} })).toThrow(TypeError)
    expect(() => r.register({ name: 'x', description: 'x' } as never)).toThrow(TypeError)
  })
  it('rejects names and param keys that are not identifiers, saying why', () => {
    const r = createActionRegistry()
    expect(() => r.register({ name: 'change-theme', description: 'x', execute: () => {} })).toThrow(/letters, digits and _/)
    expect(() => r.register({ name: 'ok', description: 'x', params: { 'dark mode': {} }, execute: () => {} })).toThrow(/letters, digits and _/)
  })
  it('rejects a required key that is not a param', () => {
    const r = createActionRegistry()
    expect(() => r.register({ name: 'a', description: 'x', params: { x: {} }, required: ['y'], execute: () => {} })).toThrow(TypeError)
  })
})
