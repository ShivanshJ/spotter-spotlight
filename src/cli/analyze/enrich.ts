import { z } from 'zod'
import {
  completeJson,
  createLLMClient,
  DEFAULT_MODEL,
  LLMTimeoutError,
  type ChatClient,
  type ChatMessage,
  type LLMConfig,
} from '../../llm/client'
import { errorMessage } from '../../errors'
import { inline } from '../../agent/text'
import type { InspectedRoute, SurfaceScan, SourceReader } from './page-inspect'
import type { Control } from './analyzers/extract'
import type { GraphElement, Param } from '../../graph/schema'
import { snakeCase } from '../../graph/ids'
import { nameVerdict, ruleVerdict } from './navigable'
import { mapLimit, relativeTo } from '../util'
import { labelSummary, toElements } from './elements'

export { enrichApis, offlineApiActions, toApiActions, buildApiPrompt, type ApiEnrichResult } from './enrich-apis'

// A form the model named as something users ask for: its submit control and its params, each filling a field.
export type FormAction = { submit: string; name: string; description: string; params: Record<string, Param>; required?: string[] }

// `doing` maps a control id to what clicking it does, as a command, for controls whose click completes a change.
export type ControlNotes = {
  controlDescriptions: Record<string, string>
  revealing: string[]
  doing: Record<string, string>
  formActions: FormAction[]
}

export type PageInsight = ControlNotes & {
  hidden: boolean
  hiddenReason?: string
  title?: string
  description: string
  keywords: string[]
}

// A surface's `reveals` marks aren't written (its prior marks always win), so its notes leave them out.
// `description` says what the shared area is, when the model gave one.
export type SurfaceNotes = Pick<ControlNotes, 'controlDescriptions' | 'doing' | 'formActions'> & { description?: string }

export type SurfaceEnrichResult = { notes: SurfaceNotes; error?: string }

// `accessDenied`: the model refused the key, so no further call (the surfaces') is worth making.
export type EnrichResult = {
  insights: Map<string, PageInsight>
  failures: { path: string; error: string }[]
  accessDenied: boolean
}

export type EnrichOptions = {
  rootDir: string
  reader: SourceReader
  concurrency?: number
  maxSourceChars?: number
  client?: ChatClient
}

