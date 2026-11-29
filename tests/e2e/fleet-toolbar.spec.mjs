/**
 * A toolbar button runs on the server of the workspace it comes from
 * (PRDCT-5370), on the fleet harness: one standalone server, a Mac, and a
 * second Mac late in the run.
 *
 * The Mac's own button runs on the Mac. With the server's workspace shown, a
 * click on its button starts the shell ON THE SERVER: the command runs in the
 * server's environment, the session is the server's (in its snapshot, linked
 * to the button), and it is no row of the server's shared sidebar. Closing
 * the popover ends it there. A plain button gives each window its own
 * terminal, and one window closing its popover leaves the other's running. A
 * persistent button's terminal outlives the popover and a reload of the
 * window, and is the one terminal of that button whichever Mac clicks it. A
 * persistent terminal whose shell exits is ended, and the next click starts
 * a fresh one. A server button whose page is the server's own loopback is a
 * plain button there, and no server button opens the server's loopback on
 * this Mac. After the server restarts, the click starts a live terminal, and
 * the record of the one that died with the server is gone.
 *
 * Fails if any of those does not hold: a server's button runs on the Mac, a
 * terminal is drawn as a row, closing leaves it running, windows share or end
 * each other's plain terminal, a reload or a second Mac starts a second
 * persistent terminal, an exited or dead terminal is attached or lingers, or
 * this Mac opens a page of the server's loopback.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fleetWorld, connectMac, eventually, owned, step } from './fixtures/fleet-world.mjs'
import { fixturePath, seedTrustedRoots, seedWorkspaces, waitForBoot } from './harness.mjs'

// Set on the server's process alone: a shell that prints it runs there.
const PROBE = 'CLAVE_TOOLBAR_PROBE=server-side'
// The folder the buttons run in carries "clave-e2e", so a terminal that
// wrongly starts on the Mac is a tmux session the harness's sweep removes.
const FOLDER = 'clave-e2e-toolbar'
const SERVER_ONCE = 'env > server-button-env; sleep 3600'
const SERVER_KEPT = 'echo persistent-toolbar; sleep 3600'
// Each returns to the prompt and leaves a mark once it ran, so an `exit`
// typed after the mark ends the shell after its command, never before it.
const SERVER_EXITS = 'echo persistent > persistent-exits-ran'
const PLAIN_EXITS = 'echo plain > plain-exits-ran'
const LOOPBACK_PAGE = 'echo serving-loopback; sleep 3600'
const REACHABLE_URL = 'http://192.0.2.1:45999'
const REACHABLE_PAGE = 'echo Local: http://localhost:45999/; sleep 3600'
const MAC_ONCE = 'env > mac-button-env'

function writeToolbar(root, name, terminals) {
  mkdirSync(path.join(root, FOLDER), { recursive: true })
  const dir = path.join(root, '.clave', 'workspaces')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'default.clave')
  writeFileSync(
    file,
    JSON.stringify({
      $schema: 'clave/1.0',
      groups: [{ name, cwd: FOLDER, toolbar: true, sessions: [], terminals }]
    })
  )
  return file
}
const button = (win, title) => win.locator(`[data-toolbar-row] button[title="${title}"]`)
const row = (win, id) => win.locator(`[data-sidebar-item-id="${id}"]`)
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '')
const rawId = (id) => decodeURIComponent(id.split(':').pop())
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function switchTo(win, id) {
  const item = win.locator(`[data-workspace-id="${id}"]`)
  await eventually(async () => {
    if (!(await item.count())) {
      await win.getByLabel('Switch workspace', { exact: true }).click()
      await item.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => {})
    }
    if (!(await item.count())) {
      await win.keyboard.press('Escape')
      return false
    }
    if (
      (await item.getAttribute('data-selected', { timeout: 2_000 }).catch(() => null)) === 'true'
    ) {
      await win.keyboard.press('Escape')
      return true
    }
    await item.click({ timeout: 3_000 }).catch(() => {})
    return false
  }, `the window shows workspace ${id}`)
}

/** The server's toolbar terminals as its snapshot lists them, its sessions
 *  (exited ones included) and what its layout draws. */
