/** Shared helpers: HTTP body/response, sanitizing, client IP, misc. */
import { createHash, randomUUID } from 'node:crypto'

export const sha256 = buf => createHash('sha256').update(buf).digest('hex')
export const newToken = () => randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
export const nowIso = () => new Date().toISOString()
export const today = () => nowIso().slice(0, 10)

/** JSON (or other) response helper. */
export function send(res, code, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(code, { 'Content-Type': type, ...headers })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

/**
 * Read a small request body (login, settings…). Rejects — and stops reading —
 * past `max`. Every terminal event settles the promise: a bare `req.destroy()`
 * used to leave the caller awaiting forever, so the request never got a reply.
 */
export const readBody = (req, max = 2_000_000) =>
  new Promise((resolve, reject) => {
    // Chunks are collected as Buffers and decoded once at the end. Appending
    // each chunk to a string instead decodes them independently, so any
    // multi-byte character straddling a chunk boundary is replaced with U+FFFD
    // — which silently corrupted long non-ASCII settings such as the notice,
    // the terms text and custom head/footer code.
    const chunks = []
    let read = 0, done = false, over = false
    const settle = (fn, arg) => { if (!done) { done = true; fn(arg) } }
    const tooLarge = () => Object.assign(new Error('body too large'), { code: 'E_TOO_LARGE' })

    if (Number(req.headers['content-length'] || 0) > max) { over = true; settle(reject, tooLarge()) }

    req.on('data', c => {
      read += c.length
      // Past the limit we stop buffering but keep draining, so the handler's
      // error response still reaches the client instead of a bare socket reset.
      // Beyond a small multiple of the cap the client is clearly abusive — cut it.
      if (over) { if (read > max * 2) req.destroy(); return }
      chunks.push(c)
      if (read > max) { over = true; chunks.length = 0; settle(reject, tooLarge()) }
    })
    req.on('end', () => settle(resolve, Buffer.concat(chunks).toString('utf8')))
    req.on('aborted', () => settle(reject, new Error('body aborted')))
    req.on('close', () => settle(reject, new Error('body closed')))
    req.on('error', e => settle(reject, e))
    if (over) req.resume()
  })

export const readJson = async (req, max) => {
  try { return JSON.parse(await readBody(req, max)) } catch { return {} }
}

/** Filenames coming from users are reduced to a safe charset. */
export const safeName = s => String(s || 'file').replace(/[^\w.()\-一-鿿]/g, '_').slice(-120)

/**
 * Client IP.
 *
 * `TRUST_PROXY` is the number of reverse-proxy hops in front of this server (a
 * bare `1` is the common single-proxy case; `0`/unset means we are exposed
 * directly and only the socket address is trusted).
 *
 * X-Forwarded-For grows left-to-right as `client, proxy1, …, proxyN`, and each
 * proxy appends the address it *received the connection from* on the right. So
 * the rightmost entries are the ones our own infrastructure added and can be
 * trusted; everything further left is supplied by the client and forgeable.
 * With `hops` trusted proxies, the real client is the `hops`-th entry from the
 * right. Reading the leftmost entry instead (the old behaviour) let anyone set
 * their own apparent IP by sending a header — defeating the per-IP login
 * throttle, upload quotas and the IP allow/deny list all at once.
 */
export function clientIp(req) {
  const socketIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '') || 'unknown'
  const hops = Math.max(0, Math.floor(Number(process.env.TRUST_PROXY) || 0))
  if (hops > 0) {
    const chain = String(req.headers['x-forwarded-for'] || '')
      .split(',').map(s => s.trim()).filter(Boolean)
    const idx = chain.length - hops
    // Enough entries for the declared hop count: take the trusted one. Too few
    // (misconfiguration, or a client that sent no header) → fall back to the
    // socket rather than trusting a client-controlled left edge.
    if (idx >= 0 && chain[idx]) return chain[idx].replace(/^::ffff:/, '')
  }
  return socketIp
}

/** IPv4/IPv6 literal or CIDR match (CIDR for v4 only — good enough for ACLs). */
export function ipMatches(rule, ip) {
  rule = rule.trim()
  if (!rule) return false
  if (rule === ip) return true
  if (rule.endsWith('*')) return ip.startsWith(rule.slice(0, -1))
  const m = rule.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/)
  if (m) {
    const bits = Number(m[2])
    const toInt = a => a.split('.').reduce((acc, o) => (acc << 8) | Number(o), 0) >>> 0
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    return (toInt(m[1]) & mask) === (toInt(ip) & mask)
  }
  return false
}

/** Escape user text before embedding into server-rendered HTML (player page). */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
