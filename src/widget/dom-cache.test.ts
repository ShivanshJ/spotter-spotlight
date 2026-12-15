import { describe, it, expect } from 'vitest'
import { createDomCache, domCacheKey, DOM_CACHE_STORAGE_KEY, type CachedDomStep } from './dom-cache'
import type { DomStorage } from './dom-runner'

function memoryStorage(): DomStorage {
  const data = new Map<string, string>()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: key => { data.delete(key) },
  }
}

const DARK_MODE_STEPS: CachedDomStep[] = [
  { op: 'click', selector: '#user-profile-button', reason: 'Open profile menu', appeared: ['<button>Dark</button>'] },
  { op: 'click', selector: 'role=button[name="Dark"]', reason: 'Select dark mode', appeared: [] },
]

describe('dom-cache', () => {
  it('only serves a cached run after it succeeds twice with matching steps', () => {
    const storage = memoryStorage()
    let tick = 100
    const cache = createDomCache({ storage, now: () => ++tick })
    const key = domCacheKey({ pattern: '/policies/:id', goal: 'Switch to dark mode', graphVersion: 'abc123' })

    expect(cache.lookup(key)).toBeNull()

    cache.record(key, { steps: DARK_MODE_STEPS, message: 'Switched to dark mode.' })
    expect(cache.lookup(key)).toBeNull()

    cache.record(key, { steps: DARK_MODE_STEPS, message: 'Switched to dark mode.' })
    const hit = cache.lookup(key)
    expect(hit).not.toBeNull()
    expect(hit?.hits).toBe(2)
    expect(hit?.steps).toEqual(DARK_MODE_STEPS)
    expect(hit?.message).toBe('Switched to dark mode.')
  })

  it('normalizes goal whitespace/casing and separates entries by graphVersion and route pattern', () => {
    const k1 = domCacheKey({ pattern: '/policies/:id/', goal: '  Switch   to Dark Mode ', graphVersion: 'v1' })
    const k2 = domCacheKey({ pattern: '/policies/:id', goal: 'switch to dark mode', graphVersion: 'v1' })
    const k3 = domCacheKey({ pattern: '/policies/:id', goal: 'switch to dark mode', graphVersion: 'v2' })
    const k4 = domCacheKey({ pattern: '/rules', goal: 'switch to dark mode', graphVersion: 'v1' })

    expect(k1).toBe(k2)
    expect(k1).not.toBe(k3)
    expect(k1).not.toBe(k4)
  })

  it('resets hits when recorded steps change and removes entries on invalidate', () => {
    const storage = memoryStorage()
    const cache = createDomCache({ storage })
    const key = domCacheKey({ pattern: '/rules', goal: 'toggle dark mode' })

    cache.record(key, { steps: DARK_MODE_STEPS, message: 'Done.' })
    cache.record(key, { steps: DARK_MODE_STEPS, message: 'Done.' })
    expect(cache.lookup(key)).not.toBeNull()

    cache.record(key, {
      steps: [{ op: 'click', selector: 'role=button[name="Dark"]', appeared: [] }],
      message: 'Done.',
    })
    expect(cache.lookup(key)).toBeNull()

    cache.record(key, {
      steps: [{ op: 'click', selector: 'role=button[name="Dark"]', appeared: [] }],
      message: 'Done.',
    })
    expect(cache.lookup(key)?.hits).toBe(2)

    cache.invalidate(key)
    expect(cache.lookup(key)).toBeNull()
  })

  it('tolerates corrupt or throwing storage without crashing', () => {
    const storage = memoryStorage()
    storage.setItem(DOM_CACHE_STORAGE_KEY, '{not valid json')
    const cache = createDomCache({ storage })
    const key = domCacheKey({ pattern: '/rules', goal: 'dark mode' })
    expect(cache.lookup(key)).toBeNull()

    const broken: DomStorage = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('quota') },
      removeItem: () => { throw new Error('blocked') },
    }
    const safeCache = createDomCache({ storage: broken })
    expect(() => safeCache.record(key, { steps: DARK_MODE_STEPS, message: 'Done.' })).not.toThrow()
    expect(safeCache.lookup(key)).toBeNull()
  })
})
