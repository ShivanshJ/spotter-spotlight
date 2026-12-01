import { jsonRequest, parseModelJson, type ChatClient } from '../proxy/llm-client'
import { errorMessage } from '../errors'
import { parseDecision, type Decision } from './decide'
import type { Turn } from './types'

export const MAX_TURNS = 6

export type AgentRequest = { model: string; system: string; history: Turn[]; message: string }

export async function askAgent(client: ChatClient, request: AgentRequest): Promise<Decision> {
  try {
    const response = await client.chat.completions.create({
      model: request.model,
      ...jsonRequest(client),
      messages: [
        { role: 'system', content: request.system },
        ...request.history.slice(-MAX_TURNS).map(t => ({ role: t.role, content: t.text })),
        { role: 'user', content: request.message },
      ],
    })
    const content = response.choices[0]?.message.content
    if (!content) throw new Error('empty response from the model')
    return parseDecision(parseModelJson(content))
  } catch (err) {
    return { type: 'failed', error: errorMessage(err) }
  }
}
