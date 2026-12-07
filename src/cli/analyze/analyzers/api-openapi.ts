// OpenAPI 3.x and Swagger 2.0 JSON specification extraction into API candidates.
import fs from 'fs'
import path from 'path'
import { snakeCase } from '../../../graph/ids'
import type { HttpMethod, Param } from '../../../graph/schema'
import { inline } from '../../../agent/text'
import { readJson } from '../../files'
import { dedupeApiCandidates, type ApiCandidate } from './apis'
import { cleanPrefix, finalizeUrl, uniqueStrings, wireKey } from './api-parse'

export function extractOpenApiCandidates(rootDir: string, explicitPath?: string): ApiCandidate[] {
  const filePath = findOpenApiFile(rootDir, explicitPath)
  if (!filePath) return []
  const doc = asObj(readJson(filePath))
  const pathsObj = asObj(doc?.paths)
  if (!isSupportedOpenApiDoc(doc) || !pathsObj) {
    if (explicitPath) throw new Error(`Invalid OpenAPI/Swagger JSON: ${explicitPath}`)
    return []
  }

  const prefix = serverPrefixOf(doc)
  const candidates: ApiCandidate[] = []
  for (const [rawPath, rawItem] of Object.entries(pathsObj)) {
    const pathItem = resolveRef(rawItem, doc)
    if (!pathItem) continue
    for (const methodName of OPENAPI_METHODS) {
      const op = asObj(pathItem[methodName])
      if (!op) continue
      const candidate = parseOpenApiOperation(
        { method: methodName.toUpperCase() as HttpMethod, rawPath, pathItem, op },
        { doc, prefix, filePath },
      )
      if (candidate) candidates.push(candidate)
    }
  }
  return dedupeApiCandidates(candidates)
}

type JsonObj = Record<string, unknown>

type OpenApiOperationEntry = {
  method: HttpMethod
  rawPath: string
  pathItem: JsonObj
  op: JsonObj
}

type OpenApiContext = {
  doc: JsonObj
  prefix: string
  filePath: string
}

