import { z } from 'zod'
import { completeJson, createLLMClient, DEFAULT_MODEL, type ChatClient, type LLMConfig } from '../../llm/client'
import { errorMessage } from '../../errors'
import { inline } from '../../agent/text'
import type { InspectedRoute, SourceReader } from './page-inspect'
import { nameVerdict, ruleVerdict } from './navigable'
import { mapLimit, relativeTo } from '../util'
import { labelSummary, toElements } from './elements'

export type PageInsight = {
  hidden: boolean
  hiddenReason?: string
  title?: string
  description: string
  keywords: string[]
  controlDescriptions: Record<string, string>
  revealing: string[]
}

export type EnrichResult = {
  insights: Map<string, PageInsight>
  failures: { path: string; error: string }[]
}

export type EnrichOptions = {
  rootDir: string
  reader: SourceReader
  concurrency?: number
  maxSourceChars?: number
  client?: ChatClient
}

const MAX_KEYWORDS = 6
const MAX_CONTROL_NOTES = 8

const InsightSchema = z.object({
  navigable: z.boolean(),
  note: z.string().optional().nullable(),
  title: z.string().optional().nullable(),
  description: z.string().refine(text => inline(text) !== '', 'description is empty'),
  keywords: z.array(z.unknown()).optional().nullable(),
  controls: z.array(z.unknown()).optional().nullable(),
})

// Each keyword and control entry is checked on its own, so one bad entry doesn't cost the page its insight.
// `reveals` counts only as `true`, so a model's "yes" or `false` never marks a control.
const ControlSchema = z.object({ id: z.string(), description: z.string().optional().nullable(), reveals: z.unknown() })

const SYSTEM_PROMPT = `You map a web app's pages for an in-app assistant. Users type requests like "change my plan" or "invite a teammate"; the assistant takes them to the right page and highlights the right control.

You get one route: its path, the other routes in the app, the controls found in the page's code, and the code itself.

Return JSON: {"navigable": true|false, "note": "...", "title": "...", "description": "...", "keywords": ["..."], "controls": [{"id": "<control id>", "description": "..."}]}

- navigable: false when this is not a page a user would ask to be taken to: redirects, interstitials (loading screens, paywalls, upsell walls), auth callbacks, logout, error pages, internal test or debug pages, routes that render no UI. When false, "note" says why in a few words.
- title: the page name a user would say, e.g. "Billing" or "Team members".
- description: one sentence in the words a user would type, naming the main things they can see or do here. No implementation details, and don't just repeat the path.
- keywords: up to ${MAX_KEYWORDS} words or short phrases users would type for this page that the description doesn't contain, e.g. "pay", "upgrade" for billing.
- controls: up to ${MAX_CONTROL_NOTES} entries for the controls that matter: {"id": "<control id>", "description": "what the user can do with it"}. Use only ids from the list. Skip generic controls (close, cancel, back).
- Add "reveals": true to a control entry only when clicking it does nothing but show more UI on this page (open a dialog, drawer, form, panel, dropdown or menu), e.g. its handler only sets open/visible state. Such an entry may leave out "description". The assistant clicks these for the user, so leave out "reveals" when the click saves, submits, creates, deletes, sends, invites, pays or toggles a setting, even if a confirmation or success dialog appears afterwards, and leave it out when the code doesn't make clear what the click does.`

function sourceExcerpt(route: InspectedRoute, options: EnrichOptions): string {
  const budget = options.maxSourceChars ?? 12_000
  const parts: string[] = []
  let used = 0
  for (const file of route.files) {
    const content = options.reader.read(file)
    if (!content) continue
    const room = budget - used
    if (room < 400) break
    const body = content.length > room ? content.slice(0, room) + '\n/* ...truncated */' : content
    parts.push(`--- ${relativeTo(options.rootDir, file)}\n${body}`)
    used += body.length
  }
  return parts.join('\n\n') || '(source not found)'
}

function recordNote(routePath: string): string {
  const params = [...routePath.matchAll(/:(\w+)/g)].map(m => m[1])
  if (params.length === 0) return ''
  return `\nThis page is for one specific record (${params.map(p => ':' + p).join(', ')}). The assistant offers it only when the user is already looking at that record, so describe it as "this <record>'s ...", e.g. "This project's settings: rename it, change members".`
}

