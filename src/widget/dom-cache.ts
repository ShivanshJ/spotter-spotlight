// Browser-local replay cache for repeated live DOM runs: stores unique role/id selectors and postconditions.
import { inline } from '../agent/text'
import type { DomStorage } from './dom-runner'

export const DOM_CACHE_STORAGE_KEY = 'spotter:dom-cache'
export const REPLAY_THRESHOLD = 2

const MAX_CACHE_ENTRIES = 50
const MAX_CACHED_APPEARED = 5

export type CachedDomStep = {
  op: 'click' | 'select'
  selector: string
  option?: string
  reason?: string
  appeared: string[]
}

export type CachedDomRun = {
  steps: CachedDomStep[]
  message: string
  hits: number
  updatedAt: number
}

export interface DomCache {
  lookup(key: string): CachedDomRun | null
  record(key: string, run: { steps: CachedDomStep[]; message: string }): void
  invalidate(key: string): void
}

export function domCacheKey(input: { pattern: string; goal: string; graphVersion?: string }): string {
  const path = input.pattern.length > 1 ? input.pattern.replace(/\/+$/, '') : input.pattern
  const goal = inline(input.goal).toLowerCase()
  return JSON.stringify([input.graphVersion ?? '', path, goal])
}

export function createDomCache(options: { storage?: DomStorage; now?: () => number } = {}): DomCache {
  const now = options.now ?? (() => Date.now())

  return {
    lookup(key: string): CachedDomRun | null {
      const store = readStore(options.storage)
      const entry = store[key]
      if (!entry || entry.hits < REPLAY_THRESHOLD || entry.steps.length === 0) return null
      return entry
    },

    record(key: string, run: { steps: CachedDomStep[]; message: string }): void {
      if (run.steps.length === 0) return
      const store = readStore(options.storage)
      const prev = store[key]
      const steps = run.steps.map(s => ({ ...s, appeared: s.appeared.slice(0, MAX_CACHED_APPEARED) }))
      const hits = prev && sameSteps(prev.steps, steps) ? prev.hits + 1 : 1
      store[key] = { steps, message: run.message, hits, updatedAt: now() }
      pruneStore(store)
      writeStore(options.storage, store)
    },

    invalidate(key: string): void {
      const store = readStore(options.storage)
      if (!(key in store)) return
      delete store[key]
      writeStore(options.storage, store)
    },
  }
}

function sameSteps(a: CachedDomStep[], b: CachedDomStep[]): boolean {
  if (a.length !== b.length) return false
  return a.every((step, i) => step.op === b[i].op && step.selector === b[i].selector && step.option === b[i].option)
}

function isCachedStep(value: unknown): value is CachedDomStep {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    (r.op === 'click' || r.op === 'select') &&
    typeof r.selector === 'string' &&
    r.selector.length > 0 &&
    (r.option === undefined || typeof r.option === 'string') &&
    (r.reason === undefined || typeof r.reason === 'string') &&
    Array.isArray(r.appeared) &&
    r.appeared.every(item => typeof item === 'string')
  )
}

function isCachedRun(value: unknown): value is CachedDomRun {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    Array.isArray(r.steps) &&
    r.steps.length > 0 &&
    r.steps.every(isCachedStep) &&
    typeof r.message === 'string' &&
    typeof r.hits === 'number' &&
    Number.isFinite(r.hits) &&
    typeof r.updatedAt === 'number' &&
    Number.isFinite(r.updatedAt)
  )
}

function readStore(storage: DomStorage | undefined): Record<string, CachedDomRun> {
  try {
    const raw = (storage ?? localStorage).getItem(DOM_CACHE_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const valid: Record<string, CachedDomRun> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isCachedRun(v)) valid[k] = v
    }
    return valid
  } catch {
    return {}
  }
}

function writeStore(storage: DomStorage | undefined, store: Record<string, CachedDomRun>): void {
  try {
    (storage ?? localStorage).setItem(DOM_CACHE_STORAGE_KEY, JSON.stringify(store))
  } catch {
    return
  }
}

function pruneStore(store: Record<string, CachedDomRun>): void {
  const entries = Object.entries(store)
  if (entries.length <= MAX_CACHE_ENTRIES) return
  entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  for (const [key] of entries.slice(0, entries.length - MAX_CACHE_ENTRIES)) {
    delete store[key]
  }
}
