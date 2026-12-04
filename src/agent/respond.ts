// From decision to response. Spec: "Responses" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
import { findBySelector, findElement, selectorOf, titleOf, type Located, type PageContext } from '../graph/lookup'
import { pressesElement, type GraphAction, type GraphElement, type Page, type Param } from '../graph/schema'
import { NOT_FOUND, type ChoiceDecision, type Decision, type DoDecision, type GoDecision } from './decide'
import type { ModelFailure } from './model'
import { pressTarget } from './actions'
import { navigateReply, pressContext, pressReply, type Fill, type PressTarget } from './steps'
import type { AgentResponse, FieldValue, NavigateReply, Offered, RunReply } from './types'
import { currentContext, currentPage, pageContext, pageOfPattern, type View } from './view'

export const OFF_TOPIC = 'I can help you find your way around this app and get things done in it.'
export const MODEL_FAILED = "I can't answer right now. Please try again in a moment."
// Capped after unknown choices are dropped, so a made-up page can't push out a real one.
const MAX_CHOICES = 4

export type RespondContext = { view: View; query: string; actions: GraphAction[]; fileActions: GraphAction[] }
export type Responded = { response: AgentResponse; routePath?: string; actionName?: string; element?: string; offered?: Offered[]; error?: string }

type Resolved = { reply: NavigateReply | RunReply; label: string; routePath?: string; action?: GraphAction; element?: string }
type Outcome = Resolved | { message: string } | null
type Target = { page: Page; element?: GraphElement }

const NUMBER_TEXT = /^-?\d+(\.\d+)?$/

function coerceBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 'true') return true
  return value === false || value === 'false' ? false : undefined
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  return typeof value === 'string' && NUMBER_TEXT.test(value) ? Number(value) : undefined
}

function coerce(param: Param, value: unknown): FieldValue | undefined {
  if (value === undefined || value === null || value === '' || typeof value === 'object') return undefined
  if (param.enum) return param.enum.find(option => String(option).toLowerCase() === String(value).toLowerCase())
  if (param.type === 'number') return coerceNumber(value)
  if (param.type === 'boolean') return coerceBoolean(value)
  return String(value)
}

function checkArgs(action: GraphAction, raw: Record<string, unknown>): { args: Record<string, FieldValue> } | { missing: string } {
  const args: Record<string, FieldValue> = {}
  for (const [name, param] of Object.entries(action.params ?? {})) {
    const value = coerce(param, raw[name])
    if (value !== undefined) args[name] = value
  }
  const missing = (action.required ?? []).find(name => args[name] === undefined)
  return missing ? { missing } : { args }
}

function answer(message: string): Responded {
  return { response: { type: 'answer', message } }
}

// The same control (by selector) on the user's own page is shown there instead of on another copy.
// Not a control that leads to another page, nor one its id would not find again on the page.
function inPlace(view: View, located: Located): Target | null {
  const current = currentPage(view)
  if (!current || located.element.to) return null
  const context = currentContext(view)
  const here = findBySelector(context, selectorOf(located.element)!)
  if (!here || here.element.to || findElement(context, here.element.id)?.element !== here.element) return null
  return { page: current, element: here.element }
}

function targetOf(view: View, page: Page, elementId?: string): Target {
  const located = elementId ? findElement(pageContext(view, page), elementId) : null
  if (!located) return { page }
  return inPlace(view, located) ?? { page, element: located.element }
}

function goTo(context: RespondContext, page: Page, elementId?: string): Resolved {
  const { page: target, element } = targetOf(context.view, page, elementId)
  const onPage = target.path === context.view.current.page.path
  return {
    reply: navigateReply(context.view, { page: target, elementId: element?.id }),
    label: onPage && element ? element.label : `Open ${titleOf(target)}`,
    routePath: context.view.patternOf.get(target.path) ?? target.path,
    ...(element ? { element: element.id } : {}),
  }
}

function withLabel(resolved: Resolved, label: string | undefined): Resolved {
  return label ? { ...resolved, label } : resolved
}

// The model's sentence replaces the fixed one on a navigate reply, unless it describes a control the map doesn't have.
function withMessage(resolved: Resolved, decision: ChoiceDecision): Resolved {
  const unknownControl = decision.type === 'go' && decision.element !== undefined && resolved.element === undefined
  if (!decision.message || unknownControl || resolved.reply.type !== 'navigate') return resolved
  return { ...resolved, reply: { ...resolved.reply, message: decision.message } }
}

function resolveGo(decision: GoDecision, context: RespondContext): Outcome {
  const page = context.view.graph.pages.find(p => p.path === decision.page)
  return page ? withMessage(withLabel(goTo(context, page, decision.element), decision.label), decision) : null
}

// An action the app has not implemented is shown where the graph says it lives.
function resolveWhereItLives(decision: DoDecision, context: RespondContext): Outcome {
  const file = context.fileActions.find(a => a.name === decision.action)
  const page = file?.page ? pageOfPattern(context.view, file.page) : undefined
  return page ? withMessage(withLabel(goTo(context, page, file?.element), decision.label), decision) : null
}

const ENDS_SENTENCE = /[.!?]$/

