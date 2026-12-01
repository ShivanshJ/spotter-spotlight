import fs from 'fs'
import path from 'path'
import { loadConfig } from '../../proxy/site-map'
import { CliError, CONFIG_FILE, configPathOf, displayPath, type Command } from '../command'
import { percent, plural } from '../util'
import { buildReport, readLog, type ReportData } from './data'
import { renderReport } from './html'

function summaryLines(data: ReportData, skipped: number): string[] {
  return [
    `✓ ${plural(data.total, 'question')}: ${percent(data.byType.navigate, data.total)} sent to a page, ` +
      `${percent(data.couldntHelp, data.total)} couldn't help, ${data.failed} failed`,
    ...(data.unhandled.length ? [`  Top unanswered: ${data.unhandled.slice(0, 3).map(u => `"${u.label}"`).join(', ')}`] : []),
    ...(skipped ? [`  Skipped ${skipped} unreadable lines`] : []),
  ]
}

export const reportCommand: Command = {
  name: 'report',
  summary: 'Turn an NDJSON event log into a static HTML summary',
  positional: { name: '<log>', missing: 'Name the event log: spotter-sdk report spotter-events.ndjson' },
  flags: { '--config': 'value', '--out': 'value' },
  options: `
  <log>                     NDJSON event log (from dev --log, createNdjsonLogger or ndjson_logger)
  --config <path>           Also list pages nobody reached (default: ./${CONFIG_FILE} if present)
  --out <file.html>         Where to write the report (default: spotter-report.html)`,

  async run(context) {
    const { flags, positional } = context
    const configPath = configPathOf(context)
    if (flags.has('--config') && !fs.existsSync(configPath)) throw new CliError(`${displayPath(configPath)} not found`)
    const config = fs.existsSync(configPath) ? await loadConfig(configPath) : undefined

    const { events, skipped } = readLog(path.resolve(positional!))
    const data = buildReport(events, skipped, config)
    const out = path.resolve(flags.value('--out') ?? 'spotter-report.html')
    fs.writeFileSync(out, renderReport(data, { source: path.basename(positional!), generatedAt: new Date().toISOString() }))

    for (const line of summaryLines(data, skipped)) console.log(line)
    console.log(`✓ Written to ${displayPath(out)}`)
  },
}
