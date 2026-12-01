export * from './graph/v1'

export type NavigateStep = {
  selector: string
  description: string
  interactionType: 'click' | 'expand' | 'none'
}

export type SpotterQuery = {
  query: string
  url: string
  sessionToken?: string
  role?: string
}

export type SpotterResponse =
  | { type: 'navigate'; steps: NavigateStep[] }
  | { type: 'answer'; content: string }
  | { type: 'unhandled'; query: string }
  | { type: 'error'; message: string }
