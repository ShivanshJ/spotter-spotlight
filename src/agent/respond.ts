// From decision to response. Spec: "Responses" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
import { PATH } from '../graph/ids'
import { findBySelector, findElement, selectorOf, surfacesOn, titleOf, type Located, type PageContext } from '../graph/lookup'
import { bestMatch } from '../graph/paths'
import { isReadOnlyAction, isRequestAction, pressesElement, type ActionRequest, type GraphAction, type GraphElement, type Page, type Param } from '../graph/schema'
import { NOT_FOUND, type ActDecision, type ChoiceDecision, type Decision, type DoDecision, type GoDecision } from './decide'
import type { ModelFailure } from './model'
import { pressTarget } from './actions'
import { breadcrumb, navigateReply, pressContext, pressReply, type Fill, type PressTarget } from './steps'
import { cutText, ensureSentence, inline } from './text'
import { MAX_TOOL_ROUNDS, type ActReply, type AgentResponse, type CallReply, type CallRequest, type FieldValue, type NavigateReply, type Offered, type RunReply, type ToolObservation } from './types'
import { currentContext, currentPage, pageContext, pageOfPattern, type View } from './view'

export const OFF_TOPIC = 'I can help you find your way around this app and get things done in it.'
export const MODEL_FAILED = "I can't answer right now. Please try again in a moment."
export const MODEL_TIMED_OUT = 'The AI request timed out. Please try again.'
const TOOL_LIMIT = 'I reached the maximum number of lookups for one question. Please try a more specific request.'
const MAX_ERROR_MESSAGE_CHARS = 200
const SECRET_PATTERN = /\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S+)\b/gi
// Capped after unknown choices are dropped, so a made-up page can't push out a real one.
const MAX_CHOICES = 4
const URL_PARAM = /\{([^}]+)\}/g
const NUMBER_TEXT = /^-?\d+(\.\d+)?$/

export type RespondContext = {
  view: View
  query: string
  actions: GraphAction[]
  fileActions: GraphAction[]
  observations?: ToolObservation[]
}
export type Responded = { response: AgentResponse; routePath?: string; actionName?: string; element?: string; offered?: Offered[]; error?: string }

type Resolved = { reply: NavigateReply | RunReply | CallReply | ActReply; label: string; routePath?: string; action?: GraphAction; element?: string }
type Outcome = Resolved | { message: string } | null
type Target = { page: Page; element?: GraphElement; lookupId?: string }

export function formatModelError(failure: ModelFailure): string {
  if (failure.timedOut) return MODEL_TIMED_OUT
  const cleaned = cutText(inline(failure.error.replace(SECRET_PATTERN, '[redacted]')), MAX_ERROR_MESSAGE_CHARS)
  if (!cleaned) return MODEL_FAILED
  if (failure.status !== undefined) {
    const stripped = cleaned.replace(new RegExp(`^${failure.status}\\s*[:\\-]?\\s*`), '')
    return stripped ? `AI request failed (${failure.status}): ${stripped}` : `AI request failed (${failure.status}).`
  }
  return `AI request failed: ${cleaned}`
}