async function serverToolbar(win, owner) {
  // A read that meets the window reconnecting ("Server discovery was
  // cancelled") is read again: the restart step reconnects twice.
  let snapshot
  for (let attempt = 1; ; attempt++) {
    try {
      snapshot = await win.evaluate((o) => window.electronAPI.fleetSnapshot(o), owner)
      break
    } catch (error) {
      if (attempt >= 40) throw error
      await pause(250)
    }
  }
  const terminals = snapshot.records.filter((r) => r.link?.kind === 'toolbar')
  const drawn = new Set([
    ...snapshot.layout.displayOrder,
    ...snapshot.layout.groups.flatMap((g) => g.sessionIds)
  ])
  return {
    running: terminals.filter((r) => r.running && r.live),
    all: terminals,
    sessions: snapshot.sessions.map((s) => s.id),
    drawn: terminals.filter((r) => drawn.has(r.id))
  }
}
/** The one new running toolbar terminal a click starts on the server. */
async function startedBy(win, owner, click) {
  const before = new Set((await serverToolbar(win, owner)).all.map((r) => r.id))
  await click()
  let found = null
  await eventually(async () => {
    found = (await serverToolbar(win, owner)).running.find((r) => !before.has(r.id)) ?? null
    return found !== null
  }, 'a new toolbar terminal runs on the server')
  return found
}
/** The pages this Mac was asked to open, recorded instead of opened. */
async function recordOpenedPages(app) {
  await app.evaluate(({ ipcMain }) => {
    globalThis.__toolbarOpened = []
    ipcMain.removeHandler('shell:openExternal')
    ipcMain.handle('shell:openExternal', (_event, url) => {
      globalThis.__toolbarOpened.push(url)
    })
  })
  return () => app.evaluate(() => globalThis.__toolbarOpened)
}

