// The single place analyzer elements and generated descriptions are made, so enrich, the writer and the
// summary agree on ids and on what counts as generated.
import { claimId, elementId } from '../../graph/ids'
import { titleOf } from '../../graph/lookup'
import type { GraphElement, Page } from '../../graph/schema'
import type { Control } from './analyzers/extract'

const SUMMARY_LABELS = 5

export function placeholderDescription(routePath: string): string {
  const segments = routePath.split('/').filter(Boolean)
  if (segments.length === 0) return 'Home page'
  const words = segments.filter(s => !/^[:*]/.test(s)).map(s => s.charAt(0).toUpperCase() + s.slice(1))
  return words.join(' ') + (segments.some(s => s.startsWith(':')) ? ' detail page' : ' page')
}

// `revealing` adds `reveals` to controls the extractor didn't mark; it never removes one.
export function toElements(controls: Control[], descriptions: Record<string, string> = {}, revealing: string[] = []): GraphElement[] {
  const taken = new Set<string>()
  return controls.map(c => {
    const id = claimId(elementId(c.key), taken)
    return {
      id,
      label: c.label,
      ...(c.role ? { role: c.role } : {}),
      selector: c.selector,
      ...(descriptions[id] ? { description: descriptions[id] } : {}),
      ...(c.to ? { to: c.to } : {}),
      ...(c.opens ? { opens: c.opens } : {}),
      ...(c.reveals || revealing.includes(id) ? { reveals: true } : {}),
    }
  })
}

// The description used when there is no model: the page name and what is on it.
export function labelSummary(page: Pick<Page, 'path' | 'title'>, labels: string[]): string {
  const unique = [...new Set(labels.filter(Boolean))].slice(0, SUMMARY_LABELS)
  return unique.length ? `${titleOf(page)}: ${unique.join(', ')}` : placeholderDescription(page.path)
}

// A page whose description the analyzer wrote, not the developer.
export function isGenerated(page: Page): boolean {
  if (!page.description || page.description === page.path || page.description === placeholderDescription(page.path)) return true
  return page.description === labelSummary(page, (page.elements ?? []).map(e => e.label))
}
