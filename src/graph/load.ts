import fs from 'fs/promises'
import { GraphSchema, type Graph } from './schema'

const OUTDATED = 'This config was written by a pre-release of spotter-sdk. Re-run `spotter-sdk analyze` to regenerate it.'

export function parseGraph(raw: unknown): Graph {
  if (raw && typeof raw === 'object' && 'routes' in raw) throw new Error(OUTDATED)
  if (raw && typeof raw === 'object' && (raw as { version?: unknown }).version !== '1') {
    const version = (raw as { version?: unknown }).version
    throw new Error(`Unsupported graph version ${version === undefined ? '(none)' : JSON.stringify(version)}`)
  }
  return GraphSchema.parse(raw)
}

export async function loadGraph(file: string): Promise<Graph> {
  return parseGraph(JSON.parse(await fs.readFile(file, 'utf-8')))
}
