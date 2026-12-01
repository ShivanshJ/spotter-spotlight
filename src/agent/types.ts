import type { GraphAction } from '../graph/schema'

export type Turn = { role: 'user' | 'assistant'; text: string }
export type ActionManifest = Pick<GraphAction, 'name' | 'description' | 'params' | 'required' | 'confirm'>
