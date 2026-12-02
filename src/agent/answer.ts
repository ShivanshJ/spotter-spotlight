// The whole agent turn: view, summary, prompt, model call and response.
import { DEFAULT_MODEL, type ChatClient } from '../llm/client'
import { GraphActionSchema, type Graph, type Page } from '../graph/schema'
import { runnableActions } from './actions'
import { askAgent } from './model'
import { buildAgentPrompt } from './prompt'
import { respond, type Responded } from './respond'
import { summarizeView } from './summary'
import { cutText } from './text'
import { MAX_TURNS, type ActionManifest, type Turn } from './types'
import { buildView } from './view'

const MAX_TURN_CHARS = 2000
// strip(): the browser may send anything; only these fields reach the prompt.
const ManifestSchema = GraphActionSchema.pick({ name: true, description: true, params: true, required: true, confirm: true }).strip()

export type AgentInput = {
  query: string
  url?: string
  history?: Turn[]
  actions?: ActionManifest[]
  allow?: (page: Page) => boolean
  model?: string
}
export type AgentAnswer = Responded & { path?: string; latencyMs: number }

function isTurn(value: unknown): value is Turn {
  const turn = value as Partial<Turn> | null
  return !!turn && (turn.role === 'user' || turn.role === 'assistant') && typeof turn.text === 'string'
}

// The server can't trust the client's history, so it trims again (same MAX_TURNS as the widget).
// It keeps the last turns before cutting text, and the kept turns start with a user turn.
export function parseHistory(raw: unknown): Turn[] {
  if (!Array.isArray(raw)) return []
  const turns = raw.filter(isTurn).slice(-MAX_TURNS).map(turn => ({ role: turn.role, text: cutText(turn.text, MAX_TURN_CHARS) }))
  const firstUser = turns.findIndex(turn => turn.role === 'user')
  return firstUser === -1 ? [] : turns.slice(firstUser)
}

export function parseManifest(raw: unknown): ActionManifest[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(item => {
    const parsed = ManifestSchema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
}

export async function answerMessage(client: ChatClient, graph: Graph, input: AgentInput): Promise<AgentAnswer> {
  const started = Date.now()
  const view = buildView(graph, { url: input.url, allow: input.allow })
  const actions = runnableActions(graph, input.actions)
  const decision = await askAgent(client, {
    model: input.model ?? DEFAULT_MODEL,
    system: buildAgentPrompt(summarizeView(view, actions)),
    history: input.history ?? [],
    message: input.query,
  })
  const result = respond(decision, { view, query: input.query, actions, fileActions: graph.actions })
  const path = result.response.type === 'navigate' ? { path: result.response.path } : {}
  return { ...result, ...path, latencyMs: Date.now() - started }
}