export async function run(t) {
  const world = await fleetWorld('toolbar', {
    count: 1,
    env: { [PROBE.split('=')[0]]: PROBE.split('=')[1] }
  })
  try {
    const [server] = world.servers
    writeToolbar(server.root, 'Server toolbar', [
      { command: SERVER_ONCE, commandMode: 'auto', color: 'yellow', icon: 'fire' },
      {
        command: SERVER_KEPT,
        commandMode: 'auto',
        color: 'blue',
        icon: 'shield',
        persistent: true
      },
      { command: SERVER_EXITS, commandMode: 'auto', color: 'teal', icon: 'eye', persistent: true },
      { command: PLAIN_EXITS, commandMode: 'auto', color: 'red', icon: 'cube' },
      {
        command: LOOPBACK_PAGE,
        commandMode: 'auto',
        color: 'green',
        icon: 'globe',
        serverUrl: 'http://localhost:45998'
      },
      {
        command: REACHABLE_PAGE,
        commandMode: 'auto',
        color: 'purple',
        icon: 'bolt',
        serverUrl: REACHABLE_URL
      }
    ])
    // The Mac's own tree and button, seeded here: world.mac seeds no profile.
    const macDir = fixturePath(`${world.run}-mac-a`)
    const macRoot = fixturePath(`${world.run}-local-a`)
    rmSync(macRoot, { recursive: true, force: true })
    const macProfile = writeToolbar(macRoot, 'Mac toolbar', [
      { command: MAC_ONCE, commandMode: 'auto', color: 'teal', icon: 'bolt' }
    ])
    seedWorkspaces(macDir, {
      workspaces: [
        { id: 'mac-a', name: 'Mac a', rootDir: macRoot, profileFile: macProfile, createdAt: 1 }
      ],
      activeWorkspaceId: 'mac-a',
      fresh: true
    })
    seedTrustedRoots(macDir, [macRoot])
    const mac = await world.mac('a', { reuse: macDir })
    await connectMac(mac, world.servers, { ui: false })
    const owner = mac.owners[0].id
    const { win, app } = mac
    const opened = await recordOpenedPages(app)

    await step('the Mac’s own button runs on the Mac', async () => {
      await button(win, MAC_ONCE).click()
      const macEnv = path.join(macRoot, FOLDER, 'mac-button-env')
      await eventually(async () => read(macEnv).includes('PATH='), 'the Mac button ran')
      assert.ok(!read(macEnv).includes(PROBE), 'not in the server’s environment')
      await button(win, MAC_ONCE).click()
    })
    t.check('the Mac’s own toolbar button runs on the Mac', true)

    const serverWs = await step('the server’s tree becomes a server workspace', async () => {
      const added = await win.evaluate(
        async ({ owner, root, fileKey }) => {
          // Trusted on the server, so its buttons' commands run on a click.
          await window.electronAPI.trustWorkspaceRoot(fileKey)
          return window.electronAPI.fleetAddWorkspace(owner, { rootDir: root })
        },
        { owner, root: server.root, fileKey: owned('file', owner, server.root) }
      )
      await switchTo(win, added.id)
      await button(win, SERVER_ONCE).waitFor()
      return added
    })

    const once = await step('the server’s button runs on the server, drawn nowhere', async () => {
      const started = await startedBy(win, owner, () => button(win, SERVER_ONCE).click())
      const serverEnv = path.join(server.root, FOLDER, 'server-button-env')
      await eventually(
        async () => read(serverEnv).includes(PROBE),
        'it ran in the server’s environment'
      )
      const { drawn } = await serverToolbar(win, owner)
      assert.equal(drawn.length, 0, 'the server’s sidebar does not draw it')
      assert.equal(await row(win, started.id).count(), 0, 'this window draws no row for it')
      return started
    })
    t.check('a server workspace’s toolbar button runs its command on the server', true)
    t.check('its terminal is a row of no sidebar', true)

    await step('closing the popover ends it on the server', async () => {
      await button(win, SERVER_ONCE).click()
      await eventually(
        async () => !(await serverToolbar(win, owner)).sessions.includes(once.id),
        'the server no longer holds it'
      )
    })
    t.check('closing the popover ends the server’s terminal', true)

    await step(
      'two windows: a plain button’s terminal each, one closing leaves the other',
      async () => {
        const [win2] = await Promise.all([
          app.waitForEvent('window'),
          win.evaluate((id) => window.electronAPI.windowOpen(id), serverWs.id)
        ])
        await waitForBoot(win2)
        await button(win2, SERVER_ONCE).waitFor({ timeout: 20_000 })
        const first = await startedBy(win, owner, () => button(win, SERVER_ONCE).click())
        const second = await startedBy(win, owner, () => button(win2, SERVER_ONCE).click())
        assert.notEqual(second.id, first.id, 'window 2 has a terminal of its own')
        await button(win2, SERVER_ONCE).click()
        await eventually(
          async () => !(await serverToolbar(win, owner)).sessions.includes(second.id),
          'window 2’s terminal ended with its popover'
        )
        assert.ok(
          (await serverToolbar(win, owner)).running.some((r) => r.id === first.id),
          'window 1’s terminal still runs'
        )
        await button(win, SERVER_ONCE).click()
        await win2.close()
      }
    )
    t.check('a plain button gives each window its own terminal, ended by its own popover', true)

    const kept = await step('a persistent button’s terminal outlives its popover', async () => {
      const terminal = await startedBy(win, owner, () => button(win, SERVER_KEPT).click())
      await button(win, SERVER_KEPT).click()
      await pause(1_500)
      assert.ok(
        (await serverToolbar(win, owner)).running.some((r) => r.id === terminal.id),
        'still running once the popover closed'
      )
      return terminal
    })

    await step(
      'after a reload, the click attaches to it rather than starting a second',
      async () => {
        await win.reload()
        await waitForBoot(win)
        await switchTo(win, serverWs.id)
        await button(win, SERVER_KEPT).waitFor()
        await button(win, SERVER_KEPT).click()
        // Whatever the click does lands within this time: an attach changes
        // nothing on the server, a second start would add a terminal.
        await pause(2_500)
        const forKey = (await serverToolbar(win, owner)).running.filter(
          (r) => r.link.key === kept.link.key
        )
        assert.deepEqual(
          forKey.map((r) => r.id),
          [kept.id],
          'the same one terminal, and no other'
        )
        await button(win, SERVER_KEPT).click()
      }
    )
    t.check('after a reload, a persistent button attaches to its terminal on the server', true)

    await step('a second Mac’s click attaches to the same persistent terminal', async () => {
      const macB = await world.mac('b')
      try {
        await connectMac(macB, world.servers, { ui: false })
        const ownerB = macB.owners[0].id
        await switchTo(macB.win, owned('workspace', ownerB, rawId(serverWs.id)))
        await button(macB.win, SERVER_KEPT).waitFor({ timeout: 20_000 })
        await button(macB.win, SERVER_KEPT).click()
        await pause(2_500)
        // Every toolbar terminal the server runs, whatever its key: a second
        // Mac naming the button its own way would add one.
        const running = (await serverToolbar(macB.win, ownerB)).running
        assert.deepEqual(
          running.map((r) => rawId(r.id)),
          [rawId(kept.id)],
          'one terminal for the button, the first Mac’s'
        )
        await button(macB.win, SERVER_KEPT).click()
      } finally {
        await macB.close()
      }
    })
    t.check('a persistent button is one terminal on its server, whichever Mac clicks it', true)

    await step('a terminal whose shell exits is never a row, and its server ends it', async () => {
      const exiting = await startedBy(win, owner, () => button(win, PLAIN_EXITS).click())
      const mark = path.join(server.root, FOLDER, 'plain-exits-ran')
      await eventually(async () => read(mark).includes('plain'), 'its command ran')
      await win.evaluate((id) => window.electronAPI.writeSession(id, 'exit\r'), exiting.id)
      // The popover stays open on it: the server lets it go all the same, and
      // no row shows at any look meanwhile.
      let drawn = 0
      await eventually(async () => {
        drawn = Math.max(drawn, await row(win, exiting.id).count())
        return !(await serverToolbar(win, owner)).sessions.includes(exiting.id)
      }, 'the server ended the exited terminal')
      assert.equal(drawn, 0, 'never drawn as a row')
      await button(win, PLAIN_EXITS).click()
    })
    t.check('a toolbar terminal whose shell exits is never a row, and its server ends it', true)

    await step(
      'a persistent terminal whose shell exits is ended, the next click starts anew',
      async () => {
        const exiting = await startedBy(win, owner, () => button(win, SERVER_EXITS).click())
        const mark = path.join(server.root, FOLDER, 'persistent-exits-ran')
        await eventually(async () => read(mark).includes('persistent'), 'its command ran')
        await win.evaluate((id) => window.electronAPI.writeSession(id, 'exit\r'), exiting.id)
        await eventually(
          async () => !(await serverToolbar(win, owner)).sessions.includes(exiting.id),
          'the exited terminal is ended on the server'
        )
        await button(win, SERVER_EXITS).click()
        const fresh = await startedBy(win, owner, () => button(win, SERVER_EXITS).click())
        assert.notEqual(fresh.id, exiting.id, 'a fresh terminal, not the exited one')
        await button(win, SERVER_EXITS).click()
      }
    )
    t.check('an exited persistent terminal is ended, and the next click starts a fresh one', true)

    await step('a server button on the server’s loopback is a plain button there', async () => {
      // Found by its command: a server button is titled by its state instead.
      await startedBy(win, owner, () => button(win, LOOPBACK_PAGE).click())
      await pause(1_500)
      assert.deepEqual(await opened(), [], 'nothing opened on this Mac')
      await button(win, LOOPBACK_PAGE).click()
    })
    t.check('a server button on the server’s loopback runs there as a plain button', true)

    await step('no server button opens the server’s loopback on this Mac', async () => {
      // A page this Mac would reach keeps the server button; its terminal
      // prints the server's loopback, which must not be taken for it.
      const reachable = win.locator(`[data-toolbar-row] button[title*="${REACHABLE_URL}"]`)
      await reachable.waitFor()
      await startedBy(win, owner, () => reachable.click())
      await pause(4_000)
      const pages = await opened()
      assert.ok(
        !pages.some((url) => /localhost|127\.0\.0\.1/.test(url)),
        `no loopback page opened: ${JSON.stringify(pages)}`
      )
      await win.keyboard.press('Escape')
    })
    t.check('a server button never opens the server’s loopback page on this Mac', true)

    await step('after the server restarts, the click starts a live terminal', async () => {
      await world.restart(0)
      await eventually(async () => {
        try {
          await win.evaluate((o) => window.electronAPI.fleetSnapshot(o), owner)
          return true
        } catch {
          return false
        }
      }, 'the Mac reaches the restarted server')
      const afterRestart = await serverToolbar(win, owner)
      assert.ok(
        !afterRestart.all.some((r) => rawId(r.id) === rawId(kept.id)),
        'the record of the terminal that died with the server is gone'
      )
      const fresh = await startedBy(win, owner, () => button(win, SERVER_KEPT).click())
      assert.notEqual(rawId(fresh.id), rawId(kept.id), 'a live terminal, not the dead one')
      await button(win, SERVER_KEPT).click()
    })
    t.check(
      'after a server restart, the dead record is gone and the click starts a live terminal',
      true
    )
  } finally {
    await world.close()
  }
}
