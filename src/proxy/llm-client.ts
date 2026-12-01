import OpenAI from 'openai'
import { errorMessage } from '../errors'

export type RouteResult =
  | { type: 'navigate'; routePath: string; actionName?: string }
  | { type: 'action'; actionIntent: string }
  | { type: 'general'; error?: string }

export type LLMConfig = {
  apiKey: string
  baseURL?: string
  model?: string
}

export type ChatClient = Pick<OpenAI, 'chat'>

export const DEFAULT_MODEL = 'gpt-4o-mini'

const ROUTING_PROMPT_HEADER = `You are a navigation classifier for a web application.
Given a user query and the app's site map, determine:
1. Is this a UI navigation or action request?
2. If navigate: which route path best matches, and which page action (if any) the user wants to perform there?
3. If action: which action intent best matches?

Respond with a JSON object, exactly one of:
- {"type":"navigate","routePath":"/exact/path"}
- {"type":"navigate","routePath":"/exact/path","actionName":"exact page action name"}
- {"type":"action","actionIntent":"exact intent string"}
- {"type":"general"}

Only return "navigate" or "action" if you are confident in the match. When unsure, return "general".

Site map:
`

export function buildRoutingPrompt(siteMapSummary: string): string {
  return ROUTING_PROMPT_HEADER + siteMapSummary
}

export function createLLMClient(config: LLMConfig): OpenAI {
  return new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL })
}

function isAnthropic(client: ChatClient): boolean {
  const base = (client as { baseURL?: unknown }).baseURL
  return typeof base === 'string' && base.includes('api.anthropic.com')
}

export function jsonRequest(client: ChatClient): { response_format?: { type: 'json_object' }; temperature?: number } {
  return isAnthropic(client) ? {} : { response_format: { type: 'json_object' }, temperature: 0 }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function parseModelJson(content: string): unknown {
  const whole = tryParse(content)
  if (whole !== undefined) return whole
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  const inner = start >= 0 && end > start ? tryParse(content.slice(start, end + 1)) : undefined
  if (inner === undefined) throw new Error('the model did not return JSON')
  return inner
}

export async function askForJson(client: ChatClient, model: string, system: string, user: string): Promise<unknown> {
  const response = await client.chat.completions.create({
    model,
    ...jsonRequest(client),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  })
  const content = response.choices[0]?.message.content
  if (!content) throw new Error('empty response from the model')
  return parseModelJson(content)
}

export async function routeQuery(
  client: ChatClient,
  query: string,
  siteMapSummary: string,
  model = DEFAULT_MODEL
): Promise<RouteResult> {
  try {
    return await askForJson(client, model, buildRoutingPrompt(siteMapSummary), query) as RouteResult
  } catch (err) {
    return { type: 'general', error: errorMessage(err) }
  }
}
