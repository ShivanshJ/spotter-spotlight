import { completeJson, DEFAULT_MODEL, type ChatClient } from '../llm/client'
import { errorMessage } from '../errors'

export type RouteResult =
  | { type: 'navigate'; routePath: string; actionName?: string }
  | { type: 'action'; actionIntent: string }
  | { type: 'general'; error?: string }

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

export async function routeQuery(
  client: ChatClient,
  query: string,
  siteMapSummary: string,
  model = DEFAULT_MODEL
): Promise<RouteResult> {
  try {
    return await completeJson(client, {
      model,
      messages: [
        { role: 'system', content: buildRoutingPrompt(siteMapSummary) },
        { role: 'user', content: query },
      ],
    }) as RouteResult
  } catch (err) {
    return { type: 'general', error: errorMessage(err) }
  }
}
