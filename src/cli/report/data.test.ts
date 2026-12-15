import { describe, it, expect } from 'vitest'
import { buildReport, readEvents } from './data'
import { renderReport } from './html'
import { parseGraph } from '../../graph/load'

const line = (e: object) => JSON.stringify({ type: 'query', url: 'https://app.com/home', ...e })

const log = [
  line({ query: 'Change my plan', responseType: 'navigate', routePath: '/settings/billing', element: 'plan_button', ts: '2026-11-24T10:00:00Z', latencyMs: 400 }),
  line({ query: 'billing', responseType: 'navigate', routePath: '/settings/billing', ts: '2026-11-25T10:00:00Z', latencyMs: 600 }),
  line({ query: 'export to <b>CSV</b>?', responseType: 'unhandled', ts: '2026-11-25T11:00:00Z', url: 'https://app.com/reports' }),
  line({ query: 'Export to <b>csv</b>', responseType: 'unhandled', ts: '2026-11-25T12:00:00Z' }),
  line({ query: 'x', responseType: 'unhandled', error: '401 Incorrect API key', ts: '2026-11-25T12:30:00Z' }),
  'not json',
  JSON.stringify({ type: 'flow_started' }),
  '',
].join('\n')

const graph = parseGraph({
  version: '1',
  pages: [
    { path: '/settings/billing', description: 'Billing' },
    { path: '/reports', description: 'Reports' },
    { path: '/paywall', description: 'Paywall', hidden: true },
  ],
})

describe('report', () => {
  it('reads events and counts unreadable lines', () => {
    const { events, skipped } = readEvents(log)
    expect(events).toHaveLength(5)
    expect(skipped).toBe(2)
  })

  it('groups unhandled questions and separates failures from misses', () => {
    const { events, skipped } = readEvents(log)
    const data = buildReport(events, skipped, graph)
    expect(data.total).toBe(5)
    expect(data.couldntHelp).toBe(2)
    expect(data.failed).toBe(1)
    expect(data.unhandled).toEqual([{ label: 'Export to <b>csv</b>', count: 2, detail: 'asked on /reports, /home' }])
    expect(data.destinations).toEqual([{ label: '/settings/billing', count: 2 }])
    expect(data.actions).toEqual([{ label: 'plan_button on /settings/billing', count: 1 }])
    expect(data.errors).toEqual([{ label: '401 Incorrect API key', count: 1 }])
    expect(data.days.map(d => d.label)).toEqual(['2026-11-24', '2026-11-25'])
    expect(data.latency).toEqual({ p50: 600, p95: 600, samples: 2 })
    expect(data.unreached).toEqual(['/reports'])
  })

  it('renders static, escaped HTML with no scripts', () => {
    const { events, skipped } = readEvents(log)
    const html = renderReport(buildReport(events, skipped, graph), { source: 'events.ndjson', generatedAt: '2026-11-26T09:00:00.000Z' })
    expect(html).toContain('<title>Spotter report</title>')
    expect(html).toContain('Export to &lt;b&gt;csv&lt;/b&gt;')
    expect(html).not.toContain('<b>csv</b>')
    expect(html).not.toMatch(/<script/i)
    expect(html).toContain('Pages nobody reached')
    expect(html).toContain('2 unreadable lines skipped')
  })

  it('counts run and offer events and credits a run to its action', () => {
    const { events } = readEvents([
      line({ query: 'dark mode', responseType: 'run', actionName: 'change_theme' }),
      line({ query: 'plans', responseType: 'offer', offered: [{ routePath: '/settings/billing' }] }),
    ].join('\n'))
    const data = buildReport(events)
    expect(data.byType).toMatchObject({ run: 1, offer: 1 })
    expect(data.actions).toEqual([{ label: 'change_theme', count: 1 }])
  })

  it('credits a confirm offer to its action', () => {
    const { events } = readEvents(line({ query: 'delete it', responseType: 'offer', offered: [{ actionName: 'delete_project' }] }))
    expect(buildReport(events).actions).toEqual([{ label: 'delete_project', count: 1 }])
  })

  it('counts notFound answers as unhandled, avoids double-counting tool follow-up rounds, and records tool failures', () => {
    const { events } = readEvents([
      line({ query: 'mine policies', responseType: 'answer', notFound: true, message: "I couldn't find that" }),
      line({ query: 'list repos', responseType: 'call', actionName: 'list_repos' }),
      line({
        query: 'list repos',
        responseType: 'answer',
        round: 2,
        toolResults: [{ action: 'list_repos', ok: false, status: 200, error: 'Expected JSON, got HTML' }],
      }),
    ].join('\n'))
    const data = buildReport(events)
    expect(data.total).toBe(2)
    expect(data.couldntHelp).toBe(1)
    expect(data.failed).toBe(1)
    expect(data.unhandled[0].label).toBe('mine policies')
    expect(data.errors).toEqual([{ label: 'tool list_repos: Expected JSON, got HTML', count: 1 }])
  })

  it('accepts type flow events without breaking query stats and counts flow failures', () => {
    const { events, skipped } = readEvents([
      line({ query: 'open rules', responseType: 'navigate', routePath: '/rules' }),
      JSON.stringify({
        type: 'flow',
        event: 'flow_step_failed',
        url: 'https://app.com/rules',
        stepIndex: 0,
        totalSteps: 1,
        selector: '#missing',
        reason: 'selector_not_found',
      }),
      JSON.stringify({
        type: 'flow',
        event: 'flow_completed',
        url: 'https://app.com/rules',
        stepIndex: 1,
        totalSteps: 1,
      }),
    ].join('\n'))
    expect(skipped).toBe(0)
    const data = buildReport(events, skipped)
    expect(data.total).toBe(1)
    expect(data.byType.navigate).toBe(1)
    expect(data.flowFailures).toBe(1)
  })

  it('ignores type dom_step lines without counting them as skipped malformed lines', () => {
    const { events, skipped } = readEvents([
      line({ query: 'switch to dark mode', responseType: 'act', routePath: '/rules' }),
      JSON.stringify({
        type: 'dom_step',
        url: 'https://app.com/rules',
        goal: 'Switch to dark mode',
        mode: 'do',
        step: 1,
        op: 'click',
        index: 3,
        latencyMs: 130,
        model: 'gpt-4o-mini',
        usage: { promptTokens: 210, completionTokens: 18 },
        ts: '2026-11-25T10:00:00Z',
      }),
      JSON.stringify({
        type: 'dom_step',
        url: 'https://app.com/rules',
        goal: 'Switch to dark mode',
        mode: 'do',
        step: 2,
        op: 'find',
        reply: { op: 'find', text: 'dark' },
        traceId: 'trace-1',
        turnId: 'turn-1',
        latencyMs: 80,
      }),
      JSON.stringify({
        type: 'dom_step',
        url: 'https://app.com/rules',
        goal: 'Switch to dark mode',
        mode: 'do',
        step: 3,
        op: 'done',
        message: 'Dark mode enabled.',
        latencyMs: 95,
      }),
    ].join('\n'))
    expect(skipped).toBe(0)
    const data = buildReport(events, skipped)
    expect(data.total).toBe(1)
    expect(data.byType.act).toBe(1)
    expect(data.failed).toBe(0)
    expect(data.skippedLines).toBe(0)
  })
})
