import fs from 'fs'
import path from 'path'
import { createLLMClient, DEFAULT_MODEL } from '../../proxy/llm-client'
import { CONFIG_FILE, configPathOf, displayPath, requireConfig, type Command } from '../command'
import { requireLLMSettings } from '../llm/setup'
import { plural } from '../util'
import { formatReport, reviewCsv, reviewPath } from './output'
import { readQuestionsFile } from './questions'
import { runEval, summarize, type EvalRow, type EvalSummary } from './scoring'

function reviewNotice(rows: EvalRow[], summary: EvalSummary, questionsPath: string): string | null {
  if (summary.unlabeled > 0) {
    const review = reviewPath(questionsPath)
    fs.writeFileSync(review, reviewCsv(rows))
    return `${plural(summary.unlabeled, 'question')} had no expected answer. Spotter's answers are filled in, marked "prefilled", in\n` +
      `  ${displayPath(review)}\n` +
      'Check each one, fix expect/action where it is wrong, clear the review column, and re-run on that file.'
  }
  if (summary.prefilled > 0) {
    return `${plural(summary.prefilled, 'row')} still marked "prefilled" and not scored. Check them and clear the review column.`
  }
  return null
}

export const evalCommand: Command = {
  name: 'eval',
  summary: 'Score real user questions: right page, right action',
  positional: { name: '<questions>', missing: 'Name the questions file: spotter-sdk eval questions.csv' },
  flags: { '--config': 'value', '--model': 'value', '--json': 'boolean', '--out': 'value', '--min': 'value', '--concurrency': 'value' },
  options: `
  <questions>               CSV (query,expect,action,url), JSONL, or an NDJSON event log
  --config <path>           ${CONFIG_FILE} to test (default: ./${CONFIG_FILE})
  --model <name>            Model that routes questions (default: ${DEFAULT_MODEL}, as in production)
  --json                    Print results as JSON
  --out <file.json>         Also write results as JSON
  --min <0-1>               Exit with code 1 if overall accuracy is below this, e.g. 0.8
  --concurrency <n>         Questions in flight at once (default: 6)`,

  async run(context) {
    const { flags, rootDir, positional } = context
    const min = flags.number('--min', { min: 0, max: 1 })
    const concurrency = flags.number('--concurrency', { integer: true, min: 1 })
    const json = flags.has('--json')
    const config = await requireConfig(configPathOf(context))
    const { config: llm, keySource } = await requireLLMSettings({
      rootDir,
      model: flags.value('--model'),
      purpose: 'eval uses it to answer each question, as the endpoint would.',
    })
    const questionsPath = path.resolve(positional!)
    const questions = readQuestionsFile(questionsPath)
    const model = llm.model ?? DEFAULT_MODEL

    if (!json) console.log(`  Asking ${plural(questions.length, 'question')} with ${model}${keySource ? ` via ${keySource}` : ''}...\n`)
    const rows = await runEval(config, questions, { client: createLLMClient(llm), model: llm.model, concurrency })
    const summary = summarize(rows)
    const results = JSON.stringify({ model, summary, rows }, null, 2)
    const out = flags.value('--out')
    if (out) fs.writeFileSync(path.resolve(out), results + '\n')

    if (json) {
      console.log(results)
    } else {
      console.log(formatReport(rows, summary, model))
      const notice = reviewNotice(rows, summary, questionsPath)
      if (notice) console.log(`\n${notice}`)
      if (out) console.log(`\nResults written to ${out}`)
    }

    const accuracy = summary.overall.total ? summary.overall.correct / summary.overall.total : 1
    if (min !== undefined && accuracy < min) {
      if (!json) console.log(`\nOverall accuracy is below --min ${min}.`)
      process.exitCode = 1
    }
  },
}
