import fsp from 'fs/promises'
import path from 'path'
import { openedSurfaces, titleOf } from '../../graph/lookup'
import { isDynamic } from '../../graph/paths'
import {
  isReadOnlyAction,
  isRequestAction,
  type Graph,
  type GraphAction,
  type GraphElement,
  type Page,
  type Param,
  type Surface,
} from '../../graph/schema'
import { CONFIG_FILE } from '../command'
import { plural } from '../util'
import { isGenerated } from './elements'
import {
  buildRouteTree,
  computeMetrics,
  detectHealthWarnings,
  type HealthWarning,
  type MapMetrics,
  type RouteNode,
} from './preview-data'

export type PreviewMeta = {
  configPath: string
  generatedAt: string
}

const DEFAULT_PREVIEW_FILE = 'spotter-preview.html'
const PREVIEW_SUFFIX = '.preview.html'
const JSON_EXT = '.json'
const MAX_WARNING_ITEMS = 8
const TIMESTAMP_LENGTH = 16

export function previewPathFor(outputPath: string): string {
  if (path.basename(outputPath) === CONFIG_FILE) {
    return path.join(path.dirname(outputPath), DEFAULT_PREVIEW_FILE)
  }
  if (outputPath.endsWith(JSON_EXT)) {
    return `${outputPath.slice(0, -JSON_EXT.length)}${PREVIEW_SUFFIX}`
  }
  return `${outputPath}${PREVIEW_SUFFIX}`
}

export function renderMapPreview(graph: Graph, meta: PreviewMeta): string {
  const metrics = computeMetrics(graph)
  const warnings = detectHealthWarnings(metrics)
  const heading = graph.app?.name?.trim() || path.basename(meta.configPath)
  const timestamp = meta.generatedAt.slice(0, TIMESTAMP_LENGTH).replace('T', ' ')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(heading)} — Spotter Map Preview</title>
<style>
${STYLES}
</style>
</head>
<body>
<main>
  <header>
    <h1>${esc(heading)}</h1>
    ${graph.app?.description ? `<p class="app-desc">${esc(graph.app.description)}</p>` : ''}
    <p class="sub">Map preview from <code>${esc(path.basename(meta.configPath))}</code>, generated ${esc(timestamp)} UTC</p>
  </header>
  ${renderKpiTiles(metrics)}
  ${renderWarningsBanner(warnings)}
  ${renderRouteTreeSection(metrics.visiblePages)}
  ${renderActionCatalogSection(metrics)}
  ${renderPagesSection(metrics.visiblePages)}
  ${renderSurfacesSection(graph, metrics.surfaces)}
  ${renderHiddenPagesSection(metrics.hiddenPages)}
  <footer>${plural(metrics.visiblePages.length, 'visible page')}, ${plural(metrics.hiddenPages.length, 'hidden page')}, ${plural(metrics.surfaces.length, 'surface')}, ${plural(metrics.totalControls, 'control')}, ${plural(graph.actions.length, 'action')}. Estimated runtime prompt: ${formatNumber(metrics.promptChars)} chars (~${formatNumber(metrics.promptTokens)} tokens).</footer>
