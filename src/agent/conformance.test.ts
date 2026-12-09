import { describe, it, expect } from 'vitest'
import { parseGraph } from '../graph/load'
import { readConformanceJson, loadConformanceGraph, readConformanceText } from '../test-helpers/conformance'
import { buildView } from './view'
import { summarizeView } from './summary'
import { retrieveGraphSlice } from './retrieve'
import { runnableActions } from './actions'
import { parseDecision } from './decide'
import { buildAgentPrompt } from './prompt'
import { navigateReply } from './steps'
import { respond } from './respond'
import { parseHistory, parseManifest } from './answer'
import type { ActionManifest } from './types'
import type { Graph, GraphElement } from '../graph/schema'

type ViewCase = {
  name: string
  graph?: unknown
  url?: string
  deny?: string[]
  expectedPaths: string[]
  expectedPatterns?: Record<string, string>
  expectedParents?: Record<string, string | null>
  expectedCurrent?: { path: string; pattern: string }
  expectedElements?: Record<string, string[]>
  expectedCurrentElements?: string[]
  expectedLinks?: Record<string, Record<string, string | null>>
}
type StepsCase = { name: string; graph?: unknown; url?: string; page: string; element?: string; expected: Record<string, unknown> }
type SummaryCase = { name: string; graph: unknown; url?: string; deny?: string[]; manifest?: ActionManifest[]; expected: string }
type RetrieveCase = {
  name: string
  graph?: unknown
  url?: string
  deny?: string[]
  manifest?: ActionManifest[]
  query: string
  expected: unknown
}

const denying = (deny: string[] | undefined) => (deny ? (p: { path: string }) => !deny.includes(p.path) : undefined)

// `where` is a page path or a surface id.
function elementsIn(graph: Graph, where: string): GraphElement[] {
  const holder = graph.pages.find(p => p.path === where) ?? graph.surfaces.find(s => s.id === where)
  if (!holder) throw new Error(`fixture ${where} is not in the view`)
  return holder.elements ?? []
}

describe('view conformance', () => {
  for (const c of readConformanceJson<ViewCase[]>('view-cases.json')) {
    it(c.name, () => {
      const graph = c.graph ? parseGraph(c.graph) : loadConformanceGraph()
      const view = buildView(graph, { url: c.url, allow: denying(c.deny) })
      expect(view.graph.pages.map(p => p.path)).toEqual(c.expectedPaths)
      for (const [path, pattern] of Object.entries(c.expectedPatterns ?? {})) expect(view.patternOf.get(path)).toBe(pattern)
      for (const [path, parent] of Object.entries(c.expectedParents ?? {})) expect(view.graph.pages.find(p => p.path === path)?.parent ?? null).toBe(parent)
      if (c.expectedCurrent) expect({ path: view.current.page.path, pattern: view.current.pattern }).toEqual(c.expectedCurrent)
      for (const [where, ids] of Object.entries(c.expectedElements ?? {})) expect(elementsIn(view.graph, where).map(e => e.id)).toEqual(ids)
      for (const [where, links] of Object.entries(c.expectedLinks ?? {})) {
        for (const [id, to] of Object.entries(links)) expect(elementsIn(view.graph, where).find(e => e.id === id)?.to ?? null).toBe(to)
      }
      if (c.expectedCurrentElements) expect((view.current.page.elements ?? []).map(e => e.id)).toEqual(c.expectedCurrentElements)
    })
  }
})

describe('summary conformance', () => {
  it('matches graph-summary.txt', () => {
    const graph = loadConformanceGraph()
    const view = buildView(graph, { url: 'https://app.com/settings' })
    const actions = runnableActions(view, readConformanceJson<ActionManifest[]>('manifest.json'))
    expect(summarizeView(view, actions)).toBe(readConformanceText('graph-summary.txt'))
  })

  for (const c of readConformanceJson<SummaryCase[]>('summary-cases.json')) {
    it(c.name, () => {
      const graph = parseGraph(c.graph)
      const view = buildView(graph, { url: c.url, allow: denying(c.deny) })
      expect(summarizeView(view, runnableActions(view, c.manifest))).toBe(c.expected)
    })
  }
})

describe('prompt conformance', () => {
  it('matches agent-prompt.txt', () => {
    expect(buildAgentPrompt(readConformanceText('graph-summary.txt'))).toBe(readConformanceText('agent-prompt.txt'))
  })
})

describe('decision conformance', () => {
  for (const c of readConformanceJson<{ name: string; raw: unknown; expected: unknown }[]>('decide-cases.json')) {
    it(c.name, () => {
      expect(parseDecision(c.raw)).toEqual(c.expected)
    })
  }
})

describe('steps conformance', () => {
  for (const c of readConformanceJson<StepsCase[]>('steps-cases.json')) {
    it(c.name, () => {
      const view = buildView(c.graph ? parseGraph(c.graph) : loadConformanceGraph(), { url: c.url })
      const page = view.graph.pages.find(p => p.path === c.page)
      if (!page) throw new Error(`fixture page ${c.page} is not in the view`)
      expect(navigateReply(view, { page, elementId: c.element })).toEqual({ type: 'navigate', ...c.expected })
    })
  }
})

type RespondCase = { name: string; graph?: unknown; url: string; query: string; manifest?: ActionManifest[]; decision: unknown; expected: Record<string, unknown> }

describe('respond conformance', () => {
  for (const c of readConformanceJson<RespondCase[]>('respond-cases.json')) {
    it(c.name, () => {
      const graph = c.graph ? parseGraph(c.graph) : loadConformanceGraph()
      const view = buildView(graph, { url: c.url })
      const context = { view, query: c.query, actions: runnableActions(view, c.manifest ?? []), fileActions: graph.actions }
      expect(respond(parseDecision(c.decision), context)).toEqual(c.expected)
    })
  }
})

type QueryCase = { name: string; body: { history?: unknown; actions?: unknown }; expected: { history: unknown[]; actions: unknown[] } }

describe('query conformance', () => {
  for (const c of readConformanceJson<QueryCase[]>('query-cases.json')) {
    it(c.name, () => {
      expect({ history: parseHistory(c.body.history), actions: parseManifest(c.body.actions) }).toEqual(c.expected)
    })
  }
})

describe('retrieve conformance', () => {
  for (const c of readConformanceJson<RetrieveCase[]>('retrieve-cases.json')) {
    it(c.name, () => {
      const graph = c.graph ? parseGraph(c.graph) : loadConformanceGraph()
      const view = buildView(graph, { url: c.url, allow: denying(c.deny) })
      const actions = runnableActions(view, c.manifest)
      expect(retrieveGraphSlice(view, actions, c.query)).toEqual(c.expected)
    })
  }
})
