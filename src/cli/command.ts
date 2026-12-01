import fs from 'fs'
import path from 'path'
import { loadConfig } from '../proxy/site-map'
import type { FlagSpec, ParsedArgs } from './args'
import type { SpotterConfig } from '../types'

export const CONFIG_FILE = 'spotter.config.json'

export class CliError extends Error {}

export type CommandContext = {
  flags: ParsedArgs
  positional?: string
  rootDir: string
}

export interface Command {
  name: string
  summary: string
  positional?: { name: string; missing: string }
  options: string
  flags: Record<string, FlagSpec>
  run(context: CommandContext): Promise<void>
}

export function configPathOf(context: CommandContext): string {
  return path.resolve(context.rootDir, context.flags.value('--config') ?? CONFIG_FILE)
}

export function displayPath(file: string): string {
  return path.relative(process.cwd(), file) || file
}

export async function requireConfig(file: string): Promise<SpotterConfig> {
  if (!fs.existsSync(file)) throw new CliError(`${displayPath(file)} not found. Run \`spotter-sdk analyze\` first.`)
  return loadConfig(file)
}
