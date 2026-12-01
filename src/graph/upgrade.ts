import type { PageAction, Route, SpotterConfig } from './v1'
import type { Graph, GraphElement, Page } from './schema'

const ROLE_SELECTOR = /^role=([a-z]+)\[name="((?:[^"\\]|\\.)*)"\]$/

export function snakeCase(name: string): string {
  return name.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase()
}

export function words(id: string): string {
  const spaced = snakeCase(id).replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function uniqueId(id: string, taken: Set<string>): string {
  let candidate = id
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}_${n}`
  taken.add(candidate)
  return candidate
}

export function elementId(key: string): string {
  return snakeCase(key) || 'control'
}

function elementFrom(key: string, selector: string, taken: Set<string>): GraphElement {
  const role = selector.match(ROLE_SELECTOR)
  const label = role ? role[2].replace(/\\(.)/g, '$1') : words(key)
  return { id: uniqueId(elementId(key), taken), label, ...(role ? { role: role[1] } : {}), selector }
}

function elementsOf(route: Route): GraphElement[] {
  const taken = new Set<string>()
  const elements = Object.entries(route.selectors ?? {}).map(([key, selector]) => elementFrom(key, selector, taken))
  for (const action of route.actions ?? []) addPageAction(elements, action, taken)
  return elements
}

function addPageAction(elements: GraphElement[], action: PageAction, taken: Set<string>): void {
  const match = elements.find(e => e.selector === action.selector)
  if (!match) {
    elements.push({ ...elementFrom(action.name, action.selector, taken), description: action.description })
    return
  }
  match.description = action.description
  const renamed = snakeCase(action.name)
  if (!renamed || taken.has(renamed)) return
  taken.delete(match.id)
  match.id = uniqueId(renamed, taken)
}

function hiddenFields(route: Route): Partial<Page> {
  if (route.navigable === true) return { hidden: false }
  if (route.navigable !== false) return {}
  return { hidden: true, ...(route.note ? { hiddenReason: route.note } : {}) }
}

function upgradeRoute(route: Route): Page {
  const elements = elementsOf(route)
  return {
    path: route.path,
    ...(route.title ? { title: route.title } : {}),
    ...(route.description ? { description: route.description } : {}),
    ...(route.reachableFrom?.[0] ? { parent: route.reachableFrom[0] } : {}),
    ...(elements.length ? { elements } : {}),
    ...hiddenFields(route),
  }
}

export function upgradeV1(config: SpotterConfig): Graph {
  return { version: '2', pages: config.routes.map(upgradeRoute), surfaces: [], actions: [] }
}