function findOpenApiFile(rootDir: string, explicitPath?: string): string | null {
  if (explicitPath) {
    const resolved = path.resolve(rootDir, explicitPath)
    if (!fs.existsSync(resolved)) throw new Error(`OpenAPI file not found: ${explicitPath}`)
    return resolved
  }
  for (const rel of OPENAPI_DEFAULTS) {
    const candidate = path.join(rootDir, rel)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

function isSupportedOpenApiDoc(doc: JsonObj | null): doc is JsonObj {
  if (!doc) return false
  const isOpenApi = typeof doc.openapi === 'string' && doc.openapi.startsWith('3.')
  return isOpenApi || doc.swagger === '2.0'
}

function parseOpenApiOperation(
  entry: OpenApiOperationEntry,
  ctx: OpenApiContext,
): ApiCandidate | null {
  const finalized = finalizeUrl(entry.rawPath, ctx.prefix || null, [])
  if (!finalized) return null
  const { queryParams, bodyParams, paramDetails, required } = extractOperationParams(entry, finalized.pathParams, ctx.doc)
  const summary = typeof entry.op.summary === 'string' ? inline(entry.op.summary) : ''
  const desc = typeof entry.op.description === 'string' ? inline(entry.op.description) : ''
  const description = summary || desc || undefined
  const operationId = typeof entry.op.operationId === 'string' ? inline(entry.op.operationId) || undefined : undefined
  const returns = extractResponseSummary(entry.op, ctx.doc)

  return {
    method: entry.method,
    url: finalized.url,
    pathParams: finalized.pathParams,
    queryParams: uniqueStrings(queryParams),
    bodyParams: uniqueStrings(bodyParams),
    ...(Object.keys(paramDetails).length > 0 ? { paramDetails } : {}),
    ...(required.size > 0 ? { required: [...required] } : {}),
    ...(description ? { description } : {}),
    ...(returns ? { returns } : {}),
    ...(operationId ? { operationId } : {}),
    pages: [],
    sourceFile: ctx.filePath,
  }
}

function extractOperationParams(
  entry: OpenApiOperationEntry,
  pathParams: string[],
  doc: JsonObj,
): {
  queryParams: string[]
  bodyParams: string[]
  paramDetails: Record<string, Param>
  required: Set<string>
} {
  const params = collectOpenApiParams(entry.pathItem, entry.op, doc)
  const paramDetails: Record<string, Param> = {}
  const required = new Set<string>(pathParams)
  const queryParams: string[] = []
  const bodyParams: string[] = []

  for (const p of params) {
    const schema = resolveRef(p.schema, doc) ?? p
    const desc = typeof p.description === 'string' ? p.description : undefined
    if (p.in === 'path') {
      const name = snakeCase(String(p.name)) || 'id'
      if (pathParams.includes(name)) paramDetails[name] = schemaToParam(schema, desc)
    } else if (p.in === 'query') {
      const name = wireKey(String(p.name))
      if (!name) continue
      queryParams.push(name)
      paramDetails[name] = schemaToParam(schema, desc)
      if (p.required === true) required.add(name)
    }
  }

  const bodySchema = extractRequestBodySchema(entry.op, params, doc)
  if (bodySchema) {
    const { props, required: bodyReq } = mergeSchemaProps(bodySchema, doc)
    for (const [rawKey, propSchema] of Object.entries(props)) {
      const name = wireKey(rawKey)
      if (!name) continue
      bodyParams.push(name)
      paramDetails[name] = schemaToParam(propSchema)
      if (bodyReq.includes(rawKey)) required.add(name)
    }
  }

  return { queryParams, bodyParams, paramDetails, required }
}

function extractResponseSummary(op: JsonObj, doc: JsonObj): string | undefined {
  const responses = asObj(op.responses)
  if (!responses) return undefined
  const okRaw = SUCCESS_STATUS_CODES.map(code => responses[code]).find(Boolean)
  const ok = resolveRef(okRaw, doc)
  if (!ok) return undefined
  const desc = typeof ok.description === 'string' ? inline(ok.description) : ''
  const schema = firstMediaSchema(ok, doc) ?? resolveRef(ok.schema, doc)
  const shape = summarizeResponseSchema(schema, doc)
  if (desc && shape && !desc.toLowerCase().includes(shape.toLowerCase())) return `${desc} (${shape})`
  return shape || desc || undefined
}

function serverPrefixOf(doc: JsonObj): string {
  if (Array.isArray(doc.servers) && doc.servers.length > 0) {
    const rawUrl = asObj(doc.servers[0])?.url
    if (typeof rawUrl === 'string') {
      if (rawUrl.startsWith('/')) return cleanPrefix(rawUrl)
      try {
        const pathname = new URL(rawUrl).pathname
        return pathname === '/' ? '' : cleanPrefix(pathname)
      } catch {
        return ''
      }
    }
  }
  return typeof doc.basePath === 'string' ? cleanPrefix(doc.basePath) : ''
}

function collectOpenApiParams(pathItem: JsonObj, op: JsonObj, doc: JsonObj): JsonObj[] {
  const byKey = new Map<string, JsonObj>()
  for (const list of [pathItem.parameters, op.parameters]) {
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const p = resolveRef(raw, doc)
      if (!p || typeof p.name !== 'string' || typeof p.in !== 'string') continue
      byKey.set(`${p.in}:${p.name}`, p)
    }
  }
  return [...byKey.values()]
}

function extractRequestBodySchema(op: JsonObj, params: JsonObj[], doc: JsonObj): JsonObj | null {
  const reqBody = resolveRef(op.requestBody, doc)
  if (reqBody) return firstMediaSchema(reqBody, doc)
  const swaggerBody = params.find(p => p.in === 'body')
  return swaggerBody ? resolveRef(swaggerBody.schema, doc) : null
}

function firstMediaSchema(container: JsonObj, doc: JsonObj): JsonObj | null {
  const content = asObj(container.content)
  if (!content) return null
  const jsonMedia = asObj(content['application/json']) ?? asObj(Object.values(content)[0])
  return resolveRef(jsonMedia?.schema, doc)
}

function summarizeResponseSchema(schema: JsonObj | null, doc: JsonObj): string {
  if (!schema) return ''
  const resolved = resolveRef(schema, doc)
  if (!resolved) return ''
  if (resolved.type === 'array') {
    const item = resolveRef(resolved.items, doc)
    const keys = item ? previewSchemaKeys(item, doc) : []
    return keys.length > 0 ? `Array of items with ${keys.join(', ')}` : 'Array of items'
  }
  const keys = previewSchemaKeys(resolved, doc)
  return keys.length > 0 ? `Object with ${keys.join(', ')}` : ''
}

function previewSchemaKeys(schema: JsonObj, doc: JsonObj): string[] {
  return Object.keys(mergeSchemaProps(schema, doc).props).slice(0, MAX_RESPONSE_PREVIEW_KEYS)
}

function mergeSchemaProps(schema: JsonObj, doc: JsonObj): { props: Record<string, JsonObj>; required: string[] } {
  const props: Record<string, JsonObj> = {}
  const required: string[] = []
  const visit = (node: unknown) => {
    const resolved = resolveRef(node, doc)
    if (!resolved) return
    if (Array.isArray(resolved.allOf)) {
      for (const sub of resolved.allOf) visit(sub)
    }
    const rawProps = asObj(resolved.properties)
    if (rawProps) {
      for (const [k, v] of Object.entries(rawProps)) {
        const propSchema = resolveRef(v, doc)
        if (propSchema) props[k] = propSchema
      }
    }
    if (Array.isArray(resolved.required)) {
      for (const r of resolved.required) if (typeof r === 'string') required.push(r)
    }
  }
  visit(schema)
  return { props, required: uniqueStrings(required) }
}

function schemaToParam(schema: JsonObj | null, description?: string): Param {
  const type = mapSchemaType(schema?.type)
  const enumVals = mapSchemaEnum(schema?.enum)
  const desc = inline(description ?? (typeof schema?.description === 'string' ? schema.description : ''))
  return {
    ...(type ? { type } : {}),
    ...(enumVals ? { enum: enumVals } : {}),
    ...(desc ? { description: desc } : {}),
  }
}

function mapSchemaType(rawType: unknown): Param['type'] | undefined {
  if (rawType === 'string') return 'string'
  if (rawType === 'number' || rawType === 'integer') return 'number'
  if (rawType === 'boolean') return 'boolean'
  return undefined
}

function mapSchemaEnum(rawEnum: unknown): (string | number)[] | undefined {
  if (!Array.isArray(rawEnum)) return undefined
  const items = rawEnum.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
  return items.length > 0 ? items : undefined
}

function resolveRef(node: unknown, doc: JsonObj, seen = new Set<string>()): JsonObj | null {
  const obj = asObj(node)
  if (!obj) return null
  if (typeof obj.$ref !== 'string' || !obj.$ref.startsWith('#/')) return obj
  if (seen.has(obj.$ref)) return null
  seen.add(obj.$ref)
  let current: unknown = doc
  for (const seg of obj.$ref.slice(2).split('/')) {
    const key = seg.replace(/~1/g, '/').replace(/~0/g, '~')
    current = asObj(current)?.[key]
  }
  return resolveRef(current, doc, seen)
}

function asObj(val: unknown): JsonObj | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as JsonObj) : null
}

const OPENAPI_DEFAULTS = ['openapi.json', 'swagger.json', 'docs/openapi.json', 'api/openapi.json']
const OPENAPI_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const
const SUCCESS_STATUS_CODES = ['200', '201', '204'] as const
const MAX_RESPONSE_PREVIEW_KEYS = 6
