import path from 'path'
import { DEFAULT_MODEL } from '../../llm/client'
import { CONFIG_FILE, configPathOf, type Command } from '../command'
import { requireLLMSettings } from '../llm/setup'
import { startDevServer } from './server'

export const devCommand: Command = {
  name: 'dev',
  summary: 'Run your app with the Spotter widget injected (no code changes)',
  flags: { '--target': 'value', '--api': 'value', '--port': 'value', '--config': 'value', '--model': 'value', '--log': 'value' },
  options: `
  --target <url>            Your running dev server (default: the first of localhost:5173, :3000, :8080)
  --api <url>               Your backend API server (default: app.apiBaseUrl from config if set)
  --port <n>                Port for the Spotter dev proxy (default: 4400)
  --config <path>           ${CONFIG_FILE} to serve (default: ./${CONFIG_FILE})
  --model <name>            Model that routes user questions (default: ${DEFAULT_MODEL})
  --log <file>              Append every question to this NDJSON file (for report and eval)`,

  async run(context) {
    const { flags, rootDir } = context
    const log = flags.value('--log')
    await startDevServer({
      rootDir,
      target: flags.value('--target'),
      api: flags.value('--api'),
      port: flags.number('--port', { integer: true, min: 0, max: 65535 }),
      configPath: configPathOf(context),
      llm: await requireLLMSettings({
        rootDir,
        model: flags.value('--model'),
        purpose: 'dev uses it to answer the questions you type into the widget.',
      }),
      logFile: log ? path.resolve(log) : undefined,
    })
  },
}
