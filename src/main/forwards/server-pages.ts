/**
 * The proxy of a server's pages (PRDCT-4500): a page a server serves on its
 * own loopback, shown in a Clave window at its own address.
 *
 * A guest showing a server's page runs in a browser profile of that server
 * (`server-profiles.ts`) whose `http` traffic, loopback included, goes to the
 * one listener this class keeps for the server. A request to the server's
 * loopback (`http://localhost:3000/…`) is relayed to the server's existing
 * `/forward/<lease>/…` route in PAGE mode: nothing is rewritten, so the app
 * behind it sees its own `Host`, its own cookies and its own `Origin`, which
 * ride between the two hops under the `x-clave-forward-*` names of the
 * contract. The server's bearer is added here and never reaches the page. A
 * request to any other host is fetched from this Mac and never shown to the
 * server.
 *
 * The listener is reachable by anything on this Mac, so it answers only what
 * proves to be the profile's own traffic: the profile stamps the listener's
 * secret on every http and ws request (`x-clave-window`), and a request
 * without it is refused before anything is relayed. A `CONNECT` (how a
 * WebSocket reaches a proxy) carries no such header, so it is only ever
 * opened to a loopback host, and the upgrade request inside it is what gets
 * admitted.
 *
 * The server leases only the loopback ports its own records name as a page;
 * a port it refuses answers a page that says so.
 *
 * Imports no Electron, so it is tested under plain Node.
 */
import http from 'node:http'
import https from 'node:https'
import { randomBytes } from 'node:crypto'
import type { AddressInfo, Socket } from 'node:net'
import { pipeline, type Duplex } from 'node:stream'
import type { WebSocket } from 'ws'
import {
  FORWARD_AUTHORIZATION_HEADER,
  FORWARD_COOKIE_HEADER,
  FORWARD_HOST_HEADER,
  FORWARD_ORIGIN_HEADER,
  FORWARD_PAGE_HEADER,
  FORWARD_PATH,
  FORWARD_REFUSED,
  FORWARD_REFUSED_HEADER,
  FORWARD_SET_COOKIE_HEADER,
  HOP_BY_HOP_HEADERS,
  connectionListed,
  decodeSetCookies,
  isLoopbackHost,
  loopbackPortOf
} from '@clave/contract/forward'
import {
  type AwayReason,
  awayPage,
  notAPage,
  notAPageTitle,
  notCarried,
  notCarriedTitle
} from './away-page'
import { WINDOW_HEADER, safeEqual, type ForwardUpstream } from './loopback-forwards'
import { SocketPages, relaySocket } from './socket-relay'

/** A lease is asked again this long before the server would let it go. */
const RENEW_MARGIN_MS = 15_000

/** Connections kept to one server. A browser opens at most 32 through one
 *  proxy, and a page may hold several event streams open for as long as it
 *  shows: fewer here would queue a request behind a stream that never ends. */
const UPSTREAM_SOCKETS = 64

/** Every name of the forward carrier: only this hop writes them. */
const FORWARD_PREFIX = 'x-clave-forward'

export interface ServerHold {
  readonly holdId: string
  readonly lease: string
  readonly ttlMs: number
}

export interface ServerPageProxiesDeps {
  /** Ask the server for a lease on one of its loopback ports. Rejects with an error whose
   *  `refused` is true when the server says no page names that port, and with one whose
   *  `notCarried` is true when the server answered and has no such road. */
  readonly hold: (serverId: string, port: number, holdId?: string) => Promise<ServerHold>
  /** The server's base URL and token, asked at every request. */
  readonly upstream: (serverId: string) => Promise<ForwardUpstream>
  /** What a refusal page calls the server (its name in Settings); the id when unknown. */
  readonly label?: (serverId: string) => string
  readonly log?: (line: string) => void
  readonly now?: () => number
}

interface Proxy {
  readonly serverId: string
  readonly port: number
  readonly secret: string
  readonly server: http.Server
  readonly sockets: Set<WebSocket>
  readonly agents: { upstream?: http.Agent; upstreamTls?: https.Agent; direct?: http.Agent }
  closed: boolean
}

interface Held extends ServerHold {
  readonly heldAt: number
}

