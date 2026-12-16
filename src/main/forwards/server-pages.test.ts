/**
 * The proxy of a server's pages (PRDCT-4500), under plain Node, in front of a
 * small fake of the server's hop: it answers `/forward/<lease>/…` behind a
 * bearer, records what it receives, echoes a WebSocket, and can answer the
 * refusals. The window header is sent by hand, as the profile would add it.
 */
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import {
  FORWARD_AUTHORIZATION_HEADER,
  FORWARD_COOKIE_HEADER,
  FORWARD_HOST_HEADER,
  FORWARD_PAGE_HEADER,
  FORWARD_ORIGIN_HEADER,
  FORWARD_REFUSED,
  FORWARD_REFUSED_HEADER,
  FORWARD_SET_COOKIE_HEADER,
  encodeSetCookies
} from '@clave/contract/forward'
import { WINDOW_HEADER } from './loopback-forwards'
import { ServerPageProxies, type ServerHold } from './server-pages'

const TOKEN = 'server-token-for-tests'
const SERVER = 'srv-one'
/** The page's own address on the server's loopback: never dialled here. */
const PAGE = 'localhost:3000'

interface Seen {
  readonly method: string
  readonly url: string
  readonly headers: http.IncomingHttpHeaders
}

type Mode = 'ok' | 'unauthorized' | 'unknown-lease' | 'gone'

/** The fake server's hop. */
interface FakeServer {
  readonly url: string
  readonly seen: Seen[]
  readonly sockets: Seen[]
  /** Leases the hop knows; a request on any other answers the refusal 404. */
  readonly leases: Set<string>
  mode: Mode
  stop(): Promise<void>
}

const startFakeServer = async (): Promise<FakeServer> => {
  const seen: Seen[] = []
  const sockets: Seen[] = []
  const connections = new Set<Socket>()
  const fake = {
    seen,
    sockets,
    leases: new Set<string>(),
    mode: 'ok' as Mode
  }
  const leaseOf = (url: string): string | undefined => /^\/forward\/([^/?]+)/.exec(url)?.[1]
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/'
    seen.push({ method: req.method ?? '', url, headers: req.headers })
    if (req.headers.authorization !== `Bearer ${TOKEN}` || fake.mode === 'unauthorized') {
      res.writeHead(401).end()
      return
    }
    const lease = leaseOf(url)
    if (!lease || !fake.leases.has(lease) || fake.mode === 'unknown-lease') {
      res.writeHead(404, { [FORWARD_REFUSED_HEADER]: FORWARD_REFUSED }).end()
      return
    }
    if (fake.mode === 'gone') {
      res.writeHead(502, { [FORWARD_REFUSED_HEADER]: FORWARD_REFUSED }).end()
      return
    }
    const rest = url.slice(`/forward/${lease}`.length)
    if (rest.startsWith('/private')) {
      // The app's own sign-in wall, relayed: marked as the server's hop marks it.
      res.writeHead(401, { 'www-authenticate': 'Basic realm="app"', [FORWARD_PAGE_HEADER]: '1' })
      res.end('sign in first')
      return
    }
    if (rest.startsWith('/sse')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.flushHeaders()
      let n = 0
      const tick = setInterval(() => {
        n += 1
        res.write(`data: ${n}\n\n`)
      }, 20)
      res.on('close', () => clearInterval(tick))
      return
    }
    if (rest.startsWith('/raw-cookie')) {
      // The hop's own cookie line, and no carrier: nothing of it is the page's.
      res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['raw=server-own'] })
      res.end('ok')
      return
    }
    if (rest.startsWith('/cookies')) {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'set-cookie': ['raw=server-own'],
        [FORWARD_SET_COOKIE_HEADER]: encodeSetCookies([
          'a=1; Path=/; HttpOnly',
          'b=2, with a comma; Path=/'
        ])
      })
      res.end('ok')
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-clave-forward-extra': 'no' })
      res.end(JSON.stringify({ rest, body: Buffer.concat(chunks).toString() }))
    })
  })
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    sockets.push({ method: 'GET', url: req.url ?? '', headers: req.headers })
    const lease = leaseOf(req.url ?? '')
    if (req.headers.authorization !== `Bearer ${TOKEN}` || !lease || !fake.leases.has(lease)) {
      socket.end('HTTP/1.1 404 Not Found\r\nx-clave-forward: refused\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data, binary) => ws.send(data, { binary }))
    })
  })
  server.on('connection', (s) => {
    connections.add(s)
    s.on('close', () => connections.delete(s))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return Object.assign(fake, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: async () => {
      for (const c of connections) c.destroy()
      wss.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
}

/** A plain site on this machine's loopback, standing for "another host":
 *  the proxy reaches it directly, the test names it by a public-looking name
 *  only through the URL's authority. */
const startOtherSite = async (): Promise<{
  port: number
  seen: Seen[]
  stop: () => Promise<void>
}> => {
  const seen: Seen[] = []
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers })
    res.writeHead(200, { 'content-type': 'text/plain' }).end('other site')
  })
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    seen,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

