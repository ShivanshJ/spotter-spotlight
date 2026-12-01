import { z } from 'zod'

export const ParamSchema = z.object({
  type: z.enum(['string', 'number', 'boolean']).optional(),
  enum: z.array(z.union([z.string(), z.number()])).optional(),
  description: z.string().optional(),
})

export const ElementSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  role: z.string().optional(),
  selector: z.string().optional(),
  description: z.string().optional(),
  to: z.string().optional(),
  opens: z.string().optional(),
  reveals: z.boolean().optional(),
})

export const PageSchema = z.object({
  path: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  parent: z.string().optional(),
  elements: z.array(ElementSchema).optional(),
  hidden: z.boolean().optional(),
  hiddenReason: z.string().optional(),
  source: z.object({ file: z.string() }).optional(),
})

export const SurfaceSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  on: z.array(z.string()).optional(),
  elements: z.array(ElementSchema),
})

export const GraphActionSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  keywords: z.array(z.string()).optional(),
  params: z.record(ParamSchema).optional(),
  required: z.array(z.string()).optional(),
  page: z.string().optional(),
  element: z.string().optional(),
  confirm: z.boolean().optional(),
})

export const GraphSchema = z.object({
  version: z.literal('2'),
  app: z.object({ name: z.string().optional(), description: z.string().optional() }).optional(),
  pages: z.array(PageSchema),
  surfaces: z.array(SurfaceSchema).default([]),
  actions: z.array(GraphActionSchema).default([]),
})

export type Param = z.infer<typeof ParamSchema>
export type GraphElement = z.infer<typeof ElementSchema>
export type Page = z.infer<typeof PageSchema>
export type Surface = z.infer<typeof SurfaceSchema>
export type GraphAction = z.infer<typeof GraphActionSchema>
export type Graph = z.infer<typeof GraphSchema>
