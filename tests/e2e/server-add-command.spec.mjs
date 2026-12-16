/**
 * `clave server add|list|rm` saves a remote server in the running app
 * (PRDCT-6217).
 *
 * The command cannot seal a token with the app's OS encryption, so it drops
 * a request into the app's inbox (`<userData>/server-inbox/`); the running
 * app saves it through its own registry and answers. This spec runs the real
 * script against a real app on its own user-data folder, with a second
 * server started the way the fleet specs start one, the token on stdin.
 *
 * Fails if: the command does not report the server the app saved, the app's
 * window does not show it without a reload, its workspaces cannot be read
 * through it, `server list` shows a token, or `server rm` leaves it saved.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { REPO, until } from './harness.mjs'
import { fleetWorld, eventually, request } from './fixtures/fleet-world.mjs'

const NAME = 'Test machine'

/** The command as a person runs it: the token on stdin, never an argument. */
function clave(args, input = '') {
  const child = spawnSync(process.execPath, [path.join(REPO, 'scripts/clave.mjs'), ...args], {
    input,
    encoding: 'utf8',
    timeout: 45_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME }
  })
  return { code: child.status, stdout: child.stdout ?? '', stderr: child.stderr ?? '' }
}

export async function run(t) {
  const world = await fleetWorld('server-add-command', { count: 1 })
  try {
    const [server] = world.servers
    const mac = await world.mac('a')
    const { win } = mac
    assert.deepEqual(await win.evaluate(() => window.electronAPI.fleetList()), [])

    const added = clave(
      ['server', 'add', NAME, '--url', server.url, '--data-dir', mac.dir, '--json'],
      server.token
    )
    assert.equal(added.code, 0, `server add exits 0: ${added.stderr}`)
    assert.ok(!(added.stdout + added.stderr).includes(server.token), 'no token in the streams')
    const answer = JSON.parse(added.stdout)
    assert.equal(answer.ok, true)
    assert.equal(answer.queued, false, 'the running app took the request')
    assert.equal(answer.created, true)
    assert.deepEqual(answer.app, { dataDir: mac.dir, running: true })
    assert.equal(answer.server.name, NAME)
    assert.equal(answer.server.url, new URL(server.url).origin)
    assert.equal(answer.server.enabled, true)
    t.check('server add with the token on stdin: the running app saves it (created)', true)

    let saved
    await eventually(async () => {
      saved = (await win.evaluate(() => window.electronAPI.fleetList())).find(
        (s) => s.name === NAME
      )
      return !!saved
    }, 'the window lists the server without a reload')
    assert.equal(saved.id, answer.server.id)
    assert.ok(!('token' in saved))
    t.check('the window lists the new server, with no reload', true)

    // The server's own workspace, read through the saved connection the way
    // `scripts/try.mjs` reads a trial server's.
    await request(server, '/workspaces/add', { rootDir: server.root })
    // The server keeps a folder by its real path (/tmp is /private/tmp on a Mac).
    const root = realpathSync(server.root)
    let last = null
    const readable = await until(
      async () => {
        try {
          last = await win.evaluate(
            (id) => window.electronAPI.fleetWorkspaces(id),
            answer.server.id
          )
          return Array.isArray(last) && last.some((w) => realpathSync(w.rootDir) === root)
        } catch (error) {
          last = String(error?.message ?? error)
          return false
        }
      },
      { tries: 300, gapMs: 100 }
    )
    assert.ok(
      readable,
      `the server’s workspaces are readable through the saved connection (last read: ${JSON.stringify(last)})`
    )
    t.check('its workspaces are readable through the saved connection', true)

    const listed = clave(['server', 'list', '--data-dir', mac.dir, '--json'])
    assert.equal(listed.code, 0, listed.stderr)
    assert.ok(!(listed.stdout + listed.stderr).includes(server.token), 'list prints no token')
    assert.ok(!listed.stdout.includes('credentialRef'))
    const list = JSON.parse(listed.stdout)
    assert.deepEqual(list.servers, [answer.server])
    assert.deepEqual(list.queued, [])
    t.check('server list shows it, never its token', true)

    const removed = clave(['server', 'rm', NAME, '--data-dir', mac.dir, '--json'])
    assert.equal(removed.code, 0, removed.stderr)
    const gone = JSON.parse(removed.stdout)
    assert.equal(gone.queued, false)
    assert.equal(gone.server.id, answer.server.id)
    await eventually(
      async () =>
        !(await win.evaluate(() => window.electronAPI.fleetList())).some((s) => s.name === NAME),
      'server rm takes it out of the window'
    )
    t.check('server rm takes it out of the app', true)
  } finally {
    await world.close()
  }
}
