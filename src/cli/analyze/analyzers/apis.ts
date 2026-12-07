// Deterministic API endpoint extraction front door and candidate deduplication.
import type { HttpMethod, Param } from '../../../graph/schema'
import { uniqueStrings } from './api-parse'

export { extractApiCallsFromSource, extractFileEnv, mergeFileEnvs } from './api-source'
export { extractOpenApiCandidates } from './api-openapi'
export { extractBackendRoutes } from './api-backend'

export type ApiCandidate = {
  method: HttpMethod
  url: string
  pathParams: string[]
  queryParams: string[]
  bodyParams: string[]
  paramDetails?: Record<string, Param>
  required?: string[]
  description?: string
  returns?: string
  operationId?: string
  pages: string[]
  sourceFile: string
  snippet?: string
}

export type FileEnv = {
  consts: Map<string, string>
  clientBases: Map<string, string>
  defaultBase: string | null
}

export function structuralApiKey(method: HttpMethod, url: string): string {
  return `${method} ${url.replace(URL_PARAM_RE, '{}')}`
}

export function dedupeApiCandidates(candidates: ApiCandidate[]): ApiCandidate[] {
  const byKey = new Map<string, ApiCandidate>()
  for (const candidate of candidates) {
    const key = structuralApiKey(candidate.method, candidate.url)
    const existing = byKey.get(key)
    byKey.set(key, existing ? mergeCandidates(existing, candidate) : candidate)
  }
  return [...byKey.values()]
}

function mergeCandidates(existing: ApiCandidate, incoming: ApiCandidate): ApiCandidate {
  const incomingWins = isOpenApiCandidate(incoming) && !isOpenApiCandidate(existing)
  const primary = incomingWins ? incoming : existing
  const secondary = incomingWins ? existing : incoming
  const queryParams = uniqueStrings([...primary.queryParams, ...secondary.queryParams])
  const bodyParams = uniqueStrings([...primary.bodyParams, ...secondary.bodyParams])
  const validParams = new Set([...primary.pathParams, ...queryParams, ...bodyParams])
  const rawDetails = mergeParamDetails(primary.paramDetails, secondary.paramDetails)
  const paramDetails = rawDetails
    ? Object.fromEntries(Object.entries(rawDetails).filter(([k]) => validParams.has(k)))
    : undefined
  const required = uniqueStrings([...(primary.required ?? []), ...(secondary.required ?? [])]).filter(k => validParams.has(k))
  return {
    method: primary.method,
    url: primary.url,
    pathParams: primary.pathParams,
    queryParams,
    bodyParams,
    ...(paramDetails && Object.keys(paramDetails).length > 0 ? { paramDetails } : {}),
    ...(required.length > 0 ? { required } : {}),
    ...(primary.description ?? secondary.description ? { description: primary.description ?? secondary.description } : {}),
    ...(primary.returns ?? secondary.returns ? { returns: primary.returns ?? secondary.returns } : {}),
    ...(primary.operationId ?? secondary.operationId ? { operationId: primary.operationId ?? secondary.operationId } : {}),
    pages: uniqueStrings([...existing.pages, ...incoming.pages]),
    sourceFile: primary.sourceFile,
    ...(primary.snippet ?? secondary.snippet ? { snippet: primary.snippet ?? secondary.snippet } : {}),
  }
}

function mergeParamDetails(
  primary: Record<string, Param> | undefined,
  secondary: Record<string, Param> | undefined,
): Record<string, Param> | undefined {
  const merged = { ...(secondary ?? {}), ...(primary ?? {}) }
  return Object.keys(merged).length > 0 ? merged : undefined
}

function isOpenApiCandidate(candidate: ApiCandidate): boolean {
  return candidate.sourceFile.toLowerCase().endsWith('.json')
    || candidate.paramDetails !== undefined
    || candidate.operationId !== undefined
}

const URL_PARAM_RE = /\{([^}]+)\}/g
