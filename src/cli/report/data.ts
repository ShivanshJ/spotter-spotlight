import fs from 'fs'
import { currentPathname } from '../../graph/paths'
import { listWithMore } from '../util'
import type { DomStepLogEvent, FlowLogEvent, QueryEvent, SpotterEvent } from '../../proxy/analytics'
import type { Graph } from '../../graph/schema'

export type Counted = { label: string; count: number; detail?: string }

export type ReportData = {
  total: number
  skippedLines: number
  from?: string
  to?: string
  byType: Record<QueryEvent['responseType'], number>
  couldntHelp: number
  failed: number
  flowFailures: number
  unhandled: Counted[]
  destinations: Counted[]
  actions: Counted[]
  errors: Counted[]
  days: Counted[]
  latency?: { p50: number; p95: number; samples: number }
  unreached?: string[]
}

const FLOW_EVENT_NAMES = new Set(['flow_started', 'flow_completed', 'flow_step_failed', 'flow_abandoned'])
const DOM_STEP_OPS = new Set(['click', 'input', 'select', 'scroll', 'find', 'highlight', 'done', 'fail'])

function isQueryEvent(e: Partial<SpotterEvent>): e is QueryEvent {
  return e.type === 'query' && typeof e.query === 'string' && typeof e.responseType === 'string'
}

function isFlowEvent(e: Partial<SpotterEvent>): e is FlowLogEvent {
  return e.type === 'flow' && typeof e.event === 'string' && FLOW_EVENT_NAMES.has(e.event) && typeof e.url === 'string'
}

function isDomStepEvent(e: Partial<SpotterEvent>): e is DomStepLogEvent {
  return e.type === 'dom_step' && typeof e.goal === 'string' && typeof e.op === 'string' && DOM_STEP_OPS.has(e.op) && typeof e.url === 'string'
}

export function readEvents(text: string): { events: SpotterEvent[]; skipped: number } {
  const events: SpotterEvent[] = []
  let skipped = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line) as Partial<SpotterEvent>
      if (e && (isQueryEvent(e) || isFlowEvent(e))) events.push(e)
      else if (e && isDomStepEvent(e)) continue
      else skipped++
    } catch {
      skipped++
    }
  }
  return { events, skipped }
}

function normalizeQuery(q: string): string {
  return q.toLowerCase().replace(/\s+/g, ' ').replace(/[?.!]+$/, '').trim()
}

type Grouping<T> = {
  keyOf: (item: T) => string | undefined
  labelOf?: (key: string, group: T[]) => string
  detailOf?: (group: T[]) => string | undefined
}

function countBy<T>(items: T[], { keyOf, labelOf = key => key, detailOf = () => undefined }: Grouping<T>): Counted[] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    if (key !== undefined) groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return [...groups]
    .map(([key, group]): Counted => {
      const detail = detailOf(group)
      return { label: labelOf(key, group), count: group.length, ...(detail ? { detail } : {}) }
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

function pagesAskedOn(events: QueryEvent[]): string | undefined {
  const pages = [...new Set(events.map(e => currentPathname(e.url)).filter(Boolean))]
  return pages.length ? `asked on ${listWithMore(pages, 3)}` : undefined
}

function unansweredQuestions(events: QueryEvent[]): Counted[] {
  return countBy(events, { keyOf: e => normalizeQuery(e.query), labelOf: (_, group) => group[group.length - 1].query, detailOf: pagesAskedOn })
}

function latencyOf(events: QueryEvent[]): ReportData['latency'] {
  const sorted = events.map(e => e.latencyMs).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b)
  return sorted.length ? { p50: percentile(sorted, 50), p95: percentile(sorted, 95), samples: sorted.length } : undefined
}

// A run, call or confirm offer reaches its action; a revealed control counts on its page.
function actionReached(e: QueryEvent): string | undefined {
  if (e.responseType === 'run' || e.responseType === 'call') return e.actionName
  if (e.responseType === 'offer' && e.offered?.length === 1 && !e.offered[0].routePath) return e.offered[0].actionName
  return e.element && e.routePath ? `${e.element} on ${e.routePath}` : undefined
}

function errorLabels(events: QueryEvent[]): string[] {
  const labels: string[] = []
  for (const event of events) {
    if (event.error) labels.push(event.error)
    for (const result of event.toolResults ?? []) {
      if (!result.ok) labels.push(`tool ${result.action}: ${result.error ?? `HTTP ${result.status}`}`)
    }
  }
  return labels
}

export function buildReport(events: SpotterEvent[], skippedLines = 0, graph?: Graph): ReportData {
  const queries = events.filter((e): e is QueryEvent => e.type === 'query')
  const flowFailures = events.filter((e): e is FlowLogEvent => e.type === 'flow' && e.event === 'flow_step_failed').length
  const byType = { navigate: 0, run: 0, call: 0, act: 0, offer: 0, answer: 0, unhandled: 0, error: 0 }
  for (const e of queries) if (e.responseType in byType) byType[e.responseType]++
  const times = queries.map(e => e.ts).filter((t): t is string => !!t).sort()
  const unanswered = queries.filter(e => (e.responseType === 'unhandled' || e.notFound === true) && !e.error)
  const reached = new Set(queries.map(e => e.routePath))
  const total = queries.filter(e => !(e.round && e.round > 1)).length
  const errors = countBy(errorLabels(queries), { keyOf: label => label })
  const failed = queries.filter(e => e.responseType === 'error' || !!e.error || (e.toolResults ?? []).some(r => !r.ok)).length
  return {
    total,
    skippedLines,
    from: times[0],
    to: times[times.length - 1],
    byType,
    couldntHelp: unanswered.length,
    failed,
    flowFailures,
    unhandled: unansweredQuestions(unanswered),
    destinations: countBy(queries, { keyOf: e => e.routePath }),
    actions: countBy(queries, { keyOf: actionReached }),
    errors,
    days: countBy(queries, { keyOf: e => e.ts?.slice(0, 10) }).sort((a, b) => a.label.localeCompare(b.label)),
    latency: latencyOf(queries),
    unreached: graph?.pages.filter(p => p.hidden !== true && !reached.has(p.path)).map(p => p.path),
  }
}

export function readLog(file: string): { events: SpotterEvent[]; skipped: number } {
  if (!fs.existsSync(file)) throw new Error(`${file} not found`)
  return readEvents(fs.readFileSync(file, 'utf-8'))
}