let fake: FakeServer
let clock = 1_000_000
let holds: Array<{ serverId: string; port: number; holdId?: string }>
let holdAnswer: (port: number, holdId?: string) => Promise<ServerHold>
let proxies: ServerPageProxies
let proxy: { port: number; secret: string }
let leaseCounter = 0

const freshLease = (): string => {
  leaseCounter += 1
  const lease = leaseCounter.toString(16).padStart(32, '0')
  fake.leases.add(lease)
  return lease
}

const grant = async (_port: number, holdId?: string): Promise<ServerHold> => ({
  holdId: holdId ?? `hold-${leaseCounter + 1}`,
  lease: freshLease(),
  ttlMs: 60_000
})

beforeAll(async () => {
  fake = await startFakeServer()
})
afterAll(async () => {
  await fake.stop()
})
beforeEach(async () => {
  fake.mode = 'ok'
  fake.seen.length = 0
  fake.sockets.length = 0
  holds = []
  holdAnswer = grant
  proxies = new ServerPageProxies({
    hold: (serverId, port, holdId) => {
      holds.push({ serverId, port, holdId })
      return holdAnswer(port, holdId)
    },
    upstream: async (serverId) => {
      if (serverId !== SERVER) throw new Error('unknown server')
      return { url: fake.url, token: TOKEN }
    },
    label: () => 'Studio box',
    now: () => clock
  })
  proxy = await proxies.ensure(SERVER)
})
afterEach(async () => {
  await proxies.closeAll()
})

interface Answer {
  readonly status: number
  readonly headers: http.IncomingHttpHeaders
  readonly body: string
}

/** A request through the proxy, absolute-form, as Chromium sends one. */
const ask = (
  url: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: string
    window?: boolean
  } = {}
): Promise<Answer> =>
  new Promise<Answer>((resolve, reject) => {
    const target = new URL(url)
    const headers: Record<string, string> = { host: target.host, ...options.headers }
    if (options.window !== false) headers[WINDOW_HEADER] ??= proxy.secret
    const req = http.request({
      host: '127.0.0.1',
      port: proxy.port,
      method: options.method ?? 'GET',
      path: url,
      headers,
      agent: false
    })
    req.on('response', (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString()
        })
      )
    })
    req.on('error', reject)
    req.end(options.body)
  })

/** A tunnel through the proxy, as Chromium opens one for a WebSocket. */
const tunnel = (authority: string): Promise<{ status: number; socket: Socket }> =>
  new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      agent: false
    })
    req.on('connect', (res, socket) => resolve({ status: res.statusCode ?? 0, socket }))
    req.on('response', (res) => {
      res.resume()
      resolve({ status: res.statusCode ?? 0, socket: res.socket })
    })
    req.on('error', reject)
    req.end()
  })

