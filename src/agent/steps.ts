// Navigation steps. Spec: "Navigation steps" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
import { findControlTo, findElement, isClickable, openerOf, selectorOf, titleOf, type Located, type PageContext } from '../graph/lookup'
import type { GraphElement, Page } from '../graph/schema'
import type { NavigateReply, NavigateStep } from './types'
import { currentContext, pageContext, type View } from './view'

const MAX_PARENTS = 3
const MAX_CRUMB_PARENTS = 2

export type StepTarget = { page: Page; elementId?: string }

function linkStep(page: Page): NavigateStep {
  return { selector: `a[href="${page.path}"]`, description: `Go to ${titleOf(page)}`, interactionType: 'click', path: page.path }
}

function controlStep(element: GraphElement): NavigateStep[] {
  const selector = selectorOf(element)
  if (!selector) return []
  return [{
    selector,
    description: element.description ?? element.label,
    interactionType: isClickable(element) ? 'click' : 'none',
    ...(element.to ? { path: element.to } : {}),
  }]
}

function withOpener(context: PageContext, located: Located): NavigateStep[] {
  const opener = located.surface ? openerOf(context, located.surface.id) : null
  return [...(opener ? controlStep(opener) : []), ...controlStep(located.element)]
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
    if (direct) return withOpener(context, direct)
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

export function navigateReply(view: View, target: StepTarget): NavigateReply {
  const context = pageContext(view, target.page)
  const located = target.elementId ? findElement(context, target.elementId) : null
  const crumbs = breadcrumb(view, target.page)
  const onPage = view.current.page.path === target.page.path
  return {
    type: 'navigate',
    message: onPage ? messageOnPage(crumbs, located) : `Taking you to ${crumbs.join(' → ')}.`,
    steps: [...stepsToPage(view, target.page), ...(located ? withOpener(context, located) : [])],
    path: target.page.path,
    breadcrumb: crumbs,
  }
}