export async function enrichRoutes(
  routes: InspectedRoute[],
  llmConfig: LLMConfig | null,
  options: EnrichOptions,
): Promise<EnrichResult> {
  const insights = new Map<string, PageInsight>()
  const failures: EnrichResult['failures'] = []
  const needsModel = llmConfig ? routes.filter(r => !ruleVerdict(r)) : []
  for (const r of routes) if (!needsModel.includes(r)) insights.set(r.path, offlineInsight(r))
  if (!llmConfig || needsModel.length === 0) return { insights, failures, accessDenied: false }

  const client = options.client ?? createAnalyzeClient(llmConfig)
  const model = llmConfig.model ?? DEFAULT_MODEL
  const allPaths = routes.map(r => r.path)
  let accessError: unknown = null

  await mapLimit(needsModel, options.concurrency ?? DEFAULT_CONCURRENCY, async route => {
    try {
      if (accessError) throw accessError
      const reply = await completeAnalyzeJson(client, {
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

  return { insights, failures, accessDenied: !!accessError }
}

// Each surface the analyzer finds (the app shell, a shared side nav) gets one call of its own, so controls in shared
// UI (Log out in the user menu) are described and classified too.
export async function enrichSurface(
  surface: SurfaceScan,
  llmConfig: LLMConfig | null,
  options: EnrichOptions,
): Promise<SurfaceEnrichResult> {
  const none = surfaceNotes(emptyNotes())
  if (!llmConfig) return { notes: none }
  try {
    const reply = await completeAnalyzeJson(options.client ?? createAnalyzeClient(llmConfig), {
      model: llmConfig.model ?? DEFAULT_MODEL,
      messages: [
        { role: 'system', content: SURFACE_PROMPT },
        { role: 'user', content: buildSurfacePrompt(surface, options) },
      ],
    })
    const parsed = SurfaceInsightSchema.parse(reply)
    const description = typeof parsed.description === 'string' ? inline(parsed.description) : ''
    return { notes: { ...surfaceNotes(controlNotes(parsed, surface)), ...(description ? { description } : {}) } }
  } catch (err) {
    return { notes: none, error: errorMessage(err) }
  }
}

export function createAnalyzeClient(llmConfig: LLMConfig): ChatClient {
  return createLLMClient({ ...llmConfig, timeoutMs: llmConfig.timeoutMs ?? ANALYZE_LLM_TIMEOUT_MS })
}

export async function completeAnalyzeJson(
  client: ChatClient,
  request: { model: string; messages: ChatMessage[] },
): Promise<unknown> {
  const timeoutMs = client.timeoutMs ?? ANALYZE_LLM_TIMEOUT_MS
  try {
    return await completeJson(client, { ...request, timeoutMs })
  } catch (err) {
    if (!(err instanceof LLMTimeoutError)) throw err
    return completeJson(client, { ...request, timeoutMs })
  }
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
    ...controlNotes(parsed, route),
  }
}

export function buildPagePrompt(route: InspectedRoute, allPaths: string[], options: EnrichOptions): string {
  const others = allPaths.filter(p => p !== route.path).slice(0, MAX_LISTED_ROUTES).join(', ')
  return `Path: ${route.path}${recordNote(route.path)}\nOther routes: ${others || '(none)'}\n\nControls:\n${controlList(route.controls)}${formList(route)}\n\nCode:\n${sourceExcerpt(route.files, options)}`
}

export function buildSurfacePrompt(surface: SurfaceScan, options: EnrichOptions): string {
  const pages = surface.pages.slice(0, MAX_LISTED_ROUTES).join(', ')
  return `Shown on: ${pages || '(none)'}\n\nControls:\n${controlList(surface.controls)}${formList(surface)}\n\nCode:\n${sourceExcerpt(surface.files, options)}`
}

type Scanned = Pick<SurfaceScan, 'controls' | 'forms'>

// A form as the model sees it: its submit control and fields by element id.
type ScannedForm = { submit: string; fields: Map<string, Control> }

type ModelNotes = { controls?: unknown[] | null; forms?: unknown[] | null }

function offlineInsight(route: InspectedRoute): PageInsight {
  const verdict = ruleVerdict(route) ?? nameVerdict(route.path)
  return {
    hidden: !!verdict,
    ...(verdict ? { hiddenReason: verdict.hiddenReason } : {}),
    ...(route.pageTitle ? { title: route.pageTitle } : {}),
    description: labelSummary({ path: route.path, title: route.pageTitle }, route.controls.map(c => c.label)),
    keywords: [],
    ...emptyNotes(),
  }
}

// The model's notes on the controls and forms of a page or surface; entries the scan doesn't back are dropped. A form's
// submit control is pressed by its form action, after its fields are filled, never as a click action.
function controlNotes(reply: ModelNotes, scanned: Scanned): ControlNotes {
  const elements = toElements(scanned.controls)
  const forms = scannedForms(scanned)
  const known = new Set(elements.map(e => e.id))
  const unpressable = new Set([...elements.filter(isUnpressable).map(e => e.id), ...forms.map(f => f.submit)])
  const noted = new Set<string>()
  const notes = emptyNotes()
  notes.formActions = formActions(reply.forms ?? [], forms)
  for (const entry of reply.controls ?? []) {
    const parsed = ControlSchema.safeParse(entry)
    if (!parsed.success) continue
    const { id } = parsed.data
    const description = inline(parsed.data.description ?? '')
    const reveals = parsed.data.reveals === true
    const does = doesOf(parsed.data, unpressable)
    if (!known.has(id) || noted.has(id) || (!description && !reveals && !does)) continue
    if (noted.size >= MAX_CONTROL_NOTES) break
    noted.add(id)
    if (description) notes.controlDescriptions[id] = description
    if (reveals) notes.revealing.push(id)
    if (does) notes.doing[id] = does
  }
  return notes
}

// Each entry is checked on its own, and only forms the scan found count, once each.
function formActions(entries: unknown[], forms: ScannedForm[]): FormAction[] {
  const actions: FormAction[] = []
  for (const entry of entries) {
    const parsed = FormSchema.safeParse(entry)
    if (!parsed.success || actions.some(a => a.submit === parsed.data.submit)) continue
    const form = forms.find(f => f.submit === parsed.data.submit)
    const action = form ? formAction(parsed.data, form) : null
    if (action) actions.push(action)
  }
  return actions
}

// Params follow the form's field order, which is the order Spotter fills them in. A field the model didn't list is left out.
function formAction(entry: z.infer<typeof FormSchema>, form: ScannedForm): FormAction | null {
  const params: Record<string, Param> = {}
  const required: string[] = []
  for (const [fieldId, field] of form.fields) {
    const given = entry.params[fieldId]
    const param = given ? snakeCase(given.param) : ''
    if (!param || params[param]) continue
    params[param] = paramOf(fieldId, field, inline(given.description ?? ''))
    if (field.required) required.push(param)
  }
  const name = snakeCase(entry.name)
  const description = inline(entry.description)
  if (!name || !description || Object.keys(params).length === 0) return null
  return { submit: form.submit, name, description, params, ...(required.length ? { required } : {}) }
}

type SourceEntry = { file: string; content: string }

// Water-filling allocation so small files keep their full content while larger files split the remaining budget evenly.
function allocateSourceBudget(entries: readonly SourceEntry[], budget: number): Map<number, number> {
  const shares = new Map<number, number>()
  let remaining = budget
  let pending = entries.map((entry, index) => ({ index, length: entry.content.length }))
  while (pending.length > 0 && remaining > 0) {
    const even = Math.floor(remaining / pending.length)
    const fitting = pending.filter(item => item.length <= even)
    if (fitting.length > 0) {
      for (const item of fitting) {
        shares.set(item.index, item.length)
        remaining -= item.length
      }
      pending = pending.filter(item => item.length > even)
      continue
    }
    if (even < MIN_EXCERPT_ROOM_CHARS) {
      const count = Math.floor(remaining / MIN_EXCERPT_ROOM_CHARS)
      if (count === 0) break
      pending = pending.slice(0, count)
      continue
    }
    for (const item of pending) shares.set(item.index, even)
    break
  }
  return shares
}

function sourceExcerpt(files: string[], options: EnrichOptions): string {
  const budget = options.maxSourceChars ?? DEFAULT_MAX_SOURCE_CHARS
  const entries: SourceEntry[] = []
  for (const file of files) {
    const content = options.reader.read(file)
    if (content) entries.push({ file, content })
  }
  if (entries.length === 0) return '(source not found)'
  const shares = allocateSourceBudget(entries, budget)
  const parts: string[] = []
  entries.forEach(({ file, content }, index) => {
    const share = shares.get(index)
    if (share === undefined) return
    const body = content.length > share
      ? content.slice(0, Math.max(0, share - TRUNCATED_SUFFIX.length)) + TRUNCATED_SUFFIX
      : content
    parts.push(`--- ${relativeTo(options.rootDir, file)}\n${body}`)
  })
  return parts.join('\n\n') || '(source not found)'
}

function controlList(controls: Control[]): string {
  const elements = toElements(controls)
  if (elements.length === 0) return '(none found)'
  return elements.map(e => `- ${e.id}: ${e.role ?? 'element'} "${e.label}"${e.to ? ` → ${e.to}` : ''}`).join('\n')
}

// Left out when there is no form, so most prompts don't change.
function formList(scanned: Scanned): string {
  const forms = scannedForms(scanned)
  if (forms.length === 0) return ''
  const lines = forms.map(f => `- submit ${f.submit}, fields: ${[...f.fields].map(([id, field]) => fieldNote(id, field)).join(', ')}`)
  return `\n\nForms:\n${lines.join('\n')}`
}

function scannedForms({ controls, forms }: Scanned): ScannedForm[] {
  const elements = toElements(controls)
  const byKey = new Map(controls.map((c, n) => [c.key, { id: elements[n].id, control: c }]))
  return forms.flatMap(form => {
    const submit = byKey.get(form.submit)?.id
    const fields = form.fields.flatMap(key => {
      const field = byKey.get(key)
      return field ? [[field.id, field.control] as const] : []
    })
    return submit && fields.length ? [{ submit, fields: new Map(fields) }] : []
  })
}

function fieldNote(id: string, field: Control): string {
  return id + (field.options ? ` (${field.options.join(' | ')})` : '') + (field.required ? ' required' : '')
}

function recordNote(routePath: string): string {
  const params = [...routePath.matchAll(/:(\w+)/g)].map(m => m[1])
  if (params.length === 0) return ''
  return `\nThis page is for one specific record (${params.map(p => ':' + p).join(', ')}). The assistant offers it only when the user is already looking at that record, so describe it as "this <record>'s ...", e.g. "This project's settings: rename it, change members".`
}

// Only a click that completes a change is pressed for the user: a control that reveals UI (by the model's or the
// code's mark) only opens it, and a link or tab only goes somewhere, so their `does` is dropped.
function doesOf(entry: z.infer<typeof ControlSchema>, unpressable: Set<string>): string {
  if (entry.reveals === true || unpressable.has(entry.id) || typeof entry.does !== 'string') return ''
  return inline(entry.does)
}

function isUnpressable(element: GraphElement): boolean {
  return !!element.reveals || !!element.to || element.role === 'link' || element.role === 'tab'
}

function paramOf(fieldId: string, field: Control, description: string): Param {
  return {
    type: PARAM_TYPES[field.role ?? ''] ?? 'string',
    ...(field.options ? { enum: field.options } : {}),
    ...(description ? { description } : {}),
    element: fieldId,
  }
}

function keywordsOf(entries: unknown[]): string[] {
  const texts = entries.flatMap(entry => (typeof entry === 'string' ? [inline(entry)] : []))
  return [...new Set(texts.filter(Boolean))].slice(0, MAX_KEYWORDS)
}

function emptyNotes(): ControlNotes {
  return { controlDescriptions: {}, revealing: [], doing: {}, formActions: [] }
}

// A surface keeps no `revealing` (see SurfaceNotes).
function surfaceNotes({ controlDescriptions, doing, formActions }: ControlNotes): SurfaceNotes {
  return { controlDescriptions, doing, formActions }
}

function isAccessError(err: unknown): boolean {
  const status = (err as { status?: number }).status
  return status !== undefined && ACCESS_ERROR_STATUSES.has(status)
}

export const ANALYZE_LLM_TIMEOUT_MS = 60_000
const MAX_KEYWORDS = 6
const MAX_CONTROL_NOTES = 20
const MAX_LISTED_ROUTES = 80
const DEFAULT_CONCURRENCY = 6
const DEFAULT_MAX_SOURCE_CHARS = 24_000
const MIN_EXCERPT_ROOM_CHARS = 400
const TRUNCATED_SUFFIX = '\n/* ...truncated */'
const ACCESS_ERROR_STATUSES = new Set([401, 403, 404])
const PARAM_TYPES: Record<string, Param['type']> = { spinbutton: 'number', checkbox: 'boolean' }

const InsightSchema = z.object({
  navigable: z.boolean(),
  note: z.string().optional().nullable(),
  title: z.string().optional().nullable(),
  description: z.string().refine(text => inline(text) !== '', 'description is empty'),
  keywords: z.array(z.unknown()).optional().nullable(),
  controls: z.array(z.unknown()).optional().nullable(),
  forms: z.array(z.unknown()).optional().nullable(),
})

const SurfaceInsightSchema = z.object({
  description: z.unknown(),
  controls: z.array(z.unknown()).optional().nullable(),
  forms: z.array(z.unknown()).optional().nullable(),
})

// Each keyword and control entry is checked on its own, so one bad entry doesn't cost the page its insight.
// `reveals` counts only as `true`, so a model's "yes" or `false` never marks a control; `does` only as text.
const ControlSchema = z.object({ id: z.string(), description: z.string().optional().nullable(), reveals: z.unknown(), does: z.unknown() })

const FormSchema = z.object({
  submit: z.string(),
  name: z.string(),
  description: z.string(),
  params: z.record(z.string(), z.object({ param: z.string(), description: z.string().optional().nullable() })),
})

const ASSISTANT = `Users type requests like "change my plan" or "invite a teammate"; the assistant takes them to the right page and highlights the right control.`

// "does" stays out of the JSON template: models copy template fields to every entry.
const CONTROL_RULES = `- controls: up to ${MAX_CONTROL_NOTES} entries for the controls that matter: {"id": "<control id>", "description": "what the user can do with it"}. Use only ids from the list. Skip generic controls (close, cancel, back).
- Add "reveals": true to a control entry only when clicking it does nothing but show more UI on this page (open a dialog, modal, drawer, form, panel, dropdown or menu), e.g. its handler only sets open/visible state — including buttons that open a create/new modal or form (such as "Add Rule", "New Policy", or "Create ..." when clicking opens a dialog/modal rather than saving immediately). Such an entry may leave out "description". The assistant clicks these for the user, so leave out "reveals" when the click immediately saves, submits, creates, deletes, sends, invites, pays or sets/toggles a setting, even if a confirmation or success dialog appears afterwards, and leave it out when the code doesn't make clear what the click does.
- Add "does": "<what clicking does, as a command>" to a control entry only when the click itself completes a change, with no form to fill, e.g. "Log out of your account", "Mark all notifications as read", archive, duplicate, or deterministic single-value option buttons that always set a specific value (like "Dark", "Light", or "System" theme buttons or explicit mode buttons, e.g. "Switch to dark mode"). The assistant clicks it when the user asks for that change. Leave it out for links, tabs, buttons/controls that only open a dialog, modal, form or other UI (such as "Create a new policy" or "Add Rule" that opens a modal), binary toggles, switches and checkboxes (where clicking flips back and forth), and when the code doesn't make clear what the click does. Such an entry may leave out "description".
- forms: one entry for each form under "Forms" that does something users would ask for by giving values (create a rule, invite a teammate): {"submit": "<submit id>", "name": "<snake_case action name, e.g. add_rule>", "description": "<what submitting does, as a command>", "params": {"<field id>": {"param": "<snake_case name for the value>", "description": "..."}}}. List the fields a user would give values for. Leave out search, filter and sign-in forms.`

const SYSTEM_PROMPT = `You map a web app's pages for an in-app assistant. ${ASSISTANT}

You get one route: its path, the other routes in the app, the controls found in the page's code, and the code itself.

Return JSON: {"navigable": true|false, "note": "...", "title": "...", "description": "...", "keywords": ["..."], "controls": [{"id": "<control id>", "description": "..."}]}

- navigable: false when this is not a page a user would ask to be taken to: redirects, interstitials (loading screens, paywalls, upsell walls), auth callbacks, logout, error pages, internal test, tester, or debug pages, demo, clone, sandbox, playground, or mock pages, internal JSON-override or debug fixtures, and routes that render no UI. Read-only dashboards, metrics, charts, and detail pages ARE navigable even with no controls. When false, "note" says why in a few words.
- title: the page name a user would say, e.g. "Billing" or "Team members".
- description: one sentence in the words a user would type, naming the main things they can see or do here. No implementation details, and don't just repeat the path.
- keywords: up to ${MAX_KEYWORDS} words or short phrases users would type for this page that the description doesn't contain, e.g. "pay", "upgrade" for billing.
${CONTROL_RULES}`

const SURFACE_PROMPT = `You map UI that several pages of a web app share (the app shell, a section's side navigation, a menu) for an in-app assistant. ${ASSISTANT}

You get the pages that show it, the controls found in its code, and the code itself.

Return JSON: {"description": "...", "controls": [{"id": "<control id>", "description": "..."}]}

- description: a few words on what this shared area is, e.g. "Left navigation for metrics and alert rules".
${CONTROL_RULES}`
