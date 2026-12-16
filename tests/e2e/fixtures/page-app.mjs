/**
 * A small web app that behaves like a real one, for the page a server's tab
 * shows in a window (PRDCT-4500). It checks what a real app checks, so a road
 * that rewrote its address, lost a cookie or merged two would fail here:
 *
 *  - `/` redirects a visitor with no session to `/login`, by an ABSOLUTE
 *    address built from the `Host` it received;
 *  - `POST /login` refuses a request whose `Origin` is not its own address
 *    (or the `null` of a same-origin form POST of a no-referrer page, vouched
 *    for by `sec-fetch-site: same-origin`) or whose `Host` is not the one it
 *    was started for, then sets three cookies
 *    in three `Set-Cookie` lines (a plain session cookie, a `Secure` one and a
 *    `__Host-` one, one of them holding a comma in its expiry);
 *  - the home page carries a strict content policy that forbids framing, and
 *    its script posts to `/api/check` (origin and cookie checked), opens a
 *    WebSocket on `/ws` (origin and cookie checked at the handshake), reads
 *    an event stream on `/events`, and calls a second port, the app's API,
 *    with its cookies (CORS for the app's own origin only); a worker and a
 *    service worker post to `/api/check` too, and every page says
 *    `Referrer-Policy: no-referrer`, so neither sends a referrer;
 *  - `/about` is linked by an absolute address of the app's own origin;
 *  - `/stranger` frames two pages that are not the app's (an opaque `data:`
 *    page and a sandboxed one), each trying to reach `/api/secret`: the app
 *    counts every request that arrives there.
 *
 * Runnable alone (`node page-app.mjs --port 4750 --api-port 4751`) and
 * importable (`startPageApp`). Nothing here is a real product's.
 */
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'

const cookiesOf = (req) =>
  Object.fromEntries(
    (req.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const at = part.indexOf('=')
        return at < 0 ? [part, ''] : [part.slice(0, at), part.slice(at + 1)]
      })
  )

const html = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
  res.end(`<!doctype html><meta charset="utf-8">${body}`)
}
const json = (res, status, value, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(value))
}

/** The policy of a page that trusts nothing but itself and may not be framed. */
const strictPolicy = (apiOrigin, wsOrigin) => ({
  'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ${apiOrigin} ${wsOrigin}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  // The hardening default of many apps: nothing this app asks carries a
  // referrer, its workers' requests included.
  'referrer-policy': 'no-referrer'
})

const CHECK = `fetch('/api/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  .then((r) => r.json()).then((j) => (j.ok ? 'ok as ' + j.user : 'refused: ' + j.why)).catch((e) => 'failed: ' + e)`

/** A dedicated worker: the same checked POST, asked off the page. */
const WORKER_SCRIPT = `${CHECK}.then((said) => postMessage('worker ' + said))`

/** A service worker that intercepts nothing and asks the same POST when told to. */
const SERVICE_WORKER_SCRIPT = `
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('message', (e) => { ${CHECK}.then((said) => e.source.postMessage('service worker ' + said)) })
`

const APP_SCRIPT = (apiOrigin) => `
const set = (id, text) => { document.getElementById(id).textContent = text }
set('origin', location.origin)
fetch('/api/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  .then((r) => r.json()).then((j) => set('post', j.ok ? 'post ok as ' + j.user : 'post refused: ' + j.why))
  .catch((e) => set('post', 'post failed: ' + e))
const ws = new WebSocket('ws://' + location.host + '/ws')
ws.onopen = () => ws.send('hello')
ws.onmessage = (e) => set('socket', String(e.data))
ws.onerror = () => set('socket', 'socket error')
let ticks = 0
const stream = new EventSource('/events')
stream.onmessage = (e) => { ticks += 1; set('stream', 'tick ' + e.data); if (ticks >= 3) stream.close() }
stream.onerror = () => { if (ticks === 0) set('stream', 'stream error') }
fetch(${JSON.stringify(apiOrigin)} + '/hello', { credentials: 'include' })
  .then((r) => r.json()).then((j) => set('api', 'api says ' + j.hello + ' to ' + j.user))
  .catch((e) => set('api', 'api failed: ' + e))
new Worker('/worker.js').onmessage = (e) => set('worker', String(e.data))
navigator.serviceWorker.onmessage = (e) => set('sw', String(e.data))
navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready)
  .then((reg) => reg.active.postMessage('go')).catch((e) => set('sw', 'service worker failed: ' + e))
localStorage.setItem('visits', String(Number(localStorage.getItem('visits') || '0') + 1))
set('visits', 'visit ' + localStorage.getItem('visits'))
`

