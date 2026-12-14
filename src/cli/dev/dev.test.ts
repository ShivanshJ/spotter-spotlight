import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fsp from 'fs/promises'
import http from 'http'
import net from 'net'
import os from 'os'
import path from 'path'
import { formatQueryLog, startDevServer } from './server'
import { injectWidget } from './widget-script'

const sockets = new Set<net.Socket>()

function listen(server: http.Server): Promise<number> {
  server.on('connection', c => sockets.add(c))
  return new Promise(resolve => server.listen(0, () => resolve((server.address() as net.AddressInfo).port)))
}

let dir: string
let app: http.Server
let llm: http.Server
let dev: http.Server
let devUrl: string

beforeAll(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-dev-'))
  await fsp.writeFile(path.join(dir, 'widget.js'), 'window.Spotter = { init() {}, destroy() {} }')
  await fsp.writeFile(path.join(dir, 'spotter.config.json'), JSON.stringify({
    version: '1',
    pages: [{ path: '/billing', description: 'Change your plan' }],
  }))

  app = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<html><head><title>App</title></head><body>hi</body></html>')
    } else if (req.url === '/old') {
      res.writeHead(302, { location: `http://localhost:${appPort}/new` })
      res.end()
    } else {
      res.writeHead(200, { 'content-type': 'application/javascript' })
      res.end('console.log(1)')
    }
  })
  const appPort = await listen(app)
  app.on('upgrade', (_req, socket) => {
    socket.on('error', () => {})
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', d => socket.write(d))
  })

  llm = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'x', object: 'chat.completion', created: 0, model: 'm',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"type":"go","page":"/billing"}' } }],
    }))
  })
  const llmPort = await listen(llm)

  dev = await startDevServer({
    rootDir: dir,
    configPath: path.join(dir, 'spotter.config.json'),
    llm: { config: { apiKey: 'k', baseURL: `http://127.0.0.1:${llmPort}/v1` } },
    target: `http://127.0.0.1:${appPort}`,
    port: 0,
    widgetFile: path.join(dir, 'widget.js'),
    quiet: true,
    logFile: path.join(dir, 'logs', 'events.ndjson'),
  })
  dev.on('connection', c => sockets.add(c))
  devUrl = `http://127.0.0.1:${(dev.address() as net.AddressInfo).port}`
})

afterAll(async () => {
  for (const socket of sockets) socket.destroy()
  for (const s of [dev, app, llm]) await new Promise(r => s?.close(r))
  await fsp.rm(dir, { recursive: true, force: true })
})

describe('injectWidget', () => {
  it('adds the script once, before </head> when there is one', () => {
    const once = injectWidget('<html><head></head><body></body></html>')
    expect(once).toBe('<html><head><script src="/__spotter/widget.js" defer></script></head><body></body></html>')
    expect(injectWidget(once)).toBe(once)
    expect(injectWidget('<p>x</p>')).toContain('<script src="/__spotter/widget.js"')
  })
})

describe('formatQueryLog', () => {
  it('includes current pathname on query logs and formats flow step failures clearly', () => {
    expect(formatQueryLog({
      type: 'query',
      query: 'logout',
      responseType: 'navigate',
      url: 'http://localhost:4400/rules',
      routePath: '/integrations',
      element: 'log_out_button',
    })).toBe('[/rules] "logout" → navigate /integrations · log_out_button')

    expect(formatQueryLog({
      type: 'query',
      query: 'switch to dark mode',
      responseType: 'act',
      url: 'http://localhost:4400/rules',
      routePath: '/rules',
    })).toBe('[/rules] "switch to dark mode" → act /rules')

    expect(formatQueryLog({
      type: 'query',
      query: 'my orders',
      responseType: 'answer',
      url: 'http://localhost:4400/',
      round: 2,
      toolResults: [{ action: 'getOrders', ok: true, status: 200 }],
    })).toBe('[/] [round 2 ← getOrders 200] "my orders" → answer')

    expect(formatQueryLog({
      type: 'flow',
      event: 'flow_step_failed',
      url: 'http://localhost:4400/integrations',
      stepIndex: 0,
      totalSteps: 1,
      selector: '#new-policy-icon-button',
      message: "I couldn't find that on this page.",
    })).toBe('✗ flow_step_failed on /integrations · selector "#new-policy-icon-button" (step 1/1): I couldn\'t find that on this page.')

    expect(formatQueryLog({
      type: 'dom_step',
      url: 'http://localhost:4400/rules',
      goal: 'Switch to dark mode',
      mode: 'do',
      step: 1,
      op: 'click',
      index: 3,
      latencyMs: 120,
    })).toBe('[/rules] dom_step #1 ("Switch to dark mode") → click [3]')

    expect(formatQueryLog({
      type: 'dom_step',
      url: 'http://localhost:4400/rules',
      goal: 'Find dark mode',
      mode: 'locate',
      step: 1,
      op: 'highlight',
      index: 0,
      message: 'Use this toggle.',
      latencyMs: 90,
    })).toBe('[/rules] dom_step #1 ("Find dark mode") → highlight [0]: Use this toggle.')

    expect(formatQueryLog({
      type: 'dom_step',
      url: 'http://localhost:4400/rules',
      goal: 'Switch to dark mode',
      mode: 'do',
      step: 2,
      op: 'done',
      message: 'Dark mode is now on.',
      latencyMs: 110,
    })).toBe('[/rules] dom_step #2 ("Switch to dark mode") → done: Dark mode is now on.')

    expect(formatQueryLog({
      type: 'dom_step',
      url: 'http://localhost:4400/rules',
      goal: 'Switch to dark mode',
      mode: 'do',
      step: 1,
      op: 'fail',
      message: 'AI request failed (401): bad key',
      error: '401 bad key',
      latencyMs: 50,
    })).toBe('[/rules] dom_step #1 ("Switch to dark mode") → fail: AI request failed (401): bad key (LLM error: 401 bad key)')
  })
})

