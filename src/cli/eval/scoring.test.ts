import { describe, it, expect, vi } from 'vitest'
import { parseCsv, parseQuestions } from './questions'
import { runEval, score, summarize } from './scoring'
import { formatReport, reviewCsv, reviewPath } from './output'
import type { SpotterConfig } from '../../types'

const config: SpotterConfig = {
  version: '1',
  actions: [],
  mcpServers: [],
  routes: [
    { path: '/settings/billing', description: 'Billing', selectors: {}, actions: [{ name: 'change_plan', description: 'Change plan', selector: '#plan' }] },
    { path: '/projects', description: 'Projects', selectors: {} },
    { path: '/projects/:projectId/settings', description: 'This project settings', selectors: {} },
  ],
}

function fakeClient(answers: Record<string, object>) {
  return {
    chat: {
      completions: {
        create: vi.fn(async (req: { messages: { content: string }[] }) => {
          const answer = answers[req.messages[1].content] ?? { type: 'general' }
          return { choices: [{ message: { content: JSON.stringify(answer) } }] }
        }),
      },
    },
  }
}

describe('parsing questions', () => {
  it('reads CSV with quotes, commas and CRLF', () => {
    expect(parseCsv('query,expect\r\n"where, exactly ""is"" billing",/settings/billing\r\n')).toEqual([
      ['query', 'expect'],
      ['where, exactly "is" billing', '/settings/billing'],
    ])
  })

  it('reads CSV, JSONL and event logs into questions', () => {
    expect(parseQuestions('query,expect,action,url,review\nchange plan,/settings/billing,change_plan,,\nhi,,,,prefilled\n', 'q.csv')).toEqual([
      { query: 'change plan', expect: '/settings/billing', action: 'change_plan' },
      { query: 'hi', prefilled: true },
    ])
    const log = '{"type":"query","query":"billing","responseType":"navigate","url":"https://a.com/x"}\nnot json\n'
    expect(parseQuestions(log, 'events.ndjson')).toEqual([{ query: 'billing', url: 'https://a.com/x' }])
  })

  it('rejects a CSV without a query column', () => {
    expect(() => parseQuestions('text\nhello\n', 'q.csv')).toThrow(/query/)
  })
})

describe('score', () => {
  it('accepts the concrete path, the config pattern, or a pattern with other param names', () => {
    const got = { type: 'navigate' as const, path: '/projects/42/settings', routePath: '/projects/:projectId/settings' }
    expect(score({ query: 'q', expect: '/projects/42/settings' }, got).pageOk).toBe(true)
    expect(score({ query: 'q', expect: '/projects/:id/settings/' }, got).pageOk).toBe(true)
    expect(score({ query: 'q', expect: '/projects' }, got).pageOk).toBe(false)
  })

  it('scores declines and actions', () => {
    expect(score({ query: 'q', expect: 'none' }, { type: 'unhandled' }).pageOk).toBe(true)
    expect(score({ query: 'q', expect: 'none' }, { type: 'navigate', path: '/x' }).pageOk).toBe(false)
    expect(score({ query: 'q', action: 'change_plan' }, { type: 'navigate', path: '/settings/billing', actionName: 'change_plan' }).actionOk).toBe(true)
  })
})

describe('runEval', () => {
  const client = fakeClient({
    'change my plan': { type: 'navigate', routePath: '/settings/billing', actionName: 'change_plan' },
    'project settings': { type: 'navigate', routePath: '/projects/7/settings' },
    'wrong one': { type: 'navigate', routePath: '/projects' },
  })

  it('runs questions through the endpoint logic and summarizes', async () => {
    const rows = await runEval(config, [
      { query: 'change my plan', expect: '/settings/billing', action: 'change_plan' },
      { query: 'project settings', expect: '/projects/:projectId/settings', url: 'https://a.com/projects/7' },
      { query: 'wrong one', expect: '/settings/billing' },
      { query: 'tell me a joke', expect: 'none' },
      { query: 'unlabeled question' },
      { query: 'change my plan', expect: '/settings/billing', prefilled: true },
    ], { client })
    const summary = summarize(rows)
    expect(summary.page).toEqual({ correct: 2, total: 3 })
    expect(summary.action).toEqual({ correct: 1, total: 1 })
    expect(summary.declined).toEqual({ correct: 1, total: 1 })
    expect(summary.overall).toEqual({ correct: 3, total: 4 })
    expect(summary.unlabeled).toBe(1)
    expect(summary.prefilled).toBe(1)

    const report = formatReport(rows, summary, 'gpt-4o-mini')
    expect(report).toContain('Page')
    expect(report).toMatch(/"wrong one"\s+expected \/settings\/billing\s+got \/projects/)

    const review = reviewCsv(rows)
    expect(review).toContain('unlabeled question,none,,,prefilled')
    expect(review).toContain('change my plan,/settings/billing,change_plan,,\n')
  })

  it('stops at once when the model call fails', async () => {
    const failing = { chat: { completions: { create: vi.fn().mockRejectedValue(new Error('401 Incorrect API key')) } } }
    await expect(runEval(config, [{ query: 'a' }, { query: 'b' }], { client: failing })).rejects.toThrow(/401/)
    expect(failing.chat.completions.create).toHaveBeenCalledTimes(1)
  })
})

describe('reviewPath', () => {
  it('writes next to the input and does not stack suffixes', () => {
    expect(reviewPath('/x/questions.csv')).toBe('/x/questions.review.csv')
    expect(reviewPath('/x/questions.review.csv')).toBe('/x/questions.review.csv')
    expect(reviewPath('/x/events.ndjson')).toBe('/x/events.review.csv')
  })
})
