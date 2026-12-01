import OpenAI from 'openai'

export type LLMConfig = {
  apiKey: string
  baseURL?: string
  model?: string
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

type ChatParams = {
  model: string
  messages: ChatMessage[]
  response_format?: { type: 'json_object' }
  temperature?: number
}
type ChatCompletion = { choices: { message: { content: string | null } }[] }

// The slice of the OpenAI client we use, so tests can fake it without casts.
export type ChatClient = { chat: { completions: { create(params: ChatParams): Promise<ChatCompletion> } } }

export const DEFAULT_MODEL = 'gpt-4o-mini'

export function createLLMClient(config: LLMConfig): OpenAI {
  return new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL })
}

function isAnthropic(client: ChatClient): boolean {
  const base = (client as { baseURL?: unknown }).baseURL
  return typeof base === 'string' && base.includes('api.anthropic.com')
}

function jsonRequest(client: ChatClient): { response_format?: { type: 'json_object' }; temperature?: number } {
  return isAnthropic(client) ? {} : { response_format: { type: 'json_object' }, temperature: 0 }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function parseModelJson(content: string): unknown {
  const whole = tryParse(content)
  if (whole !== undefined) return whole
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  const inner = start >= 0 && end > start ? tryParse(content.slice(start, end + 1)) : undefined
  if (inner === undefined) throw new Error('the model did not return JSON')
  return inner
}

export async function completeJson(client: ChatClient, request: { model: string; messages: ChatMessage[] }): Promise<unknown> {
  const response = await client.chat.completions.create({
    model: request.model,
    ...jsonRequest(client),
    messages: request.messages,
  })
  const content = response.choices[0]?.message.content
  if (!content) throw new Error('empty response from the model')
  return parseModelJson(content)
}
