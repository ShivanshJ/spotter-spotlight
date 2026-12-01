import fs from 'fs'
import path from 'path'
import { ancestorsToRepoRoot, readText } from '../files'
import { displayPath } from '../command'
import type { LLMConfig } from '../../proxy/llm-client'

const KEYS = ['SPOTTER_LLM_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'SPOTTER_LLM_BASE_URL', 'SPOTTER_LLM_MODEL'] as const
type Key = typeof KEYS[number]
type Found = { value: string; source: string }

export const ENV_FILE = '.env.local'

export type LLMSettings = { config: LLMConfig | null; keySource?: string }

export type Provider = { name: string; baseURL?: string; model?: string; confirmModel?: boolean }

const PROVIDERS: { prefix: string; provider: Provider }[] = [
  { prefix: 'sk-ant-', provider: { name: 'Anthropic', baseURL: 'https://api.anthropic.com/v1/', model: 'claude-haiku-5-5' } },
  { prefix: 'sk-or-', provider: { name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', confirmModel: true } },
  { prefix: 'sk-', provider: { name: 'OpenAI' } },
]

export function providerFromKey(key: string): Provider | null {
  return PROVIDERS.find(p => key.startsWith(p.prefix))?.provider ?? null
}

export function parseDotenv(content: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (!m) continue
    const quoted = m[2].match(/^(['"])(.*)\1$/)
    out[m[1]] = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, '')
  }
  return out
}

function envFiles(rootDir: string): string[] {
  return ancestorsToRepoRoot(rootDir)
    .flatMap(dir => [ENV_FILE, '.env'].map(name => path.join(dir, name)))
    .filter(file => fs.existsSync(file))
}

function collect(rootDir: string, env: NodeJS.ProcessEnv): Partial<Record<Key, Found>> {
  const found: Partial<Record<Key, Found>> = {}
  for (const key of KEYS) if (env[key]) found[key] = { value: env[key]!, source: `$${key}` }
  for (const file of envFiles(rootDir)) {
    const parsed = parseDotenv(readText(file))
    for (const key of KEYS) {
      if (!found[key] && parsed[key]) found[key] = { value: parsed[key], source: `${key} in ${displayPath(file)}` }
    }
  }
  return found
}

export function resolveLLMSettings(rootDir: string, env: NodeJS.ProcessEnv = process.env, model?: string): LLMSettings {
  const found = collect(rootDir, env)
  const key = found.SPOTTER_LLM_API_KEY ?? found.OPENAI_API_KEY ?? found.ANTHROPIC_API_KEY
  if (!key) return { config: null }
  const baseURL = found.SPOTTER_LLM_BASE_URL?.value
  const guessed = baseURL ? null : providerFromKey(key.value)
  return {
    config: {
      apiKey: key.value,
      baseURL: baseURL ?? guessed?.baseURL,
      model: model ?? found.SPOTTER_LLM_MODEL?.value ?? guessed?.model,
    },
    keySource: key.source,
  }
}
