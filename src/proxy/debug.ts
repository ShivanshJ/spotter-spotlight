import type { ChatClient } from '../llm/client'
import { errorMessage } from '../errors'

type Params = Parameters<ChatClient['chat']['completions']['create']>[0]

export type SpotterDebug = {
  prompt?: string
  request?: unknown
  host?: string
  response?: string
  reply?: unknown
  error?: string
}

export type DebugRecorder = { client: ChatClient; snapshot: () => SpotterDebug }

function hostOf(client: ChatClient): string | undefined {
  try {
    return client.baseURL ? new URL(client.baseURL).host : undefined
  } catch {
    return undefined
  }
}

function systemPrompt(params: Params): string | undefined {
  return params.messages.find(m => m.role === 'system')?.content
}

export function recordLLM(client: ChatClient): DebugRecorder {
  const debug: SpotterDebug = { host: hostOf(client) }
  const wrapped: ChatClient = {
    baseURL: client.baseURL,
    ...(client.timeoutMs !== undefined ? { timeoutMs: client.timeoutMs } : {}),
    chat: {
      completions: {
        async create(params: Params) {
          debug.request = params
          debug.prompt = systemPrompt(params)
          try {
            const response = await client.chat.completions.create(params)
            debug.response = response.choices[0]?.message.content ?? JSON.stringify(response)
            return response
          } catch (err) {
            debug.error = errorMessage(err)
            throw err
          }
        },
      },
    },
  }
  return { client: wrapped, snapshot: () => ({ ...debug }) }
}
