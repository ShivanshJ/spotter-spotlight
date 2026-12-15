import { spawn } from 'child_process'
import path from 'path'
import { DEFAULT_MODEL } from '../../llm/client'
import { CONFIG_FILE, configPathOf, CliError, type Command } from '../command'
import { requireLLMSettings } from '../llm/setup'
import { startDevServer } from './server'

export const devCommand: Command = {
  name: 'dev',
  summary: 'Run your app with the Spotter widget injected (no code changes)',
  flags: { '--target': 'value', '--api': 'value', '--port': 'value', '--config': 'value', '--model': 'value', '--log': 'value', '--spotlight': 'boolean' },
  options: `
  --target <url>            Your running dev server (default: first of localhost:5173, :3000, :8080, :5174, :4200, :8000)
  --api <url>               Your backend API server (default: app.apiBaseUrl from config if set)
  --port <n>                Port for the Spotter dev proxy (default: 4400)
  --config <path>           ${CONFIG_FILE} to serve (default: ./${CONFIG_FILE})
  --model <name>            Model that routes user questions (default: ${DEFAULT_MODEL})
  --log <file>              Append every question to this NDJSON file (for report and eval)
  --spotlight               Trace every request in a local Sentry viewer (starts it and opens your browser)`,

  async run(context) {
    const { flags, rootDir } = context
    const log = flags.value('--log')
    if (flags.has('--spotlight')) await startSpotlight()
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

// The local Sentry server receives the proxy's OpenTelemetry spans (Sentry's OTel mode makes them Sentry spans).
async function startSpotlight(): Promise<void> {
  const Sentry = await import('@sentry/node').catch(() => null)
  if (!Sentry) throw new CliError('--spotlight needs @sentry/node. Run: npm i -D @sentry/node')
  const viewer = spawn('npx', ['-y', 'sentry', 'local', 'serve', '--quiet', '--open'], { stdio: 'ignore' })
  process.env.SPOTTER_TRACE_CONTENT = '1'
  process.once('exit', () => viewer.kill())
  process.once('SIGINT', () => process.exit(130))
  Sentry.init({ spotlight: true, tracesSampleRate: 1, enableOpenTelemetrySetup: true })
}