type Handshake = { ws: WebSocket } | { status: number }
const socketThrough = async (
  path: string,
  headers: Record<string, string>,
  window = true
): Promise<Handshake> => {
  const opened = await tunnel(PAGE)
  expect(opened.status).toBe(200)
  return new Promise<Handshake>((resolve, reject) => {
    const all = { ...headers }
    if (window) all[WINDOW_HEADER] ??= proxy.secret
    const ws = new WebSocket(`ws://${PAGE}${path}`, {
      headers: all,
      createConnection: () => opened.socket
    })
    ws.once('open', () => resolve({ ws }))
    ws.once('unexpected-response', (_req, res) => {
      resolve({ status: res.statusCode ?? 0 })
      res.resume()
      ws.terminate()
    })
    ws.once('error', (error) => {
      // A refusal written straight onto the socket before any handshake.
      if (/Unexpected server response: (\d+)/.test(error.message))
        resolve({ status: Number(/(\d+)/.exec(error.message)![1]) })
      else reject(error)
    })
  })
}

const ownOrigin = { origin: `http://${PAGE}` }

describe('the proxy of a server pages: admission', () => {
  it('refuses a request without the window header, or with a wrong one (403), and asks nothing', async () => {
    expect((await ask(`http://${PAGE}/x`, { window: false })).status).toBe(403)
    expect((await ask(`http://${PAGE}/x`, { headers: { [WINDOW_HEADER]: 'guess' } })).status).toBe(
      403
    )
    expect(fake.seen).toHaveLength(0)
    expect(holds).toHaveLength(0)
  })

  it('refuses an upgrade inside a tunnel without the window header, or with a wrong one', async () => {
    const none = await socketThrough('/socket', ownOrigin, false)
    expect(none).toEqual({ status: 403 })
    const wrong = await socketThrough('/socket', { ...ownOrigin, [WINDOW_HEADER]: 'guess' })
    expect(wrong).toEqual({ status: 403 })
    expect(fake.sockets).toHaveLength(0)
    expect(holds).toHaveLength(0)
  })

  it('refuses a tunnel to a host that is not loopback (403)', async () => {
    expect((await tunnel('example.com:443')).status).toBe(403)
    expect((await tunnel('127.0.0.1.nip.io:80')).status).toBe(403)
    expect((await tunnel(PAGE)).status).toBe(200)
  })
})

