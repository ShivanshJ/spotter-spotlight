import { inline } from '../agent/text'
import { MAX_TURNS, type Choice, type Turn } from '../agent/types'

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

// `note` adds what Spotter did to its next reply in the history, so the agent can build on it.
export function createConversation() {
  let turns: Turn[] = []
  let pending: Choice[] = []
  let notes: string[] = []

  function withNotes(text: string): string {
    const lines = [text, ...notes.map(note => `[${note}]`)]
    notes = []
    return lines.join('\n')
  }

  return {
    history: (): Turn[] => [...turns],
    record(turn: Turn): void {
      const text = turn.role === 'assistant' ? withNotes(turn.text) : turn.text
      turns = [...turns, { ...turn, text }].slice(-MAX_TURNS)
    },
    note(attempt: string): void { notes.push(attempt) },
    offer: (): Choice[] => pending,
    setOffer(choices: Choice[]): void { pending = choices },
    clearOffer(): void { pending = [] },
  }
}

export type Conversation = ReturnType<typeof createConversation>
