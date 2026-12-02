import { surfacesOn, titleOf } from '../graph/lookup'
import type { GraphAction, GraphElement, Page, Param, Surface } from '../graph/schema'
import { inline } from './text'
import { pageContext, pathOfPattern, type View } from './view'

const MAX_CONTROLS = 20
const MAX_LISTED_PAGES = 5

function quoted(text: string): string {
  return JSON.stringify(inline(text))
}

function controlText(element: GraphElement, pagePaths: Set<string>): string {
  const target = element.to && pagePaths.has(element.to) ? ` → ${element.to}` : ''
  const opens = element.opens ? `, opens ${element.opens}` : ''
  const description = inline(element.description ?? '')
  return `${element.id} ${quoted(element.label)} (${element.role ?? 'element'}${target}${opens})${description ? `: ${description}` : ''}`
}

function controlsLine(elements: GraphElement[], pagePaths: Set<string>): string[] {
  if (elements.length === 0) return []
  const shown = elements.slice(0, MAX_CONTROLS).map(e => controlText(e, pagePaths))
  const more = elements.length > MAX_CONTROLS ? [`+${elements.length - MAX_CONTROLS} more`] : []
  return [`      controls: ${[...shown, ...more].join('; ')}`]
}

function pageLines(page: Page, pagePaths: Set<string>): string[] {
  const text = [quoted(titleOf(page)), inline(page.description ?? '')].filter(Boolean).join(' ')
  const parent = page.parent ? ` [in: ${page.parent}]` : ''
  return [`  - ${page.path}: ${text}${keywordsNote(page.keywords)}${parent}`, ...controlsLine(page.elements ?? [], pagePaths)]
}

function presence(surface: Surface, view: View, presentOn: string[]): string {
  if (!surface.on && view.opened.has(surface.id)) return ''
  if (presentOn.length === view.graph.pages.length) return ' (every page)'
  return presentOn.length > MAX_LISTED_PAGES ? ` (on ${presentOn.length} pages)` : ` (on ${presentOn.join(', ')})`
}

function surfaceLines(surface: Surface, note: string, pagePaths: Set<string>): string[] {
  const description = inline(surface.description ?? '')
  return [`  ${surface.id}${note}:${description ? ` ${description}` : ''}`, ...controlsLine(surface.elements, pagePaths)]
}

function sharedLines(view: View, pagePaths: Set<string>): string[] {
  const presentIn = new Map<string, string[]>()
  for (const page of view.graph.pages) {
    for (const surface of surfacesOn(pageContext(view, page))) {
      if (!presentIn.has(surface.id)) presentIn.set(surface.id, [])
      presentIn.get(surface.id)!.push(page.path)
    }
  }
  return view.graph.surfaces
    .filter(s => s.elements.length > 0 && presentIn.has(s.id))
    .flatMap(s => surfaceLines(s, presence(s, view, presentIn.get(s.id)!), pagePaths))
}

function paramText(name: string, param: Param, required: Set<string>): string {
  const type = param.enum ? param.enum.map(v => JSON.stringify(v)).join(' | ') : param.type ?? 'string'
  return `${name}${required.has(name) ? '' : '?'}: ${type}`
}

function keywordsNote(keywords: string[] | undefined): string {
  const words = (keywords ?? []).map(inline).filter(Boolean)
  return words.length ? ` (also: ${words.join(', ')})` : ''
}

function actionLine(action: GraphAction, view: View): string {
  const required = new Set(action.required ?? [])
  const params = Object.entries(action.params ?? {}).map(([name, param]) => paramText(name, param, required))
  const signature = params.length ? `(${params.join(', ')})` : ''
  const path = action.page ? pathOfPattern(view, action.page) : undefined
  const ui = path ? ` [in the UI: ${path}]` : ''
  const confirm = action.confirm ? ' [asks first]' : ''
  return `  - ${action.name}${signature}: ${inline(action.description)}${keywordsNote(action.keywords)}${ui}${confirm}`
}

function appLine(view: View): string {
  const app = view.graph.app
  const name = inline(app?.name ?? '')
  if (!name) return ''
  const description = inline(app?.description ?? '')
  return `App: ${name}${description ? `. ${description}` : ''}\n\n`
}

function userLine(view: View): string {
  const path = view.current.page.path
  if (!path) return ''
  const page = view.graph.pages.find(p => p.path === path)
  return `User is on: ${path}${page ? ` ${quoted(titleOf(page))}` : ''}\n\n`
}

export function summarizeView(view: View, actions: GraphAction[]): string {
  const pagePaths = new Set(view.graph.pages.map(p => p.path))
  const pageText = view.graph.pages.flatMap(p => pageLines(p, pagePaths)).join('\n') || '  (none)'
  const surfaceText = sharedLines(view, pagePaths)
  const shared = surfaceText.length ? `Shared controls:\n${surfaceText.join('\n')}\n\n` : ''
  const actionText = actions.map(a => actionLine(a, view)).join('\n') || '  (none)'
  return `${appLine(view)}${userLine(view)}Pages:\n${pageText}\n\n${shared}Actions:\n${actionText}`
}
