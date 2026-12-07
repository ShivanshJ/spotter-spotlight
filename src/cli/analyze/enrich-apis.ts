// Turns discovered HTTP API candidates into callable GraphAction entries, via LLM or offline rules.
import { z } from 'zod'
import { DEFAULT_MODEL, type LLMConfig } from '../../llm/client'
import { errorMessage } from '../../errors'
import { inline } from '../../agent/text'
import { claimId, IDENTIFIER, PATH, snakeCase } from '../../graph/ids'
import type { GraphAction, Param } from '../../graph/schema'
import { mapLimit, relativeTo } from '../util'
import type { ApiCandidate } from './analyzers/apis'
import { completeAnalyzeJson, createAnalyzeClient, type EnrichOptions } from './enrich'

export type ApiEnrichResult = { actions: GraphAction[]; error?: string }

export async function enrichApis(
  apis: ApiCandidate[],
  llmConfig: LLMConfig | null,
  options: EnrichOptions,
): Promise<ApiEnrichResult> {
  if (apis.length === 0) return { actions: [] }
  if (!llmConfig) return { actions: offlineApiActions(apis) }
  const slice = apis.slice(0, MAX_API_CANDIDATES)
  const batches = chunkCandidates(slice, API_BATCH_SIZE)
  const client = options.client ?? createAnalyzeClient(llmConfig)
  const model = llmConfig.model ?? DEFAULT_MODEL
  const batchResults: GraphAction[][] = batches.map(() => [])
  const errors: string[] = []
  let accessError: unknown = null

  await mapLimit(
    batches.map((batch, index) => ({ batch, index })),
    options.concurrency ?? API_BATCH_CONCURRENCY,
    async ({ batch, index }) => {
      try {
        if (accessError) throw accessError
        const reply = await completeAnalyzeJson(client, {
          model,
          messages: [
            { role: 'system', content: API_PROMPT },
            { role: 'user', content: buildApiPrompt(batch, options) },
          ],
        })
        batchResults[index] = toApiActions(reply, batch)
      } catch (err) {
        if (isAccessError(err)) accessError ??= err
        errors.push(errorMessage(err))
        batchResults[index] = offlineApiActions(batch)
      }
    },
  )

  return {
    actions: mergeActionBatches(batchResults),
    ...(errors.length ? { error: errors[0] } : {}),
  }
}

export function offlineApiActions(apis: ApiCandidate[]): GraphAction[] {
  const taken = new Set<string>()
  return apis.filter(c => !isNoiseApi(c)).map(c => offlineApiAction(c, taken))
}

export function toApiActions(raw: unknown, apis: ApiCandidate[]): GraphAction[] {
  const parsed = ApiEnrichSchema.parse(raw)
  const taken = new Set<string>()
  const usedIndexes = new Set<number>()
  const actions: GraphAction[] = []
  for (const item of parsed.actions ?? []) {
    const entry = ApiActionEntrySchema.safeParse(item)
    if (!entry.success || usedIndexes.has(entry.data.index)) continue
    const candidate = apis[entry.data.index]
    if (!candidate) continue
    usedIndexes.add(entry.data.index)
    const action = apiActionFromEntry(entry.data, candidate, taken)
    if (action) actions.push(action)
  }
  return actions
}

export function buildApiPrompt(apis: ApiCandidate[], options: EnrichOptions): string {
  return apis
    .slice(0, MAX_API_CANDIDATES)
    .map((candidate, index) => formatApiCandidate(candidate, index, options.rootDir))
    .join('\n\n')
}

