import type { Graph, GraphAction } from '../graph/schema'
import type { ActionManifest } from './types'

function definedOnly(fields: Partial<GraphAction>): Partial<GraphAction> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

function merge(manifest: ActionManifest, file: GraphAction | undefined): GraphAction {
  const { name, description, params, required } = manifest
  const base = definedOnly({ name, description, params: params ?? file?.params, required: required ?? file?.required })
  const overrides = file ? definedOnly({ description: file.description, keywords: file.keywords, page: file.page, element: file.element }) : {}
  const confirm = manifest.confirm === true || file?.confirm === true ? { confirm: true } : {}
  return { ...base, ...overrides, ...confirm } as GraphAction
}

// Only the manifest's declared fields are read, so nothing else a page registers can leak through.
// A browser action takes its wording and UI location from the file action of the same name.
// A repeated name replaces the earlier registration.
export function runnableActions(graph: Graph, manifest: ActionManifest[] = []): GraphAction[] {
  const byName = new Map(manifest.map(m => [m.name, m]))
  return [...byName.values()].map(m => merge(m, graph.actions.find(a => a.name === m.name)))
}
