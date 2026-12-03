import fs from 'fs/promises'
import { GraphSchema, type Graph, type GraphAction, type Page } from './schema'

const OUTDATED = 'This config was written by a pre-release of spotter-sdk. Re-run `spotter-sdk analyze` to regenerate it.'

// Parents name pages by pattern path. A parent that names no page ends the chain.
function cycleFrom(start: string, parentOf: Map<string, string>): string[] | null {
  const walk = [start]
  let next = parentOf.get(start)
  while (next !== undefined && next !== start && !walk.includes(next)) {
    walk.push(next)
    next = parentOf.get(next)
  }
  return next === start ? [...walk, start] : null
}

function rejectParentCycle(pages: Page[]): void {
  const parentOf = new Map<string, string>()
  for (const page of pages) if (page.parent && !parentOf.has(page.path)) parentOf.set(page.path, page.parent)
  for (const page of pages) {
    const cycle = cycleFrom(page.path, parentOf)
    if (cycle) throw new Error(`Parent cycle: ${cycle.join(' → ')}`)
  }
}

// A click or form action presses its element, and a form action fills each param's element.
function rejectMissingElements(actions: GraphAction[]): void {
  for (const action of actions) {
    const presses = action.run === 'click' || action.run === 'form'
    if (presses && !action.element) throw new Error(`Action ${action.name}: run "${action.run}" needs an element`)
    const params = action.run === 'form' ? Object.entries(action.params ?? {}) : []
    const fieldless = params.find(([, param]) => !param.element)
    if (fieldless) throw new Error(`Action ${action.name}: param ${fieldless[0]} needs an element`)
  }
}

export function parseGraph(raw: unknown): Graph {
  if (raw && typeof raw === 'object' && 'routes' in raw) throw new Error(OUTDATED)
  if (raw && typeof raw === 'object' && (raw as { version?: unknown }).version !== '1') {
    const version = (raw as { version?: unknown }).version
    throw new Error(`Unsupported graph version ${version === undefined ? '(none)' : JSON.stringify(version)}`)
  }
  const graph = GraphSchema.parse(raw)
  rejectParentCycle(graph.pages)
  rejectMissingElements(graph.actions)
  return graph
}

export async function loadGraph(file: string): Promise<Graph> {
  return parseGraph(JSON.parse(await fs.readFile(file, 'utf-8')))
}
