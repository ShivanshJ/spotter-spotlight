import { describe, it, expect, vi } from 'vitest'
import { parseCsv, parseQuestions } from './questions'
import { runEval, score, summarize } from './scoring'
import { formatReport, reviewCsv, reviewPath } from './output'
import { parseGraph } from '../../graph/load'

const graph = parseGraph({
  version: '1',
  pages: [
    { path: '/settings/billing', description: 'Billing', elements: [{ id: 'change_plan', label: 'Change plan', role: 'button' }] },
    { path: '/projects', description: 'Projects' },
    { path: '/projects/:projectId/settings', description: 'This project settings' },
  ],
})

function fakeClient(answers: Record<string, object>) {
  return {
    chat: {
      completions: {
        create: vi.fn(async (req: { messages: { content: string }[] }) => {
          const answer = answers[req.messages[1].content] ?? { type: 'off_topic' }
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
  it('accepts the concrete path, the graph pattern, or a pattern with other param names', () => {
    const got = { type: 'navigate' as const, path: '/projects/42/settings', routePath: '/projects/:projectId/settings' }
    expect(score({ query: 'q', expect: '/projects/42/settings' }, got).pageOk).toBe(true)
    expect(score({ query: 'q', expect: '/projects/:id/settings/' }, got).pageOk).toBe(true)
    expect(score({ query: 'q', expect: '/projects' }, got).pageOk).toBe(false)
  })

  it('accepts an unhandled or an answer as a decline', () => {
    expect(score({ query: 'q', expect: 'none' }, { type: 'unhandled' }).pageOk).toBe(true)
    expect(score({ query: 'q', expect: 'none' }, { type: 'answer' }).pageOk).toBe(true)
    expect(score({ query: 'q', expect: 'none' }, { type: 'navigate', path: '/x' }).pageOk).toBe(false)
  })

  it('matches an action by the run, the revealed element or an offered choice', () => {
    expect(score({ query: 'q', action: 'change_plan' }, { type: 'run', actionName: 'change_plan' }).actionOk).toBe(true)
    expect(score({ query: 'q', action: 'change_plan' }, { type: 'navigate', path: '/settings/billing', element: 'change_plan' }).actionOk).toBe(true)
    expect(score({ query: 'q', action: 'change_plan' }, { type: 'offer', offered: [{ actionName: 'change_plan' }] }).actionOk).toBe(true)
  })

  it('counts a navigate that reveals no control as a decline on the action column', () => {
    expect(score({ query: 'q', action: 'none' }, { type: 'navigate', path: '/settings/billing', routePath: '/settings/billing' }).actionOk).toBe(true)
  })

  it('fails a declined action when anything was offered to run', () => {
    expect(score({ query: 'q', action: 'none' }, { type: 'offer', offered: [{ actionName: 'x' }] }).actionOk).toBe(false)
  })

  it('accepts a page that was one of the offered choices', () => {
    expect(score({ query: 'q', expect: '/projects' }, { type: 'offer', offered: [{ routePath: '/projects' }] }).pageOk).toBe(true)
  })

  it('scores act replies against concrete path and route pattern just like navigate', () => {
    const got = { type: 'act' as const, path: '/projects/42/settings', routePath: '/projects/:projectId/settings' }
    expect(score({ query: 'q', expect: '/projects/42/settings' }, got).pageOk).toBe(true)
    expect(score({ query: 'q', expect: '/projects/:id/settings' }, got).pageOk).toBe(true)
    expect(score({ query: 'q', expect: '/projects' }, got).pageOk).toBe(false)
    expect(score({ query: 'q', expect: 'none' }, got).pageOk).toBe(false)
  })
})

describe('summarize', () => {
  it('counts a confirm offer of the expected action as a direct hit', () => {
    const question = { query: 'q', action: 'change_plan' }
    const got = { type: 'offer' as const, offered: [{ actionName: 'change_plan' }] }
    expect(summarize([{ ...question, got, ...score(question, got) }]).viaOffer).toBe(0)
  })

  it('counts an action picked from several choices as via offer', () => {
    const question = { query: 'q', action: 'change_plan' }
    const got = { type: 'offer' as const, offered: [{ actionName: 'change_plan' }, { routePath: '/projects' }] }
    expect(summarize([{ ...question, got, ...score(question, got) }]).viaOffer).toBe(1)
  })
})

describe('runEval', () => {
  const client = fakeClient({
    'change my plan': { type: 'go', page: '/settings/billing', element: 'change_plan' },
    'project settings': { type: 'go', page: '/projects/7/settings' },
    'wrong one': { type: 'go', page: '/projects' },
    'plans': { type: 'choose', message: 'Which?', choices: [{ type: 'go', page: '/projects' }, { type: 'go', page: '/settings/billing' }] },
  })

  it('runs questions through the endpoint logic and summarizes', async () => {
    const rows = await runEval(graph, [
      { query: 'change my plan', expect: '/settings/billing', action: 'change_plan' },
      { query: 'project settings', expect: '/projects/:projectId/settings', url: 'https://a.com/projects/7' },
      { query: 'wrong one', expect: '/settings/billing' },
      { query: 'tell me a joke', expect: 'none' },
      { query: 'unlabeled question' },
      { query: 'change my plan', expect: '/settings/billing', prefilled: true },
      { query: 'plans', expect: '/settings/billing' },
    ], { client })
    const summary = summarize(rows)
    expect(summary.page).toEqual({ correct: 3, total: 4 })
    expect(summary.viaOffer).toBe(1)
    expect(summary.action).toEqual({ correct: 1, total: 1 })
    expect(summary.declined).toEqual({ correct: 1, total: 1 })
    expect(summary.overall).toEqual({ correct: 4, total: 5 })
    expect(summary.unlabeled).toBe(1)
    expect(summary.prefilled).toBe(1)

    const report = formatReport(rows, summary, 'gpt-4o-mini')
    expect(report).toContain('Page')
    expect(report).toContain('Offered as a choice: 1')
    expect(report).toMatch(/"wrong one"\s+expected \/settings\/billing\s+got \/projects/)

    const review = reviewCsv(rows)
    expect(review).toContain('unlabeled question,none,,,prefilled')
    expect(review).toContain('change my plan,/settings/billing,change_plan,,\n')
  })

  it('stops at once when the model call fails', async () => {
    const failing = { chat: { completions: { create: vi.fn().mockRejectedValue(new Error('401 Incorrect API key')) } } }
    await expect(runEval(graph, [{ query: 'a' }, { query: 'b' }], { client: failing })).rejects.toThrow(/401/)
    expect(failing.chat.completions.create).toHaveBeenCalledTimes(1)
  })

  it('scores act replies and formats act misses and review CSV paths', async () => {
    const actClient = fakeClient({
      'switch theme': { type: 'act', page: '/settings/billing', goal: 'Toggle dark mode', mode: 'do' },
      'wrong act': { type: 'act', page: '/projects', goal: 'Create item', mode: 'do' },
      'unlabeled act': { type: 'act', page: '/projects/7/settings', goal: 'Rename project', mode: 'do' },
    })
    const rows = await runEval(graph, [
      { query: 'switch theme', expect: '/settings/billing' },
      { query: 'wrong act', expect: '/settings/billing' },
      { query: 'unlabeled act', url: 'https://a.com/projects/7' },
    ], { client: actClient })

    const summary = summarize(rows)
    expect(summary.page).toEqual({ correct: 1, total: 2 })
    expect(rows[2].got).toMatchObject({ type: 'act', path: '/projects/7/settings', routePath: '/projects/:projectId/settings' })

    const report = formatReport(rows, summary, 'gpt-4o-mini')
    expect(report).toMatch(/"wrong act"\s+expected \/settings\/billing\s+got act \/projects/)

    const review = reviewCsv(rows)
    expect(review).toContain('unlabeled act,/projects/7/settings,,https://a.com/projects/7,prefilled')
  })
})

describe('reviewPath', () => {
  it('writes next to the input and does not stack suffixes', () => {
    expect(reviewPath('/x/questions.csv')).toBe('/x/questions.review.csv')
    expect(reviewPath('/x/questions.review.csv')).toBe('/x/questions.review.csv')
    expect(reviewPath('/x/events.ndjson')).toBe('/x/events.review.csv')
  })
})
