/**
 * A chat's effort, model and permissions on a Clave server (PRDCT-5505,
 * Valentin's report #423). One daemon, one Mac; the chats run the real
 * Claude chat adapter on the daemon over a local stand-in
 * (`fixtures/claude-settings-stub.mjs`, claude-family launch profiles posted
 * to `/launch-profiles`) that answers the settings requests as Claude Code
 * 2.1.333 does: any effort acknowledged, only Low, Medium and High applied,
 * a model whose name says `refused` refused. Four scenarios:
 *
 * - B1: a chat started on a profile that names its own `--effort low` starts
 *   on it although High was picked last in another chat, and the Mac shows
 *   Low on its effort chip.
 * - B2: an effort the session acknowledged without applying (Max) and a model
 *   it refused never become the next chat's default; a model it took does,
 *   and the next chat starts on it at the effort last applied.
 * - B3: a Claude chat launched on the server from the Mac's own launcher runs
 *   in the server's permission default (Accept edits, seeded in the server's
 *   preferences), never in the rung set on this Mac (Plan).
 * - B4: a view that opens a chat after more than a page of its history
 *   followed its effort and its permission mode names both.
 *
 * Fails if: chat 2's CLI ends its argv on another effort than its profile's,
 * or its chip names another level (the last pick appended after the profile's
 * own flag, #423); the server's preferences remember Max or the refused
 * model, or not the model the session took, or chat 3 starts on another
 * effort or model (a pick remembered at its write); the chat launched from
 * the Mac carries `plan` or no `--permission-mode acceptEdits` (the Mac's rung
 * sent to the server); the late view's chip names the model's own default
 * level or no permission mode (a late view told the model alone).
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { REPO } from './harness.mjs'
import {
  clickReady,
  connectMac,
  eventually,
  fleetWorld,
  owned,
  request,
  showServer
} from './fixtures/fleet-world.mjs'

const STUB = path.join(REPO, 'tests/e2e/fixtures/claude-settings-stub.mjs')
const MODES = [
  { id: 'default', label: 'Manual' },
  { id: 'acceptEdits', label: 'Accept edits' },
  { id: 'plan', label: 'Plan' }
]

const lines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []
/** The value after the LAST occurrence of a flag, the one the CLI reads. */
const lastOf = (argv, flag) => {
  const at = argv.lastIndexOf(flag)
  return at < 0 ? undefined : argv[at + 1]
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** Whether `fn` comes true within `ms`, read every 100 ms; never throws. */
async function within(ms, fn) {
  const deadline = Date.now() + ms
  for (;;) {
    try {
      if (await fn()) return true
    } catch {
      // Not there yet.
    }
    if (Date.now() >= deadline) return false
    await pause(100)
  }
}

export async function run(t) {
  const world = await fleetWorld('chat-settings', {
    count: 1,
    // The server's own default rung, there before it starts (B3).
    preferences: { harnessSettings: { claude: { permissionDefault: 'acceptEdits' } } },
    // The server's usage reads stay off the network while the launcher is
    // open (B3), and the stand-in reads no effort nor model the runner's own
    // environment might name.
    env: { CLAVE_E2E_USAGE_OFFLINE: '1', CLAUDE_CODE_EFFORT_LEVEL: '', ANTHROPIC_MODEL: '' }
  })
  try {
    const [server] = world.servers
    const processes = () => lines(path.join(server.root, 'claude-settings-stub-processes.jsonl'))
    const inputs = () => lines(path.join(server.root, 'claude-settings-stub-input.jsonl'))
    const preferences = () => {
      try {
        return JSON.parse(readFileSync(path.join(server.dataDir, 'preferences.json'), 'utf8'))
      } catch {
        return {}
      }
    }
    /** The stand-in process a chat runs, by the conversation its record names; null if none. */
    const processOf = async (id) => {
      let found = null
      await within(15_000, async () => {
        const records = await request(server, '/sessions/records')
        const conversation = records.find((r) => r.id === id)?.claudeSessionId
        found =
          (conversation &&
            processes().find((p) => lastOf(p.argv, '--session-id') === conversation)) ||
          null
        return found
      })
      return found
    }
    const write = (id, input) => request(server, '/sessions/write', { id, input })
    const startChat = (profile) =>
      request(server, '/sessions/start', {
        cwd: server.root,
        options: { claudeMode: true, launchProfileId: `chat:claude:${profile}` }
      })
    const history = async (id) =>
      (await request(server, `/sessions/history?id=${encodeURIComponent(id)}`)).items.map(
        (item) => item.event
      )

    for (const profile of [
      { id: 'settings-plain', name: 'Settings stand-in', additionalArgs: [] },
      {
        id: 'settings-low',
        name: 'Settings stand-in, low effort',
        additionalArgs: ['--effort', 'low']
      }
    ])
      await request(server, '/launch-profiles', {
        profile: { ...profile, family: 'claude', command: [process.execPath, STUB] }
      })
    // The server's Claude chat is the stand-in's (B3): its chat form is what
    // the Mac's launcher starts there in the Chat mode.
    await request(server, '/launch-profiles/global', {
      family: 'claude',
      profileId: 'settings-plain'
    })

    // B4's chat says its effort and its mode, then more than a page of
    // history, before any window is open on it.
    const echo = await request(server, '/sessions/start', {
      cwd: server.root,
      options: { claudeMode: true, launchProfileId: 'dev-echo-adapter' }
    })
    await server.fixture.evaluate(
      ({ id, events }) => {
        for (const event of events) globalThis.__claveE2E.echo.inject(id, { kind: 'event', event })
      },
      {
        id: echo.id,
        events: [
          { type: 'effort', effort: 'high' },
          { type: 'permission_mode', mode: 'acceptEdits', modes: MODES },
          ...Array.from({ length: 150 }, (_, n) => [
            { type: 'user_message', text: `question ${n}` },
            { type: 'assistant_text', delta: `answer ${n}`, final: true }
          ]).flat()
        ]
      }
    )
    const newest = await request(server, `/sessions/history?id=${encodeURIComponent(echo.id)}`)
    assert.ok(
      newest.before !== null &&
        !newest.items.some((i) => i.event.type === 'effort' || i.event.type === 'permission_mode'),
      'the newest page of the echo chat holds neither its effort nor its mode'
    )

    // ── B1: the effort a new chat starts on ──
    const chat1 = await startChat('settings-plain')
    assert.ok(await processOf(chat1.id), 'chat 1’s stand-in CLI started')
    await write(chat1.id, { type: 'set_effort', effort: 'high' })
    await eventually(
      () => preferences().chatEfforts?.['claude-chat'] === 'high',
      'the server remembers High once chat 1 runs at it'
    )
    const chat2 = await startChat('settings-low')
    const launch2 = await processOf(chat2.id)

    const mac = await world.mac('settings')
    await connectMac(mac, world.servers, { ui: false })
    const owner = mac.owners[0].id
    const key = (id) => owned('session', owner, id)
    const { win } = mac
    await showServer(mac, 0)
    const open = async (id) => {
      await clickReady(win.locator(`[data-sidebar-item-id="${key(id)}"]`))
      const chat = win.locator(`[data-session-id="${key(id)}"] [data-testid="chat-view"]`)
      await chat.waitFor()
      return chat
    }
    const effortChip = (chat) => chat.getByRole('button', { name: 'Reasoning effort', exact: true })
    const modeChip = (chat) => chat.getByRole('button', { name: 'Permission mode', exact: true })
    const said = async (chip) =>
      (await chip.count()) ? (await chip.first().innerText()).trim() : null
    const shown2 = await open(chat2.id)
    const lowShown = await within(15_000, async () => (await said(effortChip(shown2))) === 'Low')
    t.check(
      'B1: a new chat starts on its profile’s own effort, not the one last picked, and the Mac’s chip names it',
      launch2 !== null && lastOf(launch2.argv, '--effort') === 'low' && lowShown,
      { argv: launch2?.argv ?? null, chip: await said(effortChip(shown2)) }
    )

    // ── B2: the default after a pick the session did not take ──
    const pid1 = (await processOf(chat1.id))?.pid
    await write(chat1.id, { type: 'set_effort', effort: 'max' })
    await write(chat1.id, { type: 'set_model', model: 'claude-refused-1' })
    await eventually(
      async () =>
        (await history(chat1.id)).some(
          (e) => e.type === 'error' && /model not available/.test(e.message)
        ),
      'chat 1 says the CLI refused the model'
    )
    await eventually(() => {
      const asked = inputs().filter((i) => i.pid === pid1 && i.frame.type === 'control_request')
      const max = asked.findIndex(
        (i) =>
          i.frame.request?.subtype === 'apply_flag_settings' &&
          i.frame.request.settings?.effortLevel === 'max'
      )
      return (
        max >= 0 && asked.slice(max + 1).some((i) => i.frame.request?.subtype === 'get_settings')
      )
    }, 'chat 1 read its settings back after the Max pick')
    await pause(3_000)
    const afterRefusals = preferences()
    await write(chat1.id, { type: 'set_model', model: 'claude-opus-5-5' })
    const opusRemembered = await within(
      12_000,
      () => preferences().chatModels?.['claude-chat'] === 'claude-opus-5-5'
    )
    const chat3 = await startChat('settings-plain')
    const launch3 = await processOf(chat3.id)
    t.check(
      'B2: a pick the session acknowledged without applying, or refused, never becomes the next chat’s default; one it took does',
      afterRefusals.chatEfforts?.['claude-chat'] === 'high' &&
        afterRefusals.chatModels?.['claude-chat'] !== 'claude-refused-1' &&
        opusRemembered &&
        launch3 !== null &&
        lastOf(launch3.argv, '--effort') === 'high' &&
        lastOf(launch3.argv, '--model') === 'claude-opus-5-5',
      {
        afterRefusals: {
          chatEfforts: afterRefusals.chatEfforts ?? null,
          chatModels: afterRefusals.chatModels ?? null
        },
        chatModels: preferences().chatModels ?? null,
        argv: launch3?.argv ?? null
      }
    )

    // ── B3: a desktop launch on a server keeps the server's permissions ──
    /** Set this Mac's launch settings from the window and wait until the
     *  window heard the change, so its launcher reads it. */
    const setHere = (patch) =>
      win.evaluate(
        (patch) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('no change heard')), 10_000)
            const off = window.electronAPI.onLaunchSettingsChanged((next) => {
              clearTimeout(timer)
              if (typeof off === 'function') off()
              resolve(next)
            })
            window.electronAPI.launchSettingsSet(patch).catch(reject)
          }),
        patch
      )
    assert.equal((await setHere({ interactionMode: 'chat' })).interactionMode, 'chat')
    assert.equal(
      (await setHere({ harnesses: { claude: { permissionDefault: 'plan' } } })).harnesses?.claude
        ?.permissionDefault,
      'plan',
      'this Mac’s own rung is Plan'
    )
    const known = new Set((await request(server, '/sessions')).map((s) => s.id))
    await clickReady(win.locator('.launcher-caret'))
    await win.locator(`[data-launch-source="${owner}"]`).waitFor()
    await clickReady(win.locator('[data-harness-row="claude"]').first())
    let launched
    await eventually(async () => {
      launched = (await request(server, '/sessions')).find((s) => !known.has(s.id))
      return !!launched
    }, 'the launch from the Mac started a session on the server')
    const record = (await request(server, '/sessions/records')).find((r) => r.id === launched.id)
    const launch4 = await processOf(launched.id)
    t.check(
      'B3: a Claude chat launched on a server from the Mac runs in the server’s permission default, not the Mac’s rung',
      record?.launchProfileId === 'chat:claude:settings-plain' &&
        launch4 !== null &&
        lastOf(launch4.argv, '--permission-mode') === 'acceptEdits' &&
        !launch4.argv.includes('plan'),
      { launchProfileId: record?.launchProfileId ?? null, argv: launch4?.argv ?? null }
    )

    // ── B4: a view opened late learns the effort and the mode ──
    const late = await open(echo.id)
    const named = await within(
      15_000,
      async () =>
        (await said(effortChip(late))) === 'High' && (await said(modeChip(late))) === 'Accept edits'
    )
    t.check(
      'B4: a view opened late on a long chat names its effort and its permission mode',
      named,
      {
        effort: await said(effortChip(late)),
        mode: await said(modeChip(late))
      }
    )
    assert.deepEqual(mac.errors, [])
  } finally {
    await world.close()
  }
}
