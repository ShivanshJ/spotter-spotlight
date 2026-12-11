import { cutText, trimText } from './text'
import type { ActMode } from './types'

export const NOT_FOUND = "I couldn't find that in my map of this app, so I can't take you there."

const MAX_LABEL = 60
const MAX_MESSAGE = 240
const MAX_GOAL = 240
const MAX_SEARCH = 240

// `next` is what is left to do once the page is open; without it, opening the page ends the request.
// `message` is what the model says to the user as it acts; without one, the fixed text of the reply is used.
export type GoDecision = { type: 'go'; page: string; element?: string; next?: string; label?: string; message?: string }
export type DoDecision = { type: 'do'; action: string; args: Record<string, unknown>; label?: string; message?: string }
export type ActDecision = { type: 'act'; page: string; goal: string; mode: ActMode; label?: string; message?: string }
export type ChoiceDecision = GoDecision | DoDecision | ActDecision
export type Decision =
  | ChoiceDecision
  | { type: 'choose'; message: string; choices: ChoiceDecision[] }
  | { type: 'search'; query: string }
  | { type: 'say'; message: string }
  | { type: 'off_topic' }

type Raw = Record<string, unknown>

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return trimText(value) || undefined
}

function labelOf(raw: Raw): { label?: string } {
  const label = text(raw.label)
  return label ? { label: cutText(label, MAX_LABEL) } : {}
}

function messageOf(raw: Raw): { message?: string } {
  const message = text(raw.message)
  return message ? { message: cutText(message, MAX_MESSAGE) } : {}
}

function goOf(raw: Raw): GoDecision | undefined {
  const page = text(raw.page)
  if (!page) return undefined
  const element = text(raw.element)
  const next = text(raw.next)
  return { type: 'go', page, ...(element ? { element } : {}), ...(next ? { next: cutText(next, MAX_GOAL) } : {}), ...labelOf(raw), ...messageOf(raw) }
}

function doOf(raw: Raw): DoDecision | undefined {
  const action = text(raw.action)
  if (!action) return undefined
  const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args) ? (raw.args as Record<string, unknown>) : {}
  return { type: 'do', action, args, ...labelOf(raw), ...messageOf(raw) }
}

function actOf(raw: Raw): ActDecision | undefined {
  const page = text(raw.page)
  const goal = text(raw.goal)
  if (!page || !goal) return undefined
  const mode: ActMode = text(raw.mode) === 'locate' ? 'locate' : 'do'
  return { type: 'act', page, goal: cutText(goal, MAX_GOAL), mode, ...labelOf(raw), ...messageOf(raw) }
}

function sayOf(raw: Raw): Decision | undefined {
  const message = text(raw.message)
  return message ? { type: 'say', message } : undefined
}

function searchOf(raw: Raw): Decision | undefined {
  const query = text(raw.query)
  return query ? { type: 'search', query: cutText(query, MAX_SEARCH) } : undefined
}

function choiceOf(raw: unknown): ChoiceDecision | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Raw
  if (r.type === 'go') return goOf(r)
  if (r.type === 'do') return doOf(r)
  return r.type === 'act' ? actOf(r) : undefined
}

function chooseOf(raw: Raw): Decision {
  const choices = (Array.isArray(raw.choices) ? raw.choices : [])
    .map(choiceOf)
    .filter((choice): choice is ChoiceDecision => choice !== undefined)
  return { type: 'choose', message: text(raw.message) ?? 'Which one?', choices }
}

function inferredDecisionOf(raw: Raw): Decision | undefined {
  if (Array.isArray(raw.choices)) {
    return chooseOf({ ...raw, message: text(raw.message) ?? text(raw.choose) })
  }
  const say = text(raw.say)
  return say ? { type: 'say', message: say } : undefined
}

function decisionOf(raw: Raw): Decision | undefined {
  switch (raw.type) {
    case 'go': return goOf(raw)
    case 'do': return doOf(raw)
    case 'act': return actOf(raw)
    case 'choose': return chooseOf(raw)
    case 'search': return searchOf(raw)
    case 'say': return sayOf(raw)
    case 'off_topic': return { type: 'off_topic' }
    default: return inferredDecisionOf(raw)
  }
}

export function parseDecision(raw: unknown): Decision {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Raw) : {}
  return decisionOf(record) ?? { type: 'say', message: NOT_FOUND }
}
