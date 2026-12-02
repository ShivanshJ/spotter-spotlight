import path from 'path'
import { execFileSync } from 'child_process'
import readline from 'readline'
import { Writable } from 'stream'
import { appendLines, findRepoRoot } from '../files'
import { CliError } from '../command'
import { ENV_FILE, providerFromKey, resolveLLMSettings, type LLMSettings, type Provider } from './settings'
import type { LLMConfig } from '../../llm/client'

export type PromptIO = {
  interactive: boolean
  ask(question: string, options?: { hidden?: boolean }): Promise<string>
  log(message: string): void
}

export type SetupOptions = {
  rootDir: string
  model?: string
  purpose: string
  io?: PromptIO
  env?: NodeJS.ProcessEnv
}

const NO_KEY = 'No LLM key. Set OPENAI_API_KEY or ANTHROPIC_API_KEY.'

function mutableStdout(isMuted: () => boolean): Writable {
  return new Writable({
    write(chunk, encoding, done) {
      if (!isMuted()) process.stdout.write(chunk, encoding)
      done()
    },
  })
}

export function terminalIO(): PromptIO {
  return {
    interactive: !!(process.stdin.isTTY && process.stdout.isTTY),
    log: message => console.log(message),
    ask: (question, options) => new Promise(resolve => {
      let muted = false
      const rl = readline.createInterface({ input: process.stdin, output: mutableStdout(() => muted), terminal: true })
      rl.on('SIGINT', () => { rl.close(); process.stdout.write('\n'); process.exit(130) })
      rl.on('close', () => resolve(''))
      rl.question(question, answer => {
        if (options?.hidden) process.stdout.write('\n')
        resolve(answer.trim())
        rl.close()
      })
      muted = !!options?.hidden
    }),
  }
}

function isGitIgnored(rootDir: string, file: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', file], { cwd: rootDir, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function saveSettings(rootDir: string, config: LLMConfig): string {
  const guessed = providerFromKey(config.apiKey)
  const lines = [`SPOTTER_LLM_API_KEY=${config.apiKey}`]
  if (config.baseURL && config.baseURL !== guessed?.baseURL) lines.push(`SPOTTER_LLM_BASE_URL=${config.baseURL}`)
  if (config.model && config.model !== guessed?.model) lines.push(`SPOTTER_LLM_MODEL=${config.model}`)
  appendLines(path.join(rootDir, ENV_FILE), lines)

  if (!findRepoRoot(rootDir)) return `Saved to ${ENV_FILE}`
  if (isGitIgnored(rootDir, ENV_FILE)) return `Saved to ${ENV_FILE} (gitignored)`
  appendLines(path.join(rootDir, '.gitignore'), [ENV_FILE])
  return `Saved to ${ENV_FILE} (added it to .gitignore)`
}

async function chooseModel(io: PromptIO, provider: Provider, model?: string): Promise<string | undefined> {
  if (model || !provider.confirmModel) return model ?? provider.model
  return (await io.ask(`  Model [${provider.model}] (Enter to accept): `)) || provider.model
}

async function askKnownProvider(io: PromptIO, key: string, choice: { provider: Provider; model?: string }): Promise<LLMConfig> {
  const { provider, model } = choice
  io.log(`  Looks like an ${provider.name} key.`)
  return { apiKey: key, baseURL: provider.baseURL, model: await chooseModel(io, provider, model) }
}

async function askCustomProvider(io: PromptIO, key: string, model?: string): Promise<LLMConfig | null> {
  const baseURL = await io.ask('  Base URL of the provider (e.g. https://api.groq.com/openai/v1): ')
  if (!baseURL) return null
  const chosen = model ?? await io.ask('  Model name: ')
  return chosen ? { apiKey: key, baseURL, model: chosen } : null
}

async function offerToSave(io: PromptIO, rootDir: string, config: LLMConfig): Promise<LLMSettings> {
  const answer = (await io.ask(`Save it to ${ENV_FILE} so you aren't asked again? [Y/n] `)).toLowerCase()
  if (answer !== '' && !answer.startsWith('y')) return { config, keySource: 'the key you entered' }
  io.log(`  ${saveSettings(rootDir, config)}`)
  return { config, keySource: ENV_FILE }
}

export async function ensureLLMSettings(options: SetupOptions): Promise<LLMSettings> {
  const found = resolveLLMSettings(options.rootDir, options.env ?? process.env, options.model)
  const io = options.io ?? terminalIO()
  if (found.config || !io.interactive) return found

  io.log(`No LLM key found. Spotter uses your own (OpenAI, Anthropic, or any OpenAI-compatible provider).\n${options.purpose}`)
  const key = await io.ask('API key (hidden, Enter to skip): ', { hidden: true })
  if (!key) return { config: null }
  const provider = providerFromKey(key)
  const config = provider
    ? await askKnownProvider(io, key, { provider, model: options.model })
    : await askCustomProvider(io, key, options.model)
  return config ? offerToSave(io, options.rootDir, config) : { config: null }
}

export async function requireLLMSettings(options: SetupOptions): Promise<LLMSettings & { config: LLMConfig }> {
  const settings = await ensureLLMSettings(options)
  if (!settings.config) throw new CliError(NO_KEY)
  return { ...settings, config: settings.config }
}
