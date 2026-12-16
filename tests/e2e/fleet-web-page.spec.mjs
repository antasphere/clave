/**
 * A web page on a server's own loopback, shown in a window attached to that
 * server (PRDCT-4500, PRDCT-4513): a tab of the server attaches the address
 * its app answers on (`http://localhost:<port>/`) through the server's own
 * agent tools, and the window shows it at that very address, in a browser
 * profile of the server whose `localhost` is the server's, through a proxy of
 * the Mac's own and the server's `/forward/<lease>/…` route.
 *
 * One standalone daemon, one hidden in-process Mac attached to it, the
 * fixture web app of `fixtures/page-app.mjs` on two free ports (its pages and
 * its API), and one more plain server nobody attaches ("the console"), which
 * counts its hits. Daemon and Mac are one machine in this run, so what proves
 * the road is the guest's partition, the proxy that partition resolves, and
 * step 9 (the daemon stopped while the app still answers).
 *
 *  1. a tab on the daemon (a Claude chat on the stream-json stand-in, which
 *     the server keeps a record of and which has the agent tools) in a
 *     group; AS that tab, clave_set_session_view attaches the app with its
 *     API port, and the answer says the page shows "through this server"; an
 *     absolute .html path, an https localhost address and `ports` on an
 *     address that is not localhost are refused; the tool's description
 *     starts with "Show me the app here";
 *  2. the Mac attaches; the tab's row carries the page glyph; a click shows
 *     a guest on a `persist:view-server-` partition, no "Open in browser",
 *     and the address line reads the app's own `/login`, where the app sent
 *     it by an absolute address built from the Host it received;
 *  3. in the guest, the sign-in is accepted by origin, and the home page's
 *     checked POST, WebSocket, event stream, second port, worker and service
 *     worker all answer as the signed-in user; the three cookies are kept;
 *     the app saw only its own Host and refused no sign-in;
 *  4. an absolute link of the app's own stays in the pane and Back returns
 *     home; the pane's Reload keeps the session;
 *  5. who may reach what: a fetch from the page to the unattached console
 *     never reaches it and a top navigation there shows the refusal page;
 *     the opaque and sandboxed frames of `/stranger` reach nothing; the
 *     proxy refuses this process (403); the ordinary profile has no proxy;
 *  6. the group: a group terminal declaring the API's page as the group's
 *     view shows that page on the same partition; the view taken off, the
 *     group shows its sessions again;
 *  7. the Mac's app restarted on its profile folder: the page shows signed
 *     in, its local storage kept;
 *  8. the page taken off the tab: the glyph goes, and the server refuses a
 *     hold on the app's port;
 *  9. attached again, the daemon stopped while the app still answers: the
 *     pane says the server cannot be reached and never shows the page; the
 *     daemon back on its port and data folder: the page shows again, signed in.
 *
 * Fails if: the guest is on the ordinary profile (it would reach the Mac's
 * own localhost), the road rewrites the address, a cookie or the Origin (the
 * sign-in, the checked POST or the socket is refused), a stream or a socket
 * is buffered or dropped, a frame of another site inside the server's page
 * reaches the server's loopback, the proxy answers a stranger, a port no
 * page names is carried, the profile is not kept across a restart, or the
 * page is shown from somewhere other than the server.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import path from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
import {
  fleetWorld,
  connectMac,
  owned,
  request,
  showServer,
  step
} from './fixtures/fleet-world.mjs'
import { startPageApp } from './fixtures/page-app.mjs'
import { REPO, fixturePath, freePorts, until } from './harness.mjs'

/** An MCP client that also lists the tools, with a tab's own token. */
function agentClient(url, token) {
  let mcpSessionId = null
  let nextId = 1
  const post = async (body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        ...(mcpSessionId ? { 'mcp-session-id': mcpSessionId } : {})
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000)
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) mcpSessionId = sid
    const text = await res.text()
    const payloads =
      text.startsWith('event:') || text.includes('\ndata:') || text.startsWith('data:')
        ? text
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
        : [text]
    const parsed = payloads.filter(Boolean).map((p) => JSON.parse(p))
    return parsed[parsed.length - 1] ?? null
  }
  return {
    async init() {
      await post({
        jsonrpc: '2.0',
        id: nextId++,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'clave-e2e', version: '0.0.0' }
        }
      })
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    },
    list: async () => (await post({ jsonrpc: '2.0', id: nextId++, method: 'tools/list' }))?.result,
    call: (name, args) =>
      post({
        jsonrpc: '2.0',
        id: nextId++,
        method: 'tools/call',
        params: { name, arguments: args }
      })
  }
}
const errored = (rpc) => rpc?.error !== undefined || rpc?.result?.isError === true
const textOf = (rpc) =>
  rpc?.error?.message ?? rpc?.result?.content?.find((c) => c.type === 'text')?.text ?? ''
