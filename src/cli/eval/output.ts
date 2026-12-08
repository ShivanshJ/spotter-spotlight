import path from 'path'
import { currentPathname } from '../../graph/paths'
import { percent } from '../util'
import { csvField, PREFILLED } from './questions'
import type { EvalRow, EvalSummary, Got, Score } from './scoring'

function describeGot(got: Got): string {
  if (got.type === 'navigate') return `${got.path}${got.element ? ` · ${got.element}` : ''}`
  if (got.type === 'act') return `act ${got.path ?? got.routePath ?? ''}`.trim()
  if (got.type === 'run') return `run ${got.actionName}`
  if (got.type === 'offer') return `offer ${(got.offered ?? []).map(o => o.routePath ?? o.actionName).join(' | ')}`
  if (got.type === 'error') return `error: ${got.error}`
  return got.type
}

export function reviewCsv(rows: EvalRow[]): string {
  const lines = ['query,expect,action,url,review']
  for (const r of rows) {
    const needsLabel = r.prefilled || (!r.expect && !r.action)
    const expect = r.expect ?? (r.got.type === 'navigate' || r.got.type === 'act' ? (r.got.path ?? r.got.routePath) : 'none')
    const action = needsLabel && !r.expect ? r.got.actionName : r.action
    lines.push([r.query, expect, action, r.url, needsLabel ? PREFILLED : ''].map(csvField).join(','))
  }
  return lines.join('\n') + '\n'
}

export function reviewPath(file: string): string {
  const ext = path.extname(file)
  const base = file.slice(0, file.length - ext.length).replace(/\.review$/, '')
  return `${base}.review.csv`
}

export function formatReport(rows: EvalRow[], summary: EvalSummary, model: string): string {
  const line = (label: string, s: Score, meaning: string) =>
    s.total ? `  ${label.padEnd(10)} ${`${s.correct}/${s.total}`.padStart(7)}  ${percent(s.correct, s.total).padStart(4)}   ${meaning}` : null
  const out = [
    `Spotter eval: ${summary.questions} questions, ${model}`,
    '',
    line('Page', summary.page, 'went to the right page'),
    line('Action', summary.action, 'picked the right action or control'),
    line('Declined', summary.declined, 'said it can\'t help, as it should (expect: none)'),
    line('Overall', summary.overall, 'right on every labeled column'),
  ].filter((l): l is string => l !== null)
  if (summary.viaOffer) out.push(`  Offered as a choice: ${summary.viaOffer}`)
  if (summary.page.total) {
    out.push('', `  Unhandled  ${summary.unhandledInScope} of ${summary.page.total} questions that have a right page got "can't help"`)
  }
  if (summary.errors) out.push(`  Errors     ${summary.errors} model calls failed`)

  const misses = rows.filter(r => r.pageOk === false || r.actionOk === false)
  if (misses.length) {
    out.push('', `Misses (${misses.length}):`)
    const width = Math.min(44, Math.max(...misses.map(m => m.query.length)) + 2)
    for (const m of misses.slice(0, 40)) {
      const expected = `${m.expect ?? '?'}${m.action ? ` · ${m.action}` : ''}`
      const q = `"${m.query.length > width - 2 ? m.query.slice(0, width - 5) + '...' : m.query}"`
      out.push(`  ${q.padEnd(width)}  expected ${expected}   got ${describeGot(m.got)}${m.url ? `   (on ${currentPathname(m.url)})` : ''}`)
    }
    if (misses.length > 40) out.push(`  ...and ${misses.length - 40} more (use --json or --out)`)
  }
  if (summary.scored === 0) out.push('', 'No question has an expected answer yet, so nothing was scored.')
  return out.join('\n')
}