describe('spotter-sdk dev', () => {
  it('injects the widget into HTML pages', async () => {
    const html = await (await fetch(`${devUrl}/`)).text()
    expect(html).toContain('<script src="/__spotter/widget.js" defer></script></head>')
  })

  it('passes other files through untouched', async () => {
    expect(await (await fetch(`${devUrl}/main.js`)).text()).toBe('console.log(1)')
  })

  it('rewrites redirects to stay on the proxy', async () => {
    const res = await fetch(`${devUrl}/old`, { redirect: 'manual' })
    expect(res.headers.get('location')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/new$/)
    expect(res.headers.get('location')).toContain(new URL(devUrl).port)
  })

  it('serves the widget with an init call', async () => {
    const js = await (await fetch(`${devUrl}/__spotter/widget.js`)).text()
    expect(js).toContain('window.Spotter = { init() {}, destroy() {} }')
    expect(js).toContain("proxyUrl: '/__spotter/api'")
  })

  it('answers widget queries with the configured model', async () => {
    const res = await fetch(`${devUrl}/__spotter/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'change my plan', url: 'http://x/' }),
    })
    const body = await res.json()
    expect(body).toMatchObject({ type: 'navigate', message: expect.any(String), steps: expect.any(Array), path: '/billing', breadcrumb: expect.any(Array) })
    const logged = JSON.parse((await fsp.readFile(path.join(dir, 'logs', 'events.ndjson'), 'utf-8')).trim())
    expect(logged).toMatchObject({ query: 'change my plan', responseType: 'navigate', routePath: '/billing' })
  })

  it('logs flow failure events posted to /__spotter/api without calling the model', async () => {
    const res = await fetch(`${devUrl}/__spotter/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'flow',
        event: 'flow_step_failed',
        url: 'http://x/billing',
        stepIndex: 0,
        totalSteps: 1,
        selector: '#missing',
        reason: 'selector_not_found',
      }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    const lines = (await fsp.readFile(path.join(dir, 'logs', 'events.ndjson'), 'utf-8')).trim().split('\n').map(l => JSON.parse(l))
    expect(lines.at(-1)).toMatchObject({ type: 'flow', event: 'flow_step_failed', selector: '#missing' })
  })

  it('rejects invalid dom_step payloads posted to /__spotter/api with 400', async () => {
    const res = await fetch(`${devUrl}/__spotter/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'dom_step', goal: '' }),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ op: 'fail', message: 'Invalid dom_step request' })
  })

  it.each([
    ['not JSON', '{nope'],
    ['a body that starts with a BOM', '\uFEFF{"query":"q","url":"http://x/"}'],
  ])('rejects %s with 400 and a fixed message', async (_name, body) => {
    const res = await fetch(`${devUrl}/__spotter/api`, { method: 'POST', body })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ type: 'error', message: 'request body is not JSON' })
  })

  it('rejects a body over 64 KB with 413', async () => {
    const res = await fetch(`${devUrl}/__spotter/api`, { method: 'POST', body: 'q'.repeat(65 * 1024) })
    expect(res.status).toBe(413)
  })

  it('reloads the graph when the config file changes', async () => {
    const ask = async () => (await fetch(`${devUrl}/__spotter/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'change my plan', url: 'http://x/' }),
    })).json()
    const configPath = path.join(dir, 'spotter.config.json')
    const original = await fsp.readFile(configPath, 'utf-8')
    await fsp.writeFile(configPath, JSON.stringify({ version: '1', pages: [{ path: '/other', description: 'Elsewhere' }] }))
    await vi.waitFor(async () => expect((await ask()).type).toBe('answer'), { timeout: 3000, interval: 100 })
    await fsp.writeFile(configPath, original)
    await vi.waitFor(async () => expect((await ask()).type).toBe('navigate'), { timeout: 3000, interval: 100 })
  })

  it('passes websocket upgrades through (HMR)', async () => {
    const { port } = new URL(devUrl)
    const echoed = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(Number(port), '127.0.0.1', () => {
        socket.write('GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
      })
      let seen = ''
      socket.on('data', d => {
        seen += d.toString()
        if (seen.includes('101') && !seen.includes('ping')) socket.write('ping')
        if (seen.includes('ping')) { socket.destroy(); resolve(seen) }
      })
      socket.on('error', reject)
    })
    expect(echoed).toContain('101 Switching Protocols')
    expect(echoed).toContain('ping')
  })

  it('refuses to start without a config', async () => {
    await expect(startDevServer({
      rootDir: dir, configPath: path.join(dir, 'missing.json'), llm: { config: { apiKey: 'k' } }, quiet: true,
    })).rejects.toThrow('Run `spotter-sdk analyze` first')
  })

  it('proxies /__spotter/api-proxy/* to --api and passes apiBaseUrl to the widget', async () => {
    const apiServer = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ url: req.url, host: req.headers.host, method: req.method }))
    })
    const apiPort = await listen(apiServer)
    const appPort = (app.address() as net.AddressInfo).port
    const llmPort = (llm.address() as net.AddressInfo).port
    const devWithApi = await startDevServer({
      rootDir: dir,
      configPath: path.join(dir, 'spotter.config.json'),
      llm: { config: { apiKey: 'k', baseURL: `http://127.0.0.1:${llmPort}/v1` } },
      target: `http://127.0.0.1:${appPort}`,
      api: `http://127.0.0.1:${apiPort}/v2`,
      port: 0,
      widgetFile: path.join(dir, 'widget.js'),
      quiet: true,
    })
    devWithApi.on('connection', c => sockets.add(c))
    const baseUrl = `http://127.0.0.1:${(devWithApi.address() as net.AddressInfo).port}`

    try {
      const js = await (await fetch(`${baseUrl}/__spotter/widget.js`)).text()
      expect(js).toContain('apiBaseUrl: "/__spotter/api-proxy"')

      const apiRes = await (await fetch(`${baseUrl}/__spotter/api-proxy/api/policies?limit=5`)).json()
      expect(apiRes).toEqual({ url: '/v2/api/policies?limit=5', host: `127.0.0.1:${apiPort}`, method: 'GET' })

      const pageHtml = await (await fetch(`${baseUrl}/`)).text()
      expect(pageHtml).toContain('<script src="/__spotter/widget.js" defer></script>')
    } finally {
      await new Promise(r => devWithApi.close(r))
      await new Promise(r => apiServer.close(r))
    }
  })

  it('falls back to app.apiBaseUrl from spotter.config.json when --api is omitted', async () => {
    const apiServer = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, path: req.url }))
    })
    const apiPort = await listen(apiServer)
    const cfgPath = path.join(dir, 'api-base.config.json')
    await fsp.writeFile(cfgPath, JSON.stringify({
      version: '1',
      app: { apiBaseUrl: `http://127.0.0.1:${apiPort}` },
      pages: [{ path: '/billing', description: 'Billing' }],
    }))
    const appPort = (app.address() as net.AddressInfo).port
    const llmPort = (llm.address() as net.AddressInfo).port
    const devWithConfigApi = await startDevServer({
      rootDir: dir,
      configPath: cfgPath,
      llm: { config: { apiKey: 'k', baseURL: `http://127.0.0.1:${llmPort}/v1` } },
      target: `http://127.0.0.1:${appPort}`,
      port: 0,
      widgetFile: path.join(dir, 'widget.js'),
      quiet: true,
    })
    devWithConfigApi.on('connection', c => sockets.add(c))
    const baseUrl = `http://127.0.0.1:${(devWithConfigApi.address() as net.AddressInfo).port}`

    try {
      const apiRes = await (await fetch(`${baseUrl}/__spotter/api-proxy/api/policies`)).json()
      expect(apiRes).toEqual({ ok: true, path: '/api/policies' })
    } finally {
      await new Promise(r => devWithConfigApi.close(r))
      await new Promise(r => apiServer.close(r))
    }
  })
})
