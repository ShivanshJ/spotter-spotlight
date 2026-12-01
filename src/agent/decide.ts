export const NOT_FOUND = "I couldn't find that in this app."

const MAX_CHOICES = 4
const MAX_LABEL = 60

export type GoDecision = { type: 'go'; page: string; element?: string; label?: string }
export type DoDecision = { type: 'do'; action: string; args: Record<string, unknown>; label?: string }
export type Decision =
  | GoDecision
  | DoDecision
  | { type: 'choose'; message: string; choices: (GoDecision | DoDecision)[] }
  | { type: 'say'; message: string }
  | { type: 'off_topic' }
  | { type: 'failed'; error: string }

type Raw = Record<string, unknown>

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function labelOf(raw: Raw): { label?: string } {
  const label = text(raw.label)
  return label ? { label: label.slice(0, MAX_LABEL) } : {}
}

function goOf(raw: Raw): GoDecision | null {
  const page = text(raw.page)
  if (!page) return null
  const element = text(raw.element)
  return { type: 'go', page, ...(element ? { element } : {}), ...labelOf(raw) }
}

function doOf(raw: Raw): DoDecision | null {
  const action = text(raw.action)
  if (!action) return null
  const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args) ? (raw.args as Record<string, unknown>) : {}
  return { type: 'do', action, args, ...labelOf(raw) }
}

function choiceOf(raw: unknown): GoDecision | DoDecision | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Raw
  if (r.type === 'go') return goOf(r)
  return r.type === 'do' ? doOf(r) : null
}

function chooseOf(raw: Raw): Decision {
  const choices = (Array.isArray(raw.choices) ? raw.choices : [])
    .map(choiceOf)
    .filter((c): c is GoDecision | DoDecision => c !== null)
    .slice(0, MAX_CHOICES)
  return { type: 'choose', message: text(raw.message) ?? 'Which one?', choices }
}

export function parseDecision(raw: unknown): Decision {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  const notFound: Decision = { type: 'say', message: NOT_FOUND }
  const message = text(r.message)
  switch (r.type) {
    case 'go': return goOf(r) ?? notFound
    case 'do': return doOf(r) ?? notFound
    case 'choose': return chooseOf(r)
    case 'say': return message ? { type: 'say', message } : notFound
    case 'off_topic': return { type: 'off_topic' }
    default: return notFound
  }
}