</main>
</body>
</html>
`
}

export async function writeMapPreview(graph: Graph, outputPath: string): Promise<string> {
  const previewPath = previewPathFor(outputPath)
  const html = renderMapPreview(graph, { configPath: outputPath, generatedAt: new Date().toISOString() })
  await fsp.mkdir(path.dirname(previewPath), { recursive: true })
  await fsp.writeFile(previewPath, html, 'utf8')
  return previewPath
}

type Tile = {
  label: string
  value: string
  note: string
  tone?: string
}

type BadgeVariant = 'read' | 'write' | 'warn' | 'info' | 'req'

function renderKpiTiles(metrics: MapMetrics): string {
  const dynamicCount = metrics.visiblePages.filter(p => isDynamic(p.path)).length
  const confirmCount = metrics.writeApis.filter(a => a.confirm === true).length
  const tiles = [
    renderTile({
      label: 'Visible Pages',
      value: String(metrics.visiblePages.length),
      note: dynamicCount ? `${dynamicCount} dynamic · ${plural(metrics.pageControls, 'control')}` : plural(metrics.pageControls, 'control'),
    }),
    renderTile({
      label: 'Hidden Pages',
      value: String(metrics.hiddenPages.length),
      note: metrics.hiddenPages.length ? 'review below for false hides' : 'none hidden',
      tone: metrics.hiddenPages.length ? 'warn' : '',
    }),
    renderTile({
      label: 'Surfaces',
      value: String(metrics.surfaces.length),
      note: plural(metrics.surfaceControls, 'shared control'),
    }),
    renderTile({
      label: 'Read APIs',
      value: String(metrics.readApis.length),
      note: 'GET / read-only',
      tone: metrics.readApis.length ? 'good' : '',
    }),
    renderTile({
      label: 'Write APIs',
      value: String(metrics.writeApis.length),
      note: confirmCount ? `${confirmCount} require confirm` : plural(metrics.uiActions.length, 'UI action'),
    }),
    renderTile({
      label: 'Est. Prompt Tokens',
      value: `~${formatNumber(metrics.promptTokens)}`,
      note: `${formatNumber(metrics.promptChars)} chars`,
    }),
  ].join('\n    ')

  return `<div class="tiles">\n    ${tiles}\n  </div>`
}

function renderWarningsBanner(warnings: HealthWarning[]): string {
  if (warnings.length === 0) return ''
  return `<section class="warnings" aria-label="Map Health Warnings">
    <h2>Map Health Warnings (${warnings.length})</h2>
    <ul class="warning-list">
      ${warnings.map(renderWarningItem).join('\n      ')}
    </ul>
  </section>`
}

function renderWarningItem(warning: HealthWarning): string {
  const shown = warning.items.slice(0, MAX_WARNING_ITEMS).map(item => `<code>${esc(item)}</code>`).join(' ')
  const extra = warning.items.length > MAX_WARNING_ITEMS ? ` <span class="muted">+${warning.items.length - MAX_WARNING_ITEMS} more</span>` : ''
  return `<li class="warning-item">
        <div class="warning-title">${esc(warning.title)}</div>
        <div class="warning-detail">${esc(warning.detail)}</div>
        <div class="warning-chips">${shown}${extra}</div>
      </li>`
}

function renderRouteTreeSection(visiblePages: Page[]): string {
  const body = visiblePages.length
    ? `<ul class="tree tree-root">${buildRouteTree(visiblePages).map(renderRouteNode).join('')}</ul>`
    : '<p class="empty">No visible pages.</p>'
  return `<section>
    <h2>Route Hierarchy</h2>
    <div class="panel">${body}</div>
  </section>`
}

function renderRouteNode(node: RouteNode): string {
  const { page, children } = node
  const controlCount = page.elements?.length ?? 0
  const dynamicBadge = isDynamic(page.path) ? badge('dynamic', 'info') : ''
  const nested = children.length ? `<ul class="tree">${children.map(renderRouteNode).join('')}</ul>` : ''
  return `<li>
      <div class="tree-row">
        <code>${esc(page.path)}</code>
        <span class="tree-title">${esc(titleOf(page))}</span>
        ${dynamicBadge}${badge(plural(controlCount, 'control'))}
      </div>
      ${nested}
    </li>`
}

function renderActionCatalogSection(metrics: MapMetrics): string {
  const total = metrics.readApis.length + metrics.writeApis.length + metrics.uiActions.length
  if (total === 0) {
    return `<section>
    <h2>API &amp; Action Catalog</h2>
    <p class="empty">No actions configured.</p>
  </section>`
  }
  const groups = [
    renderActionGroup('Read APIs', metrics.readApis),
    renderActionGroup('Write APIs', metrics.writeApis),
    renderActionGroup('UI Click & Form Actions', metrics.uiActions),
  ].filter(Boolean).join('\n    ')

  return `<section>
    <h2>API &amp; Action Catalog (${total})</h2>
    ${groups}
  </section>`
}

function renderActionGroup(heading: string, actions: GraphAction[]): string {
  if (actions.length === 0) return ''
  return `<div class="subgroup">
      <h3>${esc(heading)} (${actions.length})</h3>
      <div class="card-list">${actions.map(renderActionCard).join('\n      ')}</div>
    </div>`
}

function renderActionCard(action: GraphAction): string {
  const required = new Set(action.required ?? [])
  const paramEntries = Object.entries(action.params ?? {})
  const urlLine = action.request ? `<div class="action-url"><code>${esc(action.request.url)}</code></div>` : ''
  const paramsBlock = paramEntries.length
    ? `<ul class="param-list">${paramEntries.map(([name, param]) => renderParam(name, param, required)).join('')}</ul>`
    : ''
  const returnsLine = action.returns ? `<div class="meta-line"><span class="muted">returns:</span> ${esc(action.returns)}</div>` : ''

  return `<article class="card">
      <div class="card-head">
        <code class="card-id">${esc(action.name)}</code>
        <div class="badges">${renderActionBadges(action)}</div>
      </div>
      ${urlLine}
      <p class="card-desc">${esc(action.description)}</p>
      ${paramsBlock}
      ${returnsLine}
      ${renderKeywords(action.keywords)}
    </article>`
}

function renderActionBadges(action: GraphAction): string {
  const kind = actionKindOf(action)
  const method = action.request?.method
  const parts = [
    method ? `<span class="badge method method-${method.toLowerCase()}">${esc(method)}</span>` : '',
    badge(kind.tag, kind.variant),
    action.confirm ? badge('confirm', 'warn') : '',
    action.request?.after ? badge(`after: ${action.request.after}`, 'info') : '',
    action.page ? badge(`page: ${action.page}`) : '',
    !isRequestAction(action) && action.element ? badge(`element: ${action.element}`) : '',
  ]
  return parts.filter(Boolean).join('')
}

function renderParam(name: string, param: Param, required: Set<string>): string {
  const typeText = param.enum ? param.enum.map(v => JSON.stringify(v)).join(' | ') : (param.type ?? 'string')
  const reqBadge = required.has(name) ? badge('required', 'req') : badge('optional')
  const fieldNote = param.element ? ` <span class="muted">field:</span> <code>${esc(param.element)}</code>` : ''
  const desc = param.description ? ` <span class="muted">— ${esc(param.description)}</span>` : ''
  return `<li><code>${esc(name)}</code> ${reqBadge} <span class="param-type">${esc(typeText)}</span>${fieldNote}${desc}</li>`
}

function renderPagesSection(visiblePages: Page[]): string {
  const body = visiblePages.length
    ? `<div class="card-list">${visiblePages.map(renderPageCard).join('\n    ')}</div>`
    : '<p class="empty">No visible pages.</p>'
  return `<section>
    <h2>Pages (${visiblePages.length})</h2>
    ${body}
  </section>`
}

function renderPageCard(page: Page): string {
  const elements = page.elements ?? []
  const badges = [
    isDynamic(page.path) ? badge('dynamic', 'info') : '',
    isGenerated(page) ? badge('placeholder', 'warn') : '',
    badge(plural(elements.length, 'control')),
  ].filter(Boolean).join('')
  const metaParts = [
    page.parent ? `<span class="muted">parent:</span> <code>${esc(page.parent)}</code>` : '',
    page.source?.file ? `<span class="muted">source:</span> <code>${esc(page.source.file)}</code>` : '',
  ].filter(Boolean)
  const metaLine = metaParts.length ? `<div class="meta-line">${metaParts.join(' · ')}</div>` : ''
  const desc = page.description ? `<p class="card-desc">${esc(page.description)}</p>` : ''

  return `<article class="card">
      <div class="card-head">
        <div class="card-title-group">
          <code class="card-id">${esc(page.path)}</code>
          <span class="card-title">${esc(titleOf(page))}</span>
        </div>
        <div class="badges">${badges}</div>
      </div>
      ${metaLine}
      ${desc}
      ${renderKeywords(page.keywords)}
      ${renderControlsDetails(elements)}
    </article>`
}

function renderSurfacesSection(graph: Graph, surfaces: Surface[]): string {
  if (surfaces.length === 0) {
    return `<section>
    <h2>Shared Surfaces</h2>
    <p class="empty">No shared surfaces.</p>
  </section>`
  }
  const opened = openedSurfaces(graph)
  return `<section>
    <h2>Shared Surfaces (${surfaces.length})</h2>
    <div class="card-list">${surfaces.map(s => renderSurfaceCard(s, opened)).join('\n    ')}</div>
  </section>`
}

function renderSurfaceCard(surface: Surface, opened: Set<string>): string {
  const desc = surface.description ? `<p class="card-desc">${esc(surface.description)}</p>` : ''
  return `<article class="card">
      <div class="card-head">
        <div class="card-title-group">
          <span class="card-title">surface</span>
          <code class="card-id">${esc(surface.id)}</code>
        </div>
        <div class="badges">${badge(plural(surface.elements.length, 'control'))}</div>
      </div>
      <div class="meta-line"><span class="muted">on:</span> ${renderSurfaceScope(surface, opened)}</div>
      ${desc}
      ${renderControlsDetails(surface.elements)}
    </article>`
}

function renderSurfaceScope(surface: Surface, opened: Set<string>): string {
  if (surface.on?.length) {
    return surface.on.map(p => `<code>${esc(p)}</code>`).join(' ')
  }
  return opened.has(surface.id) ? '<span class="muted">opened by control</span>' : '<span class="muted">every page</span>'
}

function renderHiddenPagesSection(hiddenPages: Page[]): string {
  if (hiddenPages.length === 0) {
    return `<section>
    <h2>Hidden Pages</h2>
    <p class="empty">No hidden pages.</p>
  </section>`
  }
  const rows = hiddenPages.map(page => `<tr>
          <td><code>${esc(page.path)}</code></td>
          <td>${esc(page.hiddenReason ?? '—')}</td>
        </tr>`).join('\n        ')

  return `<section>
    <h2>Hidden Pages</h2>
    <details class="panel">
      <summary>Show ${plural(hiddenPages.length, 'hidden page')}</summary>
      <p class="hint">Hidden pages are omitted from Spotter's runtime prompt. Set <code>"hidden": false</code> in your config to expose any false hide.</p>
      <div class="table-wrap">
        <table class="hidden-table">
          <thead>
            <tr>
              <th>path</th>
              <th>reason</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    </details>
  </section>`
}

function renderControlsDetails(elements: GraphElement[]): string {
  if (elements.length === 0) return '<p class="empty-inline">No controls</p>'
  return `<details class="controls-details">
      <summary>Controls (${elements.length})</summary>
      <div class="table-wrap">
        <table class="controls-table">
          <thead>
            <tr>
              <th>id</th>
              <th>label</th>
              <th>role</th>
              <th>selector</th>
              <th>behavior</th>
            </tr>
          </thead>
          <tbody>
            ${elements.map(renderElementRow).join('\n            ')}
          </tbody>
        </table>
      </div>
    </details>`
}

function renderElementRow(element: GraphElement): string {
  const roleCell = element.role ? badge(element.role) : '<span class="muted">—</span>'
  const selectorCell = element.selector ? `<code>${esc(element.selector)}</code>` : '<span class="muted">—</span>'
  const desc = element.description ? `<div class="detail">${esc(element.description)}</div>` : ''
  return `<tr>
          <td><code>${esc(element.id)}</code></td>
          <td>${esc(element.label)}${desc}</td>
          <td>${roleCell}</td>
          <td>${selectorCell}</td>
          <td>${renderElementBehavior(element)}</td>
        </tr>`
}

function renderElementBehavior(element: GraphElement): string {
  const parts: string[] = []
  if (element.to) parts.push(badge(`to: ${element.to}`, 'info'))
  if (element.opens) parts.push(badge(`opens: ${element.opens}`, 'info'))
  if (element.reveals) parts.push(badge('reveals', 'info'))
  return parts.length ? parts.join(' ') : '<span class="muted">—</span>'
}

function renderKeywords(keywords: string[] | undefined): string {
  if (!keywords?.length) return ''
  return `<div class="chips">${keywords.map(k => `<span class="chip">${esc(k)}</span>`).join('')}</div>`
}

function renderTile({ label, value, note, tone = '' }: Tile): string {
  return `<div class="tile ${tone}"><div class="tile-label">${esc(label)}</div><div class="tile-value">${esc(value)}</div><div class="tile-note">${esc(note)}</div></div>`
}

function actionKindOf(action: GraphAction): { tag: string; variant: BadgeVariant } {
  if (isRequestAction(action)) {
    return isReadOnlyAction(action)
      ? { tag: '[read]', variant: 'read' }
      : { tag: '[write]', variant: 'write' }
  }
  return { tag: `[${action.run ?? 'action'}]`, variant: 'info' }
}

function badge(text: string, variant?: BadgeVariant): string {
  const cls = variant ? `badge badge-${variant}` : 'badge'
  return `<span class="${cls}">${esc(text)}</span>`
}

function formatNumber(value: number): string {
  return value.toLocaleString('en-US')
}

function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const STYLES = `
  :root {
    --bg: #ffffff; --fg: #1a1a1a; --muted: #6b6b6b; --line: #e6e6e6; --panel: #f7f7f7;
    --bar: #4f6bed; --good: #1f8a4c; --warn: #b26a00; --bad: #c62828;
    --good-bg: #edf7f0; --warn-bg: #fff6e5; --bad-bg: #fdecec; --info-bg: #eef2ff;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #141414; --fg: #ececec; --muted: #9a9a9a; --line: #2a2a2a; --panel: #1d1d1d;
      --bar: #7b93ff; --good: #4cc27f; --warn: #f0a640; --bad: #ff6b6b;
      --good-bg: #142a1e; --warn-bg: #2b2111; --bad-bg: #2e1515; --info-bg: #1b223a;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 1040px; margin: 0 auto; padding: 32px 16px 64px; }
  h1 { font-size: 24px; margin: 0 0 4px; }
  h2 { font-size: 17px; margin: 0 0 12px; }
  h3 { font-size: 14px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin: 16px 0 10px; }
  .app-desc { margin: 0 0 4px; color: var(--fg); }
  .sub, .hint, .detail, .empty, .empty-inline, .muted, footer { color: var(--muted); }
  .sub { margin: 0 0 24px; font-size: 13px; }
  .hint { font-size: 13px; margin: 10px 0 12px; }
  .empty { margin: 0; font-size: 14px; }
  .empty-inline { margin: 8px 0 0; font-size: 13px; }
  section { margin-bottom: 32px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 28px; }
  .tile { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px; }
  .tile-label { font-size: 12px; color: var(--muted); }
  .tile-value { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .tile-note { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .tile.good .tile-value { color: var(--good); }
  .tile.warn .tile-value { color: var(--warn); }
  .tile.bad .tile-value { color: var(--bad); }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 16px; }
  .warnings { background: var(--warn-bg); border: 1px solid var(--warn); border-radius: 10px; padding: 16px 18px; margin-bottom: 28px; }
  .warnings h2 { color: var(--warn); margin-bottom: 10px; }
  .warning-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  .warning-title { font-weight: 600; font-size: 14px; }
  .warning-detail { font-size: 13px; color: var(--muted); margin: 2px 0 6px; }
  .warning-chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .tree { list-style: none; margin: 0; padding-left: 20px; border-left: 1px solid var(--line); }
  .tree-root { padding-left: 0; border-left: none; }
  .tree li { position: relative; margin: 6px 0; }
  .tree:not(.tree-root) > li::before { content: ""; position: absolute; left: -20px; top: 12px; width: 14px; border-top: 1px solid var(--line); }
  .tree-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 2px 0; }
  .tree-title { font-size: 14px; color: var(--muted); }
  .card-list { display: grid; gap: 12px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
  .card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
  .card-title-group { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .card-id { font-weight: 600; font-size: 14px; }
  .card-title { font-weight: 600; font-size: 15px; }
  .card-desc { margin: 8px 0 0; font-size: 14px; }
  .action-url { margin-top: 6px; }
  .meta-line { margin-top: 6px; font-size: 13px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .badge { display: inline-block; font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg); color: var(--muted); }
  .badge-read { color: var(--good); background: var(--good-bg); border-color: transparent; }
  .badge-write { color: var(--warn); background: var(--warn-bg); border-color: transparent; }
  .badge-warn { color: var(--warn); background: var(--warn-bg); border-color: transparent; }
  .badge-info { color: var(--bar); background: var(--info-bg); border-color: transparent; }
  .badge-req { color: var(--bad); background: var(--bad-bg); border-color: transparent; }
  .method { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.03em; }
  .method-get { color: var(--good); background: var(--good-bg); border-color: transparent; }
  .method-post, .method-put, .method-patch { color: var(--warn); background: var(--warn-bg); border-color: transparent; }
  .method-delete { color: var(--bad); background: var(--bad-bg); border-color: transparent; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .chip { font-size: 12px; padding: 1px 8px; border-radius: 999px; background: var(--bg); border: 1px solid var(--line); color: var(--muted); }
  .param-list { list-style: none; margin: 10px 0 0; padding: 8px 10px; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; display: grid; gap: 6px; font-size: 13px; }
  .param-type { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--bar); }
  details { margin-top: 10px; }
  details.panel { margin-top: 0; }
  summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--fg); user-select: none; }
  .table-wrap { overflow-x: auto; margin-top: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); padding: 6px 8px 6px 0; border-bottom: 1px solid var(--line); }
  td { padding: 7px 8px 7px 0; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; }
  .detail { font-size: 12px; margin-top: 2px; }
  code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--bg); border: 1px solid var(--line); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; }
  footer { font-size: 12px; border-top: 1px solid var(--line); padding-top: 12px; }
`
