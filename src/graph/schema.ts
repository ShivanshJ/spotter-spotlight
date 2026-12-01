import { z } from 'zod'

const paramFields = {
  type: z.enum(['string', 'number', 'boolean']).optional(),
  enum: z.array(z.union([z.string(), z.number()])).min(1).optional(),
  description: z.string().optional(),
}

const elementFields = {
  id: z.string().min(1),
  label: z.string(),
  role: z.string().optional(),
  selector: z.string().optional(),
  description: z.string().optional(),
  to: z.string().optional(),
  opens: z.string().optional(),
  reveals: z.boolean().optional(),
}

const pageFields = {
  path: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  parent: z.string().optional(),
  hidden: z.boolean().optional(),
  hiddenReason: z.string().optional(),
  source: z.object({ file: z.string() }).optional(),
}

const surfaceFields = {
  id: z.string().min(1),
  description: z.string().optional(),
  on: z.array(z.string()).optional(),
}

const actionFields = {
  name: z.string().min(1),
  description: z.string(),
  keywords: z.array(z.string()).optional(),
  required: z.array(z.string()).optional(),
  page: z.string().optional(),
  element: z.string().optional(),
  confirm: z.boolean().optional(),
}

const appFields = { name: z.string().optional(), description: z.string().optional() }

// Parsing keeps fields this version doesn't know (readers ignore them, writers keep them), so the
// schemas used to parse are passthrough. The exported types come from the plain shapes below.
export const ParamSchema = z.object(paramFields).passthrough()
export const ElementSchema = z.object(elementFields).passthrough()
export const PageSchema = z
  .object({ ...pageFields, source: pageFields.source.unwrap().passthrough().optional(), elements: z.array(ElementSchema).optional() })
  .passthrough()
export const SurfaceSchema = z.object({ ...surfaceFields, elements: z.array(ElementSchema) }).passthrough()
export const GraphActionSchema = z.object({ ...actionFields, params: z.record(ParamSchema).optional() }).passthrough()
export const GraphSchema = z
  .object({
    version: z.literal('1'),
    app: z.object(appFields).passthrough().optional(),
    pages: z.array(PageSchema),
    surfaces: z.array(SurfaceSchema).default([]),
    actions: z.array(GraphActionSchema).default([]),
  })
  .passthrough()

export type Param = z.infer<z.ZodObject<typeof paramFields>>
export type GraphElement = z.infer<z.ZodObject<typeof elementFields>>
export type Page = z.infer<z.ZodObject<typeof pageFields>> & { elements?: GraphElement[] }
export type Surface = z.infer<z.ZodObject<typeof surfaceFields>> & { elements: GraphElement[] }
export type GraphAction = z.infer<z.ZodObject<typeof actionFields>> & { params?: Record<string, Param> }
export type Graph = {
  version: '1'
  app?: z.infer<z.ZodObject<typeof appFields>>
  pages: Page[]
  surfaces: Surface[]
  actions: GraphAction[]
}
