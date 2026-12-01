import type { Graph, GraphAction } from '../graph/schema'
import type { ActionManifest } from './types'

function fileOverrides(file: GraphAction | undefined): Partial<GraphAction> {
  if (!file) return {}
  const { description, keywords, confirm, page, element } = file
  return Object.fromEntries(Object.entries({ description, keywords, confirm, page, element }).filter(([, v]) => v !== undefined))
}

// A browser action takes its wording, confirm and UI location from the file action of the same name.
export function runnableActions(graph: Graph, manifest: ActionManifest[] = []): GraphAction[] {
  return manifest.map(m => {
    const file = graph.actions.find(a => a.name === m.name)
    const params = m.params ?? file?.params
    const required = m.required ?? file?.required
    return { ...m, ...(params ? { params } : {}), ...(required ? { required } : {}), ...fileOverrides(file) }
  })
}