describe('the proxy of a server pages: the relay', () => {
  it("carries the page's Host, Cookie, Authorization and Origin under the four names, with the bearer", async () => {
    const answer = await ask(`http://${PAGE}/api/me?x=1`, {
      method: 'POST',
      body: 'hello',
      headers: {
        cookie: 'session=abc; theme=dark',
        authorization: 'Bearer page-made',
        origin: `http://${PAGE}`,
        'x-clave-forward-host': 'forged',
        'proxy-connection': 'keep-alive'
      }
    })
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual({ rest: '/api/me?x=1', body: 'hello' })
    const got = fake.seen.at(-1)!
    expect(got.url).toMatch(/^\/forward\/[0-9a-f]{32}\/api\/me\?x=1$/)
    expect(got.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(got.headers[FORWARD_HOST_HEADER]).toBe(PAGE)
    expect(got.headers[FORWARD_COOKIE_HEADER]).toBe('session=abc; theme=dark')
    expect(got.headers[FORWARD_AUTHORIZATION_HEADER]).toBe('Bearer page-made')
    expect(got.headers[FORWARD_ORIGIN_HEADER]).toBe(`http://${PAGE}`)
    expect(got.headers.cookie).toBeUndefined()
    expect(got.headers.origin).toBeUndefined()
    expect(got.headers.host).not.toBe(PAGE)
    expect(got.headers[WINDOW_HEADER]).toBeUndefined()
    expect(got.headers['proxy-connection']).toBeUndefined()
    // The server's own names never reach the page, nor its token.
    expect(answer.headers['x-clave-forward-extra']).toBeUndefined()
    expect(JSON.stringify(answer.headers)).not.toContain(TOKEN)
  })

  it('drops the page names a page forges when it has no cookie, authorization or origin of its own', async () => {
    // The page's own values would overwrite a forged one; with none of its
    // own, only the drop on the way up keeps the forgery from riding through.
    const answer = await ask(`http://${PAGE}/api/me`, {
      headers: {
        [FORWARD_COOKIE_HEADER]: 'session=forged-cookie',
        [FORWARD_ORIGIN_HEADER]: 'http://forged-origin.example',
        [FORWARD_AUTHORIZATION_HEADER]: 'Bearer forged-authorization'
      }
    })
    expect(answer.status).toBe(200)
    const got = fake.seen.at(-1)!
    expect(got.headers[FORWARD_COOKIE_HEADER]).toBeUndefined()
    expect(got.headers[FORWARD_ORIGIN_HEADER]).toBeUndefined()
    expect(got.headers[FORWARD_AUTHORIZATION_HEADER]).toBeUndefined()
    expect(JSON.stringify(got.headers)).not.toMatch(/forged/)
    expect(got.headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('keeps the path exactly as received: a .. is never resolved here', async () => {
    await ask(`http://${PAGE}/a/../b`)
    expect(fake.seen.at(-1)!.url).toMatch(/^\/forward\/[0-9a-f]{32}\/a\/\.\.\/b$/)
  })

  it('refuses a request line whose address has a user part (400), and asks nothing', async () => {
    // An address with credentials in it is never a page's own: it would
    // read as one host to a person and as another to a parser.
    for (const url of [`http://user@${PAGE}/`, `http://user:secret@${PAGE}/`]) {
      expect((await ask(url, { headers: { host: PAGE } })).status).toBe(400)
    }
    expect(fake.seen).toHaveLength(0)
    expect(holds).toHaveLength(0)
  })

  it('hands two encoded Set-Cookie lines to the page as two headers, and never a raw one', async () => {
    const answer = await ask(`http://${PAGE}/cookies`)
    expect(answer.headers['set-cookie']).toEqual([
      'a=1; Path=/; HttpOnly',
      'b=2, with a comma; Path=/'
    ])
    expect(answer.headers[FORWARD_SET_COOKIE_HEADER]).toBeUndefined()
  })

  it('sets no cookie on the page when the hop answers a raw Set-Cookie and no carrier', async () => {
    const answer = await ask(`http://${PAGE}/raw-cookie`)
    expect(answer.status).toBe(200)
    expect(answer.body).toBe('ok')
    expect(answer.headers['set-cookie']).toBeUndefined()
  })

  it('refuses an Origin on another host, or an opaque one, for a POST, a GET and a socket, and never asks the server', async () => {
    for (const origin of ['https://other.example', 'null', 'http://127.0.0.1.nip.io']) {
      expect((await ask(`http://${PAGE}/x`, { method: 'POST', headers: { origin } })).status).toBe(
        403
      )
      expect((await ask(`http://${PAGE}/x`, { headers: { origin } })).status).toBe(403)
      expect(await socketThrough('/socket', { origin })).toEqual({ status: 403 })
    }
    expect(fake.seen).toHaveLength(0)
    expect(fake.sockets).toHaveLength(0)
    expect(holds).toHaveLength(0)
  })

  it('refuses an opaque Origin unless the browser says same-origin, and another site even then', async () => {
    const cases: Record<string, string>[] = [
      { origin: 'null', 'sec-fetch-site': 'cross-site' },
      { origin: 'null', 'sec-fetch-site': 'same-site' },
      { origin: 'null' },
      { origin: 'https://other.example', 'sec-fetch-site': 'same-origin' }
    ]
    for (const headers of cases) {
      expect((await ask(`http://${PAGE}/login`, { method: 'POST', headers })).status).toBe(403)
      expect(await socketThrough('/socket', headers)).toEqual({ status: 403 })
    }
    expect(fake.seen).toHaveLength(0)
    expect(fake.sockets).toHaveLength(0)
    expect(holds).toHaveLength(0)
  })

  it("lets a same-origin form POST of a no-referrer page through, its literal null Origin carried (the app's to judge)", async () => {
    const answer = await ask(`http://${PAGE}/login`, {
      method: 'POST',
      body: 'user=ada',
      headers: { origin: 'null', 'sec-fetch-site': 'same-origin' }
    })
    expect(answer.status).toBe(200)
    const got = fake.seen.at(-1)!
    expect(got.headers[FORWARD_ORIGIN_HEADER]).toBe('null')
    expect(got.headers.origin).toBeUndefined()
    const socket = await socketThrough('/socket', {
      origin: 'null',
      'sec-fetch-site': 'same-origin'
    })
    expect('ws' in socket).toBe(true)
    if ('ws' in socket) socket.ws.close()
    expect(fake.sockets.at(-1)!.headers[FORWARD_ORIGIN_HEADER]).toBe('null')
  })

  it('answers a refused hold with the 403 page and asks no lease again for that request', async () => {
    holdAnswer = async () => {
      throw Object.assign(new Error('no page names that port'), { refused: true })
    }
    const page = await ask(`http://${PAGE}/`, { headers: { 'sec-fetch-mode': 'navigate' } })
    expect(page.status).toBe(403)
    expect(page.headers['content-type']).toContain('text/html')
    expect(page.body).toContain('This address is not a page of Studio box.')
    expect(page.body).toContain('to name the port in its page&#39;s ports')
    expect(holds).toHaveLength(1)
    const plain = await ask(`http://${PAGE}/api`, { headers: { accept: 'application/json' } })
    expect(plain.status).toBe(403)
    expect(plain.headers['content-type']).toContain('text/plain')
    expect(plain.body).toContain('This address is not a page of Studio box.')
    expect(holds).toHaveLength(2)
    expect(fake.seen).toHaveLength(0)
  })

  it('says to update the server when it answered the hold and has no such road', async () => {
    holdAnswer = async () => {
      throw Object.assign(new Error('no such road'), { notCarried: true })
    }
    const page = await ask(`http://${PAGE}/`, { headers: { 'sec-fetch-mode': 'navigate' } })
    expect(page.status).toBe(502)
    expect(page.headers['content-type']).toContain('text/html')
    expect(page.body).toContain('Studio box cannot show its own localhost here yet.')
    expect(page.body).toContain('Update Clave on Studio box')
    // No reload: an update is what changes it.
    expect(page.body).not.toContain('http-equiv="refresh"')
    const plain = await ask(`http://${PAGE}/api`, { headers: { accept: 'application/json' } })
    expect(plain.status).toBe(502)
    expect(plain.body).toContain('Studio box cannot show its own localhost here yet.')
    expect(fake.seen).toHaveLength(0)
  })

  it('reuses a hold inside its time to live, and renews it with its id after', async () => {
    await ask(`http://${PAGE}/one`)
    await ask(`http://${PAGE}/two`)
    expect(holds).toEqual([{ serverId: SERVER, port: 3000, holdId: undefined }])
    const first = fake.seen[0]!.url.split('/')[2]
    expect(fake.seen[1]!.url.split('/')[2]).toBe(first)
    clock += 60_000 - 15_000
    await ask(`http://${PAGE}/three`)
    expect(holds).toHaveLength(2)
    expect(holds[1]!.holdId).toBe(`hold-${Number.parseInt(first!, 16)}`)
    // Another port is its own hold.
    await ask('http://localhost:5173/')
    expect(holds.at(-1)).toMatchObject({ port: 5173, holdId: undefined })
  })

  it('makes one hold for concurrent first requests', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    holdAnswer = async (port, holdId) => {
      await gate
      return grant(port, holdId)
    }
    const all = Promise.all([1, 2, 3, 4].map((n) => ask(`http://${PAGE}/n${n}`)))
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    const answers = await all
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200])
    expect(holds).toHaveLength(1)
  })

  it('holds again and asks once more when the server lost the lease, for a GET, not for a POST', async () => {
    await ask(`http://${PAGE}/warm`)
    expect(holds).toHaveLength(1)
    // The server restarted: every lease it had is gone.
    fake.leases.clear()
    const read = await ask(`http://${PAGE}/again`)
    expect(read.status).toBe(200)
    expect(holds).toHaveLength(2)
    fake.leases.clear()
    const before = fake.seen.length
    const write = await ask(`http://${PAGE}/write`, {
      method: 'POST',
      body: 'x',
      headers: { 'sec-fetch-mode': 'navigate' }
    })
    expect(write.status).toBe(503)
    expect(write.body).toContain('The server stopped showing this page.')
    expect(fake.seen.length - before).toBe(1)
    expect(holds).toHaveLength(2)
  })

  it('asks once more only once: a lease lost twice is the away page', async () => {
    fake.mode = 'unknown-lease'
    const answer = await ask(`http://${PAGE}/x`)
    expect(answer.status).toBe(502)
    expect(fake.seen).toHaveLength(2)
  })

  it("answers the server's 401 with the refused page, and its other refusals with the gone page", async () => {
    fake.mode = 'unauthorized'
    const refused = await ask(`http://${PAGE}/`, { headers: { accept: 'text/html' } })
    expect(refused.status).toBe(503)
    expect(refused.body).toContain('The server refused this Mac&#39;s saved token.')
    fake.mode = 'gone'
    const gone = await ask(`http://${PAGE}/`, { headers: { accept: 'text/html' } })
    expect(gone.body).toContain('The server stopped showing this page.')
  })

  it("gives the page the app's own 401, which is not the server's", async () => {
    const wall = await ask(`http://${PAGE}/private`, { headers: { accept: 'text/html' } })
    expect(wall.status).toBe(401)
    expect(wall.headers['www-authenticate']).toBe('Basic realm="app"')
    expect(wall.body).toBe('sign in first')
    expect(Object.keys(wall.headers).filter((name) => name.startsWith('x-clave'))).toEqual([])
    // A page behind a sign-in wall is up.
    expect(await proxies.probe(SERVER, `http://${PAGE}/private`, 2_000)).toBe('up')
  })

  it('answers the unreachable page when the server cannot be reached', async () => {
    const dead = new ServerPageProxies({
      hold: (_serverId, port, holdId) => grant(port, holdId),
      upstream: async () => ({ url: 'http://127.0.0.1:9', token: TOKEN })
    })
    try {
      proxy = await dead.ensure(SERVER)
      const answer = await ask(`http://${PAGE}/`, { headers: { accept: 'text/html' } })
      expect(answer.status).toBe(503)
      expect(answer.body).toContain('Clave cannot reach right now')
    } finally {
      await dead.closeAll()
    }
  })

  it('fetches a host that is not loopback from this Mac, and never asks the server', async () => {
    // The stand-in site listens on every interface and is named by this
    // machine's own non-loopback address, which the proxy's rule does not
    // take for the server's. A machine with no such address checks the
    // failure path alone.
    const address = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal)?.address
    const other = await startOtherSite()
    try {
      if (address) {
        const answer = await ask(`http://${address}:${other.port}/asset.js?v=1`, {
          headers: { cookie: 'site=1' }
        })
        expect(answer.status).toBe(200)
        expect(answer.body).toBe('other site')
        expect(other.seen[0]!.url).toBe('/asset.js?v=1')
        expect(other.seen[0]!.headers.cookie).toBe('site=1')
        expect(other.seen[0]!.headers[WINDOW_HEADER]).toBeUndefined()
        expect(other.seen[0]!.headers.authorization).toBeUndefined()
      }
      const nowhere = await ask('http://nowhere.invalid/x')
      expect(nowhere.status).toBe(502)
      expect(fake.seen).toHaveLength(0)
      expect(holds).toHaveLength(0)
    } finally {
      await other.stop()
    }
  })

  it('streams an event stream as it comes', async () => {
    const lines = await new Promise<string[]>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: proxy.port,
        path: `http://${PAGE}/sse`,
        headers: { host: PAGE, [WINDOW_HEADER]: proxy.secret },
        agent: false
      })
      req.on('response', (res) => {
        expect(res.headers['content-type']).toBe('text/event-stream')
        const got: string[] = []
        res.on('data', (c: Buffer) => {
          got.push(c.toString())
          if (got.join('').includes('data: 2')) {
            res.destroy()
            resolve(got)
          }
        })
      })
      req.on('error', reject)
      req.end()
    })
    expect(lines.join('')).toContain('data: 1')
  })

  it('echoes a WebSocket through the tunnel, with the page names on the server side', async () => {
    const handshake = await socketThrough('/socket?room=1', {
      ...ownOrigin,
      cookie: 'session=abc'
    })
    if (!('ws' in handshake)) throw new Error(`refused with ${handshake.status}`)
    const ws = handshake.ws
    const echoed = new Promise<string>((resolve) => ws.once('message', (d) => resolve(String(d))))
    ws.send('ping')
    expect(await echoed).toBe('ping')
    ws.close()
    const seen = fake.sockets.at(-1)!
    expect(seen.url).toMatch(/^\/forward\/[0-9a-f]{32}\/socket\?room=1$/)
    expect(seen.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(seen.headers[FORWARD_HOST_HEADER]).toBe(PAGE)
    expect(seen.headers[FORWARD_COOKIE_HEADER]).toBe('session=abc')
    expect(seen.headers[FORWARD_ORIGIN_HEADER]).toBe(`http://${PAGE}`)
    expect(seen.headers[WINDOW_HEADER]).toBeUndefined()
  })
})