const payloadOf = (rpc) => {
  try {
    return JSON.parse(textOf(rpc))
  } catch {
    return null
  }
}

/** The tab's agent endpoint and token, off the config the daemon wrote for it. */
function agentOf(server, sessionId) {
  const file = path.join(server.dataDir, 'mcp-configs', `${sessionId}.json`)
  if (!existsSync(file)) return null
  const clave = JSON.parse(readFileSync(file, 'utf8')).mcpServers?.clave
  const token = clave?.headers?.Authorization?.replace(/^Bearer /, '')
  return clave?.url && token ? { url: clave.url, token } : null
}

/** A plain server nobody attaches: it counts what reaches it. */
async function startConsole() {
  let hits = 0
  const server = createServer((_req, res) => {
    hits += 1
    res.writeHead(200, { 'content-type': 'text/plain' }).end('console')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: server.address().port,
    hits: () => hits,
    close: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

/** Run `js` in the view guest whose address starts with `prefix`; null when none. */
const inGuest = (mac, prefix, js) =>
  mac.app
    .evaluate(
      async ({ webContents }, { prefix, js }) => {
        const guest = webContents
          .getAllWebContents()
          .find(
            (w) => w.getType() === 'webview' && !w.isDestroyed() && w.getURL().startsWith(prefix)
          )
        if (!guest) return null
        return guest.executeJavaScript(js, true)
      },
      { prefix, js }
    )
    .catch(() => null)

/** The text of one element of the guest, or null. */
const textIn = (mac, prefix, id) =>
  inGuest(mac, prefix, `document.getElementById(${JSON.stringify(id)})?.textContent ?? null`)

/** Drive the guest from main: its address, its frames, a load. */
const guestCall = (mac, prefix, action, arg) =>
  mac.app
    .evaluate(
      async ({ webContents }, { prefix, action, arg }) => {
        const guest = webContents
          .getAllWebContents()
          .find(
            (w) => w.getType() === 'webview' && !w.isDestroyed() && w.getURL().startsWith(prefix)
          )
        if (!guest) return null
        if (action === 'url') return guest.getURL()
        if (action === 'frames') return guest.mainFrame.frames.length
        if (action === 'load') {
          await guest.loadURL(arg).catch(() => undefined)
          return guest.getURL()
        }
        return null
      },
      { prefix, action, arg }
    )
    .catch(() => null)

const proxyOf = (mac, partition) =>
  mac.app.evaluate(
    ({ session }, partition) =>
      session.fromPartition(partition).resolveProxy('http://localhost:1/'),
    partition
  )

const wait = (fn, ms = 60_000) => until(fn, { tries: Math.ceil(ms / 250), gapMs: 250 })

export async function run(t) {
  const [appPort, apiPort] = await freePorts(2)
  const app = await startPageApp({ port: appPort, apiPort })
  const consoleServer = await startConsole()
  const world = await fleetWorld('fleet-web-page', {
    count: 1,
    env: { CLAVE_TRANSCRIPTS_ROOT: fixturePath(`fleet-web-page-transcripts-${process.pid}`) }
  })
  const APP = `http://localhost:${appPort}`
  try {
    const [server] = world.servers

    // ── 1. A tab of the server attaches the app, through the server's tools ──
    // A Claude chat on the stream-json stand-in, as the artefacts spec makes
    // one: the server keeps a record of it (a page lives on the record), and
    // it has the agent tools.
    const tab = await step('a tab on the server', async () => {
      await request(server, '/launch-profiles', {
        profile: {
          id: 'web-page-stub',
          name: 'Web page stream stub',
          family: 'claude',
          command: [process.execPath, path.join(REPO, 'tests/e2e/fixtures/claude-stream-stub.mjs')],
          additionalArgs: []
        }
      })
      return request(server, '/sessions/start', {
        cwd: server.root,
        options: { claudeMode: true, launchProfileId: 'chat:claude:web-page-stub' }
      })
    })
    const agentAt = await wait(() => agentOf(server, tab.id), 30_000)
    t.check('the tab has its own agent tools on the server', !!agentAt)
    if (!agentAt) return
    const agent = agentClient(agentAt.url, agentAt.token)
    await agent.init()
    const created = payloadOf(await agent.call('clave_create_group', { name: 'Notes app' }))
    const moved = await agent.call('clave_move_session', {
      sessionId: 'mine',
      groupId: created?.groupId ?? ''
    })
    t.check('the tab sits in a group of the server', !errored(moved), textOf(moved))
    const tools = (await agent.list())?.tools ?? []
    const setView = tools.find((tool) => tool.name === 'clave_set_session_view')
    t.check(
      'the page tool says what it is for, first',
      (setView?.description ?? '').startsWith('"Show me the app here"'),
      setView?.description
    )
    const attach = () =>
      agent.call('clave_set_session_view', {
        sessionId: 'mine',
        url: `${APP}/`,
        ports: [apiPort]
      })
    const attached = await attach()
    t.check(
      'the server attaches its own localhost, shown through this server',
      !errored(attached) && /through this server/.test(payloadOf(attached)?.shown ?? ''),
      textOf(attached)
    )
    const file = await agent.call('clave_set_session_view', {
      sessionId: 'mine',
      url: path.join(server.root, 'report.html')
    })
    t.check(
      'a file on the server is refused, naming the artefact tool',
      errored(file) && /clave_open_artefact/.test(textOf(file)),
      textOf(file)
    )
    const tls = await agent.call('clave_set_session_view', {
      sessionId: 'mine',
      url: `https://localhost:${appPort}/`
    })
    t.check('an https address on its localhost is refused', errored(tls), textOf(tls))
    const elsewhere = await agent.call('clave_set_session_view', {
      sessionId: 'mine',
      url: 'https://dash.example.com/',
      ports: [apiPort]
    })
    t.check(
      'ports on an address that is not localhost are refused',
      errored(elsewhere),
      textOf(elsewhere)
    )
    // The refusals left the page as it was attached.
    const again = await attach()
    t.check('the page is attached again as it was', !errored(again), textOf(again))

    // ── 2. The Mac attaches and shows the page, at the app's own address ──
    let mac = await world.mac('a')
    // Nothing here may reach the system browser: a real browser window on
    // this machine is the person's.
    const keepBrowserShut = (m) =>
      m.app.evaluate(({ shell }) => {
        shell.openExternal = async () => {}
      })
    await keepBrowserShut(mac)
    await connectMac(mac, world.servers, { ui: false })
    const tabKey = owned('session', mac.owners[0].id, tab.id)
    const groupKey = owned('group', mac.owners[0].id, created?.groupId ?? '')
    await showServer(mac, 0)
    const glyph = () => mac.win.locator(`[data-sidebar-item-id="${tabKey}"] .sidebar-tab-view`)
    /** Whether a click at the glyph's centre lands on the glyph. */
    const glyphReachable = () =>
      mac.win
        .evaluate((selector) => {
          const el = document.querySelector(selector)
          if (!el) return false
          const box = el.getBoundingClientRect()
          const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return !!at && (at === el || el.contains(at))
        }, `[data-sidebar-item-id="${tabKey}"] .sidebar-tab-view`)
        .catch(() => false)
    const showPage = async () => {
      try {
        await glyph().waitFor({ state: 'attached', timeout: 60_000 })
      } catch (error) {
        // What the window knows of the tab, for the report.
        const rows = await mac.win.locator(`[data-sidebar-item-id="${tabKey}"]`).count()
        const snapshot = await mac.win
          .evaluate(
            async ({ owner, id }) =>
              (await window.electronAPI.fleetSnapshot(owner)).sessions.find((s) => s.id === id) ??
              null,
            { owner: mac.owners[0].id, id: tabKey }
          )
          .catch((e) => String(e))
        const onServer = await request(server, '/sessions/records').catch((e) => String(e))
        console.error(JSON.stringify({ rows, snapshot, onServer }, null, 1))
        throw error
      }
      // A folded group keeps its rows under its header, where a click lands
      // on the header: unfold it first (a click on a folded group's header).
      if (!(await wait(async () => ((await glyphReachable()) ? true : null), 3_000))) {
        await mac.win.locator(`[data-sidebar-item-id="${groupKey}"] > button`).first().click()
        await wait(async () => ((await glyphReachable()) ? true : null), 15_000)
      }
      await glyph().click()
    }
    await step('the page glyph on the tab', showPage)
    const guestEl = mac.win.locator('webview').first()
    await guestEl.waitFor({ state: 'attached', timeout: 60_000 })
    const partition = await guestEl.getAttribute('partition')
    t.check(
      "the guest runs in the server's own profile",
      /^persist:view-server-[0-9a-f]{16}$/.test(partition ?? ''),
      partition
    )
    // The page menu of the bar (PRDCT-6508) has no Open in browser here.
    await mac.win.locator('[aria-label="Page menu"]').first().click()
    const menuRows = await mac.win
      .locator('[role="menu"][aria-label="Page menu"] [role="menuitem"]')
      .allTextContents()
    await mac.win.keyboard.press('Escape')
    t.check(
      'no Open in browser for the server’s own address',
      menuRows.length > 0 && !menuRows.some((row) => /Open in browser/.test(row)),
      menuRows
    )
    const shownUrl = () =>
      mac.win
        .locator('[data-testid="view-current-url"]')
        .first()
        .textContent({ timeout: 1000 })
        .catch(() => null)
    t.equal(
      'the address line reads the app’s own sign-in page',
      await wait(async () => ((await shownUrl()) === `${APP}/login` ? `${APP}/login` : null)),
      `${APP}/login`
    )

    // ── 3. The app, signed in, in the real browser ──
    t.equal(
      'the sign-in page is in the guest',
      await wait(() => textIn(mac, APP, 'login')),
      'Sign in to Notes'
    )
    await inGuest(mac, APP, `document.getElementById('go').click(), true`)
    const expect = {
      home: 'Notes of ada',
      origin: APP,
      post: 'post ok as ada',
      socket: 'echo hello for ada',
      stream: 'tick 3',
      api: 'api says hello to ada',
      worker: 'worker ok as ada',
      sw: 'service worker ok as ada',
      cookies: '__Host-seal,pref,sid'
    }
    const signedIn = await wait(async () =>
      (await textIn(mac, APP, 'home')) === 'Notes of ada' ? true : null
    )
    if (!signedIn) {
      // Where the guest went instead, and what the app saw: the rest of the
      // spec stands on the sign-in, so it stops here with the picture.
      const guests = await mac.app.evaluate(({ webContents }) =>
        webContents
          .getAllWebContents()
          .filter((w) => w.getType() === 'webview' && !w.isDestroyed())
          .map((w) => ({ url: w.getURL(), title: w.getTitle() }))
      )
      const body = await inGuest(mac, 'http://', `document.body?.innerText ?? ''`)
      t.check('the sign-in lands on the home page', false, {
        guests,
        body,
        seen: { ...app.seen, hosts: [...app.seen.hosts] }
      })
      return
    }
    for (const [id, text] of Object.entries(expect)) {
      const read = await wait(async () => {
        const got = await textIn(mac, APP, id)
        return got === text ? { got } : null
      }, 30_000)
      t.equal(
        `#${id} reads as the app’s own page would`,
        read?.got ?? (await textIn(mac, APP, id)),
        text
      )
    }
    const homeIds = await inGuest(
      mac,
      APP,
      `Object.fromEntries(${JSON.stringify(Object.keys(expect))}.map((id) => [id, document.getElementById(id)?.textContent ?? null]))`
    )
    t.check('the home page, read once whole', homeIds?.home === 'Notes of ada', homeIds)
    t.equal('the app saw only its own Host', [...app.seen.hosts].join(','), `localhost:${appPort}`)
    t.equal('the app refused no sign-in', app.seen.refusedLogins, 0)

    // ── 4. Its own absolute link, Back, and Reload ──
    await inGuest(mac, APP, `document.getElementById('about').click(), true`)
    t.equal(
      'an absolute link of the app’s own stays in the pane',
      await wait(() => textIn(mac, APP, 'about-page')),
      'About Notes'
    )
    await mac.win.locator('[data-testid="view-nav-back"]').first().click()
    t.equal('Back returns home', await wait(() => textIn(mac, APP, 'home')), 'Notes of ada')
    const visits = async () => Number(((await textIn(mac, APP, 'visits')) ?? '').replace(/\D/g, ''))
    const before = await wait(async () => (await visits()) || null)
    await mac.win.locator('[data-testid="view-reload"]').first().click()
    const after = await wait(async () => {
      const n = await visits()
      return n > (before ?? 0) && (await textIn(mac, APP, 'home')) === 'Notes of ada' ? n : null
    })
    t.check('Reload keeps the session, and the page counts one more visit', !!after, {
      before,
      after
    })

    // ── 5. Who may reach what ──
    const CONSOLE = `http://localhost:${consoleServer.port}/`
    const fetched = await inGuest(
      mac,
      APP,
      `fetch(${JSON.stringify(CONSOLE)}).then((r) => 'status ' + r.status, (e) => 'failed')`
    )
    t.check(
      'a fetch from the page to an unattached port does not succeed',
      fetched !== 'status 200',
      fetched
    )
    t.equal('the console was not reached by the fetch', consoleServer.hits(), 0)
    await inGuest(mac, APP, `location.href = ${JSON.stringify(CONSOLE)}, true`)
    const refusal = await wait(async () => {
      const body = await inGuest(mac, CONSOLE.slice(0, -1), `document.body?.innerText ?? ''`)
      return body && /This address is not a page of/.test(body) ? body : null
    })
    t.check('a top navigation to it shows the page that refuses it', !!refusal, refusal)
    t.equal('the console was not reached by the navigation', consoleServer.hits(), 0)
    await guestCall(mac, 'http://localhost:', 'load', `${APP}/stranger`)
    const framed = await wait(async () =>
      (await guestCall(mac, `${APP}/stranger`, 'frames')) >= 2 ? true : null
    )
    t.check('the stranger page and its two frames loaded', !!framed)
    await new Promise((r) => setTimeout(r, 1000))
    t.equal('an opaque and a sandboxed frame reach nothing of the server', app.seen.secret, 0)
    const proxy = await proxyOf(mac, partition)
    const proxyPort = Number(/PROXY 127\.0\.0\.1:(\d+)/.exec(proxy ?? '')?.[1])
    t.check("the server's profile resolves the Mac's proxy", proxyPort > 0, proxy)
    const stranger = await fetch(`http://127.0.0.1:${proxyPort}/`).then(
      (r) => r.status,
      () => 0
    )
    t.equal('the proxy refuses this process, which has no window header', stranger, 403)
    t.equal(
      'the ordinary profile has no proxy',
      (await proxyOf(mac, 'persist:view')).trim(),
      'DIRECT'
    )
    await guestCall(mac, 'http://localhost:', 'load', `${APP}/`)
    t.equal('home again', await wait(() => textIn(mac, APP, 'home')), 'Notes of ada')

    // The person hides the page; the agent, asked to show it once more,
    // attaches the same address: it shows again (PRDCT-6508). No snapshot can
    // tell the same address attached again: the server's event does.
    const pagePanel = mac.win.locator('[data-testid="web-page-panel"]:visible')
    await mac.win.locator('[data-testid="view-close"]:visible').first().click()
    t.check(
      'the X hides the page of a server tab',
      !!(await wait(async () => ((await pagePanel.count()) === 0 ? true : null), 10_000))
    )
    const shownAgain = await attach()
    t.check('the agent attaches the same address again', !errored(shownAgain), textOf(shownAgain))
    t.check(
      'and the hidden page shows again beside the tab',
      !!(await wait(async () => ((await pagePanel.count()) > 0 ? true : null), 15_000))
    )
    t.equal('at home, still signed in', await wait(() => textIn(mac, APP, 'home')), 'Notes of ada')

    // ── 6. The group's page, through the server's tools ──
    const API_PAGE = `http://localhost:${apiPort}/page`
    const terminal = await agent.call('clave_add_group_terminal', {
      groupId: 'mine',
      command: 'sleep 600',
      serverUrl: API_PAGE,
      groupView: true
    })
    t.check(
      'a group terminal declares the API’s page as the group’s view',
      !errored(terminal),
      textOf(terminal)
    )
    const groupHeader = mac.win.locator(`[data-sidebar-item-id="${groupKey}"] > button`).first()
    await groupHeader.waitFor({ state: 'attached', timeout: 30_000 })
    // One click, then time for the page: a click on the header of a group
    // already showing its view folds the group, so a click every quarter of
    // a second folds it on a slow machine. Another click only when the first
    // came before the window knew the view (it then showed the sessions).
    const apiPageShown = async () =>
      (await textIn(mac, `http://localhost:${apiPort}`, 'api-page')) ? true : null
    let groupShown = null
    for (let round = 0; round < 6 && !groupShown; round++) {
      await groupHeader.click().catch(() => undefined)
      groupShown = await wait(apiPageShown, 10_000)
    }
    t.check('a click on the group shows the API’s page', !!groupShown)
    const groupPartition = await mac.win
      .locator(`webview[src^="http://localhost:${apiPort}"]`)
      .first()
      .getAttribute('partition', { timeout: 5000 })
      .catch(() => null)
    t.equal('on the same server partition', groupPartition, partition)
    const cleared = await agent.call('clave_set_group_view', { groupId: 'mine', url: null })
    t.check('the group’s view taken off', !errored(cleared), textOf(cleared))
    const mosaic = await wait(async () =>
      (await mac.win.locator(`webview[src^="http://localhost:${apiPort}"]`).count()) === 0
        ? true
        : null
    )
    t.check('the group shows its sessions again', !!mosaic)

    // ── 7. The Mac's app restarted: still signed in, its storage kept ──
    const visitsBefore = await (async () => {
      await showPage()
      return wait(async () => (await visits()) || null)
    })()
    const dir = mac.dir
    await step('the Mac quits', () => mac.close())
    mac = await step('the Mac starts again on its profile folder', () =>
      world.mac('a', { reuse: dir })
    )
    await keepBrowserShut(mac)
    mac.owners = await mac.win.evaluate(() => window.electronAPI.fleetList())
    await wait(async () => {
      try {
        return !!(await mac.win.evaluate(
          (id) => window.electronAPI.fleetSnapshot(id),
          mac.owners[0].id
        ))
      } catch {
        return false
      }
    })
    await showServer(mac, 0)
    await step('the page glyph after the restart', showPage)
    t.equal(
      'after a restart the page shows signed in, with no sign-in asked',
      await wait(() => textIn(mac, APP, 'home')),
      'Notes of ada'
    )
    const visitsAfter = await wait(async () => {
      const n = await visits()
      return n > (visitsBefore ?? 0) ? n : null
    })
    t.check('its local storage survived', !!visitsAfter, { visitsBefore, visitsAfter })

    // ── 8. Detached: the glyph goes, the port is refused ──
    const detached = await agent.call('clave_set_session_view', { sessionId: 'mine', url: null })
    t.check('the page taken off the tab', !errored(detached), textOf(detached))
    t.check(
      'the glyph is gone from the row',
      !!(await wait(async () => ((await glyph().count()) === 0 ? true : null)))
    )
    const held = await fetch(`${server.url}/loopback/hold`, {
      method: 'POST',
      headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ port: appPort })
    })
    const heldBody = await held.text()
    t.check(
      'the server refuses a hold on the app’s port',
      held.status !== 200 && /LoopbackForwardRefused/.test(heldBody),
      { status: held.status, body: heldBody }
    )

    // ── 9. The daemon away while the app still answers, then back ──
    const reattached = await attach()
    t.check('the page attached again', !errored(reattached), textOf(reattached))
    await step('the page glyph again', showPage)
    t.equal('the page shows again', await wait(() => textIn(mac, APP, 'home')), 'Notes of ada')
    await step('the server stops', () => server.stop())
    await guestCall(mac, 'http://localhost:', 'load', `${APP}/`)
    const away = await wait(async () => {
      const body = (await inGuest(mac, 'http://localhost:', `document.body?.innerText ?? ''`)) ?? ''
      const notice = await mac.win
        .locator('[data-testid="view-notice"]')
        .first()
        .innerText({ timeout: 500 })
        .catch(() => '')
      const said = `${body}\n${notice}`
      return /cannot reach|not responding/i.test(said) ? said : null
    })
    t.check('the pane says the server cannot be reached', !!away, away)
    t.check(
      'and never shows the page while the server is away',
      (await textIn(mac, APP, 'home')) !== 'Notes of ada'
    )
    await step('the server starts again', () => world.restart(0))
    const back = await wait(async () => {
      if ((await textIn(mac, APP, 'home')) === 'Notes of ada') return true
      // The away page reloads itself every three seconds; a pane on its
      // notice comes back on its next probe.
      return null
    }, 120_000)
    t.check('the server back, the page shows again, still signed in', !!back, {
      url: await guestCall(mac, 'http://localhost:', 'url'),
      notice: await mac.win
        .locator('[data-testid="view-notice"]')
        .first()
        .innerText({ timeout: 500 })
        .catch(() => null)
    })
    assert.deepEqual(mac.errors, [])
  } finally {
    await world.close()
    await consoleServer.close()
    await app.close()
  }
}
