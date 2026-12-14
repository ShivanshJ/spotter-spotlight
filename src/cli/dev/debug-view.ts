import { stripVTControlCharacters } from 'util'
import { debugSections, dividerLine, formatDebug, renderEntries, type DebugEntry } from './debug-print'
import type { SpotterDebug } from '../../proxy/debug'

const CTRL_C = '\x03'
const ARROW_UP = '\x1b[A'
const ARROW_DOWN = '\x1b[B'
const PAGE_UP = '\x1b[5~'
const PAGE_DOWN = '\x1b[6~'
const WRAP_ON = '\x1b[?7h'
const WRAP_OFF = '\x1b[?7l'
// One chunk of input can carry several keys when they repeat quickly.
// eslint-disable-next-line no-control-regex
const KEYS = /\x1b\[<[\d;]+[Mm]|\x1b\[[\d;]*[A-Za-z~]|[^]/g
const MAX_ENTRIES = 20
// Hint line, plus the cursor row below the block; the block must fit on screen to be redrawn in place.
const RESERVED_ROWS = 3
const HINT = '    ↑/↓ select query · press a section number to open or close it'
const SCROLL_HINT = ' · PgUp/PgDn to scroll'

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

// Counted at the current width: the terminal re-wraps what is already drawn when its window narrows.
function terminalRows(lines: string[], columns: number): number {
  return lines.reduce((rows, line) => rows + Math.max(1, Math.ceil(stripVTControlCharacters(line).length / columns)), 0)
}

export function createDebugView(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): DebugView {
  if (!input.isTTY || !output.isTTY) return plainView(output)
  const entries: DebugEntry[] = []
  let selectedIndex = -1
  let scroll = 0
  let drawn: string[] = []

  const viewHeight = () => Math.max(1, (output.rows ?? Infinity) - RESERVED_ROWS)

  function draw(): void {
    if (entries.length === 0) return
    const width = (output.columns ?? 100) - 1
    const { lines, selectedStart } = renderEntries(entries, selectedIndex, width)
    const lastTop = Math.max(0, lines.length - viewHeight())
    const selectedTop = Math.min(selectedStart, lastTop)
    const top = Math.max(0, Math.min(selectedTop + scroll, lastTop))
    scroll = top - selectedTop
    const erase = drawn.length > 0 ? `\x1b[${terminalRows(drawn, output.columns ?? Infinity)}A\x1b[J` : ''
    const hint = lastTop > 0 ? HINT + SCROLL_HINT : HINT
    drawn = [...lines.slice(top, top + viewHeight()), hint.slice(0, width)]
    output.write(erase + WRAP_OFF + drawn.join('\n') + '\n' + WRAP_ON)
  }

  function select(index: number): void {
    selectedIndex = Math.max(0, Math.min(index, entries.length - 1))
    scroll = 0
  }

  function pushEntry(entry: DebugEntry): void {
    entries.push(entry)
    if (entries.length > MAX_ENTRIES) entries.shift()
    select(entries.length - 1)
    draw()
  }

  function toggleSection(key: string): void {
    const section = entries[selectedIndex]?.sections[Number(key) - 1]
    if (!section) return
    section.open = !section.open
    scroll = 0
  }

  function pressKey(key: string): void {
    if (key === CTRL_C) {
      dispose()
      process.kill(process.pid, 'SIGINT')
    } else if (key === ARROW_UP) select(selectedIndex - 1)
    else if (key === ARROW_DOWN) select(selectedIndex + 1)
    else if (key === PAGE_UP) scroll -= viewHeight()
    else if (key === PAGE_DOWN) scroll += viewHeight()
    else toggleSection(key)
  }

  function onKey(data: Buffer): void {
    const keys: string[] = data.toString().match(KEYS) ?? []
    keys.forEach(pressKey)
    if (!keys.includes(CTRL_C)) draw()
  }

  function dispose(): void {
    input.off('data', onKey)
    output.off('resize', draw)
    input.setRawMode(false)
    input.pause()
  }

  input.setRawMode(true)
  input.resume()
  input.on('data', onKey)
  output.on('resize', draw)

  return {
    log(header) { pushEntry({ header, sections: [] }) },
    show(debug) {
      const sections = debugSections(debug)
      const last = entries[entries.length - 1]
      if (last && last.sections.length === 0) {
        last.sections = sections
        select(entries.length - 1)
        draw()
      } else {
        pushEntry({ sections })
      }
    },
    dispose,
  }
}
