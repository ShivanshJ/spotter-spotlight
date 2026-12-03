import { findElement, type Located } from '../graph/lookup'
import type { GraphAction } from '../graph/schema'
import type { PressTarget } from './steps'
import type { ActionManifest } from './types'
import { currentContext, pageContext, pageOfPattern, type View } from './view'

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

// Compared by where they sit, not by object: the view copies elements when it fills or trims them.
// Lookup by id finds the first match, so the same surface (or the same page) and id is the same control.
function sameLocation(here: Located, intended: Located): boolean {
  return here.surface?.id === intended.surface?.id
}

// Where a click action's control (or a form action's submit control) can be pressed for this request.
// With no `page` the control is in a surface, pressed from the user's page when present there; its id
// must be one only that surface uses. With a `page` it is that page's control: pressed in place when
// the user's page finds the same control, else after going to the page.
// An id that finds another control (a page's own control shadowing a surface's, or a different
// page's control with the same id) is never pressed.
export function clickTarget(view: View, action: GraphAction): PressTarget | null {
  if ((action.run !== 'click' && action.run !== 'form') || !action.element) return null
  const here = findElement(currentContext(view), action.element)
  if (!action.page) {
    const holders = view.surfacesWith.get(action.element) ?? []
    return here?.surface && holders.length === 1 && here.surface.id === holders[0] ? { located: here } : null
  }
  const page = pageOfPattern(view, action.page)
  const intended = page ? findElement(pageContext(view, page), action.element) : null
  if (!page || !intended) return null
  const onItsPage = view.current.pattern === action.page
  const same = here !== null && sameLocation(here, intended) && (here.surface !== undefined || onItsPage)
  return same ? { located: here } : { located: intended, page }
}

// Only the manifest's declared fields are read, so nothing else a page registers can leak through.
// A browser action takes its wording and UI location from the file action of the same name.
// A repeated name replaces the earlier registration, which keeps its position.
// Click and form actions the user can reach follow, in file order; a registered action of the same name wins.
export function runnableActions(view: View, manifest: ActionManifest[] = []): GraphAction[] {
  const fileActions = view.graph.actions
  const byName = new Map(manifest.map(m => [m.name, m]))
  const registered = [...byName.values()].map(m => merge(m, fileActions.find(a => a.name === m.name)))
  const clicks = fileActions.filter(a => !byName.has(a.name) && clickTarget(view, a) !== null)
  return [...registered, ...clicks]
}