export function respond(decision: Decision | ModelFailure, context: RespondContext): Responded {
  switch (decision.type) {
    case 'go':
    case 'do':
    case 'act': return single(decision, context)
    case 'choose': return choose(decision, context)
    case 'say': return answer(decision.message)
    case 'search': return answer(NOT_FOUND)
    case 'off_topic': return { response: { type: 'unhandled', query: context.query, message: OFF_TOPIC } }
    case 'failed': return { response: { type: 'error', message: formatModelError(decision) }, error: decision.error }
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

function choose(decision: Extract<Decision, { type: 'choose' }>, context: RespondContext): Responded {
  const outcomes = decision.choices.map(choice => resolve(choice, context))
  const resolved = withoutRepeats(
    outcomes.filter((outcome): outcome is Resolved => outcome !== null && 'reply' in outcome),
  ).slice(0, MAX_CHOICES)
  if (resolved.length > 0) {
    return {
      response: { type: 'offer', message: decision.message, choices: resolved.map(r => ({ label: r.label, reply: r.reply })) },
      offered: resolved.map(offeredOf),
    }
  }
  const missing = outcomes.find((outcome): outcome is { message: string } => outcome !== null && 'message' in outcome)
  if (missing) {
    return answer(decision.message && decision.message !== 'Which one?' ? decision.message : missing.message)
  }
  return answer(NOT_FOUND)
}

function answer(message: string): Responded {
  return { response: { type: 'answer', message } }
}

function confirmOffer(action: GraphAction, reply: NavigateReply | RunReply | CallReply | ActReply): Responded {
  return {
    response: { type: 'offer', message: `${action.description}?`, choices: [{ label: 'Yes', reply }] },
    offered: [{ actionName: action.name }],
  }
}

function metaOf(resolved: Resolved): Omit<Responded, 'response'> {
  const { routePath, element } = resolved
  const actionName = resolved.action?.name
  return Object.fromEntries(Object.entries({ routePath, actionName, element }).filter(([, v]) => v !== undefined))
}

function offeredOf(resolved: Resolved): Offered {
  return { ...(resolved.routePath ? { routePath: resolved.routePath } : {}), ...(resolved.action ? { actionName: resolved.action.name } : {}) }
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

// Two choices that do the same thing: the same page and control (pressed by the same action, or
// only reached), or the same action with the same args.
function replyKey(resolved: Resolved): string {
  const { reply } = resolved
  if (reply.type === 'navigate') {
    return JSON.stringify(['navigate', reply.path, resolved.element ?? null, resolved.action?.name ?? null])
  }
  if (reply.type === 'call') {
    return JSON.stringify(['call', reply.calls.map(c => [c.action, c.args])])
  }
  if (reply.type === 'act') {
    return JSON.stringify(['act', reply.path, reply.mode, reply.goal.toLowerCase()])
  }
  return JSON.stringify(['run', reply.action, reply.args])
}

function resolve(decision: ChoiceDecision, context: RespondContext): Outcome {
  if (decision.type === 'go') return resolveGo(decision, context)
  if (decision.type === 'do') return resolveDo(decision, context)
  return resolveAct(decision, context)
}

function resolveAct(decision: ActDecision, context: RespondContext): Outcome {
  const page = context.view.graph.pages.find(p => p.path === decision.page)
  const dynamic = page ? null : dynamicTarget(context.view, decision.page)
  const target = page ?? dynamic?.page
  if (!target) return null
  const routePath = dynamic ? dynamic.pattern : (context.view.patternOf.get(target.path) ?? target.path)
  const reply: ActReply = {
    type: 'act',
    path: target.path,
    goal: decision.goal,
    mode: decision.mode,
    message: decision.message ?? sentence(decision.goal),
    breadcrumb: breadcrumb(context.view, target),
  }
  return { reply, label: decision.label ?? decision.goal, routePath }
}

function resolveGo(decision: GoDecision, context: RespondContext): Outcome {
  const page = context.view.graph.pages.find(p => p.path === decision.page)
  if (page) return withNext(withMessage(withLabel(goTo(context, page, decision.element), decision.label), decision), decision.next)
  const dynamic = dynamicTarget(context.view, decision.page)
  if (!dynamic) return null
  const resolved = { ...goTo(context, dynamic.page, decision.element), routePath: dynamic.pattern }
  return withNext(withMessage(withLabel(resolved, decision.label), decision), decision.next)
}

function resolveDo(decision: DoDecision, context: RespondContext): Outcome {
  const action = context.actions.find(a => a.name === decision.action)
  if (!action) return resolveWhereItLives(decision, context)
  if (isRequestAction(action)) return resolveRequest(decision, action, context)
  const checked = checkArgs(action, decision.args)
  if ('missing' in checked) return { message: `What ${checked.missing} should I use?` }
  if (pressesElement(action)) {
    const pressed = resolvePress(action, checked.args, context)
    return pressed && withMessage(withLabel(pressed, decision.label), decision)
  }
  return { reply: { type: 'run', action: action.name, args: checked.args }, label: decision.label ?? action.description, action }
}

// An action the app has not implemented is shown where the graph says it lives.
// When the model names an on-page control id as a `do` action (not in actions at all, no args),
// point at that control instead of returning NOT_FOUND (highlighting, never blindly pressing).
function resolveWhereItLives(decision: DoDecision, context: RespondContext): Outcome {
  const file = context.fileActions.find(a => a.name === decision.action)
  if (file) {
    const page = file.page ? pageOfPattern(context.view, file.page) : undefined
    return page ? withMessage(withLabel(goTo(context, page, file.element), decision.label), decision) : null
  }
  if (Object.keys(decision.args).length > 0) return null
  const current = currentPage(context.view)
  const located = current ? findElement(currentContext(context.view), decision.action) : null
  return current && located ? withMessage(withLabel(goTo(context, current, located.element.id), decision.label), decision) : null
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

function resolveRequest(
  decision: DoDecision,
  action: GraphAction,
  context: RespondContext,
): Outcome {
  if ((context.observations?.length ?? 0) >= MAX_TOOL_ROUNDS) return { message: TOOL_LIMIT }
  const checked = checkArgs(action, decision.args)
  if ('missing' in checked) return { message: `What ${checked.missing} should I use?` }
  const built = buildRequestUrl(action, checked.args)
  if (!built) return null
  if ('missing' in built) return { message: `What ${built.missing} should I use?` }
  const req = action.request!
  const body = buildRequestBody(action, checked.args, built.used)
  const callId = `call_${(context.observations?.length ?? 0) + 1}`
  const call: CallRequest = {
    id: callId,
    action: action.name,
    args: checked.args,
    method: req.method,
    url: built.url,
    ...(body ? { body } : {}),
    ...(req.headers ? { headers: req.headers } : {}),
    readOnly: isReadOnlyAction(action),
    ...(req.after ? { after: req.after } : {}),
    ...(decision.message ? { message: decision.message } : {}),
  }
  const reply: CallReply = { type: 'call', calls: [call], ...(decision.message ? { message: decision.message } : {}) }
  return { reply, label: decision.label ?? action.description, action }
}

function goTo(context: RespondContext, page: Page, elementId?: string): Resolved {
  const { page: target, element, lookupId } = targetOf(context.view, page, elementId)
  const onPage = target.path === context.view.current.page.path
  return {
    reply: navigateReply(context.view, { page: target, elementId: lookupId ?? element?.id }),
    label: onPage && element ? element.label : `Open ${titleOf(target)}`,
    routePath: context.view.patternOf.get(target.path) ?? target.path,
    ...(element ? { element: element.id } : {}),
  }
}

function targetOf(view: View, page: Page, elementId?: string): Target {
  const context = pageContext(view, page)
  const located = elementId ? (findElement(context, elementId) ?? surfaceFallback(context, elementId)) : null
  if (!located) return { page }
  const qualified = elementId !== undefined && elementId.includes('.')
  if (qualified && page.path === view.current.page.path) {
    return { page, element: located.element, lookupId: elementId }
  }
  return inPlace(view, located) ?? { page, element: located.element, ...(qualified ? { lookupId: elementId } : {}) }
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

// When a model returns a surface id instead of a control id, resolve it if that surface holds a single locatable control.
function surfaceFallback(context: PageContext, id: string): Located | null {
  const surface = surfacesOn(context).find(s => s.id === id)
  if (!surface) return null
  const locatable = surface.elements.filter(e => selectorOf(e) !== undefined)
  return locatable.length === 1 ? { element: locatable[0], surface } : null
}

// A concrete path like /projects/proj_99 discovered via a read API can match an allowed dynamic route (/projects/:projectId).
function dynamicTarget(view: View, path: string): { page: Page; pattern: string } | null {
  if (!PATH.test(path) || view.staticPaths.has(path) || view.dynamicPages.length === 0) return null
  const match = bestMatch(view.dynamicPages.map(p => p.path), path)
  const matched = match ? view.dynamicPages.find(p => p.path === match.pattern) : undefined
  if (!matched) return null
  const page: Page = { ...matched, path }
  delete page.parent
  return { page, pattern: matched.path }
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

function withNext(resolved: Resolved, next: string | undefined): Resolved {
  if (!next || resolved.reply.type !== 'navigate') return resolved
  return { ...resolved, reply: { ...resolved.reply, next } }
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

function sentence(text: string): string {
  return ensureSentence(text)
}

// Builds a concrete relative URL from a template like `/api/projects/{project_id}`, rejecting traversal segments.
function buildRequestUrl(
  action: GraphAction,
  args: Record<string, FieldValue>,
): { url: string; used: Set<string> } | { missing: string } | null {
  const req = action.request!
  const substituted = substitutePathParams(req.url, args)
  if (!substituted || 'missing' in substituted) return substituted
  return appendQueryParams(req, args, substituted)
}

function substitutePathParams(
  template: string,
  args: Record<string, FieldValue>,
): { path: string; used: Set<string> } | { missing: string } | null {
  const used = new Set<string>()
  let invalid = false
  let missing: string | undefined
  const path = template.replace(URL_PARAM, (_, name: string) => {
    const val = args[name]
    if (val === undefined) {
      missing ??= name
      return ''
    }
    const text = String(val)
    if (text === '.' || text === '..') invalid = true
    used.add(name)
    return encodeURIComponent(text)
  })
  if (missing) return { missing }
  if (invalid) return null
  return { path, used }
}

function appendQueryParams(
  req: ActionRequest,
  args: Record<string, FieldValue>,
  base: { path: string; used: Set<string> },
): { url: string; used: Set<string> } {
  const used = new Set(base.used)
  const queryEntries: [string, string][] = []
  for (const [key, param] of Object.entries(req.query ?? {})) {
    if (args[param] === undefined) continue
    queryEntries.push([key, String(args[param])])
    used.add(param)
  }
  if (req.method === 'GET' || req.method === 'DELETE') {
    for (const [param, value] of Object.entries(args)) {
      if (used.has(param)) continue
      queryEntries.push([param, String(value)])
      used.add(param)
    }
  }
  if (queryEntries.length === 0) return { url: base.path, used }
  const sep = base.path.includes('?') ? '&' : '?'
  return { url: `${base.path}${sep}${new URLSearchParams(queryEntries).toString()}`, used }
}

function buildRequestBody(
  action: GraphAction,
  args: Record<string, FieldValue>,
  used: Set<string>,
): Record<string, unknown> | undefined {
  const req = action.request!
  if (req.method === 'GET' || req.method === 'DELETE') return undefined
  const body: Record<string, unknown> = { ...(req.staticBody ?? {}) }
  if (req.body) {
    for (const [key, param] of Object.entries(req.body)) {
      if (args[param] !== undefined) body[key] = args[param]
    }
  } else {
    for (const [param, value] of Object.entries(args)) {
      if (!used.has(param)) body[param] = value
    }
  }
  return Object.keys(body).length > 0 ? body : undefined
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

function coerce(param: Param, value: unknown): FieldValue | undefined {
  if (value === undefined || value === null || value === '' || typeof value === 'object') return undefined
  if (param.enum) return param.enum.find(option => String(option).toLowerCase() === String(value).toLowerCase())
  if (param.type === 'number') return coerceNumber(value)
  if (param.type === 'boolean') return coerceBoolean(value)
  return String(value)
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  return typeof value === 'string' && NUMBER_TEXT.test(value) ? Number(value) : undefined
}

function coerceBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 'true') return true
  return value === false || value === 'false' ? false : undefined
}
