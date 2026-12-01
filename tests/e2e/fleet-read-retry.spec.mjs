/**
 * A window whose read of a Clave server's tabs fails reads them again by
 * itself (PRDCT-5504, Valentin's report #423). On the fleet harness: one
 * standalone server, the window connected through the forwarding observer,
 * which then answers the window's read of the server's tabs (`GET
 * /sessions`, the route `sessions.list()` takes, seen on the connect) with a
 * 503 of its own while the server stays up. A tab is started on the server
 * by another client: its event prompts the window to read, and that read is
 * refused. The refusals stop once a second has passed without one, and
 * nothing more is sent to the server, so no event of its own prompts
 * another read.
 *
 * Fails if: the tab never shows in the window's sidebar (the failed read
 * dropped, nothing reading the server again until its next event, what
 * #423 reported: a quiet server's tab started from the phone stayed missing),
 * or the read that brought it came after a write the window made to the
 * server since the last refusal, so it was not the window's own.
 */
import assert from 'node:assert/strict'
import {
  connectMac,
  eventually,
  fleetWorld,
  owned,
  request,
  showServer
} from './fixtures/fleet-world.mjs'

/** The window's read of a server's tabs, `sessions.list()` on the wire. */
const readsTabs = (method, pathname) => method === 'GET' && pathname === '/sessions'
const READS = new Set(['GET', 'HEAD'])
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function run(t) {
  const world = await fleetWorld('read-retry', { count: 1 })
  try {
    const [server] = world.servers
    const [observer] = await world.observeFiles()
    const mac = await world.mac('a')
    await connectMac(mac, world.servers, { ui: false })
    const owner = mac.owners[0].id
    await showServer(mac, 0)
    await eventually(
      () => observer.entries.some((e) => readsTabs(e.method, e.path) && e.status === 200),
      'the window reads the server’s tabs on GET /sessions at its connect'
    )
    console.log(
      JSON.stringify({
        connectRoutes: [...new Set(observer.entries.map((e) => `${e.method} ${e.path}`))]
      })
    )

    const refusal = observer.refuseRequests(readsTabs)
    const before = refusal.count
    const started = await request(server, '/sessions/start', {
      cwd: server.root,
      options: { claudeMode: true, launchProfileId: 'dev-echo-adapter' }
    })
    const row = mac.win.locator(`[data-sidebar-item-id="${owned('session', owner, started.id)}"]`)
    // At least one read refused since the start, then a second without one.
    let seen = refusal.count
    let quietSince = Date.now()
    const deadline = Date.now() + 30_000
    while (!(seen > before && Date.now() - quietSince >= 1_000)) {
      assert.ok(
        Date.now() < deadline,
        `the window's read of the server's tabs was refused ${seen - before} time(s) after the start`
      )
      await pause(50)
      if (refusal.count !== seen) {
        seen = refusal.count
        quietSince = Date.now()
      }
    }
    refusal.stop()
    const stoppedAt = Date.now()
    const refused = refusal.count - before
    assert.equal(await row.count(), 0, 'the window has not read the new tab while refused')
    // From here on nothing is sent to the server.
    const shown = await row.waitFor({ timeout: 10_000 }).then(
      () => true,
      () => false
    )
    const shownAfterMs = shown ? Date.now() - stoppedAt : null
    const entries = [...observer.entries]
    const lastRefusal = entries.findLastIndex(
      (e) => readsTabs(e.method, e.path) && e.status === 503
    )
    const read = entries.findIndex(
      (e, index) => index > lastRefusal && readsTabs(e.method, e.path) && e.status === 200
    )
    const between = read < 0 ? entries.slice(lastRefusal + 1) : entries.slice(lastRefusal + 1, read)
    const writes = between.filter((e) => !READS.has(e.method))
    const observed = {
      shown,
      shownAfterMs,
      refused,
      lastRefusal,
      read,
      between: between.map((e) => `${e.method} ${e.path} ${e.status}`)
    }
    console.log(JSON.stringify({ readRetry: observed }))
    t.check(
      "a read of the server's tabs that failed is read again by itself, and the tab started meanwhile shows",
      shown && lastRefusal >= 0 && read > lastRefusal && writes.length === 0,
      observed
    )
    assert.deepEqual(mac.errors, [])
  } finally {
    await world.close()
  }
}