/** A hold the server refused: no page of it names the port. */
class NotAPage extends Error {
  constructor() {
    super('No page of this server names that port.')
  }
}

const isRefusal = (error: unknown): boolean =>
  error instanceof NotAPage ||
  (typeof error === 'object' && error !== null && (error as { refused?: unknown }).refused === true)

/** The server answered the hold with anything but a lease or a refusal: it
 *  has no such road (a Clave older than this window's, or a server that
 *  forwards nothing). Not the same as a server that cannot be reached. */
class NotCarried extends Error {
  constructor() {
    super('This server carries no page of its own loopback.')
  }
}

const isNotCarried = (error: unknown): boolean =>
  error instanceof NotCarried ||
  (typeof error === 'object' &&
    error !== null &&
    (error as { notCarried?: unknown }).notCarried === true)

/** What a probe of a server's page says: it answers, it does not, or the
 *  server has no road for it at all. */
export type ServerPageProbe = 'up' | 'down' | 'not-carried'

const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value.join(', ') : value

/** Where a request goes: its authority and its path and query exactly as
 *  received (never through a URL parser, which would resolve a `..`). */
interface Target {
  readonly host: string
  readonly port: number
  readonly authority: string
  readonly rest: string
}

const ABSOLUTE = /^http:\/\/([^/?#]*)(.*)$/i

const targetOf = (req: http.IncomingMessage): Target | null => {
  const raw = req.url ?? ''
  let authority: string
  let rest: string
  const absolute = ABSOLUTE.exec(raw)
  if (absolute) {
    authority = absolute[1]!
    rest = absolute[2]!
  } else if (raw.startsWith('/')) {
    // Origin-form: a request inside a tunnel, addressed by its Host.
    authority = one(req.headers.host) ?? ''
    rest = raw
  } else return null
  if (!rest.startsWith('/')) rest = `/${rest}`
  let url: URL
  try {
    url = new URL(`http://${authority}/`)
  } catch {
    return null
  }
  if (!url.hostname || url.username || url.password) return null
  return {
    host: url.hostname,
    port: url.port === '' ? 80 : Number(url.port),
    authority: url.host,
    rest
  }
}

/** An Origin that is a loopback page's: anything else (another site, an
 *  opaque `null`) never writes to, or opens a socket on, the server's loopback. */
const loopbackOrigin = (origin: string): boolean => {
  try {
    const url = new URL(origin)
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHost(url.hostname)
  } catch {
    return false
  }
}

/**
 * Whether a request's Origin may reach the server's loopback: a loopback
 * page's, or the opaque `null` a browser sends on a same-origin form POST
 * when the page says `Referrer-Policy: no-referrer` (a common hardening
 * default). That `null` passes only with `sec-fetch-site: same-origin`, a
 * header the browser sets itself and a page's script cannot: an opaque or
 * sandboxed frame inside the page is `cross-site`, and stays refused
 * (PRDCT-4500). No Origin at all is a read the browser makes for the page.
 */
export const originAdmitted = (
  origin: string | undefined,
  fetchSite: string | undefined
): boolean =>
  origin === undefined ||
  loopbackOrigin(origin) ||
  (origin === 'null' && fetchSite === 'same-origin')

/** The server's base, the forwarded path, and the module that speaks to it. */
const forwardTarget = (
  upstream: ForwardUpstream,
  lease: string,
  rest: string
): { url: URL; path: string; secure: boolean } => {
  const url = new URL(upstream.url)
  const base = url.pathname.replace(/\/+$/, '')
  // String concatenation, as the artefact forward does: a `..` in the page's
  // path is the page's to read on the server, never resolved away here.
  return { url, path: `${base}${FORWARD_PATH}/${lease}${rest}`, secure: url.protocol === 'https:' }
}

const isNavigation = (req: http.IncomingMessage): boolean =>
  one(req.headers['sec-fetch-mode']) === 'navigate' ||
  (one(req.headers.accept) ?? '').includes('text/html')

export class ServerPageProxies {
  private readonly proxies = new Map<string, Promise<Proxy>>()
  private readonly holds = new Map<string, Held>()
  private readonly holding = new Map<string, Promise<Held>>()
  private readonly pages = new SocketPages()
  private readonly log: (line: string) => void
  private readonly now: () => number

  constructor(private readonly deps: ServerPageProxiesDeps) {
    this.log = deps.log ?? (() => undefined)
    this.now = deps.now ?? Date.now
  }

  /** The listener of a server, opened on its first call. */
  async ensure(serverId: string): Promise<{ port: number; secret: string }> {
    let pending = this.proxies.get(serverId)
    if (!pending) {
      pending = this.listen(serverId)
      this.proxies.set(serverId, pending)
      pending.catch(() => this.proxies.delete(serverId))
    }
    const proxy = await pending
    return { port: proxy.port, secret: proxy.secret }
  }

  /** Whether the server shows a page at `url` (an http address on its loopback). */
  async probe(serverId: string, url: string, timeoutMs: number): Promise<ServerPageProbe> {
    const port = loopbackPortOf(url)
    if (port === undefined) return 'down'
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return 'down'
    }
    let timer: NodeJS.Timeout | undefined
    let request: http.ClientRequest | undefined
    const timeout = new Promise<ServerPageProbe>((resolve) => {
      timer = setTimeout(() => {
        request?.destroy()
        resolve('down')
      }, timeoutMs)
    })
    const attempt = (async (): Promise<ServerPageProbe> => {
      const held = await this.lease(serverId, port)
      const upstream = await this.deps.upstream(serverId)
      const {
        url: base,
        path,
        secure
      } = forwardTarget(upstream, held.lease, `${parsed.pathname}${parsed.search}`)
      return new Promise<ServerPageProbe>((resolve) => {
        request = (secure ? https : http).request(
          {
            protocol: base.protocol,
            hostname: base.hostname.replace(/^\[|\]$/g, ''),
            port: base.port || (secure ? 443 : 80),
            method: 'GET',
            path,
            headers: {
              authorization: `Bearer ${upstream.token}`,
              [FORWARD_HOST_HEADER]: parsed.host
            }
          },
          (answer) => {
            answer.resume()
            if (answer.headers[FORWARD_REFUSED_HEADER] === FORWARD_REFUSED)
              this.forget(serverId, port)
            // Any answer of the app's is a page that is up, its own `401`
            // (a sign-in wall) included; the server's own is not.
            const ownRefusal =
              answer.statusCode === 401 && answer.headers[FORWARD_PAGE_HEADER] === undefined
            resolve(
              !ownRefusal && answer.headers[FORWARD_REFUSED_HEADER] === undefined ? 'up' : 'down'
            )
          }
        )
        request.on('error', () => resolve('down'))
        request.end()
      })
    })().catch((error: unknown): ServerPageProbe => (isNotCarried(error) ? 'not-carried' : 'down'))
    try {
      return await Promise.race([attempt, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  async closeAll(): Promise<void> {
    const all = await Promise.allSettled([...this.proxies.values()])
    for (const settled of all) if (settled.status === 'fulfilled') this.close(settled.value)
    this.holds.clear()
  }

  private label(serverId: string): string {
    return this.deps.label?.(serverId) || serverId
  }

  private close(proxy: Proxy): void {
    if (proxy.closed) return
    proxy.closed = true
    this.proxies.delete(proxy.serverId)
    proxy.server.close()
    proxy.server.closeAllConnections()
    for (const socket of proxy.sockets) socket.close(1001)
    proxy.sockets.clear()
    proxy.agents.upstream?.destroy()
    proxy.agents.upstreamTls?.destroy()
    proxy.agents.direct?.destroy()
  }

  private async listen(serverId: string): Promise<Proxy> {
    const server = http.createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const proxy: Proxy = {
      serverId,
      port: (server.address() as AddressInfo).port,
      secret: randomBytes(32).toString('hex'),
      server,
      sockets: new Set(),
      agents: {},
      closed: false
    }
    server.on('request', (req, res) => this.request(proxy, req, res))
    server.on('upgrade', (req, socket, head) => this.upgrade(proxy, req, socket, head))
    server.on('connect', (req, socket, head) => this.connect(proxy, req, socket, head))
    return proxy
  }

  // ── The lease of one port, held and renewed ──

  private holdKey(serverId: string, port: number): string {
    return `${serverId}\n${port}`
  }

  /** The lease of `(serverId, port)`: the last one while it has time left,
   *  else held again with the id it had. Holds in flight are shared. */
  private lease(serverId: string, port: number): Promise<Held> {
    const key = this.holdKey(serverId, port)
    const inFlight = this.holding.get(key)
    if (inFlight) return inFlight
    const last = this.holds.get(key)
    if (last && this.now() < last.heldAt + last.ttlMs - RENEW_MARGIN_MS)
      return Promise.resolve(last)
    const asked = this.deps
      .hold(serverId, port, last?.holdId)
      .then(
        (hold): Held => {
          const held: Held = {
            holdId: hold.holdId,
            lease: hold.lease,
            ttlMs: hold.ttlMs,
            heldAt: this.now()
          }
          this.holds.set(key, held)
          return held
        },
        (error: unknown) => {
          if (isRefusal(error)) {
            this.holds.delete(key)
            throw new NotAPage()
          }
          if (isNotCarried(error)) throw new NotCarried()
          throw error
        }
      )
      .finally(() => this.holding.delete(key))
    this.holding.set(key, asked)
    return asked
  }

  private forget(serverId: string, port: number): void {
    this.holds.delete(this.holdKey(serverId, port))
  }

  // ── Admission ──

  private admitted(proxy: Proxy, req: http.IncomingMessage): boolean {
    const presented = one(req.headers[WINDOW_HEADER])
    return presented !== undefined && safeEqual(presented, proxy.secret)
  }

  /** A tunnel, which is how a WebSocket reaches a proxy: to a loopback host
   *  only, and the request inside goes through the same admission as any. */
  private connect(proxy: Proxy, req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    let host = ''
    try {
      host = new URL(`http://${req.url ?? ''}/`).hostname
    } catch {
      // not an authority: refused below
    }
    if (proxy.closed || !host || !isLoopbackHost(host)) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length > 0) socket.unshift(head)
    proxy.server.emit('connection', socket as Socket)
  }

  private request(proxy: Proxy, req: http.IncomingMessage, res: http.ServerResponse): void {
    const deny = (status: number, text: string): void => {
      req.resume()
      res.writeHead(status, { 'content-type': 'text/plain' })
      res.end(text)
    }
    if (!this.admitted(proxy, req)) return deny(403, 'Forbidden')
    const target = targetOf(req)
    if (!target) return deny(400, 'Bad Request')
    res.socket?.setNoDelay(true)
    if (!isLoopbackHost(target.host)) return this.direct(proxy, req, res, target)
    const origin = one(req.headers.origin)
    if (!originAdmitted(origin, one(req.headers['sec-fetch-site']))) return deny(403, 'Forbidden')
    const port = loopbackPortOf(`http://${target.authority}/`)
    if (port === undefined) return deny(400, 'Bad Request')
    this.relay(proxy, req, res, target, port, false)
  }

  // ── Another site's plain http resource: fetched from this Mac ──

  private direct(
    proxy: Proxy,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    target: Target
  ): void {
    const listed = connectionListed(req.headers.connection)
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue
      if (HOP_BY_HOP_HEADERS.has(name) || listed.has(name)) continue
      if (name === 'proxy-connection' || name === WINDOW_HEADER) continue
      headers[name] = Array.isArray(value) ? value.join(', ') : value
    }
    const out = http.request({
      hostname: target.host.replace(/^\[|\]$/g, ''),
      port: target.port,
      method: req.method,
      path: target.rest,
      headers,
      agent: (proxy.agents.direct ??= new http.Agent({ keepAlive: true, maxSockets: 16 }))
    })
    out.on('response', (answer) => {
      const answerListed = connectionListed(answer.headers.connection)
      const back: Record<string, string | string[]> = {}
      for (const [name, value] of Object.entries(answer.headers)) {
        if (value === undefined) continue
        if (HOP_BY_HOP_HEADERS.has(name) || answerListed.has(name)) continue
        back[name] = value
      }
      res.writeHead(answer.statusCode ?? 502, back)
      res.flushHeaders()
      pipeline(answer, res, () => undefined)
    })
    out.on('error', () => {
      if (res.headersSent) return void res.destroy()
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('This address could not be reached.\n')
    })
    res.on('close', () => {
      if (!res.writableFinished) out.destroy()
    })
    req.pipe(out)
  }

  // ── The server's loopback: relayed to its forward route ──

  /** The headers the server receives: the page's own, minus what never
   *  crosses under its own name, plus the bearer and the four page names. */
  private upHeaders(req: http.IncomingMessage, token: string): Record<string, string> {
    const listed = connectionListed(req.headers.connection)
    const out: Record<string, string> = {}
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue
      if (HOP_BY_HOP_HEADERS.has(name) || listed.has(name)) continue
      if (
        name === 'proxy-connection' ||
        name === WINDOW_HEADER ||
        name === 'host' ||
        name === 'cookie' ||
        name === 'authorization' ||
        name === 'origin' ||
        name.startsWith(FORWARD_PREFIX)
      )
        continue
      out[name] = Array.isArray(value) ? value.join(', ') : value
    }
    return { ...out, ...this.pageNames(req, token) }
  }

  /** The bearer, and what the page sent that cannot ride under its own name. */
  private pageNames(req: http.IncomingMessage, token: string): Record<string, string> {
    const out: Record<string, string> = { authorization: `Bearer ${token}` }
    const target = targetOf(req)
    const host = one(req.headers.host) ?? target?.authority
    if (host !== undefined) out[FORWARD_HOST_HEADER] = host
    const cookie = req.headers.cookie
    if (cookie !== undefined) out[FORWARD_COOKIE_HEADER] = cookie
    const authorization = one(req.headers.authorization)
    if (authorization !== undefined) out[FORWARD_AUTHORIZATION_HEADER] = authorization
    const origin = one(req.headers.origin)
    if (origin !== undefined) out[FORWARD_ORIGIN_HEADER] = origin
    return out
  }

  private upstreamAgent(proxy: Proxy, secure: boolean): http.Agent {
    if (secure)
      return (proxy.agents.upstreamTls ??= new https.Agent({
        keepAlive: true,
        maxSockets: UPSTREAM_SOCKETS
      }))
    return (proxy.agents.upstream ??= new http.Agent({
      keepAlive: true,
      maxSockets: UPSTREAM_SOCKETS
    }))
  }

  private away(req: http.IncomingMessage, res: http.ServerResponse, reason: AwayReason): void {
    if (res.headersSent) return void res.destroy()
    if (isNavigation(req)) {
      res.writeHead(503, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(awayPage(reason))
    } else {
      res.writeHead(502, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(
        `The server behind this page is ${reason === 'unreachable' ? 'unreachable' : 'not showing it'}.\n`
      )
    }
  }

  private notAPage(proxy: Proxy, req: http.IncomingMessage, res: http.ServerResponse): void {
    if (res.headersSent) return void res.destroy()
    const label = this.label(proxy.serverId)
    if (isNavigation(req)) {
      res.writeHead(403, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(notAPage(label))
    } else {
      res.writeHead(403, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(`${notAPageTitle(label)}\n`)
    }
  }

  private notCarried(proxy: Proxy, req: http.IncomingMessage, res: http.ServerResponse): void {
    if (res.headersSent) return void res.destroy()
    const label = this.label(proxy.serverId)
    const navigation = isNavigation(req)
    res.writeHead(502, {
      'content-type': navigation ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'cache-control': 'no-store'
    })
    res.end(navigation ? notCarried(label) : `${notCarriedTitle(label)}\n`)
  }

  private relay(
    proxy: Proxy,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    target: Target,
    port: number,
    retried: boolean
  ): void {
    const failed = (error: unknown): void => {
      req.resume()
      if (error instanceof NotAPage) return this.notAPage(proxy, req, res)
      if (error instanceof NotCarried) return this.notCarried(proxy, req, res)
      this.log(`[server-pages] ${proxy.serverId}: the server did not answer`)
      this.away(req, res, 'unreachable')
    }
    void Promise.all([this.lease(proxy.serverId, port), this.deps.upstream(proxy.serverId)]).then(
      ([held, upstream]) => this.send(proxy, req, res, target, port, held, upstream, retried),
      failed
    )
  }

  private send(
    proxy: Proxy,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    target: Target,
    port: number,
    held: Held,
    upstream: ForwardUpstream,
    retried: boolean
  ): void {
    if (res.destroyed) return
    const { url, path, secure } = forwardTarget(upstream, held.lease, target.rest)
    const out = (secure ? https : http).request({
      protocol: url.protocol,
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || (secure ? 443 : 80),
      method: req.method,
      path,
      headers: this.upHeaders(req, upstream.token),
      agent: this.upstreamAgent(proxy, secure)
    })
    out.setNoDelay(true)
    out.on('response', (answer) => {
      const status = answer.statusCode ?? 502
      // The server's own 401 is its refusal of this Mac's token. An app's
      // 401 (a sign-in wall, an API that says "not signed in") carries the
      // page mark and is the page's to read.
      if (status === 401 && answer.headers[FORWARD_PAGE_HEADER] === undefined) {
        answer.resume()
        return this.away(req, res, 'refused')
      }
      if (answer.headers[FORWARD_REFUSED_HEADER] !== undefined) {
        answer.resume()
        if (status !== 404) return this.away(req, res, 'gone')
        // The server does not know the lease (it restarted): a read is held
        // again and asked once more; a body is never replayed.
        this.forget(proxy.serverId, port)
        const replayable = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS'
        if (retried || !replayable) return this.away(req, res, 'gone')
        return this.relay(proxy, req, res, target, port, true)
      }
      const listed = connectionListed(answer.headers.connection)
      const headers: Record<string, string | string[]> = {}
      for (const [name, value] of Object.entries(answer.headers)) {
        if (value === undefined) continue
        if (HOP_BY_HOP_HEADERS.has(name) || listed.has(name)) continue
        // The page's cookies ride encoded between the hops; a raw line is
        // the server's own and never set on the page.
        if (name === 'set-cookie' || name.startsWith(FORWARD_PREFIX)) continue
        headers[name] = value
      }
      const cookies = one(answer.headers[FORWARD_SET_COOKIE_HEADER])
      if (cookies !== undefined) {
        const lines = decodeSetCookies(cookies)
        if (lines.length > 0) headers['set-cookie'] = lines
      }
      res.writeHead(status, headers)
      res.flushHeaders()
      pipeline(answer, res, () => undefined)
    })
    out.on('error', () => {
      if (!res.headersSent) {
        this.log(`[server-pages] ${proxy.serverId}: the server did not answer`)
        this.away(req, res, 'unreachable')
      } else res.destroy()
    })
    res.on('close', () => {
      if (!res.writableFinished) out.destroy()
    })
    if (retried) out.end()
    else req.pipe(out)
  }

  // ── A WebSocket, inside a tunnel ──

  private upgrade(proxy: Proxy, req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const deny = (line: string): void => {
      socket.write(`HTTP/1.1 ${line}\r\n\r\n`)
      socket.destroy()
    }
    if (!this.admitted(proxy, req)) return deny('403 Forbidden')
    const target = targetOf(req)
    if (!target) return deny('400 Bad Request')
    if (!isLoopbackHost(target.host)) return deny('403 Forbidden')
    const origin = one(req.headers.origin)
    if (!originAdmitted(origin, one(req.headers['sec-fetch-site']))) return deny('403 Forbidden')
    const port = loopbackPortOf(`http://${target.authority}/`)
    if (port === undefined) return deny('400 Bad Request')
    const refuse = (): void => {
      // The lease may be what failed (the server restarted): the next
      // socket holds a fresh one.
      this.forget(proxy.serverId, port)
      if (socket.destroyed) return
      deny('502 Bad Gateway')
    }
    void Promise.all([this.lease(proxy.serverId, port), this.deps.upstream(proxy.serverId)]).then(
      ([held, upstream]) => {
        const { url, path, secure } = forwardTarget(upstream, held.lease, target.rest)
        relaySocket({
          pages: this.pages,
          req,
          socket,
          head,
          url: `${secure ? 'wss' : 'ws'}://${url.host}${path}`,
          headers: this.pageNames(req, upstream.token),
          sockets: proxy.sockets,
          closed: () => proxy.closed,
          refuse
        })
      },
      (error: unknown) => {
        if (socket.destroyed) return
        deny(error instanceof NotAPage ? '403 Forbidden' : '502 Bad Gateway')
      }
    )
  }
}
