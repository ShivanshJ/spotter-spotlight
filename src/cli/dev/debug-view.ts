import { debugSections, formatDebug, renderSections, type DebugSection } from './debug-print'
import type { SpotterDebug } from '../../proxy/debug'

const CTRL_C = '\x03'
const HINT = '    press 1, 2 or 3 to open or close a section'

export type DebugView = { show(debug: SpotterDebug): void; freeze(): void; dispose(): void }

type Shown = { sections: DebugSection[]; lines: number }

function plainView(output: NodeJS.WriteStream): DebugView {
  return { show: debug => output.write(formatDebug(debug) + '\n'), freeze() {}, dispose() {} }
}

export function createDebugView(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): DebugView {
  if (!input.isTTY || !output.isTTY) return plainView(output)
  let shown: Shown | null = null

  function draw(entry: Shown): void {
    if (entry.lines > 0) output.write(`\x1b[${entry.lines}A\x1b[J`)
    const lines = [...renderSections(entry.sections, (output.columns ?? 100) - 1), HINT]
    output.write(lines.join('\n') + '\n')
    entry.lines = lines.length
  }

  function onKey(data: Buffer): void {
    const key = data.toString()
    if (key === CTRL_C) process.kill(process.pid, 'SIGINT')
    const section = shown?.sections[Number(key) - 1]
    if (!shown || !section) return
    section.open = !section.open
    draw(shown)
  }

  input.setRawMode(true)
  input.resume()
  input.on('data', onKey)

  return {
    show(debug) { shown = { sections: debugSections(debug), lines: 0 }; draw(shown) },
    freeze() { shown = null },
    dispose() { input.off('data', onKey); input.setRawMode(false); input.pause() },
  }
}
