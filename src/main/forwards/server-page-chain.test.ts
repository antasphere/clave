/**
 * The whole road of a server's page (PRDCT-4500), every hop the real one: the
 * proxy of `server-pages.ts`, its hold through the typed client
 * (`server-pages-wiring.ts`), the embedded server with its `/loopback/hold`
 * command and its forward route in page mode, the holds on the registry the
 * route reads, and behind them a web app that checks what a real one checks
 * (`tests/e2e/fixtures/page-app.mjs`: its own address, its cookies, where a
 * request comes from).
 *
 * This file plays the browser: it speaks to the proxy as a browser profile
 * does (an absolute address on the request line, a tunnel for a socket), keeps
 * the cookies it is given, and stamps the window header the profile would add.
 * What needs a real browser (the profile, the request gate, the guest) is the
 * end-to-end spec's.
 */
import http from 'node:http'
import type { Duplex } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { startEmbedded, type EmbeddedServer } from '../../../packages/server/src/embedded'
import { FakeSource } from '../../../packages/server/src/test-support'
import { ForwardRegistry } from '../../../packages/server/src/forward/registry'
import { LoopbackHolds } from '../../../packages/server/src/forward/loopback-holds'
import { WINDOW_HEADER } from './loopback-forwards'
import { ServerPageProxies } from './server-pages'
import { disposeServerPageClients, holdOnServer } from './server-pages-wiring'

interface PageApp {
  readonly port: number
  readonly apiPort: number
  readonly url: string
  readonly seen: {
    secret: number
    logins: number
    refusedLogins: number
    hosts: Set<string>
    sockets: number
  }
  readonly close: () => Promise<void>
}
type StartPageApp = (options?: { host?: string; name?: string }) => Promise<PageApp>

const SERVER = 'srv-chain'

let app: PageApp
let server: EmbeddedServer
let registry: ForwardRegistry
let holds: LoopbackHolds
let proxies: ServerPageProxies
let proxy: { port: number; secret: string }
/** What the server's own records name as pages: the test's to change. */
const allowed = new Set<number>()
/** The cookies this "browser" keeps for `localhost`, as name → value. */
const jar = new Map<string, string>()
const startPageApp = async (options?: { host?: string; name?: string }): Promise<PageApp> => {
  // A plain script of the end-to-end fixtures, loaded by its path.
  const file = new URL('../../../tests/e2e/fixtures/page-app.mjs', import.meta.url).href
  const fixture = (await import(/* @vite-ignore */ file)) as { startPageApp: StartPageApp }
  return fixture.startPageApp(options)
}

beforeAll(async () => {
  app = await startPageApp()
  registry = new ForwardRegistry()
  holds = new LoopbackHolds({ forwards: registry, allowed: () => allowed, sweepMs: 0 })
  server = await startEmbedded({
    ports: { sessions: new FakeSource(), forwards: registry, loopback: holds }
  })
  const endpoint = async (): Promise<{ url: string; token: string }> => ({
    url: server.url,
    token: server.token
  })
  proxies = new ServerPageProxies({
    hold: (serverId, port, holdId) => holdOnServer(endpoint, serverId, port, holdId),
    upstream: endpoint,
    label: () => 'Studio box'
  })
  proxy = await proxies.ensure(SERVER)
  allowed.add(app.port)
})
afterAll(async () => {
  await proxies.closeAll()
  await disposeServerPageClients()
  holds.closeAll()
  await server.stop()
  await app.close()
})

interface Answer {
  readonly status: number
  readonly headers: http.IncomingHttpHeaders
  readonly body: string
}

/** One request as the profile sends it: to the proxy, the address whole on
 *  the request line, the window header on it, the jar's cookies with it. */
