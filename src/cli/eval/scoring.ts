import { answerQuery } from '../../proxy/answer'
import { currentPathname } from '../../graph/paths'
import { mapLimit } from '../util'
import { isDecline, type Question } from './questions'
import type { ChatClient } from '../../proxy/llm-client'
import type { SpotterConfig } from '../../types'

export type Got = {
  type: 'navigate' | 'answer' | 'unhandled' | 'error'
  path?: string
  routePath?: string
  actionName?: string
  error?: string
}

export type EvalRow = Question & {
  got: Got
  pageOk?: boolean
  actionOk?: boolean
}

export type Score = { correct: number; total: number }

export type EvalSummary = {
  questions: number
  scored: number
  overall: Score
  page: Score
  action: Score
  declined: Score
  unhandledInScope: number
  unlabeled: number
  prefilled: number
  errors: number
}

function normalize(p: string): string {
  return currentPathname(p).replace(/\/:[^/]+/g, '/:')
}

function reachedExpectedPage(got: Got, expect: string): boolean {
  if (isDecline(expect)) return got.type === 'unhandled'
  return got.type === 'navigate' && [got.path, got.routePath].some(p => p !== undefined && normalize(p) === normalize(expect))
}

function pickedExpectedAction(got: Got, action: string): boolean {
  return isDecline(action) ? !got.actionName : got.actionName === action
}

export function score(question: Question, got: Got): Pick<EvalRow, 'pageOk' | 'actionOk'> {
  return {
    ...(question.expect ? { pageOk: reachedExpectedPage(got, question.expect) } : {}),
    ...(question.action ? { actionOk: pickedExpectedAction(got, question.action) } : {}),
  }
}

export type RunEvalOptions = {
  client: ChatClient
  model?: string
  concurrency?: number
}

async function ask(config: SpotterConfig, question: Question, options: RunEvalOptions): Promise<Got> {
  const { response, path, routePath, actionName, error } =
    await answerQuery(options.client, config, question.query, { url: question.url }, options.model)
  return { type: error ? 'error' : response.type, path, routePath, actionName, error }
}

export async function runEval(config: SpotterConfig, questions: Question[], options: RunEvalOptions): Promise<EvalRow[]> {
  if (questions.length === 0) return []
  const first = await ask(config, questions[0], options)
  if (first.error) throw new Error(`The model call failed: ${first.error}`)
  const rest = await mapLimit(questions.slice(1), options.concurrency ?? 6, q => ask(config, q, options))
  return [first, ...rest].map((got, i) => {
    const q = questions[i]
    return { ...q, got, ...(q.prefilled ? {} : score(q, got)) }
  })
}

function tally(rows: EvalRow[], pick: (r: EvalRow) => boolean | undefined): Score {
  const scored = rows.map(pick).filter((v): v is boolean => v !== undefined)
  return { correct: scored.filter(Boolean).length, total: scored.length }
}

export function summarize(rows: EvalRow[]): EvalSummary {
  const inScope = rows.filter(r => !r.prefilled && r.expect && !isDecline(r.expect))
  return {
    questions: rows.length,
    scored: rows.filter(r => r.pageOk !== undefined || r.actionOk !== undefined).length,
    overall: tally(rows, r => (r.pageOk === undefined && r.actionOk === undefined ? undefined : r.pageOk !== false && r.actionOk !== false)),
    page: tally(inScope, r => r.pageOk),
    action: tally(rows, r => r.actionOk),
    declined: tally(rows.filter(r => isDecline(r.expect)), r => r.pageOk),
    unhandledInScope: inScope.filter(r => r.got.type === 'unhandled').length,
    unlabeled: rows.filter(r => !r.prefilled && !r.expect && !r.action).length,
    prefilled: rows.filter(r => r.prefilled).length,
    errors: rows.filter(r => r.got.type === 'error').length,
  }
}
