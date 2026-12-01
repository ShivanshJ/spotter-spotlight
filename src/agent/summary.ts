import { titleOf } from '../graph/lookup'
import type { GraphAction, GraphElement, Page, Param, Surface } from '../graph/schema'
import type { View } from './view'

const MAX_CONTROLS = 20
const MAX_LISTED_PAGES = 5

function controlText(element: GraphElement, pagePaths: Set<string>): string {
  const target = element.to && pagePaths.has(element.to) ? ` → ${element.to}` : ''
  const opens = element.opens ? `, opens ${element.opens}` : ''
  const description = element.description ? `: ${element.description}` : ''
  return `${element.id} "${element.label}" (${element.role ?? 'element'}${target}${opens})${description}`
}

function controlsLine(elements: GraphElement[], pagePaths: Set<string>): string[] {
  if (elements.length === 0) return []
  const shown = elements.slice(0, MAX_CONTROLS).map(e => controlText(e, pagePaths))
  const more = elements.length > MAX_CONTROLS ? [`+${elements.length - MAX_CONTROLS} more`] : []
  return [`      controls: ${[...shown, ...more].join('; ')}`]
}

function pageLines(page: Page, pagePaths: Set<string>): string[] {
  const text = [`"${titleOf(page)}"`, page.description].filter(Boolean).join(' ')
  const keywords = page.keywords?.length ? ` (also: ${page.keywords.join(', ')})` : ''
  const parent = page.parent ? ` [in: ${page.parent}]` : ''
  return [`  - ${page.path}: ${text}${keywords}${parent}`, ...controlsLine(page.elements ?? [], pagePaths)]
}

function where(surface: Surface, opened: Set<string>): string {
  if (surface.on) {
    return surface.on.length > MAX_LISTED_PAGES ? ` (on ${surface.on.length} pages)` : ` (on ${surface.on.join(', ')})`
  }
  return opened.has(surface.id) ? '' : ' (every page)'
}

function surfaceLines(surface: Surface, opened: Set<string>, pagePaths: Set<string>): string[] {
  const description = surface.description ? ` ${surface.description}` : ''
  return [`  ${surface.id}${where(surface, opened)}:${description}`, ...controlsLine(surface.elements, pagePaths)]
}

function paramText(name: string, param: Param, required: Set<string>): string {
  const type = param.enum ? param.enum.map(v => JSON.stringify(v)).join(' | ') : param.type ?? 'string'
  return `${name}${required.has(name) ? '' : '?'}: ${type}`
}

function actionLine(action: GraphAction): string {
  const required = new Set(action.required ?? [])
  const params = Object.entries(action.params ?? {}).map(([name, param]) => paramText(name, param, required))
  const signature = params.length ? `(${params.join(', ')})` : ''
  const keywords = action.keywords?.length ? ` (also: ${action.keywords.join(', ')})` : ''
  const ui = action.page ? ` [in the UI: ${action.page}]` : ''
  const confirm = action.confirm ? ' [asks first]' : ''
  return `  - ${action.name}${signature}: ${action.description}${keywords}${ui}${confirm}`
}

function appLine(view: View): string {
  const app = view.graph.app
  if (!app?.name) return ''
  return `App: ${app.name}${app.description ? `. ${app.description}` : ''}\n\n`
}

export function summarizeView(view: View, actions: GraphAction[]): string {
  const { pages, surfaces } = view.graph
  const pagePaths = new Set(pages.map(p => p.path))
  const opened = view.opened
  const pageText = pages.flatMap(p => pageLines(p, pagePaths)).join('\n') || '  (none)'
  const surfaceText = surfaces.filter(s => s.elements.length > 0).flatMap(s => surfaceLines(s, opened, pagePaths))
  const shared = surfaceText.length ? `Shared controls:\n${surfaceText.join('\n')}\n\n` : ''
  const actionText = actions.map(actionLine).join('\n') || '  (none)'
  return `${appLine(view)}Pages:\n${pageText}\n\n${shared}Actions:\n${actionText}`
}
