import OpenAI from 'openai'

export const DEFAULT_MODEL = 'gpt-4o-mini'
export const DEFAULT_LLM_TIMEOUT_MS = 20_000
const MS_PER_SECOND = 1000

export type LLMConfig = {
  apiKey: string
  baseURL?: string
  model?: string
  timeoutMs?: number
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
export type ChatClient = {
  baseURL?: string
  timeoutMs?: number
  chat: { completions: { create(params: ChatParams): Promise<ChatCompletion> } }
}

export class LLMTimeoutError extends Error {
  readonly timedOut = true
  constructor(timeoutMs: number) {
    super(`LLM request timed out after ${Math.round(timeoutMs / MS_PER_SECOND)}s`)
    this.name = 'LLMTimeoutError'
  }
}

export function createLLMClient(config: LLMConfig): ChatClient {
  const timeoutMs = config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS
  const client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL, timeout: timeoutMs })
  return Object.assign(client, { timeoutMs })
}

export async function completeJson(
  client: ChatClient,
  request: { model: string; messages: ChatMessage[]; timeoutMs?: number },
): Promise<unknown> {
  const timeoutMs = request.timeoutMs ?? client.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS
  const call = client.chat.completions.create({
    model: request.model,
    ...jsonRequest(client),
    messages: request.messages,
  })
  const response = await withTimeout(call, timeoutMs)
  const content = response.choices[0]?.message.content
  if (!content) throw new Error('empty response from the model')
  return parseModelJson(content)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LLMTimeoutError(timeoutMs)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

function isAnthropic(client: ChatClient): boolean {
  return client.baseURL?.includes('api.anthropic.com') ?? false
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
