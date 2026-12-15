import fs from 'fs'
import http from 'http'
import net from 'net'
import { createDevProxy } from '../../proxy/index'
import {
  createNdjsonLogger,
  type DomStepLogEvent,
  type FlowLogEvent,
  type QueryEvent,
  type SpotterEvent,
} from '../../proxy/analytics'
import { DEFAULT_MODEL, type LLMConfig } from '../../llm/client'
import { currentPathname } from '../../graph/paths'
import { errorMessage } from '../../errors'
import { displayPath, requireConfig } from '../command'
import { createDebugView } from './debug-view'
import { BodyTooLargeError, proxyRequest, proxyUpgrade, readBody, sendJson } from './http-proxy'
import { API_PATH, API_PROXY_PATH, injectWidget, WIDGET_PATH, widgetScript } from './widget-script'

const DEFAULT_PORT = 4400
const NOT_JSON = 'request body is not JSON'
const CANDIDATE_PORTS = [5173, 3000, 8080, 5174, 4200, 8000]

export type DevOptions = {
  rootDir: string
  configPath: string
  llm: { config: LLMConfig; keySource?: string }
  target?: string
  api?: string
  port?: number
  widgetFile?: string
  quiet?: boolean
  logFile?: string
}

type ApiRouting = {
  apiTarget?: URL
  widgetApiBaseUrl?: string
}

function parseUrlInput(raw: string): URL {
  return new URL(/^https?:\/\//.test(raw) ? raw : `http://${raw}`)
}

function resolveApiRouting(explicit?: string, configApiBaseUrl?: string): ApiRouting {
  if (explicit) {
    return { apiTarget: parseUrlInput(explicit), widgetApiBaseUrl: API_PROXY_PATH }
  }
  const configured = configApiBaseUrl?.trim()
  if (!configured) return {}
  if (/^https?:\/\//.test(configured)) {
    return { apiTarget: new URL(configured), widgetApiBaseUrl: API_PROXY_PATH }
  }
  return { widgetApiBaseUrl: configured }
}

function isApiProxyRequest(pathname: string): boolean {
  return pathname === API_PROXY_PATH || pathname.startsWith(`${API_PROXY_PATH}/`)
}

function rewriteApiProxyPath(rawUrl: string, apiTarget: URL): string {
  const stripped = rawUrl.slice(API_PROXY_PATH.length) || '/'
  const suffix = stripped.startsWith('/') ? stripped : `/${stripped}`
  const basePath = apiTarget.pathname.replace(/\/+$/, '')
  return basePath ? `${basePath}${suffix}` : suffix
}

function probe(url: string): Promise<boolean> {
  return new Promise(resolve => {
    const req = http.get(url, { timeout: 700 }, res => { res.resume(); resolve(true) })
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.on('error', () => resolve(false))
  })
}

async function findTarget(explicit?: string): Promise<URL> {
  if (explicit) {
    const url = parseUrlInput(explicit)
    if (!(await probe(url.href))) throw new Error(`Nothing is answering at ${url.origin}. Start your dev server first.`)
    return url
  }
  for (const port of CANDIDATE_PORTS) {
    const url = new URL(`http://localhost:${port}`)
    if (await probe(url.href)) return url
  }
  throw new Error(
    `No dev server found on localhost ports ${CANDIDATE_PORTS.join(', ')}.\n` +
    'Start your app (e.g. `npm run dev`), or point at it: spotter-sdk dev --target http://localhost:<port>'
  )
}

function outcome(event: QueryEvent): string {
  if (event.responseType === 'navigate' || event.responseType === 'act') {
    return ` ${event.routePath ?? ''}${event.element ? ` · ${event.element}` : ''}`
  }
  if (event.responseType === 'run' || event.responseType === 'call') return ` ${event.actionName ?? ''}`
  if (event.responseType === 'offer') return ` ${(event.offered ?? []).map(o => o.routePath ?? o.actionName).join(' | ')}`
  return ''
}

function formatFlowLog(event: FlowLogEvent): string {
  const pathname = currentPathname(event.url)
  const where = pathname ? ` on ${pathname}` : ''
  const selector = event.selector ? ` · selector "${event.selector}"` : ''
  const step = event.totalSteps > 0 ? ` (step ${event.stepIndex + 1}/${event.totalSteps})` : ''
  const detail = event.message ? `: ${event.message}` : ''
  const prefix = event.event === 'flow_step_failed' ? '✗' : '•'
  return `${prefix} ${event.event}${where}${selector}${step}${detail}`
}

function formatDomStepLog(event: DomStepLogEvent): string {
  const pathname = currentPathname(event.url)
  const where = pathname ? `[${pathname}] ` : ''
  const target = event.index !== undefined ? ` [${event.index}]` : ''
  const detailText = event.message ?? event.reason
  const detail = detailText ? `: ${detailText}` : ''
  const err = event.error ? ` (LLM error: ${event.error})` : ''
  return `${where}dom_step #${event.step} ("${event.goal}") → ${event.op}${target}${detail}${err}`
}

export function formatQueryLog(event: SpotterEvent): string {
  if (event.type === 'flow') return formatFlowLog(event)
  if (event.type === 'dom_step') return formatDomStepLog(event)
  const pathname = currentPathname(event.url)
  const where = pathname ? `[${pathname}] ` : ''
  const results = event.toolResults?.map(r => `${r.action} ${r.status}`).join(', ')
  const round = event.round ? `[round ${event.round}${results ? ` ← ${results}` : ''}] ` : ''
  return `${where}${round}"${event.query}" → ${event.responseType}${outcome(event)}${event.error ? ` (LLM error: ${event.error})` : ''}`
}

type QueryHandler = { handle: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>; stop: () => void }
const CONFIG_POLL_MS = 500

// The view shows the error on the question's own line; printing it too would push the view out of place.
const alreadyInQueryLog = () => {}

// The proxy caches the graph, so a changed config file gets a fresh proxy.
function createQueryHandler(options: DevOptions): QueryHandler {
  const view = options.quiet ? null : createDebugView()
  const writeLog = options.logFile ? createNdjsonLogger(options.logFile) : null
  const createProxy = () => createDevProxy({
    config: options.configPath,
    llm: options.llm.config,
    onDebug: view ? debug => view.show(debug) : undefined,
    onError: view ? alreadyInQueryLog : undefined,
    onAnalytics: async event => {
      if (!options.quiet) view?.log(formatQueryLog(event))
      await writeLog?.(event)
    },
  })
  let proxy = createProxy()
  const reload = () => { proxy = createProxy() }
  fs.watchFile(options.configPath, { interval: CONFIG_POLL_MS }, reload)
  return { handle: answerWith(() => proxy), stop: () => { fs.unwatchFile(options.configPath, reload); view?.dispose() } }
}

function answerWith(current: () => ReturnType<typeof createDevProxy>): QueryHandler['handle'] {
  return async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { type: 'error', message: 'POST only' })
    let body: unknown
    try {
      body = JSON.parse(await readBody(req))
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        res.setHeader('connection', 'close')
        res.once('finish', () => req.destroy())
        return sendJson(res, 413, { type: 'error', message: err.message })
      }
      return sendJson(res, 400, { type: 'error', message: NOT_JSON })
    }
    try {
      let status = 200
      await current()({ body }, {
        status(code: number) { status = code; return this },
        json(data: unknown) { sendJson(res, status, data) },
      })
    } catch (err) {
      sendJson(res, 400, { type: 'error', message: errorMessage(err) })
    }
  }
}

