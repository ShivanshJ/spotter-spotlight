// The whole agent turn: view, summary, prompt, model call and response.
import { DEFAULT_MODEL, type ChatClient, type TokenUsage } from '../llm/client'
import { GraphActionSchema, type Graph, type Page } from '../graph/schema'
import { runnableActions } from './actions'
import type { Decision } from './decide'
import { askAgentDetailed } from './model'
import { buildAgentPrompt } from './prompt'
import { respond, type Responded } from './respond'
import { formatGraphSlice, retrieveGraphSlice, type GraphSlice } from './retrieve'
import { hasTruncatedControls, shouldUseCompactSummary, summarizeCompactView, summarizeView } from './summary'
import { cutText } from './text'
import { MAX_TOOL_ROUNDS, MAX_TURNS, type ActionManifest, type ToolObservation, type Turn } from './types'
import { buildView, type View } from './view'

const MAX_TURN_CHARS = 2000
const MAX_OBSERVATION_CHARS = 16_000
const MAX_CALL_ID_CHARS = 64
const MAX_ACTION_NAME_CHARS = 100
const MAX_OBSERVATION_ERROR_CHARS = 500
const TRUNCATED_SUFFIX = '...(truncated)'
// A page can register anything; these keep its manifest from crowding the prompt.
const MAX_ACTIONS = 50
const MAX_ACTION_DESCRIPTION = 300
const MAX_PARAM_DESCRIPTION = 200
// strip(): the browser may send anything; only these fields reach the prompt.
const ManifestSchema = GraphActionSchema.pick({ name: true, description: true, params: true, required: true, confirm: true }).strip()

export type AgentInput = {
  query: string
  url?: string
  history?: Turn[]
  actions?: ActionManifest[]
  observations?: ToolObservation[]
  allow?: (page: Page) => boolean
  model?: string
  timeoutMs?: number
}
export type AgentAnswer = Responded & {
  path?: string
  latencyMs: number
  model: string
  usage?: TokenUsage
  decision?: Decision
}

export async function answerMessage(client: ChatClient, graph: Graph, input: AgentInput): Promise<AgentAnswer> {
  const started = Date.now()
  const model = input.model ?? DEFAULT_MODEL
  const view = buildView(graph, { url: input.url, allow: input.allow })
  const actions = runnableActions(view, input.actions)
  const history = input.history ?? []
  const observations = input.observations ?? []
  const compact = shouldUseCompactSummary(view)
  const baseSummary = compact ? summarizeCompactView(view, actions) : summarizeView(view, actions)
  const context = compact || hasTruncatedControls(view)
    ? formatGraphSlice(retrieveSliceForTurn(view, actions, { query: input.query, history }))
    : ''
  const { decision, usage } = await askAgentDetailed(client, {
    model,
    system: buildAgentPrompt(baseSummary),
    history,
    message: input.query,
    ...(context ? { context } : {}),
    observations,
    timeoutMs: input.timeoutMs,
  })
  const result = respond(decision, { view, query: input.query, actions, fileActions: graph.actions, observations })
  const path = result.response.type === 'navigate' || result.response.type === 'act' ? { path: result.response.path } : {}
  return {
    ...result,
    ...path,
    latencyMs: Date.now() - started,
    model,
    ...(usage ? { usage } : {}),
    ...(decision.type !== 'failed' ? { decision } : {}),
  }
}

// Fall back to the previous user turn when a short follow-up ("yes do that") has no lexical hits.
function retrieveSliceForTurn(
  view: View,
  actions: ReturnType<typeof runnableActions>,
  turn: { query: string; history: Turn[] },
): GraphSlice {
  const direct = retrieveGraphSlice(view, actions, turn.query)
  if (direct.matches.length > 0 || direct.actions.length > 0) return direct
  const lastUser = [...turn.history].reverse().find(item => item.role === 'user')
  if (!lastUser) return direct
  return retrieveGraphSlice(view, actions, `${lastUser.text} ${turn.query}`)
}

// The server can't trust the client's history, so it trims again (same MAX_TURNS as the widget).
// It keeps the last turns before cutting text, and the kept turns start with a user turn.
export function parseHistory(raw: unknown): Turn[] {
  if (!Array.isArray(raw)) return []
  const turns = raw.filter(isTurn).slice(-MAX_TURNS).map(turn => ({ role: turn.role, text: cutText(turn.text, MAX_TURN_CHARS) }))
  const firstUser = turns.findIndex(turn => turn.role === 'user')
  return firstUser === -1 ? [] : turns.slice(firstUser)
}

// Invalid entries are dropped one by one, then the first MAX_ACTIONS valid ones are kept.
export function parseManifest(raw: unknown): ActionManifest[] {
  if (!Array.isArray(raw)) return []
  const valid = raw.flatMap(item => {
    const parsed = ManifestSchema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
  return valid.slice(0, MAX_ACTIONS).map(capped)
}

export function parseObservations(raw: unknown): ToolObservation[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map(parseObservation)
    .filter((obs): obs is ToolObservation => obs !== null)
    .slice(0, MAX_TOOL_ROUNDS)
}

function isTurn(value: unknown): value is Turn {
  const turn = value as Partial<Turn> | null
  return !!turn && (turn.role === 'user' || turn.role === 'assistant') && typeof turn.text === 'string'
}

function capped(action: ActionManifest): ActionManifest {
  const params = action.params
    ? Object.fromEntries(Object.entries(action.params).map(([name, param]) => [
      name,
      param.description === undefined ? param : { ...param, description: cutText(param.description, MAX_PARAM_DESCRIPTION) },
    ]))
    : undefined
  return { ...action, description: cutText(action.description, MAX_ACTION_DESCRIPTION), ...(params ? { params } : {}) }
}

function parseObservation(raw: unknown): ToolObservation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.callId !== 'string' || typeof r.action !== 'string' || typeof r.ok !== 'boolean') return null
  const status = typeof r.status === 'number' && Number.isFinite(r.status) ? r.status : 0
  const args = r.args && typeof r.args === 'object' && !Array.isArray(r.args) ? (r.args as Record<string, unknown>) : {}
  const data = capData(r.data)
  const error = typeof r.error === 'string' ? cutText(r.error, MAX_OBSERVATION_ERROR_CHARS) : undefined
  return {
    callId: cutText(r.callId, MAX_CALL_ID_CHARS),
    action: cutText(r.action, MAX_ACTION_NAME_CHARS),
    args,
    ok: r.ok,
    status,
    ...(data !== undefined ? { data } : {}),
    ...(error ? { error } : {}),
  }
}

function capData(data: unknown): unknown {
  if (data === undefined) return undefined
  const encoded = JSON.stringify(data)
  if (encoded === undefined) return undefined
  if (encoded.length <= MAX_OBSERVATION_CHARS) return data
  return cutText(encoded, MAX_OBSERVATION_CHARS) + TRUNCATED_SUFFIX
}
