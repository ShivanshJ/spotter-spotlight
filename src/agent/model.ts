import { completeJson, type ChatClient } from '../llm/client'
import { errorMessage } from '../errors'
import { parseDecision, type Decision } from './decide'
import type { Turn } from './types'

export type ModelFailure = { type: 'failed'; error: string }
export type AgentRequest = { model: string; system: string; history: Turn[]; message: string }

export async function askAgent(client: ChatClient, request: AgentRequest): Promise<Decision | ModelFailure> {
  try {
    const raw = await completeJson(client, {
      model: request.model,
      messages: [
        { role: 'system', content: request.system },
        ...request.history.map(turn => ({ role: turn.role, content: turn.text })),
        { role: 'user', content: request.message },
      ],
    })
    return parseDecision(raw)
  } catch (err) {
    return { type: 'failed', error: errorMessage(err) }
  }
}
