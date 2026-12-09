import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { ensureLLMSettings, saveSettings, type PromptIO } from './setup'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-setup-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function scripted(answers: string[], interactive = true) {
  const asked: { question: string; hidden: boolean }[] = []
  const logged: string[] = []
  const io: PromptIO = {
    interactive,
    log: m => logged.push(m),
    ask: async (question, options) => {
      asked.push({ question, hidden: !!options?.hidden })
      return answers.shift() ?? ''
    },
  }
  return { io, asked, logged }
}

const run = (io: PromptIO, env: NodeJS.ProcessEnv = {}, model?: string) =>
  ensureLLMSettings({ rootDir: dir, io, env, model, purpose: 'for tests.' })

describe('ensureLLMSettings', () => {
  it('does not ask when a key is already set', async () => {
    const { io, asked } = scripted([])
    expect((await run(io, { OPENAI_API_KEY: 'sk-x' })).config?.apiKey).toBe('sk-x')
    expect(asked).toEqual([])
  })

  it('does not ask without a terminal', async () => {
    const { io, asked } = scripted(['sk-x'], false)
    expect((await run(io)).config).toBeNull()
    expect(asked).toEqual([])
  })

  it('takes one hidden question for an OpenAI key, then saves it to .env.local', async () => {
    const { io, asked } = scripted(['sk-proj-abc', ''])
    const settings = await run(io)
    expect(settings.config).toEqual({ apiKey: 'sk-proj-abc', baseURL: undefined, model: undefined })
    expect(asked[0]).toMatchObject({ hidden: true })
    expect(asked).toHaveLength(2)
    expect(fs.readFileSync(path.join(dir, '.env.local'), 'utf-8')).toBe('SPOTTER_LLM_API_KEY=sk-proj-abc\n')
  })

  it('needs nothing more for an Anthropic key', async () => {
    const { io, asked } = scripted(['sk-ant-abc', 'y'])
    expect((await run(io)).config).toEqual({ apiKey: 'sk-ant-abc', baseURL: 'https://api.anthropic.com/v1/', model: 'claude-haiku-4-5' })
    expect(asked).toHaveLength(2)
    expect(fs.readFileSync(path.join(dir, '.env.local'), 'utf-8')).toBe('SPOTTER_LLM_API_KEY=sk-ant-abc\n')
  })

  it('suggests a small model for an OpenRouter key, and Enter accepts it', async () => {
    const { io, asked } = scripted(['sk-or-abc', '', 'y'])
    expect((await run(io)).config).toEqual({ apiKey: 'sk-or-abc', baseURL: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4.1-mini' })
    expect(asked[1].question).toContain('[openai/gpt-4.1-mini]')
    expect(fs.readFileSync(path.join(dir, '.env.local'), 'utf-8')).toBe('SPOTTER_LLM_API_KEY=sk-or-abc\n')
  })

  it('keeps a different OpenRouter model if one is typed, and saves it', async () => {
    const { io } = scripted(['sk-or-abc', 'qwen/qwen-2.5-72b-instruct', ''])
    expect((await run(io)).config?.model).toBe('qwen/qwen-2.5-72b-instruct')
    expect(fs.readFileSync(path.join(dir, '.env.local'), 'utf-8')).toContain('SPOTTER_LLM_MODEL=qwen/qwen-2.5-72b-instruct')
  })

  it('asks for base URL and model on an unknown key, and saves all three', async () => {
    const { io } = scripted(['gsk_abc', 'https://api.groq.com/openai/v1', 'llama-3.1-8b-instant', ''])
    expect((await run(io)).config).toEqual({ apiKey: 'gsk_abc', baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant' })
    expect(fs.readFileSync(path.join(dir, '.env.local'), 'utf-8')).toBe(
      'SPOTTER_LLM_API_KEY=gsk_abc\nSPOTTER_LLM_BASE_URL=https://api.groq.com/openai/v1\nSPOTTER_LLM_MODEL=llama-3.1-8b-instant\n'
    )
  })

  it('treats an empty key as skip', async () => {
    const { io, asked } = scripted([''])
    expect((await run(io)).config).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('picks up the saved key on the next run', async () => {
    await run(scripted(['sk-ant-abc', ''] ).io)
    const { io, asked } = scripted([])
    const again = await run(io)
    expect(again.config?.apiKey).toBe('sk-ant-abc')
    expect(again.keySource).toContain('SPOTTER_LLM_API_KEY in')
    expect(asked).toEqual([])
  })
})

describe('saveSettings', () => {
  it('appends to an existing .env.local without touching what is there', () => {
    fs.writeFileSync(path.join(dir, '.env.local'), 'A=1')
    saveSettings(dir, { apiKey: 'sk-x' })
    expect(fs.readFileSync(path.join(dir, '.env.local'), 'utf-8')).toBe('A=1\nSPOTTER_LLM_API_KEY=sk-x\n')
  })

  it('leaves .gitignore alone outside a git repo', () => {
    expect(saveSettings(dir, { apiKey: 'sk-x' })).toBe('Saved to .env.local')
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(false)
  })

  it('adds .env.local to .gitignore in a repo that does not ignore it', () => {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules')
    expect(saveSettings(dir, { apiKey: 'sk-x' })).toBe('Saved to .env.local (added it to .gitignore)')
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8')).toBe('node_modules\n.env.local\n')
  })

  it('does not touch .gitignore when the file is already ignored', () => {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(dir, '.gitignore'), '.env*\n')
    expect(saveSettings(dir, { apiKey: 'sk-x' })).toBe('Saved to .env.local (gitignored)')
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf-8')).toBe('.env*\n')
  })
})
