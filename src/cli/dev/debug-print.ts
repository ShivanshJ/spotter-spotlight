import type { SpotterDebug } from '../../proxy/debug'

const INDENT = '      '
const MIN_WRAP_WIDTH = INDENT.length * 2
const MAX_DIVIDER_WIDTH = 64
const DIM = '\x1b[2m'
const CYAN_BOLD = '\x1b[1;36m'
const RESET = '\x1b[0m'

export type DebugSection = { title: string; body: string; open: boolean }
export type DebugEntry = { header?: string; sections: DebugSection[] }

function asText(body: unknown): string {
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2)
}

type Message = { role?: string; content?: unknown }
const TOOL_RESULT = /^Tool result for (\S+).*\n([\s\S]*)$/
const MAX_TOOL_RESULT_LINES = 20

function messagesOf(request: unknown): Message[] {
  const messages = (request as { messages?: unknown } | undefined)?.messages
  return Array.isArray(messages) ? messages : []
}

function toolResultMatch(message: Message): RegExpExecArray | null {
  return message.role === 'user' && typeof message.content === 'string' ? TOOL_RESULT.exec(message.content) : null
}

function parsePrettyJson(payload: string): string {
  try {
    return JSON.stringify(JSON.parse(payload), null, 2)
  } catch {
    return payload
  }
}

function prettyPayload(payload: string): string {
  const text = parsePrettyJson(payload)
  const lines = text.split('\n')
  return lines.length <= MAX_TOOL_RESULT_LINES
    ? text
    : [...lines.slice(0, MAX_TOOL_RESULT_LINES), `… ${lines.length - MAX_TOOL_RESULT_LINES} more lines`].join('\n')
}

// The API results the agent was handed, which sit at the end of the request's messages.
function toolResultsText(request: unknown): string | undefined {
  const results = messagesOf(request).flatMap(message => {
    const match = toolResultMatch(message)
    return match ? [`${match[1]} →\n${prettyPayload(match[2])}`] : []
  })
  return results.length > 0 ? results.join('\n\n') : undefined
}

// The prompt and the tool results have sections of their own.
function requestWithoutExtracted(request: unknown): unknown {
  if (messagesOf(request).length === 0) return request
  const messages = messagesOf(request).filter(message => message.role !== 'system' && !toolResultMatch(message))
  return { ...(request as object), messages }
}

export function debugSections(debug: SpotterDebug): DebugSection[] {
  const request = requestWithoutExtracted(debug.request)
  const shownRequest = debug.host ? { host: debug.host, ...(request as object) } : request
  return ([
    ['Prompt', debug.prompt, false],
    ['Request', shownRequest, false],
    ['Tool results', toolResultsText(debug.request), true],
    ['Response', debug.error ? `Error: ${debug.error}` : debug.response, true],
    ['Widget Reply', debug.reply, true],
  ] as [string, unknown, boolean][])
    .filter(([, body]) => body !== undefined)
    .map(([title, body, open]) => ({ title, body: asText(body), open }))
}

// Each returned line must fill exactly one terminal row, or the redraw's cursor math drifts.
function wrap(text: string, width: number): string[] {
  return text.replace(/\t/g, '  ').split(/\r\n|\r|\n/).flatMap(line => wrapLine(line, Math.max(width, MIN_WRAP_WIDTH)))
}

function wrapLine(line: string, width: number): string[] {
  if (line.length <= width) return [line]
  return [line.slice(0, width), ...wrapLine(INDENT + line.slice(width), width)]
}

export function renderSections(sections: DebugSection[], width = Infinity): string[] {
  return sections.flatMap((section, i) => {
    const head = `    ${section.open ? '▾' : '▸'} [${i + 1}] ${section.title}`
    if (!section.open) return [head]
    return [head, ...section.body.split('\n').flatMap(line => wrap(INDENT + line, width))]
  })
}

export function dividerLine(width: number): string {
  const len = Math.max(12, Math.min(Number.isFinite(width) ? width - 2 : MAX_DIVIDER_WIDTH, MAX_DIVIDER_WIDTH))
  return `  ${'─'.repeat(len)}`
}

export function renderEntries(entries: DebugEntry[], selectedIndex: number, width = Infinity): { lines: string[]; selectedStart: number } {
  const lines: string[] = []
  let selectedStart = 0
  entries.forEach((entry, index) => {
    if (index > 0) lines.push(`${DIM}${dividerLine(width)}${RESET}`)
    const selected = index === selectedIndex
    if (selected) selectedStart = lines.length
    if (entry.header) {
      const header = wrap(`${selected ? '›' : ' '} ${entry.header}`, width)
      lines.push(...(selected ? header.map(line => `${CYAN_BOLD}${line}${RESET}`) : header))
    }
    const sectionLines = renderSections(entry.sections, width)
    lines.push(...(selected ? sectionLines : sectionLines.map(line => `${DIM}${line}${RESET}`)))
  })
  return { lines, selectedStart }
}

export function formatDebug(debug: SpotterDebug): string {
  return renderSections(debugSections(debug).map(section => ({ ...section, open: true }))).join('\n')
}
