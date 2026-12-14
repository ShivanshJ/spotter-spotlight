import { EventEmitter } from 'events'
import { describe, it, expect } from 'vitest'
import { createDebugView } from './debug-view'

function fakeTerminal(columns: number) {
  const writes: string[] = []
  const input = Object.assign(new EventEmitter(), { isTTY: true, setRawMode() {}, resume() {}, pause() {} })
  const output = Object.assign(new EventEmitter(), { isTTY: true, columns, rows: 30, write: (s: string) => writes.push(s) })
  const view = createDebugView(input as never, output as never)
  return { writes, input, output, view }
}

// eslint-disable-next-line no-control-regex
const cursorUp = (write: string | undefined) => Number(/^\x1b\[(\d+)A/.exec(write ?? '')?.[1])

describe('createDebugView', () => {
  it('moves up over every row of the previous draw, counting rows a narrower window wrapped', () => {
    const { writes, output, view } = fakeTerminal(80)
    view.log('x'.repeat(58)) // with the 2-space marker and the hint line: two 60-column lines
    output.columns = 40
    output.emit('resize')
    expect(cursorUp(writes.at(-1))).toBe(4)
  })

  it('scrolls an open section taller than the terminal, down to its last line and no further', () => {
    const { writes, input, view } = fakeTerminal(80)
    view.log('q1')
    view.show({ prompt: Array.from({ length: 100 }, (_, i) => `line${i}`).join('\n') })
    input.emit('data', Buffer.from('1'))
    const lastFrame = () => writes.findLast(write => write.includes('select query'))
    expect(lastFrame()).not.toContain('line99')
    input.emit('data', Buffer.from('\x1b[6~'.repeat(100)))
    expect(lastFrame()).toContain('line99')
    input.emit('data', Buffer.from('\x1b[5~'))
    expect(lastFrame()).not.toContain('line99')
  })

  it('leaves mouse input available for terminal text selection', () => {
    const { writes, input, view } = fakeTerminal(80)
    view.log('q1')
    view.show({ prompt: 'line\n'.repeat(100) })
    input.emit('data', Buffer.from('1'))
    expect(writes.join('')).not.toContain('\x1b[?1000h')
    view.dispose()
    expect(writes.join('')).not.toContain('\x1b[?1000l')
  })

  it('stops redrawing on resize once disposed', () => {
    const { writes, output, view } = fakeTerminal(80)
    view.log('q1')
    view.dispose()
    output.emit('resize')
    expect(writes).toHaveLength(1)
  })
})
