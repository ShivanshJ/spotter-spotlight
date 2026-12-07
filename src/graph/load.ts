import fs from 'fs/promises'
import { IDENTIFIER } from './ids'
import { GraphSchema, isRequestAction, pressesElement, type Graph, type GraphAction, type Page } from './schema'

const URL_PARAM = /\{([^}]+)\}/g

export function parseGraph(raw: unknown): Graph {
  if (raw && typeof raw === 'object' && (raw as { version?: unknown }).version !== '1') {
    const version = (raw as { version?: unknown }).version
    throw new Error(`Unsupported graph version ${version === undefined ? '(none)' : JSON.stringify(version)}`)
  }
  const graph = GraphSchema.parse(raw)
  rejectParentCycle(graph.pages)
  rejectMissingElements(graph.actions)
  rejectInvalidRequests(graph.actions)
  return graph
}

export async function loadGraph(file: string): Promise<Graph> {
  return parseGraph(JSON.parse(await fs.readFile(file, 'utf-8')))
}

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
    if (pressesElement(action) && !action.element) throw new Error(`Action ${action.name}: run "${action.run}" needs an element`)
    const params = action.run === 'form' ? Object.entries(action.params ?? {}) : []
    const fieldless = params.find(([, param]) => !param.element)
    if (fieldless) throw new Error(`Action ${action.name}: param ${fieldless[0]} needs an element`)
  }
}

function hasParentSegment(url: string): boolean {
  return url.split('?')[0].split('/').some(seg => seg === '..')
}

function rejectInvalidRequest(action: GraphAction): void {
  if (!isRequestAction(action)) return
  const req = action.request
  if (!req) throw new Error(`Action ${action.name}: run "request" needs a request`)
  if (hasParentSegment(req.url)) throw new Error(`Action ${action.name}: request url cannot contain ".."`)
  const paramNames = new Set(Object.keys(action.params ?? {}))
  for (const match of req.url.matchAll(URL_PARAM)) {
    const name = match[1]
    if (!IDENTIFIER.test(name) || !paramNames.has(name)) {
      throw new Error(`Action ${action.name}: request url param ${name} is not in params`)
    }
  }
  for (const param of [...Object.values(req.query ?? {}), ...Object.values(req.body ?? {})]) {
    if (!paramNames.has(param)) throw new Error(`Action ${action.name}: request param ${param} is not in params`)
  }
}

function rejectInvalidRequests(actions: GraphAction[]): void {
  for (const action of actions) rejectInvalidRequest(action)
}
