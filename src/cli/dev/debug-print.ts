import type { SpotterDebug } from '../../proxy/debug'

const INDENT = '      '

export type DebugSection = { title: string; body: string; open: boolean }

function asText(body: unknown): string {
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2)
}

export function debugSections(debug: SpotterDebug, open = false): DebugSection[] {
  const request = debug.host ? { host: debug.host, ...(debug.request as object) } : debug.request
  return [
    ['Prompt', debug.prompt],
    ['Request', request],
    ['Response', debug.error ? `Error: ${debug.error}` : debug.response],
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

export function formatDebug(debug: SpotterDebug): string {
  return renderSections(debugSections(debug, true)).join('\n')
}