const browse = (
  url: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: string
    stamp?: string | null
    cookies?: boolean
  } = {}
): Promise<Answer> =>
  new Promise<Answer>((resolve, reject) => {
    const target = new URL(url)
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const stamp = options.stamp === undefined ? proxy.secret : options.stamp
    const req = http.request(
      {
        host: '127.0.0.1',
        port: proxy.port,
        method: options.method ?? 'GET',
        path: url,
        headers: {
          host: target.host,
          ...(stamp !== null && { [WINDOW_HEADER]: stamp }),
          ...(options.cookies !== false && cookie && { cookie }),
          ...options.headers
        },
        agent: false
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          for (const line of res.headers['set-cookie'] ?? []) {
            const pair = line.split(';')[0]!
            const at = pair.indexOf('=')
            jar.set(pair.slice(0, at), pair.slice(at + 1))
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString()
          })
        })
      }
    )
    req.on('error', reject)
    req.end(options.body)
  })

/** A tunnel through the proxy, which is how a socket leaves a profile. */
const tunnel = (authority: string): Promise<{ status: number; socket: Duplex }> =>
  new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      agent: false
    })
    req.on('connect', (res, socket) => resolve({ status: res.statusCode ?? 0, socket }))
    req.on('error', reject)
    req.end()
  })

const origin = (): string => `http://localhost:${app.port}`

