import path from 'path'
import { DEFAULT_MODEL } from '../../llm/client'
import { CliError, CONFIG_FILE, type Command } from '../command'
import { ensureLLMSettings, terminalIO } from '../llm/setup'
import { analyze } from './analyze'
import { hasReviewedPages } from './config-writer'
import type { LLMSettings } from '../llm/settings'
import type { RouteFileSpec } from './analyzers/route-config'

function parseRouteSpec(value: string): RouteFileSpec {
  const at = value.lastIndexOf('@/')
  return at > 0 ? { file: value.slice(0, at), mount: value.slice(at + 1) } : { file: value }
}

async function llmSettings(rootDir: string, outputPath: string, model?: string): Promise<LLMSettings> {
  const settings = await ensureLLMSettings({
    rootDir,
    model,
    purpose: "analyze sends each page's source code to the model, once, to write descriptions and keywords.",
  })
  if (!settings.config && !terminalIO().interactive && !(await hasReviewedPages(outputPath))) {
    throw new CliError('No LLM key. Set OPENAI_API_KEY or ANTHROPIC_API_KEY, or pass --no-llm for rules only.')
  }
  return settings
}

export const analyzeCommand: Command = {
  name: 'analyze',
  summary: "Map your app's pages into spotter.config.json",
  flags: {
    '--output': 'value', '--routes': 'list', '--exclude': 'list', '--dry-run': 'boolean', '--json': 'boolean',
    '--no-llm': 'boolean', '--model': 'value', '--locale': 'value', '--openapi': 'value', '--preview': 'boolean',
  },
  options: `
  --output <path>           Config file to write (default: <root>/${CONFIG_FILE})
  --routes <file[@/mount]>  Read routes from these files instead of auto-discovery. Repeatable.
                            @/mount prefixes that file's routes, e.g. src/admin/routes.tsx@/admin
  --exclude <prefix>        Leave out routes under this path, e.g. /api. Repeatable.
  --dry-run                 Print what was found; write nothing
  --json                    Dry run with JSON output (for scripts and coding agents)
  --no-llm                  Don't call an LLM, even if a key is set
  --model <name>            Model for page descriptions and keywords (default: ${DEFAULT_MODEL})
  --locale <code>           Translation files to read button labels from (default: en; "none" to skip)
  --openapi <file>          OpenAPI/Swagger JSON file to discover API actions from
  --preview                 Write a static HTML visual map preview next to the config`,

  async run({ flags, rootDir }) {
    const outputPath = path.resolve(flags.value('--output') ?? path.join(rootDir, CONFIG_FILE))
    const json = flags.has('--json')
    const dryRun = flags.has('--dry-run') || json
    const settings = flags.has('--no-llm') || dryRun
      ? { config: null }
      : await llmSettings(rootDir, outputPath, flags.value('--model'))
    if (settings.keySource && !json) console.log(`  Using ${settings.keySource}`)

    await analyze({
      rootDir,
      outputPath,
      llmConfig: settings.config,
      routeFiles: flags.list('--routes').map(parseRouteSpec),
      exclude: flags.list('--exclude'),
      dryRun,
      json,
      locale: flags.value('--locale'),
      openapi: flags.value('--openapi'),
      preview: flags.has('--preview'),
    })
  },
}
