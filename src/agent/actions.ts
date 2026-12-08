import { findElement, selectorOf, surfacesOn, type Located } from '../graph/lookup'
import { isRequestAction, pressesElement, type GraphAction, type Surface } from '../graph/schema'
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

// True when every surface in `surfaces` is shown directly on the page (not behind an opener)
// and resolves `elementId` to the exact same selector, so pressing any of them is unambiguous.
function sameDirectControl(view: View, surfaces: Surface[], elementId: string): boolean {
  if (surfaces.some(s => s.on === undefined && view.opened.has(s.id))) return false
  const selectors = new Set(
    surfaces.flatMap(s => s.elements.filter(e => e.id === elementId).map(selectorOf)).filter(Boolean),
  )
  return selectors.size === 1
}

// A control in a surface, pressed from the user's page when present there unambiguously (either
// only one holding surface is present on the page, or all present holders are directly shown and
// point at the exact same selector). A surface with no `on` that an element opens (a dialog) is
// shown only through its opener, so when the user's page doesn't reach it and only one surface
// holds the id, the press goes first to the first page in the view that does.
function surfacePressTarget(view: View, elementId: string, here: Located | null): PressTarget | null {
  const holders = view.surfacesWith.get(elementId) ?? []
  if (holders.length === 0) return null
  if (here?.surface && holders.includes(here.surface.id)) {
    const presentHolders = surfacesOn(currentContext(view)).filter(s => holders.includes(s.id))
    if (presentHolders.length === 1 || sameDirectControl(view, presentHolders, elementId)) {
      return { located: here, fills: [] }
    }
    return null
  }
  if (holders.length !== 1) return null
  const surface = view.graph.surfaces.find(s => s.id === holders[0])
  if (!surface || surface.on || !view.opened.has(surface.id)) return null
  for (const page of view.graph.pages) {
    const located = findElement(pageContext(view, page), elementId)
    if (located?.surface?.id === surface.id) return { located, page, fills: [] }
  }
  return null
}

// Where a click action's control (or a form action's submit control) can be pressed for this request.
// With no `page` the control is in a surface (see surfacePressTarget). With a `page` it is that page's control:
// pressed in place when the user's page finds the same control, else after going to the page.
// An id that finds another control (a page's own control shadowing a surface's, or a different
// page's control with the same id) is never pressed.
export function pressTarget(view: View, action: GraphAction): PressTarget | null {
  if (!pressesElement(action) || !action.element) return null
  const here = findElement(currentContext(view), action.element)
  if (!action.page) return surfacePressTarget(view, action.element, here)
  const page = pageOfPattern(view, action.page)
  const intended = page ? findElement(pageContext(view, page), action.element) : null
  if (!page || !intended) return null
  const onItsPage = view.current.pattern === action.page
  const same = here !== null && sameLocation(here, intended) && (here.surface !== undefined || onItsPage)
  return same ? { located: here, fills: [] } : { located: intended, page, fills: [] }
}

// A request action is runnable from any page unless its owning page is hidden or denied by routeFilter.
export function isRequestRunnable(view: View, action: GraphAction): boolean {
  if (!isRequestAction(action) || !action.request) return false
  return !action.page || !view.deniedPatterns.has(action.page)
}

// Only the manifest's declared fields are read, so nothing else a page registers can leak through.
// A browser action takes its wording and UI location from the file action of the same name.
// A repeated name replaces the earlier registration, which keeps its position.
// Request, click and form actions the user can reach follow, in file order; a registered action of the same name wins.
export function runnableActions(view: View, manifest: ActionManifest[] = []): GraphAction[] {
  const fileActions = view.graph.actions
  const byName = new Map(manifest.map(m => [m.name, m]))
  const registered = [...byName.values()].map(m => merge(m, fileActions.find(a => a.name === m.name)))
  const fileRunnable = fileActions.filter(
    a => !byName.has(a.name) && (isRequestRunnable(view, a) || pressTarget(view, a) !== null),
  )
  return [...registered, ...fileRunnable]
}
