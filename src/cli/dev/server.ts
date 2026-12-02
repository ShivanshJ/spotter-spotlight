import fs from 'fs'
import http from 'http'
import net from 'net'
import { createSpotterProxy } from '../../proxy/index'
import { createNdjsonLogger, type SpotterEvent } from '../../proxy/analytics'
import { DEFAULT_MODEL, type LLMConfig } from '../../llm/client'
import { errorMessage } from '../../errors'
import { displayPath, requireConfig } from '../command'
import { createDebugView } from './debug-view'
import { BodyTooLargeError, proxyRequest, proxyUpgrade, readBody, sendJson } from './http-proxy'
import { API_PATH, injectWidget, WIDGET_PATH, widgetScript } from './widget-script'

const DEFAULT_PORT = 4400
const NOT_JSON = 'request body is not JSON'
const CANDIDATE_PORTS = [5173, 3000, 8080, 5174, 4200, 8000]

export type DevOptions = {
  rootDir: string
  configPath: string
  llm: { config: LLMConfig; keySource?: string }
  target?: string
  port?: number
  widgetFile?: string
  quiet?: boolean
  logFile?: string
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
    const url = new URL(/^https?:\/\//.test(explicit) ? explicit : `http://${explicit}`)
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

function outcome(event: SpotterEvent): string {
  if (event.responseType === 'navigate') return ` ${event.routePath ?? ''}${event.element ? ` · ${event.element}` : ''}`
  if (event.responseType === 'run') return ` ${event.actionName ?? ''}`
  if (event.responseType === 'offer') return ` ${(event.offered ?? []).map(o => o.routePath ?? o.actionName).join(' | ')}`
  return ''
}

function logQuery(event: SpotterEvent): void {
  console.log(`  "${event.query}" → ${event.responseType}${outcome(event)}${event.error ? ` (LLM error: ${event.error})` : ''}`)
}

type QueryHandler = { handle: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>; stop: () => void }
const CONFIG_POLL_MS = 500

// The proxy caches the graph, so a changed config file gets a fresh proxy.
function createQueryHandler(options: DevOptions): QueryHandler {
  const view = options.quiet ? null : createDebugView()
  const writeLog = options.logFile ? createNdjsonLogger(options.logFile) : null
  const createProxy = () => createSpotterProxy({
    config: options.configPath,
    llm: options.llm.config,
    onDebug: view ? debug => view.show(debug) : undefined,
    onAnalytics: async event => {
      if (!options.quiet) { view?.freeze(); logQuery(event) }
      await writeLog?.(event)
    },
  })
  let proxy = createProxy()
  const reload = () => { proxy = createProxy() }
  fs.watchFile(options.configPath, { interval: CONFIG_POLL_MS }, reload)
  return { handle: answerWith(() => proxy), stop: () => fs.unwatchFile(options.configPath, reload) }
}

function answerWith(current: () => ReturnType<typeof createSpotterProxy>): QueryHandler['handle'] {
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

type Banner = { server: http.Server; target: URL; pages: number }

function printBanner(options: DevOptions, { server, target, pages }: Banner): void {
  const { port } = server.address() as net.AddressInfo
  const { config, keySource } = options.llm
  console.log(`\nSpotter dev proxy\n` +
    `  Open      http://localhost:${port}   (your app at ${target.origin}, with the widget added)\n` +
    `  Config    ${displayPath(options.configPath)} (${pages} pages, reloaded on every question)\n` +
    `  Model     ${config.model ?? DEFAULT_MODEL}${keySource ? ` via ${keySource}` : ''}\n` +
    (options.logFile ? `  Log       ${displayPath(options.logFile)} (spotter-sdk report / eval read it)\n` : '') + '\n' +
    'Click "✦ Ask Spotter" in the corner of any page. Questions are logged below. Ctrl+C to stop.\n')
}

export async function startDevServer(options: DevOptions): Promise<http.Server> {
  const graph = await requireConfig(options.configPath)
  const widget = widgetScript(options.widgetFile)
  const target = await findTarget(options.target)
  const port = options.port ?? DEFAULT_PORT
  const queries = createQueryHandler(options)

  const server = http.createServer(async (req, res) => {
    const pathname = (req.url ?? '/').split('?')[0]
    if (pathname === WIDGET_PATH) {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' })
      res.end(widget)
    } else if (pathname === API_PATH) {
      await queries.handle(req, res)
    } else {
      proxyRequest(req, res, { target, proxyOrigin: `http://${req.headers.host ?? `localhost:${port}`}`, transformHtml: injectWidget })
    }
  })
  server.on('upgrade', (req, socket, head) => proxyUpgrade(req, { socket: socket as net.Socket, head }, target))
  server.on('close', queries.stop)
  await listen(server, port).catch(err => { queries.stop(); throw err })

  if (!options.quiet) printBanner(options, { server, target, pages: graph.pages.filter(p => p.hidden !== true).length })
  return server
}
