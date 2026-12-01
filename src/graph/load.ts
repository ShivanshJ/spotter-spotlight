import fs from 'fs/promises'
import { GraphSchema, type Graph } from './schema'
import { SpotterConfigSchema } from './v1'
import { upgradeV1 } from './upgrade'

export function parseGraph(raw: unknown): Graph {
  const version = raw && typeof raw === 'object' ? (raw as { version?: unknown }).version : undefined
  if (version === '1') return GraphSchema.parse(upgradeV1(SpotterConfigSchema.parse(raw)))
  if (version === '2') return GraphSchema.parse(raw)
  throw new Error(`Unsupported graph version ${String(version)}`)
}

export async function loadGraph(file: string): Promise<Graph> {
  return parseGraph(JSON.parse(await fs.readFile(file, 'utf-8')))
}
