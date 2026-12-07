import { z } from 'zod'
import { IDENTIFIER, PATH, ROLE } from './ids'

export const IdentifierSchema = z.string().regex(IDENTIFIER)
export const RoleSchema = z.string().regex(ROLE)
export const PathSchema = z.string().regex(PATH)
export const HttpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
export const RunModeSchema = z.enum(['click', 'form', 'request'])
export const AfterActionSchema = z.union([z.literal('reload'), PathSchema])

const requestFields = {
  method: HttpMethodSchema,
  url: PathSchema,
  query: z.record(z.string(), IdentifierSchema).optional(),
  body: z.record(z.string(), IdentifierSchema).optional(),
  staticBody: z.record(z.string(), z.unknown()).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  after: AfterActionSchema.optional(),
}

const paramFields = {
  type: z.enum(['string', 'number', 'boolean']).optional(),
  enum: z.array(z.union([z.string(), z.number()])).min(1).optional(),
  description: z.string().optional(),
  // The field a form action fills with this param.
  element: IdentifierSchema.optional(),
}

const elementFields = {
  id: IdentifierSchema,
  label: z.string(),
  role: RoleSchema.optional(),
  selector: z.string().optional(),
  description: z.string().optional(),
  to: PathSchema.optional(),
  opens: IdentifierSchema.optional(),
  reveals: z.boolean().optional(),
}

const pageFields = {
  path: PathSchema,
  title: z.string().optional(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  parent: PathSchema.optional(),
  hidden: z.boolean().optional(),
  hiddenReason: z.string().optional(),
  source: z.object({ file: z.string() }).optional(),
}

const surfaceFields = {
  id: IdentifierSchema,
  description: z.string().optional(),
  on: z.array(PathSchema).optional(),
  source: z.object({ file: z.string() }).optional(),
}

const actionFields = {
  name: IdentifierSchema,
  description: z.string(),
  keywords: z.array(z.string()).optional(),
  required: z.array(IdentifierSchema).optional(),
  page: PathSchema.optional(),
  element: IdentifierSchema.optional(),
  confirm: z.boolean().optional(),
  run: RunModeSchema.optional(),
  readOnly: z.boolean().optional(),
  returns: z.string().optional(),
}

const appFields = {
  name: z.string().optional(),
  description: z.string().optional(),
  apiBaseUrl: z.string().optional(),
}

// Parsing keeps fields this version doesn't know (readers ignore them, writers keep them), so the
// schemas used to parse are passthrough. The exported types come from the plain shapes below.
export const ActionRequestSchema = z.object(requestFields).passthrough()
export const ParamSchema = z.object(paramFields).passthrough()
export const ElementSchema = z.object(elementFields).passthrough()
export const PageSchema = z
  .object({ ...pageFields, source: pageFields.source.unwrap().passthrough().optional(), elements: z.array(ElementSchema).optional() })
  .passthrough()
export const SurfaceSchema = z
  .object({ ...surfaceFields, source: surfaceFields.source.unwrap().passthrough().optional(), elements: z.array(ElementSchema) })
  .passthrough()
export const GraphActionSchema = z
  .object({
    ...actionFields,
    params: z.record(IdentifierSchema, ParamSchema).optional(),
    request: ActionRequestSchema.optional(),
  })
  .passthrough()
export const GraphSchema = z
  .object({
    version: z.literal('1'),
    app: z.object(appFields).passthrough().optional(),
    surfaces: z.array(SurfaceSchema).default([]),
    pages: z.array(PageSchema),
    actions: z.array(GraphActionSchema).default([]),
  })
  .passthrough()

export type HttpMethod = z.infer<typeof HttpMethodSchema>
export type ActionRequest = z.infer<z.ZodObject<typeof requestFields>>
export type Param = z.infer<z.ZodObject<typeof paramFields>>
export type GraphElement = z.infer<z.ZodObject<typeof elementFields>>
export type Page = z.infer<z.ZodObject<typeof pageFields>> & { elements?: GraphElement[] }
export type Surface = z.infer<z.ZodObject<typeof surfaceFields>> & { elements: GraphElement[] }
export type GraphAction = z.infer<z.ZodObject<typeof actionFields>> & { params?: Record<string, Param>; request?: ActionRequest }
// A click action presses its element; a form action fills its params' elements first, then presses it.
export function pressesElement(action: GraphAction): boolean {
  return action.run === 'click' || action.run === 'form'
}
export function isRequestAction(action: GraphAction): boolean {
  return action.run === 'request'
}
export function isReadOnlyAction(action: GraphAction): boolean {
  return action.readOnly ?? (action.request?.method === 'GET')
}

export type Graph = {
  version: '1'
  app?: z.infer<z.ZodObject<typeof appFields>>
  surfaces: Surface[]
  pages: Page[]
  actions: GraphAction[]
}