function apiActionFromEntry(
  entry: z.infer<typeof ApiActionEntrySchema>,
  candidate: ApiCandidate,
  taken: Set<string>,
): GraphAction | null {
  const nameBase = snakeCase(entry.name) || defaultApiActionName(candidate)
  const description = inline(entry.description)
  if (!nameBase || !description) return null
  const name = claimId(nameBase, taken)
  const params = sanitizeApiParams(entry.params, candidate)
  const paramKeys = new Set(Object.keys(params))
  const required = [...new Set([...candidate.pathParams, ...(entry.required ?? [])])].filter(k => paramKeys.has(k))
  const keywords = keywordsOf(entry.keywords ?? [])
  const readOnly = typeof entry.readOnly === 'boolean' ? entry.readOnly : candidate.method === 'GET'
  const confirm = typeof entry.confirm === 'boolean'
    ? (entry.confirm ? true : undefined)
    : (candidate.method === 'DELETE' ? true : undefined)
  const returns = inline(entry.returns ?? candidate.returns ?? '') || undefined
  const after = validAfter(entry.after) ?? (isLogoutCandidate(candidate, name) ? 'reload' : undefined)
  const page = singlePageOf(candidate)
  return {
    name,
    description,
    ...(keywords.length ? { keywords } : {}),
    run: 'request',
    readOnly,
    ...(confirm ? { confirm } : {}),
    ...(page ? { page } : {}),
    request: {
      method: candidate.method,
      url: candidate.url,
      ...(after ? { after } : {}),
    },
    ...(paramKeys.size > 0 ? { params } : {}),
    ...(required.length > 0 ? { required } : {}),
    ...(returns ? { returns } : {}),
  }
}

function offlineApiAction(candidate: ApiCandidate, taken: Set<string>): GraphAction {
  const logout = isLogoutCandidate(candidate)
  const name = claimId(defaultApiActionName(candidate), taken)
  const params = candidateParams(candidate)
  const paramKeys = new Set(Object.keys(params))
  const required = [...new Set([...candidate.pathParams, ...(candidate.required ?? [])])].filter(k => paramKeys.has(k))
  const description = candidate.description
    ?? (logout ? 'Sign out of your account' : `${candidate.method} ${candidate.url}`)
  const page = singlePageOf(candidate)
  return {
    name,
    description,
    ...(logout ? { keywords: [...LOGOUT_KEYWORDS] } : {}),
    run: 'request',
    readOnly: candidate.method === 'GET',
    ...(candidate.method === 'DELETE' ? { confirm: true } : {}),
    ...(page ? { page } : {}),
    request: {
      method: candidate.method,
      url: candidate.url,
      ...(logout ? { after: 'reload' } : {}),
    },
    ...(paramKeys.size > 0 ? { params } : {}),
    ...(required.length > 0 ? { required } : {}),
    ...(candidate.returns ? { returns: candidate.returns } : {}),
  }
}

function formatApiCandidate(candidate: ApiCandidate, index: number, rootDir: string): string {
  const lines = [`[${index}] ${candidate.method} ${candidate.url}`]
  if (candidate.operationId) lines.push(`  operationId: ${candidate.operationId}`)
  if (candidate.description) lines.push(`  summary: ${candidate.description}`)
  if (candidate.pathParams.length) lines.push(`  pathParams: ${candidate.pathParams.join(', ')}`)
  if (candidate.queryParams.length) lines.push(`  queryParams: ${candidate.queryParams.join(', ')}`)
  if (candidate.bodyParams.length) lines.push(`  bodyParams: ${candidate.bodyParams.join(', ')}`)
  if (candidate.paramDetails) lines.push(`  paramDetails: ${JSON.stringify(candidate.paramDetails)}`)
  if (candidate.required?.length) lines.push(`  required: ${candidate.required.join(', ')}`)
  if (candidate.returns) lines.push(`  returns: ${candidate.returns}`)
  if (candidate.pages.length) lines.push(`  pages: ${candidate.pages.join(', ')}`)
  lines.push(`  source: ${relativeTo(rootDir, candidate.sourceFile)}`)
  if (candidate.snippet) lines.push(`  snippet:\n${candidate.snippet.split('\n').map(l => `    ${l}`).join('\n')}`)
  return lines.join('\n')
}

