import { inline } from '../agent/text'
import { MAX_TURNS, type AgentQuery, type Choice, type Turn } from '../agent/types'
import { loadSession, saveSession } from './session'

const CHAT_KEY = 'spotter:chat'
const TURN_KEY = 'spotter:turn'

const YES = new Set(['yes', 'y', 'yeah', 'yep', 'sure', 'ok', 'okay', 'confirm', 'do it', 'go ahead'])
const NO = new Set(['no', 'n', 'nope', 'cancel', 'stop', 'never mind', 'nevermind'])

export type ReplyMatch = { kind: 'choice'; choice: Choice } | { kind: 'cancel' } | { kind: 'none' }

function normalize(text: string): string {
  return inline(text).toLowerCase().replace(/[.!?]+$/, '')
}

export function matchReply(text: string, choices: Choice[]): ReplyMatch {
  if (choices.length === 0) return { kind: 'none' }
  const said = normalize(text)
  const index = /^\d+$/.test(said) ? Number(said) - 1 : -1
  if (index >= 0 && index < choices.length) return { kind: 'choice', choice: choices[index] }
  const byLabel = choices.find(c => normalize(c.label) === said)
  if (byLabel) return { kind: 'choice', choice: byLabel }
  if (choices.length === 1 && YES.has(said)) return { kind: 'choice', choice: choices[0] }
  return NO.has(said) ? { kind: 'cancel' } : { kind: 'none' }
}

type NotedTurn = Turn & { notes?: string[] }
// A request that an API call interrupted by loading another page.
export type InterruptedTurn = Required<Pick<AgentQuery, 'query' | 'history' | 'observations'>> & Pick<AgentQuery, 'turnId'>

// The chat outlives page loads. `note` adds what Spotter did to its next reply in the history, so the
// agent can build on it; `shown` is the chat as the user saw it, without notes.
export function createConversation() {
  let turns = loadSession(CHAT_KEY, isNotedTurns) ?? []
  let pending: Choice[] = []
  let notes: string[] = []

  function takeNotes(): string[] {
    const taken = notes
    notes = []
    return taken
  }

  return {
    history: (): Turn[] => turns.map(withNotes),
    shown: (): Turn[] => turns.map(({ role, text }) => ({ role, text })),
    latestRequest(): string {
      const said = turns.filter(turn => turn.role === 'user').map(turn => turn.text)
      const [latest, earlier] = [said.at(-1) ?? '', said.at(-2)]
      return earlier ? `${latest} (earlier in this chat the user asked: ${earlier})` : latest
    },
    record(turn: Turn): void {
      const noted: NotedTurn = turn.role === 'assistant' ? { ...turn, notes: takeNotes() } : turn
      turns = [...turns, noted].slice(-MAX_TURNS)
      saveSession(CHAT_KEY, turns)
    },
    interrupt(turn: InterruptedTurn): void { saveSession(TURN_KEY, turn) },
    takeInterrupted(): InterruptedTurn | null {
      const turn = loadSession(TURN_KEY, isInterruptedTurn)
      saveSession(TURN_KEY, null)
      return turn
    },
    note(attempt: string): void { notes.push(attempt) },
    offer: (): Choice[] => pending,
    setOffer(choices: Choice[]): void { pending = choices },
    clearOffer(): void { pending = [] },
  }
}

export type Conversation = ReturnType<typeof createConversation>

function withNotes({ role, text, notes = [] }: NotedTurn): Turn {
  return { role, text: [text, ...notes.map(note => `[${note}]`)].join('\n') }
}

function isNotedTurns(value: unknown): value is NotedTurn[] {
  return Array.isArray(value) && value.every(turn =>
    (turn?.role === 'user' || turn?.role === 'assistant')
    && typeof turn.text === 'string'
    && (turn.notes === undefined || Array.isArray(turn.notes)))
}

function isInterruptedTurn(value: unknown): value is InterruptedTurn {
  const turn = value as Partial<InterruptedTurn> | null
  return typeof turn?.query === 'string'
    && Array.isArray(turn.history)
    && Array.isArray(turn.observations)
    && (turn.turnId === undefined || typeof turn.turnId === 'string')
}
