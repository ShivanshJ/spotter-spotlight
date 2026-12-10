import type { SpotterDebug } from '../../proxy/debug'

const INDENT = '      '
const MAX_DIVIDER_WIDTH = 64
const DIM = '\x1b[2m'
const CYAN_BOLD = '\x1b[1;36m'
const RESET = '\x1b[0m'

export type DebugSection = { title: string; body: string; open: boolean }
export type DebugEntry = { header?: string; sections: DebugSection[] }

function asText(body: unknown): string {
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2)
}

export function debugSections(debug: SpotterDebug, open = false): DebugSection[] {
  const request = debug.host ? { host: debug.host, ...(debug.request as object) } : debug.request
  return [
    ['Prompt', debug.prompt],
    ['Request', request],
    ['Response', debug.error ? `Error: ${debug.error}` : debug.response],
    ['Widget Reply', debug.reply],
  ]
    .filter(([, body]) => body !== undefined)
    .map(([title, body]) => ({ title: title as string, body: asText(body), open }))
}

function wrap(line: string, width: number): string[] {
  if (line.length <= width) return [line]
  return [line.slice(0, width), ...wrap(INDENT + line.slice(width), width)]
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

export function renderEntries(entries: DebugEntry[], selectedIndex: number, width = Infinity, height = Infinity): string[] {
  const lines: string[] = []
  let selectedStart = 0
  entries.forEach((entry, index) => {
    if (index > 0) lines.push(`${DIM}${dividerLine(width)}${RESET}`)
    const selected = index === selectedIndex
    if (selected) selectedStart = lines.length
    if (entry.header) {
      const marker = selected ? `${CYAN_BOLD}› ${entry.header}${RESET}` : `  ${entry.header}`
      lines.push(marker)
    }
    const sectionLines = renderSections(entry.sections, width)
    lines.push(...(selected ? sectionLines : sectionLines.map(line => `${DIM}${line}${RESET}`)))
  })
  const start = Math.max(0, Math.min(selectedStart, lines.length - height))
  return lines.slice(start, start + height)
}

export function formatDebug(debug: SpotterDebug): string {
  return renderSections(debugSections(debug, true)).join('\n')
}