describe("a server's page, every hop the real one", () => {
  it('sends a visitor with no session to the sign-in page at the app’s own address', async () => {
    const home = await browse(`${origin()}/`)
    expect(home.status).toBe(302)
    // Built by the app from the Host it received: the page's own, not a hop's.
    expect(home.headers.location).toBe(`${origin()}/login`)
    expect(app.seen.hosts).toEqual(new Set([`localhost:${app.port}`]))
  })

  it('answers nothing to a request that does not carry the window header', async () => {
    const before = app.seen.hosts.size
    expect((await browse(`${origin()}/login`, { stamp: null })).status).toBe(403)
    expect((await browse(`${origin()}/login`, { stamp: 'f'.repeat(64) })).status).toBe(403)
    expect(app.seen.hosts.size).toBe(before)
  })

  it('refuses a sign-in posted from another site before it reaches the server', async () => {
    const refused = await browse(`${origin()}/login`, {
      method: 'POST',
      headers: { origin: 'https://other.example', 'content-type': 'text/plain' },
      body: 'user=ada'
    })
    expect(refused.status).toBe(403)
    expect(app.seen.refusedLogins).toBe(0)
    expect(app.seen.logins).toBe(0)
  })

  it('refuses the opaque Origin of a frame the browser does not call same-origin', async () => {
    for (const site of ['cross-site', 'same-site', undefined]) {
      const refused = await browse(`${origin()}/login`, {
        method: 'POST',
        headers: {
          origin: 'null',
          'content-type': 'application/x-www-form-urlencoded',
          ...(site !== undefined && { 'sec-fetch-site': site })
        },
        body: 'user=ada'
      })
      expect(refused.status).toBe(403)
    }
    expect(app.seen.refusedLogins).toBe(0)
    expect(app.seen.logins).toBe(0)
  })

  it('signs in: the app sees its own Origin and Host, and its three cookies come back whole', async () => {
    const signedIn = await browse(`${origin()}/login`, {
      method: 'POST',
      headers: { origin: origin(), 'content-type': 'application/x-www-form-urlencoded' },
      body: 'user=ada'
    })
    expect(signedIn.status).toBe(303)
    expect(app.seen.logins).toBe(1)
    const lines = signedIn.headers['set-cookie'] ?? []
    expect(lines).toHaveLength(3)
    // The expiry holds a comma: lines merged into one would break here.
    expect(lines[0]).toMatch(/^sid=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Expires=\w{3}, \d/)
    expect(lines[1]).toBe('pref=dark; Path=/; Secure; SameSite=Strict; Max-Age=86400')
    expect(lines[2]).toBe('__Host-seal=1; Path=/; Secure; HttpOnly; Max-Age=86400')
    // Nothing of the carrier reaches the page.
    expect(Object.keys(signedIn.headers).filter((name) => name.startsWith('x-clave'))).toEqual([])
  })

  it('signs in from the form of a no-referrer page: the null Origin the browser vouches for reaches the app', async () => {
    // What a browser sends on a same-origin form POST of a page that says
    // `Referrer-Policy: no-referrer`: `Origin: null`, and its own
    // `sec-fetch-site: same-origin`, which a page's script cannot set.
    const signedIn = await browse(`${origin()}/login`, {
      method: 'POST',
      headers: {
        origin: 'null',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded'
      },
      body: 'user=ada'
    })
    expect(signedIn.status).toBe(303)
    expect(app.seen.logins).toBe(2)
    expect(app.seen.refusedLogins).toBe(0)
  })

  it('shows the home page with its policy untouched once the cookie is sent back', async () => {
    const home = await browse(`${origin()}/`)
    expect(home.status).toBe(200)
    expect(home.body).toContain('Notes of ada')
    expect(home.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(home.headers['x-frame-options']).toBe('DENY')
    expect(home.body).toContain('__Host-seal,pref,sid')
  })

  it('passes a POST the app checks by Origin, Host and cookie', async () => {
    const check = await browse(`${origin()}/api/check`, {
      method: 'POST',
      headers: { origin: origin(), 'content-type': 'application/json' },
      body: '{}'
    })
    expect(JSON.parse(check.body)).toEqual({ ok: true, user: 'ada' })
    const noCookie = await browse(`${origin()}/api/check`, {
      method: 'POST',
      headers: { origin: origin(), 'content-type': 'application/json' },
      body: '{}',
      cookies: false
    })
    // The app's own 401 reaches the page as it is: it is not the server's.
    expect(noCookie.status).toBe(401)
    expect(JSON.parse(noCookie.body)).toEqual({ ok: false, why: 'no session' })
  })

  it('streams an event stream as it is written', async () => {
    const first = await new Promise<{ atMs: number; text: string }>((resolve, reject) => {
      const started = Date.now()
      const req = http.request(
        {
          host: '127.0.0.1',
          port: proxy.port,
          path: `${origin()}/events`,
          headers: { host: `localhost:${app.port}`, [WINDOW_HEADER]: proxy.secret },
          agent: false
        },
        (res) =>
          res.once('data', (chunk: Buffer) => {
            resolve({ atMs: Date.now() - started, text: chunk.toString() })
            res.destroy()
          })
      )
      req.on('error', reject)
      req.end()
    })
    expect(first.text).toBe('data: 1\n\n')
    // The stream runs for 600 ms: a first event this early was not buffered.
    expect(first.atMs).toBeLessThan(450)
  })

  it('opens the app’s socket through a tunnel, its origin and cookie checked at the handshake', async () => {
    const { status, socket } = await tunnel(`localhost:${app.port}`)
    expect(status).toBe(200)
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const ws = new WebSocket(`ws://localhost:${app.port}/ws`, {
      createConnection: () => socket as never,
      headers: { [WINDOW_HEADER]: proxy.secret, cookie },
      origin: origin()
    })
    const said = await new Promise<string>((resolve, reject) => {
      ws.once('open', () => ws.send('hello'))
      ws.once('message', (data) => resolve(String(data)))
      ws.once('error', reject)
      ws.once('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)))
    })
    expect(said).toBe('echo hello for ada')
    ws.terminate()
  })

  it('opens no tunnel to another machine, and no socket for a stranger inside one', async () => {
    const away = await tunnel('example.com:80')
    expect(away.status).toBe(403)
    away.socket.destroy()
    const before = app.seen.sockets
    const strangers: Array<{ headers: Record<string, string>; from?: string }> = [
      // No window header on the request inside the tunnel.
      { headers: { cookie: 'sid=x' } },
      // A page of another site.
      { headers: { [WINDOW_HEADER]: proxy.secret }, from: 'https://other.example' }
    ]
    for (const { headers, from } of strangers) {
      const { socket } = await tunnel(`localhost:${app.port}`)
      const ws = new WebSocket(`ws://localhost:${app.port}/ws`, {
        createConnection: () => socket as never,
        headers,
        ...(from !== undefined && { origin: from })
      })
      const refusal = await new Promise<number>((resolve) => {
        ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
        ws.once('open', () => resolve(0))
        ws.once('error', () => resolve(-1))
      })
      expect(refusal).toBe(403)
      ws.terminate()
    }
    expect(app.seen.sockets).toBe(before)
  })

  it('carries the app’s second port only once a page names it', async () => {
    const api = `http://localhost:${app.apiPort}`
    const refused = await browse(`${api}/hello`, { headers: { origin: origin() } })
    expect(refused.status).toBe(403)
    expect(refused.body).toContain('This address is not a page of Studio box.')
    allowed.add(app.apiPort)
    const hello = await browse(`${api}/hello`, { headers: { origin: origin() } })
    expect(hello.status).toBe(200)
    expect(JSON.parse(hello.body)).toEqual({ hello: 'hello', user: 'ada' })
    expect(hello.headers['access-control-allow-origin']).toBe(origin())
  })

  it('never reaches a port of the server no page names, whoever asks', async () => {
    let reached = 0
    const hidden = http.createServer((_req, res) => {
      reached += 1
      res.end('a console nobody meant to show')
    })
    await new Promise<void>((resolve) => hidden.listen(0, '127.0.0.1', resolve))
    const port = (hidden.address() as { port: number }).port
    try {
      const asks: Array<Record<string, string>> = [
        {},
        { origin: origin() },
        { 'sec-fetch-mode': 'navigate' }
      ]
      for (const headers of asks) {
        const answer = await browse(`http://localhost:${port}/`, { headers })
        expect(answer.status).toBe(403)
        expect(answer.body).not.toContain('a console nobody meant to show')
      }
      expect(reached).toBe(0)
    } finally {
      await new Promise<void>((resolve) => hidden.close(() => resolve()))
    }
  })

  it('closes the road within a sweep once the page is taken off', async () => {
    expect((await browse(`${origin()}/about`)).status).toBe(200)
    allowed.delete(app.port)
    holds.sweep()
    const gone = await browse(`${origin()}/about`, { headers: { 'sec-fetch-mode': 'navigate' } })
    expect(gone.status).toBe(403)
    expect(gone.body).toContain('This address is not a page of Studio box.')
    // Attached again, it shows again: a new lease, the same cookies.
    allowed.add(app.port)
    const back = await browse(`${origin()}/`)
    expect(back.status).toBe(200)
    expect(back.body).toContain('Notes of ada')
  })

  it('reaches an app that listens on the IPv6 loopback alone, under the name localhost', async (context) => {
    let six: PageApp
    try {
      six = await startPageApp({ host: '::1' })
    } catch {
      return context.skip()
    }
    try {
      allowed.add(six.port)
      const login = await browse(`http://localhost:${six.port}/login`)
      expect(login.status).toBe(200)
      expect(login.body).toContain('Sign in to Notes')
      expect(six.seen.hosts).toEqual(new Set([`localhost:${six.port}`]))
    } finally {
      allowed.delete(six.port)
      await six.close()
    }
  })

  it('reads a server that answers its router’s 404 as one to update, and a failing one as failing', async () => {
    // What a Clave older than this road answers to the hold, and what a
    // server in trouble answers: only the first is told to update.
    const answering = async (status: number, error: string): Promise<unknown> => {
      const other = http.createServer((_req, res) => {
        res
          .writeHead(status, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error, message: 'as the server says it', correlationId: 'c' }))
      })
      await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
      const { port } = other.address() as { port: number }
      try {
        return await holdOnServer(
          async () => ({ url: `http://127.0.0.1:${port}`, token: 't' }),
          `other-${status}`,
          3000
        ).catch((thrown: unknown) => thrown)
      } finally {
        other.closeAllConnections()
        await new Promise((resolve) => other.close(resolve))
      }
    }
    const old = await answering(404, 'NotFound')
    expect(old).toBeInstanceOf(Error)
    expect((old as { notCarried?: boolean }).notCarried).toBe(true)
    const failing = await answering(500, 'InternalServerError')
    expect(failing).toBeInstanceOf(Error)
    expect((failing as { notCarried?: boolean }).notCarried).toBeUndefined()
    expect((failing as { refused?: boolean }).refused).toBeUndefined()
  })
})