/**
 * Start the app. `host` is the address it binds (`127.0.0.1`, `::1`); `name`
 * is the host name it expects to be reached under (`localhost`). Answers the
 * two ports, what it saw, and `close`.
 */
export async function startPageApp({
  port = 0,
  apiPort = 0,
  host = '127.0.0.1',
  name = 'localhost'
} = {}) {
  const seen = { secret: 0, logins: 0, refusedLogins: 0, hosts: new Set(), sockets: 0 }
  const sessions = new Set()
  let appPort = port
  let apiAt = apiPort
  const authority = () => `${name}:${appPort}`
  const origin = () => `http://${authority()}`
  const apiOrigin = () => `http://${name}:${apiAt}`
  const userOf = (req) => {
    const sid = cookiesOf(req).sid
    return sid && sessions.has(sid) ? 'ada' : null
  }
  /** A request the app takes for its own: its `Host`, and its `Origin` when one is sent. */
  const own = (req) =>
    req.headers.host === authority() &&
    (req.headers.origin === undefined || req.headers.origin === origin())

  const app = createServer((req, res) => {
    seen.hosts.add(req.headers.host ?? '')
    const url = new URL(req.url ?? '/', origin())
    const policy = strictPolicy(apiOrigin(), `ws://${authority()}`)
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204)
      return res.end()
    }
    if (url.pathname === '/' && !userOf(req)) {
      // Absolute, from the Host received: a road that changed the address sends the browser elsewhere.
      res.writeHead(302, { location: `http://${req.headers.host}/login` })
      return res.end()
    }
    if (url.pathname === '/login' && req.method === 'GET')
      return html(
        res,
        200,
        `<title>Sign in</title><h1 id="login">Sign in to Notes</h1>
         <form method="post" action="/login"><input name="user" value="ada"><button id="go">Sign in</button></form>`,
        policy
      )
    if (url.pathname === '/login' && req.method === 'POST') {
      // Its own Origin, or the opaque `null` a browser sends on a same-origin
      // form POST of a no-referrer page, which only the browser's own
      // `sec-fetch-site: same-origin` vouches for. Anything else is refused.
      const sameOriginForm =
        req.headers.origin === 'null' && req.headers['sec-fetch-site'] === 'same-origin'
      if (
        req.headers.host !== authority() ||
        (req.headers.origin !== origin() && !sameOriginForm)
      ) {
        seen.refusedLogins += 1
        return html(res, 403, `<h1 id="refused">Refused: not this app's own address</h1>`)
      }
      req.resume()
      seen.logins += 1
      const sid = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
      sessions.add(sid)
      const expires = new Date(Date.now() + 86_400_000).toUTCString()
      res.writeHead(303, {
        location: '/',
        'set-cookie': [
          `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires}`,
          `pref=dark; Path=/; Secure; SameSite=Strict; Max-Age=86400`,
          `__Host-seal=1; Path=/; Secure; HttpOnly; Max-Age=86400`
        ]
      })
      return res.end()
    }
    if (url.pathname === '/logout') {
      sessions.delete(cookiesOf(req).sid)
      res.writeHead(303, { location: '/login', 'set-cookie': 'sid=; Path=/; Max-Age=0' })
      return res.end()
    }
    if (url.pathname === '/')
      return html(
        res,
        200,
        `<title>Notes</title><h1 id="home">Notes of ada</h1>
         <p id="origin"></p><p id="post"></p><p id="socket"></p><p id="stream"></p><p id="api"></p><p id="worker"></p><p id="sw"></p><p id="visits"></p>
         <p id="cookies">${Object.keys(cookiesOf(req)).sort().join(',')}</p>
         <a id="about" href="${origin()}/about">About (an absolute address)</a>
         <a id="sibling" href="${apiOrigin()}/page">The API's own page</a>
         <a id="stranger" href="/stranger">Strangers</a>
         <script src="/app.js"></script>`,
        policy
      )
    if (url.pathname === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
      return res.end(APP_SCRIPT(apiOrigin()))
    }
    if (url.pathname === '/worker.js' || url.pathname === '/sw.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', ...policy })
      return res.end(url.pathname === '/sw.js' ? SERVICE_WORKER_SCRIPT : WORKER_SCRIPT)
    }
    if (url.pathname === '/about')
      return html(res, 200, `<title>About</title><h1 id="about-page">About Notes</h1>`, policy)
    if (url.pathname === '/api/check') {
      req.resume()
      if (!own(req) || req.headers.origin !== origin())
        return json(res, 403, { ok: false, why: `origin ${req.headers.origin}` })
      const user = userOf(req)
      return user
        ? json(res, 200, { ok: true, user })
        : json(res, 401, { ok: false, why: 'no session' })
    }
    if (url.pathname === '/api/secret') {
      seen.secret += 1
      return json(res, 200, { secret: 'kept' })
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      let n = 0
      const timer = setInterval(() => {
        n += 1
        res.write(`data: ${n}\n\n`)
        if (n >= 5) {
          clearInterval(timer)
          res.end()
        }
      }, 120)
      res.on('close', () => clearInterval(timer))
      return
    }
    if (url.pathname === '/stranger') {
      const probe = `<script>fetch('${origin()}/api/secret',{mode:'no-cors'}).catch(()=>{});new Image().src='${origin()}/api/secret?img'</script>`
      // No strict policy here on purpose: the frames must load for the road's own rule to be what stops them.
      return html(
        res,
        200,
        `<title>Strangers</title><h1 id="stranger-page">Two frames that are not this app</h1>
         <iframe id="opaque" src="data:text/html,${encodeURIComponent(probe)}"></iframe>
         <iframe id="sandboxed" sandbox="allow-scripts" srcdoc="${probe.replaceAll('"', '&quot;')}"></iframe>`
      )
    }
    html(res, 404, `<h1 id="missing">Not found</h1>`)
  })
  const sockets = new WebSocketServer({
    server: app,
    path: '/ws',
    verifyClient: ({ req }) => own(req) && req.headers.origin === origin() && userOf(req) !== null
  })
  sockets.on('connection', (ws) => {
    seen.sockets += 1
    ws.on('message', (data) => ws.send(`echo ${String(data)} for ada`))
  })

  // The app's API, on a port of its own: credentials from the app's origin only.
  const api = createServer((req, res) => {
    const cors = {
      'access-control-allow-origin': origin(),
      'access-control-allow-credentials': 'true',
      vary: 'Origin'
    }
    const url = new URL(req.url ?? '/', apiOrigin())
    if (url.pathname === '/hello') {
      if (req.headers.origin !== origin()) return json(res, 403, { hello: null, user: null })
      return json(res, 200, { hello: 'hello', user: userOf(req) ?? 'nobody' }, cors)
    }
    if (url.pathname === '/page')
      return html(res, 200, `<title>API</title><h1 id="api-page">The API's own page</h1>`)
    json(res, 404, {})
  })

  const listen = (server, at) =>
    new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(at, host, () => resolve(server.address().port))
    })
  appPort = await listen(app, port)
  apiAt = await listen(api, apiPort)
  return {
    port: appPort,
    apiPort: apiAt,
    url: `${origin()}/`,
    seen,
    close: async () => {
      for (const client of sockets.clients) client.terminate()
      await new Promise((resolve) => sockets.close(() => resolve()))
      for (const server of [app, api]) {
        server.closeAllConnections()
        await new Promise((resolve) => server.close(() => resolve()))
      }
    }
  }
}

// Run alone: `node page-app.mjs --port 4750 --api-port 4751 [--host ::1]`.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const arg = (flag, fallback) => {
    const at = process.argv.indexOf(flag)
    return at > 0 ? process.argv[at + 1] : fallback
  }
  const started = await startPageApp({
    port: Number(arg('--port', '0')),
    apiPort: Number(arg('--api-port', '0')),
    host: arg('--host', '127.0.0.1')
  })
  console.log(`page app on ${started.url} (api on port ${started.apiPort})`)
}
