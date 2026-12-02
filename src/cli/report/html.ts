import { percent } from '../util'
import type { Counted, ReportData } from './data'

function esc(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function bars(rows: Counted[], limit: number, empty: string): string {
  if (rows.length === 0) return `<p class="empty">${esc(empty)}</p>`
  const max = Math.max(...rows.map(r => r.count))
  const body = rows.slice(0, limit).map(r => `
      <tr>
        <td class="label">${esc(r.label)}${r.detail ? `<div class="detail">${esc(r.detail)}</div>` : ''}</td>
        <td class="bar"><span style="width:${Math.max(2, Math.round((r.count / max) * 100))}%"></span></td>
        <td class="num">${r.count}</td>
      </tr>`).join('')
  const more = rows.length > limit ? `<p class="more">and ${rows.length - limit} more</p>` : ''
  return `<table>${body}\n    </table>${more}`
}

type Tile = { label: string; value: string; note: string; tone?: string }

function tile({ label, value, note, tone = '' }: Tile): string {
  return `<div class="tile ${tone}"><div class="tile-label">${esc(label)}</div><div class="tile-value">${esc(value)}</div><div class="tile-note">${esc(note)}</div></div>`
}

export function renderReport(data: ReportData, meta: { source: string; generatedAt: string }): string {
  const { total, byType } = data
  const range = data.from ? `${data.from.slice(0, 10)} to ${data.to!.slice(0, 10)}` : 'no timestamps'
  const tiles = [
    tile({ label: 'Questions', value: String(total), note: range }),
    tile({ label: 'Sent to a page', value: percent(byType.navigate, total), note: `${byType.navigate} questions`, tone: 'good' }),
    tile({ label: 'Couldn\'t help', value: percent(data.couldntHelp, total), note: `${data.couldntHelp} questions`, tone: data.couldntHelp ? 'warn' : '' }),
    tile({ label: 'Failed', value: String(data.failed), note: data.failed ? 'see Errors below' : 'none', tone: data.failed ? 'bad' : '' }),
    ...(data.latency ? [tile({ label: 'Latency', value: `${data.latency.p50} ms`, note: `p95 ${data.latency.p95} ms` })] : []),
  ].join('\n      ')

  const sections = [
    `<section>
    <h2>What Spotter couldn't help with</h2>
    <p class="hint">Real questions with no matching page. Each is a missing page description, a missing element or action, or out of scope. Add them to your eval file: <code>spotter-sdk eval ${esc(meta.source)}</code> writes a review file with these questions in it.</p>
    ${bars(data.unhandled, 50, 'Nothing. Every question was answered.')}
  </section>`,
    `<section>
    <h2>Where users were sent</h2>
    ${bars(data.destinations, 30, 'No navigations yet.')}
  </section>`,
    data.actions.length ? `<section>
    <h2>Page actions</h2>
    ${bars(data.actions, 30, '')}
  </section>` : '',
    data.unreached ? `<section>
    <h2>Pages nobody reached</h2>
    <p class="hint">Pages in spotter.config.json that no question led to. It may be that nobody needs them, or their description doesn't match how users ask.</p>
    ${data.unreached.length ? `<ul class="paths">${data.unreached.map(p => `<li><code>${esc(p)}</code></li>`).join('')}</ul>` : '<p class="empty">Every page was reached at least once.</p>'}
  </section>` : '',
    data.errors.length ? `<section>
    <h2>Errors</h2>
    <p class="hint">Usually a bad key, model name or base URL. Each one reached the user as "I can't answer right now" or "Something went wrong".</p>
    ${bars(data.errors, 20, '')}
  </section>` : '',
    data.days.length > 1 ? `<section>
    <h2>Questions per day</h2>
    ${bars(data.days, 90, '')}
  </section>` : '',
  ].filter(Boolean).join('\n  ')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spotter report</title>
<style>
  :root { --bg: #ffffff; --fg: #1a1a1a; --muted: #6b6b6b; --line: #e6e6e6; --panel: #f7f7f7; --bar: #4f6bed; --good: #1f8a4c; --warn: #b26a00; --bad: #c62828; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #141414; --fg: #ececec; --muted: #9a9a9a; --line: #2a2a2a; --panel: #1d1d1d; --bar: #7b93ff; --good: #4cc27f; --warn: #f0a640; --bad: #ff6b6b; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 960px; margin: 0 auto; padding: 32px 16px 64px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 0 0 8px; }
  .sub, .hint, .detail, .more, .empty, footer { color: var(--muted); }
  .sub { margin: 0 0 24px; font-size: 13px; }
  .hint { font-size: 13px; margin: 0 0 12px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 32px; }
  .tile { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px; }
  .tile-label { font-size: 12px; color: var(--muted); }
  .tile-value { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .tile-note { font-size: 12px; color: var(--muted); }
  .tile.good .tile-value { color: var(--good); } .tile.warn .tile-value { color: var(--warn); } .tile.bad .tile-value { color: var(--bad); }
  section { margin-bottom: 32px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  td { padding: 6px 8px 6px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
  td.label { width: 55%; overflow-wrap: anywhere; }
  td.bar span { display: block; height: 10px; margin-top: 6px; border-radius: 5px; background: var(--bar); }
  td.num { width: 56px; text-align: right; font-variant-numeric: tabular-nums; }
  .detail { font-size: 12px; }
  code { font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--panel); padding: 1px 4px; border-radius: 4px; overflow-wrap: anywhere; }
  ul.paths { columns: 2 240px; padding-left: 18px; margin: 0; }
  footer { font-size: 12px; border-top: 1px solid var(--line); padding-top: 12px; }
  @media (max-width: 560px) { td.label { width: 60%; } }
</style>
</head>
<body>
<main>
  <h1>Spotter report</h1>
  <p class="sub">From <code>${esc(meta.source)}</code>, generated ${esc(meta.generatedAt.slice(0, 16).replace('T', ' '))} UTC</p>
  <div class="tiles">
      ${tiles}
  </div>
  ${sections}
  <footer>${total} questions${data.skippedLines ? `, ${data.skippedLines} unreadable lines skipped` : ''}. Questions are what users typed: treat this file like any log that may hold personal data.</footer>
</main>
</body>
</html>
`
}