export function buildPagePrompt(route: InspectedRoute, allPaths: string[], options: EnrichOptions): string {
  const elements = toElements(route.controls)
  const controls = elements.length
    ? elements.map(e => `- ${e.id}: ${e.role ?? 'element'} "${e.label}"${e.to ? ` → ${e.to}` : ''}`).join('\n')
    : '(none found)'
  const others = allPaths.filter(p => p !== route.path).slice(0, 80).join(', ')
  return `Path: ${route.path}${recordNote(route.path)}\nOther routes: ${others || '(none)'}\n\nControls:\n${controls}\n\nCode:\n${sourceExcerpt(route, options)}`
}

function keywordsOf(entries: unknown[]): string[] {
  const texts = entries.flatMap(entry => (typeof entry === 'string' ? [inline(entry)] : []))
  return [...new Set(texts.filter(Boolean))].slice(0, MAX_KEYWORDS)
}

type ControlNotes = Pick<PageInsight, 'controlDescriptions' | 'revealing'>

function controlNotes(entries: unknown[], route: InspectedRoute): ControlNotes {
  const known = new Set(toElements(route.controls).map(e => e.id))
  const noted = new Set<string>()
  const notes: ControlNotes = { controlDescriptions: {}, revealing: [] }
  for (const entry of entries) {
    const parsed = ControlSchema.safeParse(entry)
    if (!parsed.success) continue
    const { id } = parsed.data
    const description = inline(parsed.data.description ?? '')
    const reveals = parsed.data.reveals === true
    if (!known.has(id) || noted.has(id) || (!description && !reveals)) continue
    if (noted.size >= MAX_CONTROL_NOTES) break
    noted.add(id)
    if (description) notes.controlDescriptions[id] = description
    if (reveals) notes.revealing.push(id)
  }
  return notes
}

export function toInsight(raw: unknown, route: InspectedRoute): PageInsight {
  const parsed = InsightSchema.parse(raw)
  const note = parsed.note ? inline(parsed.note) : ''
  const title = parsed.title ? inline(parsed.title) : ''
  return {
    hidden: !parsed.navigable,
    ...(!parsed.navigable && note ? { hiddenReason: note } : {}),
    ...(title ? { title } : {}),
    description: inline(parsed.description),
    keywords: keywordsOf(parsed.keywords ?? []),
    ...controlNotes(parsed.controls ?? [], route),
  }
}

function offlineInsight(route: InspectedRoute): PageInsight {
  const verdict = ruleVerdict(route) ?? nameVerdict(route.path)
  return {
    hidden: !!verdict,
    ...(verdict ? { hiddenReason: verdict.hiddenReason } : {}),
    ...(route.pageTitle ? { title: route.pageTitle } : {}),
    description: labelSummary({ path: route.path, title: route.pageTitle }, route.controls.map(c => c.label)),
    keywords: [],
    controlDescriptions: {},
    revealing: [],
  }
}

function isAccessError(err: unknown): boolean {
  const status = (err as { status?: number }).status
  return status === 401 || status === 403 || status === 404
}

export async function enrichRoutes(
  routes: InspectedRoute[],
  llmConfig: LLMConfig | null,
  options: EnrichOptions
): Promise<EnrichResult> {
  const insights = new Map<string, PageInsight>()
  const failures: EnrichResult['failures'] = []
  const needsModel = llmConfig ? routes.filter(r => !ruleVerdict(r)) : []
  for (const r of routes) if (!needsModel.includes(r)) insights.set(r.path, offlineInsight(r))
  if (!llmConfig || needsModel.length === 0) return { insights, failures }

  const client = options.client ?? createLLMClient(llmConfig)
  const model = llmConfig.model ?? DEFAULT_MODEL
  const allPaths = routes.map(r => r.path)
  let accessError: unknown = null

  await mapLimit(needsModel, options.concurrency ?? 6, async route => {
    try {
      if (accessError) throw accessError
      const reply = await completeJson(client, {
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildPagePrompt(route, allPaths, options) },
        ],
      })
      insights.set(route.path, toInsight(reply, route))
    } catch (err) {
      if (isAccessError(err)) accessError ??= err
      insights.set(route.path, offlineInsight(route))
      failures.push({ path: route.path, error: errorMessage(err) })
    }
  })

  return { insights, failures }
}