function sanitizeApiParams(
  rawParams: Record<string, z.infer<typeof ApiParamSchema>> | null | undefined,
  candidate: ApiCandidate,
): Record<string, Param> {
  const params: Record<string, Param> = {}
  for (const [rawKey, spec] of Object.entries(rawParams ?? {})) {
    const key = IDENTIFIER.test(rawKey) ? rawKey : snakeCase(rawKey)
    if (!key || params[key]) continue
    const desc = inline(spec.description ?? '')
    params[key] = {
      ...(spec.type ? { type: spec.type } : {}),
      ...(spec.enum?.length ? { enum: spec.enum } : {}),
      ...(desc ? { description: desc } : {}),
    }
  }
  for (const pathParam of candidate.pathParams) {
    if (!params[pathParam]) params[pathParam] = candidate.paramDetails?.[pathParam] ?? { type: 'string' }
  }
  return params
}

function candidateParams(candidate: ApiCandidate): Record<string, Param> {
  const params: Record<string, Param> = {}
  const allNames = [...candidate.pathParams, ...candidate.queryParams, ...candidate.bodyParams]
  for (const name of allNames) {
    if (!IDENTIFIER.test(name) || params[name]) continue
    const detail = candidate.paramDetails?.[name]
    params[name] = detail ? { ...detail } : { type: 'string' }
  }
  return params
}

function defaultApiActionName(candidate: ApiCandidate): string {
  if (candidate.operationId) {
    const op = snakeCase(candidate.operationId)
    if (op) return op
  }
  if (isLogoutCandidate(candidate)) return 'sign_out'
  const rawSegments = candidate.url
    .split('/')
    .filter(seg => seg && !/^api$|^v\d+$/i.test(seg))
  const trailingParam = rawSegments.length > 0 && /^\{[^}]+\}$/.test(rawSegments[rawSegments.length - 1])
  const words = rawSegments.filter(seg => !/^\{[^}]+\}$/.test(seg)).map(seg => snakeCase(seg)).filter(Boolean)
  const resource = words.slice(-MAX_RESOURCE_NAME_SEGMENTS).join('_') || 'resource'
  const lastWord = words[words.length - 1] ?? ''
  if (candidate.method === 'GET') {
    const verb = trailingParam || SINGULAR_RESOURCE_RE.test(lastWord) ? 'get' : 'list'
    return `${verb}_${resource}`
  }
  if (candidate.method === 'POST') return `create_${resource}`
  if (candidate.method === 'PUT' || candidate.method === 'PATCH') return `update_${resource}`
  return `delete_${resource}`
}

function validAfter(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = inline(raw)
  return trimmed === 'reload' || PATH.test(trimmed) ? trimmed : undefined
}

function isNoiseApi(candidate: ApiCandidate): boolean {
  return !LOGOUT_API_RE.test(candidate.url) && NOISE_API_RE.test(candidate.url)
}

function isLogoutCandidate(candidate: ApiCandidate, name?: string): boolean {
  return LOGOUT_API_RE.test(candidate.url)
    || (!!name && LOGOUT_API_RE.test(name))
    || (!!candidate.operationId && LOGOUT_API_RE.test(candidate.operationId))
}

function singlePageOf(candidate: ApiCandidate): string | undefined {
  return candidate.pages.length === 1 && PATH.test(candidate.pages[0]) ? candidate.pages[0] : undefined
}

function keywordsOf(entries: unknown[]): string[] {
  const texts = entries.flatMap(entry => (typeof entry === 'string' ? [inline(entry)] : []))
  return [...new Set(texts.filter(Boolean))].slice(0, MAX_API_KEYWORDS)
}

function chunkCandidates(apis: ApiCandidate[], size: number): ApiCandidate[][] {
  const batches: ApiCandidate[][] = []
  for (let i = 0; i < apis.length; i += size) {
    batches.push(apis.slice(i, i + size))
  }
  return batches
}

