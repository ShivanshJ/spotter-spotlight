import path from 'path'
import { parseArgs } from './args'
import { CliError, type Command } from './command'
import { analyzeCommand } from './analyze/command'
import { devCommand } from './dev/command'
import { evalCommand } from './eval/command'
import { reportCommand } from './report/command'
import { errorMessage } from '../errors'
import { DEFAULT_MODEL } from '../proxy/llm-client'

const COMMANDS: Command[] = [analyzeCommand, devCommand, evalCommand, reportCommand]

const LLM_SETTINGS = `LLM settings (from the environment, or .env / .env.local up to the repo root; if none is found,
the CLI asks for a key and offers to save it to .env.local):
  OPENAI_API_KEY            OpenAI key
  ANTHROPIC_API_KEY         Anthropic key
  SPOTTER_LLM_API_KEY       Any other key, used first when set
  SPOTTER_LLM_BASE_URL      Provider endpoint, e.g. https://openrouter.ai/api/v1 (guessed from the key when unset)
  SPOTTER_LLM_MODEL         Model (default: ${DEFAULT_MODEL}, or a small Claude model for Anthropic keys)`

function usage(): string {
  const width = Math.max(...COMMANDS.map(c => `${c.name} ${c.positional?.name ?? ''}`.length)) + 2
  const list = COMMANDS.map(c => `  ${`${c.name} ${c.positional?.name ?? ''}`.padEnd(width)}${c.summary}`).join('\n')
  const options = COMMANDS.map(c => `${c.name} options:\n  --root <dir>              Project root (default: current directory)${c.options}`).join('\n\n')
  return `Usage: spotter-sdk <command> [options]\n\nCommands:\n${list}\n\n${options}\n\n${LLM_SETTINGS}`
}

async function run(command: Command, argv: string[]): Promise<void> {
  const takesPositional = command.positional && argv[0] && !argv[0].startsWith('-')
  const positional = takesPositional ? argv[0] : undefined
  if (command.positional && !positional) throw new CliError(command.positional.missing)
  const flags = parseArgs(takesPositional ? argv.slice(1) : argv, { '--root': 'value', ...command.flags })
  await command.run({ flags, positional, rootDir: path.resolve(flags.value('--root') ?? process.cwd()) })
}

function exitWith(err: unknown): never {
  console.error(`Error: ${errorMessage(err)}`)
  process.exit(1)
}

const [name, ...argv] = process.argv.slice(2)
const command = COMMANDS.find(c => c.name === name)

if (!name || ['help', '--help', '-h'].includes(name) || argv.includes('--help') || argv.includes('-h')) {
  console.log(usage())
} else if (command) {
  run(command, argv).catch(exitWith)
} else {
  console.error(`Unknown command "${name}".\n`)
  console.log(usage())
  process.exit(1)
}