function listen(server: http.Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      reject(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. Pick another with --port.`) : err)
    })
    server.listen(port, resolve)
  })
}

type Banner = { server: http.Server; target: URL; pages: number; apiTarget?: URL; widgetApiBaseUrl?: string }

function printBanner(options: DevOptions, { server, target, pages, apiTarget, widgetApiBaseUrl }: Banner): void {
  const { port } = server.address() as net.AddressInfo
  const { config, keySource } = options.llm
  const apiLine = apiTarget
    ? `  API       ${apiTarget.href.replace(/\/+$/, '')} (proxied via ${API_PROXY_PATH})\n`
    : widgetApiBaseUrl
      ? `  API       ${widgetApiBaseUrl}\n`
      : ''
  console.log(`\nSpotter dev proxy\n` +
    `  Open      http://localhost:${port}   (your app at ${target.origin}, with the widget added)\n` +
    apiLine +
    `  Config    ${displayPath(options.configPath)} (${pages} pages, reloaded on every question)\n` +
    `  Model     ${config.model ?? DEFAULT_MODEL}${keySource ? ` via ${keySource}` : ''}\n` +
    (options.logFile ? `  Log       ${displayPath(options.logFile)} (spotter-sdk report / eval read it)\n` : '') + '\n' +
    'Click "✦ Ask Spotter" in the corner of any page. Questions are logged below. Ctrl+C to stop.\n')
}

export async function startDevServer(options: DevOptions): Promise<http.Server> {
  const graph = await requireConfig(options.configPath)
  const { apiTarget, widgetApiBaseUrl } = resolveApiRouting(options.api, graph.app?.apiBaseUrl)
  const widget = widgetScript(options.widgetFile, { apiBaseUrl: widgetApiBaseUrl })
  const target = await findTarget(options.target)
  const port = options.port ?? DEFAULT_PORT
  const queries = createQueryHandler(options)

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? '/'
    const pathname = rawUrl.split('?')[0]
    const proxyOrigin = `http://${req.headers.host ?? `localhost:${port}`}`
    if (pathname === WIDGET_PATH) {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
      res.end(widget)
    } else if (pathname === API_PATH) {
      await queries.handle(req, res)
    } else if (apiTarget && isApiProxyRequest(pathname)) {
      proxyRequest(req, res, {
        target: apiTarget,
        proxyOrigin,
        pathOverride: rewriteApiProxyPath(rawUrl, apiTarget),
        rewriteHost: true,
      })
    } else {
      proxyRequest(req, res, { target, proxyOrigin, transformHtml: injectWidget })
    }
  })
  server.on('upgrade', (req, socket, head) => proxyUpgrade(req, { socket: socket as net.Socket, head }, target))
  server.on('close', queries.stop)
  await listen(server, port).catch(err => { queries.stop(); throw err })

  if (!options.quiet) {
    printBanner(options, {
      server,
      target,
      pages: graph.pages.filter(p => p.hidden !== true).length,
      apiTarget,
      widgetApiBaseUrl,
    })
  }
  return server
}
