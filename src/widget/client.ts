import type { AgentQuery, AgentResponse } from '../agent/types'

export async function sendQuery(proxyUrl: string, body: AgentQuery): Promise<AgentResponse> {
  const res = await fetch(proxyUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`Spotter proxy error: ${res.status}`)
  return res.json() as Promise<AgentResponse>
}
