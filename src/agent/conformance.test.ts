import { describe, it, expect } from 'vitest'
import { parseGraph } from '../graph/load'
import { readConformanceJson, loadConformanceGraph, readConformanceText } from '../test-helpers/conformance'
import { buildView } from './view'
import { summarizeView } from './summary'
import { runnableActions } from './actions'
import type { ActionManifest } from './types'

describe('upgrade conformance', () => {
  it('upgrades config.json to config-upgraded.json', () => {
    expect(parseGraph(readConformanceJson('config.json'))).toEqual(readConformanceJson('config-upgraded.json'))
  })
})

type ViewCase = { name: string; url: string; deny?: string[]; expectedPaths: string[]; expectedPatterns?: Record<string, string>; expectedParents?: Record<string, string> }

describe('view conformance', () => {
  const graph = loadConformanceGraph()
  for (const c of readConformanceJson<ViewCase[]>('view-cases.json')) {
    it(c.name, () => {
      const deny = new Set(c.deny ?? [])
      const view = buildView(graph, { url: c.url, allow: c.deny ? p => !deny.has(p.path) : undefined })
      expect(view.graph.pages.map(p => p.path)).toEqual(c.expectedPaths)
      for (const [path, pattern] of Object.entries(c.expectedPatterns ?? {})) expect(view.patternOf.get(path)).toBe(pattern)
      for (const [path, parent] of Object.entries(c.expectedParents ?? {})) expect(view.graph.pages.find(p => p.path === path)?.parent).toBe(parent)
    })
  }
})

describe('summary conformance', () => {
  it('matches graph-summary.txt', () => {
    const graph = loadConformanceGraph()
    const view = buildView(graph, { url: 'https://app.com/settings' })
    const actions = runnableActions(graph, readConformanceJson<ActionManifest[]>('manifest.json'))
    expect(summarizeView(view, actions)).toBe(readConformanceText('graph-summary.txt'))
  })
})
