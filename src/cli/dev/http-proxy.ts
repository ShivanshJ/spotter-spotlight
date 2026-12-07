import http from 'http'
import https from 'https'
import net from 'net'
import zlib from 'zlib'

const MAX_BODY = 64 * 1024

export class BodyTooLargeError extends Error {
  constructor() {
    super('request too large')
  }
}

/** Stops reading past MAX_BODY and rejects with BodyTooLargeError; the caller answers 413 and closes the connection. */
export function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    const collect = (chunk: Buffer) => {
      size += chunk.length
      if (size <= MAX_BODY) return chunks.push(chunk)
      req.off('data', collect)
      req.pause()
      reject(new BodyTooLargeError())
    }
    req.on('data', collect)
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    req.on('error', reject)
  })
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function decode(body: Buffer, encoding: string | undefined): Buffer {
  if (encoding === 'gzip') return zlib.gunzipSync(body)
  if (encoding === 'br') return zlib.brotliDecompressSync(body)
  if (encoding === 'deflate') return zlib.inflateSync(body)
  return body
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function rewriteLocation(location: string, target: URL, proxyOrigin: string): string {
  let url: URL
  try { url = new URL(location) } catch { return location }
  const sameHost = url.hostname === target.hostname || (LOOPBACK.has(url.hostname) && LOOPBACK.has(target.hostname))
  if (!sameHost || url.port !== target.port) return location
  return proxyOrigin + url.pathname + url.search + url.hash
}

function forwardHeaders(headers: http.IncomingHttpHeaders, target: URL, proxyOrigin: string): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = { ...headers }
  if (typeof headers.location === 'string') out.location = rewriteLocation(headers.location, target, proxyOrigin)
  return out
}

export interface ProxyTarget {
  target: URL
  proxyOrigin: string
  transformHtml?: (html: string) => string
  pathOverride?: string
  rewriteHost?: boolean
}

export function proxyRequest(req: http.IncomingMessage, res: http.ServerResponse, upstreamTarget: ProxyTarget): void {
  const { target, proxyOrigin, transformHtml, pathOverride, rewriteHost } = upstreamTarget
  const headers: http.IncomingHttpHeaders = { ...req.headers }
  delete headers['accept-encoding']
  if (rewriteHost) {
    headers.host = target.host
    if (headers.origin) headers.origin = target.origin
  }
  const transport = target.protocol === 'https:' ? https : http
  const defaultPort = target.protocol === 'https:' ? 443 : 80
  const upstream = transport.request({
    hostname: target.hostname,
    port: target.port || defaultPort,
    method: req.method,
    path: pathOverride ?? req.url,
    headers,
  }, up => {
    const isHtml = Boolean(transformHtml) && String(up.headers['content-type'] ?? '').includes('text/html')
    if (!isHtml || !transformHtml) {
      res.writeHead(up.statusCode ?? 502, forwardHeaders(up.headers, target, proxyOrigin))
      up.pipe(res)
      return
    }
    const chunks: Buffer[] = []
    up.on('data', (c: Buffer) => chunks.push(c))
    up.on('end', () => {
      const raw = Buffer.concat(chunks)
      let html: string
      try { html = transformHtml(decode(raw, up.headers['content-encoding'] as string | undefined).toString('utf-8')) } catch { html = raw.toString('utf-8') }
      const out = forwardHeaders(up.headers, target, proxyOrigin)
      delete out['content-encoding']
      delete out['content-length']
      delete out['transfer-encoding']
      delete out['content-security-policy']
      res.writeHead(up.statusCode ?? 200, { ...out, 'content-length': Buffer.byteLength(html) })
      res.end(html)
    })
  })
  upstream.on('error', err => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
    res.end(`Spotter dev proxy: can't reach ${target.origin} (${err.message}). Is your dev server still running?`)
  })
  req.pipe(upstream)
}

export function proxyUpgrade(req: http.IncomingMessage, client: { socket: net.Socket; head: Buffer }, target: URL): void {
  const { socket, head } = client
  const upstream = net.connect(Number(target.port || 80), target.hostname, () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
    upstream.write(lines.join('\r\n') + '\r\n\r\n')
    if (head.length) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })
  upstream.on('error', () => socket.destroy())
  upstream.on('close', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
}
