import OpenAI from 'openai'
import { traceContent, withSpan } from '../telemetry'

export const DEFAULT_MODEL = 'gpt-4.1-mini'
export const DEFAULT_LLM_TIMEOUT_MS = 20_000
const MS_PER_SECOND = 1000

export type TokenUsage = {
  promptTokens?: number
  completionTokens?: number
  cachedTokens?: number
}

export type LLMConfig = {
  apiKey: string
  baseURL?: string
  model?: string
  timeoutMs?: number
  client?: ChatClient
}

export type LLMClientConfig =
  | LLMConfig
  | {
    client: ChatClient
    apiKey?: string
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

type RawTokenUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
}

type ChatCompletion = {
  choices: { message: { content: string | null } }[]
  usage?: RawTokenUsage
}

export type JsonCompletionResult = {
  data: unknown
  usage?: TokenUsage
}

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

export function createLLMClient(config: LLMClientConfig): ChatClient {
  const timeoutMs = config.timeoutMs ?? config.client?.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS
  if (config.client) {
    return {
      ...(config.client.baseURL !== undefined ? { baseURL: config.client.baseURL } : {}),
      timeoutMs,
      chat: config.client.chat,
    }
  }
  const client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL, timeout: timeoutMs })
  return Object.assign(client, { timeoutMs })
}

export function completeJsonWithUsage(
  client: ChatClient,
  request: { model: string; messages: ChatMessage[]; timeoutMs?: number },
): Promise<JsonCompletionResult> {
  const attributes = {
    'gen_ai.operation.name': 'chat',
    'gen_ai.request.model': request.model,
    ...(traceContent() ? { 'gen_ai.input.messages': JSON.stringify(request.messages) } : {}),
  }
  return withSpan(`chat ${request.model}`, attributes, async span => {
    const result = await requestJson(client, request)
    span.setAttributes({
      ...(result.usage?.promptTokens !== undefined ? { 'gen_ai.usage.input_tokens': result.usage.promptTokens } : {}),
      ...(result.usage?.completionTokens !== undefined ? { 'gen_ai.usage.output_tokens': result.usage.completionTokens } : {}),
      ...(traceContent() ? { 'gen_ai.output.messages': JSON.stringify(result.data) } : {}),
    })
    return result
  })
}

async function requestJson(
  client: ChatClient,
  request: { model: string; messages: ChatMessage[]; timeoutMs?: number },
): Promise<JsonCompletionResult> {
  const timeoutMs = request.timeoutMs ?? client.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS
  const call = client.chat.completions.create({
    model: request.model,
    ...jsonRequest(client, request.model),
    messages: request.messages,
  })
  const response = await withTimeout(call, timeoutMs)
  const content = response.choices[0]?.message.content
  if (!content) throw new Error('empty response from the model')
  const usage = extractUsage(response.usage)
  return { data: parseModelJson(content), ...(usage ? { usage } : {}) }
}

export async function completeJson(
  client: ChatClient,
  request: { model: string; messages: ChatMessage[]; timeoutMs?: number },
): Promise<unknown> {
  const { data } = await completeJsonWithUsage(client, request)
  return data
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function extractUsage(raw: RawTokenUsage | undefined): TokenUsage | undefined {
  if (!raw) return undefined
  const promptTokens = finiteNumber(raw.prompt_tokens)
  const completionTokens = finiteNumber(raw.completion_tokens)
  const cachedTokens = finiteNumber(raw.prompt_tokens_details?.cached_tokens)
  if (promptTokens === undefined && completionTokens === undefined && cachedTokens === undefined) return undefined
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
  }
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

function isAnthropic(client: ChatClient, model?: string): boolean {
  return (client.baseURL?.includes('api.anthropic.com') ?? false) || (model ? /(?:^|\/)claude/i.test(model) : false)
}

function jsonRequest(client: ChatClient, model?: string): { response_format?: { type: 'json_object' }; temperature?: number } {
  return isAnthropic(client, model) ? {} : { response_format: { type: 'json_object' }, temperature: 0 }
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
