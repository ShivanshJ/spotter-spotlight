import type { Graph, GraphAction } from '../graph/schema'
import type { ActionManifest } from './types'

function merge(manifest: ActionManifest, file: GraphAction | undefined): GraphAction {
  const params = manifest.params ?? file?.params
  const required = manifest.required ?? file?.required
  return {
    name: manifest.name,
    description: file?.description ?? manifest.description,
    ...(params ? { params } : {}),
    ...(required ? { required } : {}),
    ...(file?.keywords ? { keywords: file.keywords } : {}),
    ...(file?.page ? { page: file.page } : {}),
    ...(file?.element ? { element: file.element } : {}),
    ...(manifest.confirm === true || file?.confirm === true ? { confirm: true } : {}),
  }
}

// Only the manifest's declared fields are read, so nothing else a page registers can leak through.
// A browser action takes its wording and UI location from the file action of the same name.
// A repeated name replaces the earlier registration, which keeps its position.
export function runnableActions(graph: Graph, manifest: ActionManifest[] = []): GraphAction[] {
  const byName = new Map(manifest.map(m => [m.name, m]))
  return [...byName.values()].map(m => merge(m, graph.actions.find(a => a.name === m.name)))
}
