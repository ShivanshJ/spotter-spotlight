// Navigation steps. Spec: "Navigation steps" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
import { findControlTo, findElement, isClickable, openerLocated, selectorOf, titleOf, type Located, type PageContext } from '../graph/lookup'
import type { GraphElement, Page } from '../graph/schema'
import type { FieldValue, NavigateReply, NavigateStep } from './types'
import { currentContext, pageContext, type View } from './view'

const MAX_PARENTS = 3
const MAX_CRUMB_PARENTS = 2

export type StepTarget = { page: Page; elementId?: string }
export type Fill = { element: GraphElement; value: FieldValue }
// A control to press. `page` is the page to go to first; none when the control is reached from the user's page.
// `fills` are the fields a form action fills, in order, before its submit control is pressed.
export type PressTarget = { located: Located; page?: Page; fills: Fill[] }

function linkStep(page: Page): NavigateStep {
  return { selector: `a[href="${page.path}"]`, description: `Go to ${titleOf(page)}`, interactionType: 'click', path: page.path }
}

function stepFor(element: GraphElement, path: string | undefined): NavigateStep {
  return {
    selector: selectorOf(element)!,
    description: element.description ?? element.label,
    interactionType: isClickable(element) ? 'click' : 'none',
    ...(path ? { path } : {}),
  }
}

// The located controls to press to reach `located`, outermost opener first. A surface that is not
// found opened, or is opened from itself, ends the chain.
export function locatedChain(context: PageContext, located: Located): Located[] {
  const chain: Located[] = [located]
  const seen = new Set<string>()
  let surface = located.surface
  while (surface && !seen.has(surface.id)) {
    seen.add(surface.id)
    const opener = openerLocated(context, surface.id)
    if (!opener) break
    chain.unshift(opener)
    surface = opener.surface
  }
  return chain
}

function controlsTo(context: PageContext, located: Located): GraphElement[] {
  return locatedChain(context, located).map(item => item.element)
}

// Every step that leads to a page carries that page's path, so the widget can jump there when a
// control is missing. Steps that reveal a control carry none.
function stepsThrough(context: PageContext, located: Located, path?: string): NavigateStep[] {
  return controlsTo(context, located).map(element => stepFor(element, path))
}

function parentOf(view: View, page: Page): Page | undefined {
  return page.parent ? view.graph.pages.find(p => p.path === page.parent) : undefined
}

// Steps from the page the user is on (view.current, which may be a hidden page) to the target.
function stepsToPage(view: View, target: Page): NavigateStep[] {
  const context = currentContext(view)
  const walk = (page: Page, depth: number): NavigateStep[] => {
    if (page.path === context.page.path) return []
    const direct = findControlTo(context, page.path)
    if (direct) return stepsThrough(context, direct, page.path)
    const parent = depth < MAX_PARENTS ? parentOf(view, page) : undefined
    return [...(parent ? walk(parent, depth + 1) : []), linkStep(page)]
  }
  return walk(target, 0)
}

export function breadcrumb(view: View, page: Page): string[] {
  const crumbs = [titleOf(page)]
  let parent = parentOf(view, page)
  while (parent && crumbs.length <= MAX_CRUMB_PARENTS) {
    crumbs.unshift(titleOf(parent))
    parent = parentOf(view, parent)
  }
  return crumbs
}

function messageOnPage(crumbs: string[], located: Located | null): string {
  return located ? `Here it is: ${located.element.label}.` : `You're already on ${crumbs[crumbs.length - 1]}.`
}

// The goal can be the very control that leads to its page: a link to the page, or a click action's
// control that navigates. The page steps already clicked it, so its own chain (openers, then the
// control again) is dropped. The last page step stays for its path, and becomes a press when the
// goal is one, because the user asked for the action.
function joinSteps(pageSteps: NavigateStep[], goalSteps: NavigateStep[]): NavigateStep[] {
  const last = pageSteps[pageSteps.length - 1]
  const goal = goalSteps[goalSteps.length - 1]
  if (!last || !goal || last.selector !== goal.selector) return [...pageSteps, ...goalSteps]
  const reached: NavigateStep = goal.interactionType === 'press' ? { ...last, interactionType: 'press' } : last
  return [...pageSteps.slice(0, -1), reached]
}

function fillStep(fill: Fill): NavigateStep {
  return { ...stepFor(fill.element, undefined), interactionType: 'fill', value: fill.value }
}

// The user asked for what the click does, so the control itself is pressed. The openers come first,
// so a form's fields are open when they are filled.
function pressThrough(context: PageContext, target: PressTarget): NavigateStep[] {
  const steps = stepsThrough(context, target.located)
  const fills = target.fills.map(fillStep)
  return [...steps.slice(0, -1), ...fills, { ...steps[steps.length - 1], interactionType: 'press' }]
}

// Where the control is looked up: on the page the press goes to first, else on the user's page.
export function pressContext(view: View, target: PressTarget): PageContext {
  return target.page ? pageContext(view, target.page) : currentContext(view)
}

export function pressReply(view: View, target: PressTarget, message: string): NavigateReply {
  const page = target.page ?? view.current.page
  return {
    type: 'navigate',
    message,
    steps: joinSteps(target.page ? stepsToPage(view, target.page) : [], pressThrough(pressContext(view, target), target)),
    path: page.path,
    breadcrumb: breadcrumb(view, page),
  }
}

export function navigateReply(view: View, target: StepTarget): NavigateReply {
  const context = pageContext(view, target.page)
  const located = target.elementId ? findElement(context, target.elementId) : null
  const crumbs = breadcrumb(view, target.page)
  const onPage = view.current.page.path === target.page.path
  return {
    type: 'navigate',
    message: onPage ? messageOnPage(crumbs, located) : `Taking you to ${crumbs.join(' → ')}.`,
    steps: joinSteps(stepsToPage(view, target.page), located ? stepsThrough(context, located) : []),
    path: target.page.path,
    breadcrumb: crumbs,
  }
}
