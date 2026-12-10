import { debugSections, dividerLine, formatDebug, renderEntries, type DebugEntry } from './debug-print'
import type { SpotterDebug } from '../../proxy/debug'

const CTRL_C = '\x03'
const ARROW_UP = '\x1b[A'
const ARROW_DOWN = '\x1b[B'
const MAX_ENTRIES = 20
// Hint line, plus the cursor row below the block; the block must fit on screen to be redrawn in place.
const RESERVED_ROWS = 3
const HINT = '    ↑/↓ select query · press 1–4 to open or close a section'

export type DebugView = {
  log(header: string): void
  show(debug: SpotterDebug): void
  dispose(): void
}

function plainView(output: NodeJS.WriteStream): DebugView {
  let count = 0
  return {
    log(header) {
      if (count > 0) output.write(dividerLine(output.columns ?? 80) + '\n')
      count += 1
      output.write(`  ${header}\n`)
    },
    show(debug) { output.write(formatDebug(debug) + '\n') },
    dispose() {},
  }
}

export function createDebugView(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): DebugView {
  if (!input.isTTY || !output.isTTY) return plainView(output)
  const entries: DebugEntry[] = []
  let selectedIndex = -1
  let renderedLines = 0

  function draw(): void {
    if (entries.length === 0) return
    if (renderedLines > 0) output.write(`\x1b[${renderedLines}A\x1b[J`)
    const width = (output.columns ?? 100) - 1
    const height = Math.max(1, (output.rows ?? Infinity) - RESERVED_ROWS)
    const lines = [...renderEntries(entries, selectedIndex, width, height), HINT]
    output.write(lines.join('\n') + '\n')
    renderedLines = lines.length
  }

  function pushEntry(entry: DebugEntry): void {
    entries.push(entry)
    if (entries.length > MAX_ENTRIES) entries.shift()
    selectedIndex = entries.length - 1
    draw()
  }

  function onKey(data: Buffer): void {
    const key = data.toString()
    if (key === CTRL_C) process.kill(process.pid, 'SIGINT')
    if (entries.length === 0) return
    if (key === ARROW_UP) {
      selectedIndex = Math.max(0, selectedIndex - 1)
      draw()
      return
    }
    if (key === ARROW_DOWN) {
      selectedIndex = Math.min(entries.length - 1, selectedIndex + 1)
      draw()
      return
    }
    const section = entries[selectedIndex]?.sections[Number(key) - 1]
    if (!section) return
    section.open = !section.open
    draw()
  }

  input.setRawMode(true)
  input.resume()
  input.on('data', onKey)

  return {
    log(header) { pushEntry({ header, sections: [] }) },
    show(debug) {
      const sections = debugSections(debug)
      const last = entries[entries.length - 1]
      if (last && last.sections.length === 0) {
        last.sections = sections
        selectedIndex = entries.length - 1
        draw()
      } else {
        pushEntry({ sections })
      }
    },
    dispose() { input.off('data', onKey); input.setRawMode(false); input.pause() },
  }
}
