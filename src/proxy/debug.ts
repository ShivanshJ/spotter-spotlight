import type { ChatClient } from '../llm/client'
import { errorMessage } from '../errors'

type Params = Parameters<ChatClient['chat']['completions']['create']>[0] & { messages?: { role: string; content?: unknown }[] }

export type SpotterDebug = {
  prompt?: string
  request?: unknown
  host?: string
  response?: string
  error?: string
}

export type DebugRecorder = { client: ChatClient; snapshot: () => SpotterDebug }

function hostOf(client: ChatClient): string | undefined {
  const base = (client as { baseURL?: unknown }).baseURL
  try {
    return typeof base === 'string' ? new URL(base).host : undefined
  } catch {
    return undefined
  }
}

function systemPrompt(params: Params): string | undefined {
  const system = params.messages?.find(m => m.role === 'system')?.content
  return typeof system === 'string' ? system : undefined
}

export function recordLLM(client: ChatClient): DebugRecorder {
  const debug: SpotterDebug = { host: hostOf(client) }
  const wrapped = {
    baseURL: (client as { baseURL?: unknown }).baseURL,
    chat: {
      completions: {
        async create(params: Params) {
          debug.request = params
          debug.prompt = systemPrompt(params)
          try {
            const response = await client.chat.completions.create(params)
            debug.response = (response as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content ?? JSON.stringify(response)
            return response
          } catch (err) {
            debug.error = errorMessage(err)
            throw err
          }
        },
      },
    },
  } as unknown as ChatClient
  return { client: wrapped, snapshot: () => ({ ...debug }) }
}
