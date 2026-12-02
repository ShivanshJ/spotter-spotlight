import { findElement } from '../graph/lookup'
import type { GraphAction } from '../graph/schema'
import type { PressTarget } from './steps'
import type { ActionManifest } from './types'
import { currentContext, pageContext, pathOfPattern, type View } from './view'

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

// Where a click action's control can be pressed for this request: from the user's page (its own
// controls or the surfaces present there), else on its `page` when that page is in the view.
export function clickTarget(view: View, action: GraphAction): PressTarget | null {
  if (action.run !== 'click' || !action.element) return null
  const here = findElement(currentContext(view), action.element)
  if (here) return { located: here }
  const path = action.page ? pathOfPattern(view, action.page) : undefined
  const page = path ? view.graph.pages.find(p => p.path === path) : undefined
  const located = page ? findElement(pageContext(view, page), action.element) : null
  return page && located ? { located, page } : null
}

// Only the manifest's declared fields are read, so nothing else a page registers can leak through.
// A browser action takes its wording and UI location from the file action of the same name.
// A repeated name replaces the earlier registration, which keeps its position.
// Click actions the user can reach follow, in file order; a registered action of the same name wins.
export function runnableActions(view: View, manifest: ActionManifest[] = []): GraphAction[] {
  const fileActions = view.graph.actions
  const byName = new Map(manifest.map(m => [m.name, m]))
  const registered = [...byName.values()].map(m => merge(m, fileActions.find(a => a.name === m.name)))
  const clicks = fileActions.filter(a => !byName.has(a.name) && clickTarget(view, a) !== null)
  return [...registered, ...clicks]
}
