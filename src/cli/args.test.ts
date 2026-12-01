import { describe, it, expect } from 'vitest'
import { parseArgs } from './args'

const spec = { '--root': 'value', '--routes': 'list', '--json': 'boolean' } as const

describe('parseArgs', () => {
  it('reads values, repeated and comma-separated lists, and booleans', () => {
    const args = parseArgs(['--root', 'web', '--routes', 'a.ts,b.ts', '--routes=c.ts@/c', '--json'], spec)
    expect(args.value('--root')).toBe('web')
    expect(args.list('--routes')).toEqual(['a.ts', 'b.ts', 'c.ts@/c'])
    expect(args.has('--json')).toBe(true)
    expect(args.has('--other')).toBe(false)
  })

  it('rejects unknown options with a suggestion', () => {
    expect(() => parseArgs(['--route', 'a.ts'], spec)).toThrow('Unknown option --route. Did you mean --routes?')
  })

  it('rejects a missing value', () => {
    expect(() => parseArgs(['--root'], spec)).toThrow('--root needs a value.')
    expect(() => parseArgs(['--root', '--json'], spec)).toThrow('--root needs a value.')
  })

  it('rejects stray arguments', () => {
    expect(() => parseArgs(['src/router.tsx'], spec)).toThrow('Unexpected argument "src/router.tsx"')
  })

  it('parses numbers with optional rules', () => {
    const spec = { '--port': 'value', '--min': 'value' } as const
    const flags = parseArgs(['--port', '4400', '--min=0.8'], spec)
    expect(flags.number('--port', { integer: true, min: 0, max: 65535 })).toBe(4400)
    expect(flags.number('--min', { min: 0, max: 1 })).toBe(0.8)
    expect(flags.number('--missing')).toBeUndefined()
    expect(() => parseArgs(['--port', 'abc'], spec).number('--port', { integer: true })).toThrow('--port must be a whole number, got "abc".')
    expect(() => parseArgs(['--min', '2'], spec).number('--min', { min: 0, max: 1 })).toThrow('between 0 and 1')
  })
})