describe('the proxy of a server pages: probe', () => {
  it('is up when the server shows the page', async () => {
    expect(await proxies.probe(SERVER, `http://${PAGE}/`, 2_000)).toBe('up')
    expect(fake.seen.at(-1)!.headers[FORWARD_HOST_HEADER]).toBe(PAGE)
  })

  it('is down for a port no page names, a 401, a dead server and a timeout', async () => {
    holdAnswer = async () => {
      throw Object.assign(new Error('refused'), { refused: true })
    }
    expect(await proxies.probe(SERVER, 'http://localhost:4000/', 2_000)).toBe('down')
    holdAnswer = grant
    fake.mode = 'unauthorized'
    expect(await proxies.probe(SERVER, `http://${PAGE}/`, 2_000)).toBe('down')
    fake.mode = 'gone'
    expect(await proxies.probe(SERVER, `http://${PAGE}/`, 2_000)).toBe('down')
    fake.mode = 'ok'
    const dead = new ServerPageProxies({
      hold: (_serverId, port, holdId) => grant(port, holdId),
      upstream: async () => ({ url: 'http://127.0.0.1:9', token: TOKEN })
    })
    expect(await dead.probe(SERVER, `http://${PAGE}/`, 2_000)).toBe('down')
    const slow = new ServerPageProxies({
      hold: () => new Promise<ServerHold>(() => undefined),
      upstream: async () => ({ url: fake.url, token: TOKEN })
    })
    const started = Date.now()
    expect(await slow.probe(SERVER, `http://${PAGE}/`, 100)).toBe('down')
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('says so when the server answered and has no road for its own pages', async () => {
    holdAnswer = async () => {
      throw Object.assign(new Error('no such road'), { notCarried: true })
    }
    expect(await proxies.probe(SERVER, `http://${PAGE}/`, 2_000)).toBe('not-carried')
    holdAnswer = grant
  })

  it('reads a hold that failed any other way as a server not answering, never one to update', async () => {
    holdAnswer = async () => {
      throw new Error('boom')
    }
    expect(await proxies.probe(SERVER, `http://${PAGE}/`, 2_000)).toBe('down')
    const page = await ask(`http://${PAGE}/`, { headers: { 'sec-fetch-mode': 'navigate' } })
    expect(page.status).toBe(503)
    expect(page.body).toContain('Clave cannot reach right now')
    expect(page.body).not.toContain('Update Clave')
    const plain = await ask(`http://${PAGE}/api`, { headers: { accept: 'application/json' } })
    expect(plain.status).toBe(502)
    expect(plain.body).not.toContain('cannot show its own localhost')
    const socket = await socketThrough('/socket', ownOrigin)
    expect(socket).toEqual({ status: 502 })
    expect(fake.seen).toHaveLength(0)
    holdAnswer = grant
  })

  it('is down for an address that is not http on a loopback host', async () => {
    expect(await proxies.probe(SERVER, 'https://localhost:3000/', 2_000)).toBe('down')
    expect(await proxies.probe(SERVER, 'http://example.com/', 2_000)).toBe('down')
    expect(holds).toHaveLength(0)
  })
})