function mergeActionBatches(batches: GraphAction[][]): GraphAction[] {
  const taken = new Set<string>()
  const merged: GraphAction[] = []
  for (const batch of batches) {
    for (const action of batch) {
      const name = claimId(action.name, taken)
      merged.push(name === action.name ? action : { ...action, name })
    }
  }
  return merged
}

function isAccessError(err: unknown): boolean {
  const status = (err as { status?: number }).status
  return status !== undefined && ACCESS_ERROR_STATUSES.has(status)
}

const MAX_API_CANDIDATES = 60
const API_BATCH_SIZE = 12
const API_BATCH_CONCURRENCY = 4
const ACCESS_ERROR_STATUSES = new Set([401, 403, 404])
const MAX_API_KEYWORDS = 6
const MAX_RESOURCE_NAME_SEGMENTS = 2
const LOGOUT_KEYWORDS = ['log out', 'logout', 'sign out'] as const
const NOISE_API_RE = /\/(?:health|healthz|readyz|livez|ping|vitals|track|csrf|refresh|token\/refresh|auth\/refresh|heartbeat)(?:\/|$)/i
const LOGOUT_API_RE = /(?:^|[/_\s-])(log[\s_-]?out|sign[\s_-]?out)(?:$|[/_\s-])/i
const SINGULAR_RESOURCE_RE = /^(?:me|profile|account|preferences|settings|config|status|details|session|summary|overview|stats|current|self)$/i

const ApiParamSchema = z.object({
  type: z.enum(['string', 'number', 'boolean']).optional(),
  enum: z.array(z.union([z.string(), z.number()])).min(1).optional(),
  description: z.string().optional().nullable(),
})

const ApiActionEntrySchema = z.object({
  index: z.number().int().min(0),
  name: z.string(),
  description: z.string(),
  keywords: z.array(z.unknown()).optional().nullable(),
  readOnly: z.boolean().optional().nullable(),
  confirm: z.boolean().optional().nullable(),
  params: z.record(z.string(), ApiParamSchema).optional().nullable(),
  required: z.array(z.string()).optional().nullable(),
  returns: z.string().optional().nullable(),
  after: z.string().optional().nullable(),
})

const ApiEnrichSchema = z.object({
  actions: z.array(z.unknown()).optional().nullable(),
})

const API_PROMPT = `You turn discovered HTTP API endpoints into callable tool actions for an in-app assistant.

You get a numbered list of endpoints with method, URL template, parameters, optional OpenAPI metadata, pages that call them, and short code snippets.

Return JSON: {"actions": [{"index": 0, "name": "snake_case_name", "description": "...", "keywords": ["..."], "readOnly": true, "confirm": false, "params": {"param_name": {"type": "string", "description": "..."}}, "required": ["param_name"], "returns": "...", "after": "reload"}]}

Rules:
- Skip internal noise endpoints: analytics, telemetry, health checks, ping, metrics, CSRF/token refresh, static assets.
- Keep every user-relevant business endpoint in the list (do not drop endpoints just to be brief).
- index: the candidate index from the input list. Emit at most one action per index.
- name: short snake_case action name a user intent maps to, e.g. "list_projects", "get_project_details", "set_theme", "sign_out".
- description: clear one-sentence description of what this tool reads or does, in plain user language.
- keywords: up to ${MAX_API_KEYWORDS} words or short phrases users would say that the description doesn't contain.
- readOnly: true for safe read queries (GET endpoints, plus POST endpoints that only query, search, or fetch stats/metrics without mutating state), false for writes.
- confirm: true for destructive actions (all DELETE endpoints and irreversible writes); omit or false otherwise.
- params: include every {path_param} from the URL template plus useful query/body params. Use "type": "string" | "number" | "boolean", optional "enum", and short "description".
- required: required param names (always include every {path_param}).
- returns: for read endpoints, a short summary of the response shape and key ID/name fields (e.g. "Array of projects with id, name, status") so the assistant knows which read call supplies IDs for follow-up calls.
- after: set "reload" (or a redirect path like "/login") only when the write invalidates the current browser state (e.g. logout/sign-out); omit otherwise.`
