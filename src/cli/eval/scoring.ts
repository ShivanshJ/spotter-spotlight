import { answerMessage } from '../../agent/answer'
import { currentPathname } from '../../graph/paths'
import { mapLimit } from '../util'
import { isDecline, type Question } from './questions'
import type { ChatClient } from '../../llm/client'
import type { Graph } from '../../graph/schema'
import type { AgentResponse, Offered } from '../../agent/types'

export type Got = {
  type: AgentResponse['type']
  path?: string
  routePath?: string
  actionName?: string
  element?: string
  offered?: Offered[]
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
  viaOffer: number
}

function normalize(p: string): string {
  return currentPathname(p).replace(/\/:[^/]+/g, '/:')
}

function hitPath(expect: string): (p: string | undefined) => boolean {
  return p => p !== undefined && normalize(p) === normalize(expect)
}

function reachedDirectly(got: Got, expect: string): boolean {
  const hit = hitPath(expect)
  return (got.type === 'navigate' || got.type === 'act') && (hit(got.path) || hit(got.routePath))
}

function offeredPage(got: Got, expect: string): boolean {
  return (got.offered ?? []).some(o => hitPath(expect)(o.routePath))
}

function reachedExpectedPage(got: Got, expect: string): boolean {
  if (isDecline(expect)) return got.type === 'unhandled' || got.type === 'answer'
  return reachedDirectly(got, expect) || offeredPage(got, expect)
}

function offeredAction(got: Got, action: string): boolean {
  return (got.offered ?? []).some(o => o.actionName === action)
}

function pickedExpectedAction(got: Got, action: string): boolean {
  if (isDecline(action)) return !got.actionName && !got.element && (got.offered ?? []).every(o => !o.actionName)
  return got.actionName === action || got.element === action || offeredAction(got, action)
}

// A confirm offer is a single choice that runs the action: the agent picked it, it only asks first.
function confirmedAction(got: Got): string | undefined {
  const offered = got.offered ?? []
  return got.type === 'offer' && offered.length === 1 && !offered[0].routePath ? offered[0].actionName : undefined
}

// A hit that counted only because the right answer was one of an offer's choices.
function onlyViaOffer(row: EvalRow): boolean {
  const { got, expect, action } = row
  const pageViaOffer = !!expect && !isDecline(expect) && row.pageOk === true && !reachedDirectly(got, expect)
  const actionViaOffer = !!action && !isDecline(action) && row.actionOk === true && ![got.actionName, got.element, confirmedAction(got)].includes(action)
  return pageViaOffer || actionViaOffer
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

async function ask(graph: Graph, question: Question, options: RunEvalOptions): Promise<Got> {
  const { response, path, routePath, actionName, element, offered, error } =
    await answerMessage(options.client, graph, { query: question.query, url: question.url, model: options.model })
  return { type: error ? 'error' : response.type, path, routePath, actionName, element, offered, error }
}

export async function runEval(graph: Graph, questions: Question[], options: RunEvalOptions): Promise<EvalRow[]> {
  if (questions.length === 0) return []
  const first = await ask(graph, questions[0], options)
  if (first.error) throw new Error(`The model call failed: ${first.error}`)
  const rest = await mapLimit(questions.slice(1), options.concurrency ?? 6, q => ask(graph, q, options))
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
    viaOffer: rows.filter(onlyViaOffer).length,
  }
}
