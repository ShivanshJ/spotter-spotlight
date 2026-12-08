import type { GraphAction, HttpMethod } from '../graph/schema'

export const MAX_TURNS = 6
export const MAX_TOOL_ROUNDS = 5
export const MAX_DOM_STEPS = 6

export type FieldValue = string | number | boolean
export type ActMode = 'do' | 'locate'

export type NavigateStep = {
  selector: string
  description: string
  // press: the click is the action the user asked for, so it is made in every widget mode.
  // fill: `value` goes into the field, also in every widget mode.
  interactionType: 'click' | 'none' | 'press' | 'fill'
  value?: FieldValue
  path?: string
}

export type Turn = { role: 'user' | 'assistant'; text: string }
export type ActionManifest = Pick<GraphAction, 'name' | 'description' | 'params' | 'required' | 'confirm'>
export type NavigateReply = { type: 'navigate'; message: string; steps: NavigateStep[]; path: string; breadcrumb: string[] }
export type RunReply = { type: 'run'; action: string; args: Record<string, unknown> }
export type CallRequest = {
  id: string
  action: string
  args: Record<string, FieldValue>
  method: HttpMethod
  url: string
  body?: Record<string, unknown>
  headers?: Record<string, string>
  readOnly: boolean
  after?: string
  message?: string
}
export type CallReply = { type: 'call'; calls: CallRequest[]; message?: string }
export type ActReply = { type: 'act'; path: string; goal: string; mode: ActMode; message: string; breadcrumb: string[] }
export type ToolObservation = {
  callId: string
  action: string
  args: Record<string, unknown>
  ok: boolean
  status: number
  data?: unknown
  error?: string
}
export type Choice = { label: string; reply: NavigateReply | RunReply | CallReply | ActReply }
export type Offered = { routePath?: string; actionName?: string }

export type AgentResponse =
  | NavigateReply
  | RunReply
  | CallReply
  | ActReply
  | { type: 'offer'; message: string; choices: Choice[] }
  | { type: 'answer'; message: string }
  | { type: 'unhandled'; query: string; message: string }
  | { type: 'error'; message: string }

export type AgentQuery = {
  query: string
  url: string
  sessionToken?: string
  role?: string
  history?: Turn[]
  actions?: ActionManifest[]
  observations?: ToolObservation[]
}
