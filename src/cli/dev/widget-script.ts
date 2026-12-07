import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const SPOTTER_PREFIX = '/__spotter'
export const WIDGET_PATH = `${SPOTTER_PREFIX}/widget.js`
export const API_PATH = `${SPOTTER_PREFIX}/api`
export const API_PROXY_PATH = `${SPOTTER_PREFIX}/api-proxy`

export type WidgetScriptOptions = {
  apiBaseUrl?: string
}

function buildBootstrap(apiBaseUrl?: string): string {
  const apiOption = apiBaseUrl ? `, apiBaseUrl: ${JSON.stringify(apiBaseUrl)}` : ''
  return `
;(function () {
  var S = window.Spotter
  if (!S || window.__spotterDev) return
  window.__spotterDev = true
  var options = { proxyUrl: '${API_PATH}'${apiOption} }
  var queued = false
  function ensure() {
    queued = false
    if (!document.body || document.querySelector('[data-spotter-root]')) return
    S.destroy()
    S.init(options)
  }
  function start() {
    S.init(options)
    new MutationObserver(function () {
      if (!queued) { queued = true; requestAnimationFrame(ensure) }
    }).observe(document.documentElement, { childList: true, subtree: true })
  }
  if (document.readyState === 'complete') setTimeout(start, 300)
  else window.addEventListener('load', function () { setTimeout(start, 300) })
})();
`
}

export function injectWidget(html: string): string {
  const tag = `<script src="${WIDGET_PATH}" defer></script>`
  if (html.includes(WIDGET_PATH)) return html
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${tag}</head>`)
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${tag}</body>`)
  return html + tag
}

function findWidgetBundle(explicit?: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = explicit ? [explicit] : [path.join(here, '../index.iife.js'), path.join(here, '../../../dist/index.iife.js')]
  const found = candidates.find(f => fs.existsSync(f))
  if (!found) throw new Error('Widget bundle not found. If you are developing spotter-sdk itself, run `npm run build` first.')
  return found
}

export function widgetScript(explicitBundle?: string, options?: WidgetScriptOptions): string {
  return fs.readFileSync(findWidgetBundle(explicitBundle), 'utf-8') + buildBootstrap(options?.apiBaseUrl)
}