function sentence(text: string): string {
  return ENDS_SENTENCE.test(text) ? text : `${text}.`
}

// The page the press ends on, as written in the graph. None in place on a page outside the view.
function pressRoute(view: View, target: PressTarget): string | undefined {
  if (target.page) return view.patternOf.get(target.page.path) ?? target.page.path
  return currentPage(view) ? view.current.pattern : undefined
}

// A form action fills one field per checked arg, in params order, in the place its submit control is
// pressed from. A click action has no params, so it fills nothing. Null when a field is not there.
function fillsOf(context: PageContext, action: GraphAction, args: Record<string, FieldValue>): Fill[] | null {
  const fills: Fill[] = []
  for (const [name, value] of Object.entries(args)) {
    const param = action.params?.[name]
    const found = param?.element ? findElement(context, param.element) : null
    if (!found) return null
    fills.push({ element: found.element, value })
  }
  return fills
}

// Pressing the control is the whole action, after filling a form's fields with the checked args.
function resolvePress(action: GraphAction, args: Record<string, FieldValue>, context: RespondContext): Resolved | null {
  const { view } = context
  const target = pressTarget(view, action)
  const fills = target ? fillsOf(pressContext(view, target), action, args) : null
  if (!target || !fills) return null
  const routePath = pressRoute(view, target)
  return {
    reply: pressReply(view, { ...target, fills }, sentence(action.description)),
    label: action.description,
    ...(routePath ? { routePath } : {}),
    action,
    element: target.located.element.id,
  }
}

function resolveDo(decision: DoDecision, context: RespondContext): Outcome {
  const action = context.actions.find(a => a.name === decision.action)
  if (!action) return resolveWhereItLives(decision, context)
  const checked = checkArgs(action, decision.args)
  if ('missing' in checked) return { message: `What ${checked.missing} should I use?` }
  if (pressesElement(action)) {
    const pressed = resolvePress(action, checked.args, context)
    return pressed && withMessage(withLabel(pressed, decision.label), decision)
  }
  return { reply: { type: 'run', action: action.name, args: checked.args }, label: decision.label ?? action.description, action }
}

function resolve(decision: ChoiceDecision, context: RespondContext): Outcome {
  return decision.type === 'go' ? resolveGo(decision, context) : resolveDo(decision, context)
}

function metaOf(resolved: Resolved): Omit<Responded, 'response'> {
  const { routePath, element } = resolved
  const actionName = resolved.action?.name
  return Object.fromEntries(Object.entries({ routePath, actionName, element }).filter(([, v]) => v !== undefined))
}

function offeredOf(resolved: Resolved): Offered {
  return { ...(resolved.routePath ? { routePath: resolved.routePath } : {}), ...(resolved.action ? { actionName: resolved.action.name } : {}) }
}

function confirmOffer(action: GraphAction, reply: NavigateReply | RunReply): Responded {
  return {
    response: { type: 'offer', message: `${action.description}?`, choices: [{ label: 'Yes', reply }] },
    offered: [{ actionName: action.name }],
  }
}

// Picking a labelled choice is the consent, so only a lone decision asks first.
function single(decision: ChoiceDecision, context: RespondContext): Responded {
  const outcome = resolve(decision, context)
  if (!outcome) return answer(NOT_FOUND)
  if ('message' in outcome) return answer(outcome.message)
  if (outcome.action?.confirm) return confirmOffer(outcome.action, outcome.reply)
  return { response: outcome.reply, ...metaOf(outcome) }
}

// Two choices that do the same thing: the same page and control (pressed by the same action, or
// only reached), or the same action with the same args.
function replyKey(resolved: Resolved): string {
  const { reply } = resolved
  return reply.type === 'navigate'
    ? JSON.stringify(['navigate', reply.path, resolved.element ?? null, resolved.action?.name ?? null])
    : JSON.stringify(['run', reply.action, reply.args])
}

function withoutRepeats(resolved: Resolved[]): Resolved[] {
  const seen = new Set<string>()
  return resolved.filter(r => {
    const key = replyKey(r)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function choose(decision: Extract<Decision, { type: 'choose' }>, context: RespondContext): Responded {
  const outcomes = decision.choices
    .map(choice => resolve(choice, context))
    .filter((outcome): outcome is Resolved => outcome !== null && 'reply' in outcome)
  const resolved = withoutRepeats(outcomes).slice(0, MAX_CHOICES)
  if (resolved.length === 0) return answer(NOT_FOUND)
  return {
    response: { type: 'offer', message: decision.message, choices: resolved.map(r => ({ label: r.label, reply: r.reply })) },
    offered: resolved.map(offeredOf),
  }
}

export function respond(decision: Decision | ModelFailure, context: RespondContext): Responded {
  switch (decision.type) {
    case 'go':
    case 'do': return single(decision, context)
    case 'choose': return choose(decision, context)
    case 'say': return answer(decision.message)
    case 'off_topic': return { response: { type: 'unhandled', query: context.query, message: OFF_TOPIC } }
    case 'failed': return { response: { type: 'error', message: MODEL_FAILED }, error: decision.error }
  }
}
