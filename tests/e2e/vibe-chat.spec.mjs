// Mistral Vibe in Clave's chat view (PRDCT-6765), proved on what the agent
// PROCESS received (the stand-in's frames, the terminal's argv) and on the
// record on disk, never on the options a launch was called with. `vibe-acp`
// on the PATH is a shell script that runs the stand-in ACP agent
// (tests/e2e/fixtures/acp-agent.mjs, its Vibe switch, which never calls a
// provider) on a Mac whose Vibe never asks by default (`auto-approve`): the
// case the fail-closed rule exists for. A marker file in the tab's folder
// sets a switch for that tab alone: `.untrusted` a folder Vibe does not
// trust, `.signed-out` a Vibe nobody signed in to. `vibe` is an argv
// recorder for the terminal side, and `VIBE_HOME` is a folder of the run, so
// the spec decides whether Vibe "wrote" a session.
//
// A chat opened on Ask sets the session's `mode` option to `ask` before any
// prompt, never `session/set_mode`, and its record keeps the Vibe session and
// the pick; an approval named by its call's id alone draws its card from the
// earlier `tool_call`; the chat's own control moves it to Accept edits; a
// relaunch loads the session and sets the pick again over a Vibe that came
// back looser; the terminal resumes it (`--resume`, `--approval-policy`) and
// the chat loads it back. Nothing named runs on the person's setting when
// there is one, else on Vibe's own (nothing set); dangerous never sets
// anything stricter; an untrusted folder is said, a signed-out Vibe ends the
// chat with the way to sign in, and Clave's tools ride `session/new`.
//
// The whole list runs once on the in-process server and once on the app's
// own separate server, each on its own user-data folder, root and state.
// tmux is off for the run: a terminal on the shared tmux socket would take
// the server's PATH.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  REPO,
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  separateServerDataDir,
  callMcp,
  mcpHttpClient,
  toolPayload,
  toolErrored,
  until,
  userDataDir,
  fixturePath
} from './harness.mjs'

export const deadlineMs = 9 * 60_000

const AGENT = path.join(REPO, 'tests/e2e/fixtures/acp-agent.mjs')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The policies, the strictest first, as Vibe lists them. */
const LADDER = ['ask', 'accept-edits', 'smart-approve', 'auto-approve']
const SIGNED_OUT =
  'Vibe could not start a session: Sign in to Mistral to continue. Run vibe --setup in a terminal to sign in, then open the chat again.'

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`

const jsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []

/** Every session record in a user-data folder that carries this tab's id. */
function recordsOf(folder, id) {
  const dir = path.join(folder, 'session-records')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')))
    .filter((record) => record.id === id)
}

/** One server mode's world: its user data, its root, the stand-in's state. */
function worldOf(server) {
  const name = `vibe-chat-${server}`
  const DIR = userDataDir(name)
  const ROOT = fixturePath(`${name}-root`)
  const STATE = path.join(ROOT, 'acp-state')
  return {
    server,
    DIR,
    ROOT,
    STATE,
    FRAMES: path.join(STATE, 'frames.jsonl'),
    ARGV: path.join(ROOT, 'vibe-argv.jsonl'),
    VIBE_HOME: path.join(ROOT, 'vibe-home'),
    WS: {
      id: `vibe-chat-${server}-ws`,
      name: 'Vibe',
      rootDir: ROOT,
      profileFile: null,
      createdAt: 1
    }
  }
}

function writeFixtures(w) {
  rmSync(w.DIR, { recursive: true, force: true })
  rmSync(w.ROOT, { recursive: true, force: true })
  mkdirSync(`${w.ROOT}/bin`, { recursive: true })
  mkdirSync(w.VIBE_HOME, { recursive: true })
  for (const folder of [
    'main',
    'setting',
    'nothing',
    'dangerous',
    'untrusted',
    'signed-out',
    'enclave',
    'terminal-mode'
  ])
    mkdirSync(path.join(w.ROOT, folder), { recursive: true })
  writeFileSync(path.join(w.ROOT, 'untrusted', '.untrusted'), '')
  writeFileSync(path.join(w.ROOT, 'untrusted', 'AGENTS.md'), '# Folder instructions\n')
  writeFileSync(path.join(w.ROOT, 'signed-out', '.signed-out'), '')
  seedWorkspaces(w.DIR, { workspaces: [w.WS], activeWorkspaceId: w.WS.id, fresh: true })
  seedTrustedRoots(w.DIR, [w.ROOT])
  writeFileSync(
    `${w.ROOT}/bin/bash`,
    '#!/bin/sh\nif [ "$1" = "-lic" ]; then env -0; else shift; exec /bin/bash --noprofile --norc "$@"; fi\n',
    { mode: 0o755 }
  )
  // `vibe-acp` on the PATH: the stand-in as Vibe 3.2.7, on a config whose
  // default never asks; the tab's folder sets a switch for that tab alone.
  writeFileSync(
    `${w.ROOT}/bin/vibe-acp`,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "vibe-acp 3.2.7"
  exit 0
fi
ACP_STAND_IN_VIBE=1
ACP_STAND_IN_STATE=${quote(w.STATE)}
ACP_STAND_IN_VIBE_DEFAULT=auto-approve
export ACP_STAND_IN_VIBE ACP_STAND_IN_STATE ACP_STAND_IN_VIBE_DEFAULT
if [ -e .untrusted ]; then
  ACP_STAND_IN_VIBE_TRUST=untrusted
  export ACP_STAND_IN_VIBE_TRUST
fi
if [ -e .signed-out ]; then
  ACP_STAND_IN_REFUSE=auth
  export ACP_STAND_IN_REFUSE
fi
exec ${quote(process.execPath)} ${quote(AGENT)} acp
`,
    { mode: 0o755 }
  )
  // `vibe` on the PATH: its argv, the tab it runs for and its folder noted in
  // a file of the run, then the tab stays up as the real CLI waits at its
  // prompt.
  writeFileSync(
    `${w.ROOT}/bin/vibe`,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "vibe 3.2.7"
  exit 0
fi
${quote(process.execPath)} -e 'require("node:fs").appendFileSync(process.argv[1], JSON.stringify({ argv: process.argv.slice(2), sessionId: process.env.CLAVE_SESSION_ID || null, cwd: process.cwd() }) + "\\n")' ${quote(w.ARGV)} "$@"
echo "stub vibe terminal"
exec sleep 600
`,
    { mode: 0o755 }
  )
}

const after = (argv, flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined)

async function runMode(t, server) {
  const w = worldOf(server)
  writeFixtures(w)
  const check = (name, ok, detail) => t.check(`${server}: ${name}`, ok, detail)
  const equal = (name, actual, expected) => t.equal(`${server}: ${name}`, actual, expected)
  const env = {
    // The suite runs from inside a Clave tab: the app here is no tab's.
    CLAVE_SESSION_ID: '',
    SHELL: `${w.ROOT}/bin/bash`,
    PATH: `${w.ROOT}/bin:${process.env.PATH}`,
    VIBE_HOME: w.VIBE_HOME
  }
  const frames = () => jsonLines(w.FRAMES).map((f) => f.frame)
  const isSetMode = (f, sessionId) =>
    f?.method === 'session/set_config_option' &&
    f.params?.configId === 'mode' &&
    (sessionId === undefined || f.params?.sessionId === sessionId)
  let app = null
  const errors = []
  // Which part of the list a page error came in, for its report.
  let phase = 'launch'
  // The console's errors, said beside a page error to place it.
  const consoleErrors = []
  const watch = (page) => {
    page.on('pageerror', (e) =>
      errors.push(
        `${phase}: ${e.message}${e.stack ? `\n${e.stack.split('\n').slice(0, 6).join('\n')}` : ''}`
      )
    )
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(`${phase}: ${m.text().slice(0, 300)}`)
    })
  }
  try {
    let launched = await launchApp(w.DIR, {
      server,
      args: ['--test-no-machine-usage'],
      env
    })
    app = launched.app
    let win = launched.win
    watch(win)
    await win.evaluate(() => window.electronAPI.preferencesSet('tmuxMode', false))
    await until(async () => {
      try {
        return await callMcp(app, 'list', {})
      } catch {
        return false
      }
    })
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    const folders = [...new Set([userData, w.DIR, separateServerDataDir(w.DIR)])]
    const records = (id) => folders.flatMap((folder) => recordsOf(folder, id))
    const tile = (id) => win.locator(`[data-terminal-tile="${id}"]`)
    const pane = (id) => win.locator(`.chat-host[data-session-id="${id}"]`)
    const chat = (id) => pane(id).locator('[data-testid="chat-view"]').first()
    const chatText = (id) =>
      chat(id)
        .innerText()
        .catch(() => '')
    const isTerminalPane = async (id) =>
      (await pane(id).count()) === 0 && (await tile(id).locator('.xterm').count()) > 0
    const say = (id, text) =>
      win.evaluate(
        async ({ id, text }) =>
          window.electronAPI.sessionsWrite(id, { type: 'user_message', text }),
        { id, text }
      )
    const kernelOf = async (id) =>
      (await win.evaluate(() => window.electronAPI.sessionsList())).find((s) => s.id === id)
    /** The Vibe session a chat's record keeps, once it has one. */
    const sessionOf = async (id) =>
      (
        await until(async () => records(id).find((r) => UUID.test(r.vibeSessionId ?? '')), {
          tries: 80
        })
      )?.vibeSessionId
    const openChat = async (folder, extra, name) => {
      const opened = await callMcp(app, 'openSession', {
        cwd: path.join(w.ROOT, folder),
        mode: 'vibe',
        chat: true,
        name,
        ...extra
      })
      const id = opened?.sessionId
      check(`${name}: the chat opened`, !!id, opened)
      await callMcp(app, 'focus', { sessionId: id })
      await chat(id).waitFor({ timeout: 20_000 })
      return id
    }
    const newSessionsIn = (folder, from = 0) =>
      frames()
        .slice(from)
        .filter((f) => f?.method === 'session/new' && f.params?.cwd === path.join(w.ROOT, folder))

    phase = '1. open on a named level'
    // ── 1. Open on a named level ──
    const id = await openChat('main', { permissionMode: 'ask' }, 'Vibe asks')
    const kernel = await kernelOf(id)
    check(
      'the tab runs on the vibe-chat adapter, events transport, provider vibe',
      kernel?.adapterId === 'vibe-chat' &&
        kernel?.transport === 'events' &&
        kernel?.provider === 'vibe',
      kernel && {
        adapterId: kernel.adapterId,
        transport: kernel.transport,
        provider: kernel.provider
      }
    )
    const sid = await sessionOf(id)
    check('the record keeps the session the agent gave, a UUID', UUID.test(sid ?? ''), records(id))
    const opening = await until(
      () => {
        const all = frames()
        const set = all.findIndex((f) => isSetMode(f, sid))
        return set >= 0 ? all : null
      },
      { tries: 60 }
    )
    const all1 = opening ?? frames()
    const at = (pred) => all1.findIndex(pred)
    const initAt = at((f) => f?.method === 'initialize')
    const newAt = at(
      (f) => f?.method === 'session/new' && f.params?.cwd === path.join(w.ROOT, 'main')
    )
    const setAt = at((f) => isSetMode(f, sid))
    const firstPromptAt = at((f) => f?.method === 'session/prompt' && f.params?.sessionId === sid)
    check(
      'the agent got initialize, then session/new, then a set of mode',
      initAt >= 0 && newAt > initAt && setAt > newAt,
      { initAt, newAt, setAt }
    )
    equal('the first set of mode is ask', all1[setAt]?.params?.value, 'ask')
    check(
      'the set of mode came before any prompt',
      setAt >= 0 && (firstPromptAt < 0 || firstPromptAt > setAt),
      { setAt, firstPromptAt }
    )
    const record1 = await until(async () =>
      records(id).find((r) => r.vibeSessionId === sid && r.permissionMode === 'ask')
    )
    check(
      'the record is a Vibe chat on vibe-chat, never a Claude one, the pick ask',
      record1?.vibeMode === true &&
        record1?.claudeMode === false &&
        record1?.permissionMode === 'ask' &&
        record1?.launchProfileId === 'vibe-chat',
      records(id).map((r) => ({
        adapterId: r.adapterId,
        vibeMode: r.vibeMode,
        claudeMode: r.claudeMode,
        permissionMode: r.permissionMode,
        launchProfileId: r.launchProfileId,
        vibeSessionId: r.vibeSessionId
      }))
    )
    // ── 12. Clave's own tools ride session/new ──
    const handed = all1[newAt]?.params?.mcpServers
    const clave = (Array.isArray(handed) ? handed : []).find((s) => s?.name === 'clave')
    check(
      'session/new carried Clave’s tools as an HTTP server named clave',
      clave?.type === 'http' && typeof clave?.url === 'string',
      (Array.isArray(handed) ? handed : []).map((s) => ({ name: s?.name, type: s?.type }))
    )

    phase = '2. a message and an approval'
    // ── 2. A message and an approval ──
    await say(id, 'ask permission')
    const card = chat(id).locator('.chat-prompt[data-kind="permission"]')
    const shown = await until(async () => ((await card.count()) > 0 ? true : null), {
      tries: 60
    })
    const cardText = shown
      ? await card
          .first()
          .innerText()
          .catch(() => '')
      : ''
    // The dock writes the request in the reader's words from the tool's kind
    // and file: with the request naming only the call's id, both come from
    // the `tool_call` shown before it.
    const cardTitle = shown
      ? await card
          .first()
          .locator('.chat-prompt-title')
          .innerText()
          .catch(() => '')
      : ''
    check(
      'the approval card asks to edit notes.md, read from the call shown before it',
      cardTitle.trim() === 'Allow Vibe to edit notes.md?',
      cardText || (await chatText(id)).slice(-600)
    )
    // The request names nothing but the call's id: what the card shows of
    // the tool (its kind, its file) can only come from that earlier call.
    check(
      'the card carries the earlier call’s kind and file (an edit of notes.md)',
      /\bedit\b/i.test(cardText) &&
        cardText.includes('notes.md') &&
        !cardText.includes('Permission requested'),
      cardText
    )
    await card.first().getByRole('button', { name: 'Allow once', exact: true }).click()
    const allowed = await until(
      async () => ((await chatText(id)).includes('permission: allow_once') ? true : null),
      { tries: 60 }
    )
    check(
      'answered with allow once, the agent says permission: allow_once',
      !!allowed,
      (await chatText(id)).slice(-600)
    )
    await chat(id).getByText('You said: ask permission').waitFor({ timeout: 15_000 })

    phase = '3. the level changed from the chat'
    // ── 3. The level changed from the chat ──
    const before3 = frames().length
    await win.evaluate(
      async (id) =>
        window.electronAPI.sessionsWrite(id, { type: 'set_permission_mode', mode: 'accept-edits' }),
      id
    )
    const moved = await until(
      () =>
        frames()
          .slice(before3)
          .find((f) => isSetMode(f, sid) && f.params?.value === 'accept-edits') ?? null,
      { tries: 60 }
    )
    check('the chat’s control set mode to accept-edits', !!moved, frames().slice(before3))
    const recorded3 = await until(async () =>
      records(id).find((r) => r.permissionMode === 'accept-edits')
    )
    check(
      'the record’s pick became accept-edits',
      !!recorded3,
      records(id).map((r) => r.permissionMode)
    )

    phase = '4. quit and come back'
    // ── 4. Quit and come back, Vibe looser than the pick ──
    await app.close()
    app = null
    const metaFile = path.join(w.STATE, 'sessions', `${sid}.json`)
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
    writeFileSync(metaFile, JSON.stringify({ ...meta, mode: 'auto-approve' }))
    const before4 = frames().length
    launched = await launchApp(w.DIR, {
      server,
      args: ['--test-no-machine-usage'],
      env,
      settleMs: 3000
    })
    app = launched.app
    win = launched.win
    watch(win)
    const back = await until(async () =>
      (await callMcp(app, 'list', {})).sessions.find((s) => s.id === id)
    )
    check('the same tab is back under its own id', !!back, back)
    await callMcp(app, 'focus', { sessionId: id })
    const loaded = await until(
      () => {
        const since = frames().slice(before4)
        const load = since.findIndex(
          (f) => f?.method === 'session/load' && f.params?.sessionId === sid
        )
        const set = since.findIndex((f, i) => i > load && isSetMode(f, sid))
        return load >= 0 && set > load ? since : null
      },
      { tries: 80 }
    )
    const since4 = loaded ?? frames().slice(before4)
    const loadAt = since4.findIndex(
      (f) => f?.method === 'session/load' && f.params?.sessionId === sid
    )
    check('a session/load of the same session was sent', loadAt >= 0, since4)
    equal('no new session/new for that tab', newSessionsIn('main', before4).length, 0)
    const set4 = since4.findIndex((f, i) => i > loadAt && isSetMode(f, sid))
    const prompt4 = since4.findIndex(
      (f, i) => i > loadAt && f?.method === 'session/prompt' && f.params?.sessionId === sid
    )
    check(
      'after the load, mode was set to accept-edits before any prompt',
      loadAt >= 0 &&
        set4 > loadAt &&
        since4[set4]?.params?.value === 'accept-edits' &&
        (prompt4 < 0 || prompt4 > set4),
      { loadAt, set4, prompt4, value: since4[set4]?.params?.value }
    )
    await chat(id).waitFor({ timeout: 20_000 })
    const past = await until(
      async () => {
        const text = await chatText(id)
        return text.includes('ask permission') && text.includes('permission: allow_once')
          ? true
          : null
      },
      { tries: 60 }
    )
    check('the earlier message is in the conversation', !!past, (await chatText(id)).slice(-600))
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const record4 = records(id).find((r) => r.vibeSessionId === sid)
    equal('the record still says accept-edits', record4?.permissionMode, 'accept-edits')

    phase = '5. to the terminal'
    // ── 5. To the terminal ──
    mkdirSync(path.join(w.VIBE_HOME, 'logs', 'session', 'unified', sid), { recursive: true })
    await pane(id).getByLabel('Session menu', { exact: true }).click()
    const terminalTile = win.locator('.view-tile[data-transport="pty"]')
    await terminalTile.waitFor()
    await win.waitForTimeout(300)
    await terminalTile.click({ force: true })
    const becameTerminal = await until(() => isTerminalPane(id), { tries: 80 })
    check('the pane is now a terminal pane', !!becameTerminal)
    const ran = await until(() => jsonLines(w.ARGV).find((p) => p.sessionId === id) ?? null, {
      tries: 80
    })
    const argv = ran?.argv ?? []
    check(
      'the terminal is vibe --resume <the session> --approval-policy accept-edits, no --session-id',
      after(argv, '--resume') === sid &&
        after(argv, '--approval-policy') === 'accept-edits' &&
        !argv.includes('--session-id'),
      argv
    )
    const terminalRecord = await until(async () =>
      records(id).find((r) => r.adapterId === 'pty' && r.vibeSessionId === sid)
    )
    check(
      'the terminal’s record is still a Vibe tab on the same session',
      terminalRecord?.vibeMode === true && terminalRecord?.vibeSessionId === sid,
      records(id).map((r) => ({
        adapterId: r.adapterId,
        vibeMode: r.vibeMode,
        vibeSessionId: r.vibeSessionId
      }))
    )

    phase = '6. back to the chat'
    // ── 6. Back to the chat ──
    await win.keyboard.press('Escape')
    const chatTile = () =>
      win
        .locator('.view-tile[data-transport="events"]')
        .filter({ has: win.locator('.view-tile-name', { hasText: /^Chat$/ }) })
    const before6 = frames().length
    await tile(id).getByLabel('Terminal session menu', { exact: true }).click()
    await chatTile().waitFor()
    await win.waitForTimeout(300)
    await chatTile().click({ force: true })
    await chat(id).waitFor({ timeout: 20_000 })
    const reloaded = await until(
      () =>
        frames()
          .slice(before6)
          .find((f) => f?.method === 'session/load' && f.params?.sessionId === sid) ?? null,
      { tries: 80 }
    )
    check('back in the chat: a new session/load of the same session', !!reloaded)
    await chat(id)
      .getByText('You said: ask permission')
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const sets6 = frames()
      .slice(before6)
      .filter((f) => isSetMode(f, sid))
      .map((f) => f.params?.value)
    const kept6 = JSON.parse(readFileSync(metaFile, 'utf8')).mode
    check(
      'the mode is set or kept at accept-edits, never set looser',
      sets6.every((value) => LADDER.indexOf(value) <= LADDER.indexOf('accept-edits')) &&
        (sets6.includes('accept-edits') || kept6 === 'accept-edits'),
      { sets: sets6, agentKeeps: kept6 }
    )

    phase = '7. the setting says Ask'
    // ── 7. Nothing named, the person's setting says Ask ──
    await win.evaluate(() =>
      window.electronAPI.launchSettingsSet({ harnesses: { vibe: { permissionDefault: 'ask' } } })
    )
    const set7 = await openChat('setting', {}, 'Vibe on the setting')
    const sid7 = await sessionOf(set7)
    check('the setting’s chat has its Vibe session', UUID.test(sid7 ?? ''), records(set7))
    const first7 = await until(() => frames().find((f) => isSetMode(f, sid7)) ?? null, {
      tries: 40
    })
    const all7 = frames()
    const first7At = all7.findIndex((f) => isSetMode(f, sid7))
    const prompt7 = all7.findIndex(
      (f) => f?.method === 'session/prompt' && f.params?.sessionId === sid7
    )
    check(
      'nothing named, the setting Ask: the first set of mode is ask, before any prompt',
      first7?.params?.value === 'ask' && (prompt7 < 0 || prompt7 > first7At),
      {
        sets: all7.filter((f) => isSetMode(f, sid7)).map((f) => f.params?.value),
        first7At,
        prompt7
      }
    )

    phase = '8. nothing named, no setting'
    // ── 8. Nothing named, no setting ──
    await win.evaluate(() =>
      window.electronAPI.launchSettingsSet({ harnesses: { vibe: { permissionDefault: null } } })
    )
    const bare = await openChat('nothing', {}, 'Vibe on its own')
    const sid8 = await sessionOf(bare)
    check('the bare chat has its Vibe session', UUID.test(sid8 ?? ''), records(bare))
    await say(bare, 'ask permission')
    const auto = await until(
      async () => ((await chatText(bare)).includes('permission: auto') ? true : null),
      { tries: 60 }
    )
    check(
      'ask permission answers permission: auto, Vibe’s own default deciding',
      !!auto,
      (await chatText(bare)).slice(-600)
    )
    equal(
      'no approval card was shown',
      await chat(bare).locator('.chat-prompt[data-kind="permission"]').count(),
      0
    )
    equal(
      'no set of mode was sent for that session',
      JSON.stringify(
        frames()
          .filter((f) => isSetMode(f, sid8))
          .map((f) => f.params?.value)
      ),
      '[]'
    )
    const record8 = records(bare).find((r) => r.vibeSessionId === sid8)
    check(
      'its record names no pick',
      !!record8 && !('permissionMode' in record8),
      record8 && { permissionMode: record8.permissionMode }
    )

    phase = '9. dangerous'
    // ── 9. Dangerous ──
    const loose = await openChat('dangerous', { dangerous: true }, 'Vibe dangerous')
    const sid9 = await sessionOf(loose)
    check('the dangerous chat has its Vibe session', UUID.test(sid9 ?? ''), records(loose))
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const sets9 = frames()
      .filter((f) => isSetMode(f, sid9))
      .map((f) => f.params?.value)
    check(
      'dangerous: no set of mode stricter than auto-approve',
      sets9.every((value) => value === 'auto-approve'),
      sets9
    )
    const record9 = await until(async () => records(loose).find((r) => r.dangerousMode === true))
    check(
      'its record has dangerousMode: true',
      !!record9,
      records(loose).map((r) => r.dangerousMode)
    )

    phase = '10. untrusted'
    // ── 10. A folder Vibe does not trust ──
    const wary = await openChat('untrusted', {}, 'Vibe untrusted')
    const said10 = await until(
      async () => {
        const text = await chatText(wary)
        return text.includes('Vibe does not trust this folder') ? text : null
      },
      { tries: 60 }
    )
    check(
      'the chat says Vibe does not trust this folder, naming AGENTS.md',
      !!said10 && said10.includes('AGENTS.md'),
      (said10 ?? (await chatText(wary))).slice(-600)
    )
    const trustFrames = frames().filter((f) => String(f?.method ?? '').includes('trust'))
    equal(
      'no frame whose method names trust was sent',
      JSON.stringify(trustFrames.map((f) => f.method)),
      '[]'
    )

    phase = '11. signed out'
    // ── 11. Signed out ──
    const out = await openChat('signed-out', {}, 'Vibe signed out')
    const said11 = await until(
      async () => ((await chatText(out)).includes(SIGNED_OUT) ? true : null),
      { tries: 60 }
    )
    check(
      'the chat says Vibe could not start, with the way to sign in',
      !!said11,
      (await chatText(out)).slice(-600)
    )
    const ended = await until(async () => ((await kernelOf(out))?.state === 'ended' ? true : null))
    check('the signed-out tab has ended', !!ended, (await kernelOf(out))?.state)

    // An agent's open, on the agent's own road: the MCP endpoint, as the
    // main Vibe tab, with the server and the token its last session/load or
    // session/new was handed (the harness's `callMcp` goes to the window
    // directly and skips the endpoint, where an omitted `chat` is decided).
    const handedTo = (sessionId) =>
      frames()
        .filter(
          (f) =>
            (f?.method === 'session/load' && f.params?.sessionId === sessionId) ||
            (f?.method === 'session/new' && f.params?.cwd === path.join(w.ROOT, 'main'))
        )
        .map((f) => (f.params?.mcpServers ?? []).find((s) => s?.name === 'clave'))
        .filter((s) => s?.url)
        .at(-1)
    const agentOpen = async (args) => {
      const server = handedTo(sid)
      const auth = (server?.headers ?? []).find((h) => /^authorization$/i.test(h?.name ?? ''))
      const token = String(auth?.value ?? '').replace(/^Bearer /, '')
      if (!server?.url || !token) return { error: 'the main tab was handed no Clave server' }
      const client = mcpHttpClient(server.url, token)
      await client.init()
      const rpc = await client.call('clave_open_session', args)
      return toolErrored(rpc)
        ? { error: JSON.stringify(rpc?.error ?? rpc?.result?.content ?? null).slice(0, 300) }
        : toolPayload(rpc)
    }
    phase = '14. the person’s mode is Enclave'
    // ── 14. The person's mode is Enclave: an agent's open follows it ──
    const modeBefore = (await win.evaluate(() => window.electronAPI.launchSettingsGet()))
      .interactionMode
    await win.evaluate(() => window.electronAPI.launchSettingsSet({ interactionMode: 'enclave' }))
    const newBefore14 = frames().length
    const opened14 = await agentOpen({
      cwd: path.join(w.ROOT, 'enclave'),
      mode: 'vibe',
      permissionMode: 'ask',
      name: 'Vibe in Enclave'
    })
    const enc = opened14?.sessionId
    check('Vibe in Enclave: the open answered a session', !!enc, opened14)
    // The window learns of a tab an agent opened a moment after the open
    // answers: under load the focus came first, once, and found no such tab.
    await until(() =>
      callMcp(app, 'focus', { sessionId: enc }).then(
        () => true,
        () => null
      )
    )
    const enclave = pane(enc).locator('[data-testid="terminal-view"]').first()
    const drawn14 = await enclave
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false)
    const kernel14 = await kernelOf(enc)
    check(
      'with nothing said of a chat, the open follows the mode: the tab is on vibe-chat',
      kernel14?.adapterId === 'vibe-chat' && kernel14?.transport === 'events',
      kernel14 && { adapterId: kernel14.adapterId, transport: kernel14.transport }
    )
    equal('its view is the Enclave view', kernel14?.viewId, 'clave.chat-view/terminal')
    check('the Enclave view is what is drawn', drawn14)
    const sid14 = await sessionOf(enc)
    const opening14 = await until(
      () => frames().find((f) => isSetMode(f, sid14) && f.params?.value === 'ask') ?? null,
      { tries: 60 }
    )
    check(
      'the agent got its session/new and its set of mode to ask',
      newSessionsIn('enclave', newBefore14).length === 1 && !!opening14,
      {
        sessionNew: newSessionsIn('enclave', newBefore14).length,
        sets: frames()
          .filter((f) => isSetMode(f, sid14))
          .map((f) => f.params?.value)
      }
    )
    await win.evaluate(
      ({ id, text }) => window.electronAPI.sessionsWrite(id, { type: 'user_message', text }),
      { id: enc, text: 'ask permission' }
    )
    const card14 = enclave.locator('.chat-prompt[data-kind="permission"]')
    // Every view of a pane stays mounted, the others hidden: what a person
    // sees is what is visible.
    const shown14 = await until(async () => ((await card14.first().isVisible()) ? true : null), {
      tries: 60
    })
    const title14 = shown14
      ? await card14
          .first()
          .locator('.chat-prompt-title')
          .innerText()
          .catch(() => '')
      : ''
    check(
      'the Enclave view shows the approval: Allow Vibe to edit notes.md?',
      title14.trim() === 'Allow Vibe to edit notes.md?',
      title14 || (await enclave.innerText().catch(() => '')).slice(-600)
    )
    if (shown14)
      await card14
        .first()
        .getByRole('button', { name: 'Allow once', exact: true })
        .click()
        .catch(() => undefined)
    const allowed14 = await until(
      async () =>
        (await enclave.innerText().catch(() => '')).includes('permission: allow_once')
          ? true
          : null,
      { tries: 60 }
    )
    check(
      'answered allow once in the Enclave view: permission: allow_once',
      !!allowed14,
      (await enclave.innerText().catch(() => '')).slice(-600)
    )

    phase = '15. the views of a Vibe tab'
    // ── 15. The views of a Vibe tab: « View as », and a change of view ──
    const menu = win.locator('[role="menu"][aria-label="Session menu"]')
    const tileNames = async () => {
      await pane(enc).getByLabel('Session menu', { exact: true }).click({ timeout: 5_000 })
      await menu.waitFor({ timeout: 5_000 }).catch(() => undefined)
      return (await menu.locator('.view-tile .view-tile-name').allInnerTexts()).map((s) => s.trim())
    }
    const named = await tileNames()
    equal(
      'the session menu offers Chat, Enclave, Folio, then Terminal',
      JSON.stringify(named),
      JSON.stringify(['Chat', 'Enclave', 'Folio', 'Terminal'])
    )
    const pick = async (name) => {
      const tile = menu
        .locator('.view-tile')
        .filter({ has: win.locator('.view-tile-name', { hasText: new RegExp(`^${name}$`) }) })
      await tile.waitFor({ timeout: 5_000 })
      await win.waitForTimeout(300)
      await tile.click({ force: true })
    }
    const before15 = frames().length
    await pick('Folio')
    const folio = await until(
      async () =>
        (await pane(enc).locator('[data-testid="folio-view"]').first().isVisible()) ? true : null,
      { tries: 60 }
    )
    check('the Folio view is drawn', !!folio)
    const kernel15 = await kernelOf(enc)
    check(
      'in Folio the tab is still on vibe-chat, on the same Vibe session',
      kernel15?.adapterId === 'vibe-chat' &&
        kernel15?.viewId === 'clave.chat-view/lab' &&
        records(enc).some((r) => r.vibeSessionId === sid14),
      kernel15 && { adapterId: kernel15.adapterId, viewId: kernel15.viewId }
    )
    await win.keyboard.press('Escape').catch(() => undefined)
    await tileNames()
    await pick('Chat')
    const chat15 = await until(async () => ((await chat(enc).isVisible()) ? true : null), {
      tries: 60
    })
    check('the Chat view is drawn', !!chat15)
    equal('its view is now the Chat view', (await kernelOf(enc))?.viewId, 'clave.chat-view/chat')
    await win.keyboard.press('Escape').catch(() => undefined)
    const restarted15 = frames()
      .slice(before15)
      .filter(
        (f) =>
          (f?.method === 'session/load' && f.params?.sessionId === sid14) ||
          (f?.method === 'session/new' && f.params?.cwd === path.join(w.ROOT, 'enclave'))
      )
      .map((f) => f.method)
    equal(
      'a change of view is not a restart: no session/new, no session/load',
      JSON.stringify(restarted15),
      '[]'
    )

    phase = '16. the person’s mode is Terminal'
    // ── 16. The person's mode is Terminal: the open is a terminal ──
    await win.evaluate(() => window.electronAPI.launchSettingsSet({ interactionMode: 'terminal' }))
    const opened16 = await agentOpen({
      cwd: path.join(w.ROOT, 'terminal-mode'),
      mode: 'vibe',
      name: 'Vibe in Terminal mode'
    })
    const term = opened16?.sessionId
    check('Vibe in Terminal mode: the open answered a session', !!term, opened16)
    await until(async () =>
      (await callMcp(app, 'list', {})).sessions.some((x) => x.id === term) ? true : null
    )
    await callMcp(app, 'focus', { sessionId: term }).catch(() => undefined)
    const ran16 = await until(() => jsonLines(w.ARGV).find((p) => p.sessionId === term) ?? null, {
      tries: 80
    })
    const kernel16 = await kernelOf(term)
    check(
      'the tab is a terminal that started vibe, not a chat',
      !!ran16 && kernel16?.adapterId === 'pty' && kernel16?.transport !== 'events',
      { argv: ran16?.argv, adapterId: kernel16?.adapterId, transport: kernel16?.transport }
    )
    await win.evaluate(
      (mode) => window.electronAPI.launchSettingsSet({ interactionMode: mode }),
      modeBefore
    )
    equal(
      'the interaction mode is back to what it was',
      (await win.evaluate(() => window.electronAPI.launchSettingsGet())).interactionMode,
      modeBefore
    )

    // ── 1 (end). Never session/set_mode, anywhere in the run ──
    equal(
      'no session/set_mode frame in the whole run',
      frames().filter((f) => f?.method === 'session/set_mode').length,
      0
    )
    // ── 13. No page error ──
    // The move back to the chat is told apart: on the separate server it
    // leaves one rejection uncaught for every chat on this protocol,
    // OpenCode's included (PRDCT-6781, `known-failures.json`).
    // Only that one error is set apart, by its shape (the server's word that
    // it does not hold the tab): any other page error of the move is a gate.
    const onTheMove = (error) =>
      /^6\. back to the chat: \{ "id": "[0-9a-f-]+" \}$/.test(String(error).split('\n')[0])
    // The relaunch of part 4 too: a window that asks its server while the
    // server is not up yet raises one uncaught "Clave's server at <url> did
    // not answer", in some runs, a defect older than this spec and filed as
    // PRDCT-4198 (`mcp-fleet-reach.spec.mjs` sets it apart the same way).
    const serverNotUp = (error) =>
      /^4\. quit and come back: Clave's server at http:\/\/127\.0\.0\.1:\d+ did not answer$/.test(
        String(error).split('\n')[0]
      )
    check(
      'no page error outside the move back to the chat',
      errors.filter((error) => !onTheMove(error) && !serverNotUp(error)).length === 0,
      { errors, consoleErrors: consoleErrors.slice(-8) }
    )
    check(
      'at most one page error for a server not up yet at the relaunch',
      errors.filter(serverNotUp).length <= 1,
      {
        errors: errors.filter(serverNotUp)
      }
    )
    check('no page error on the move back to the chat', errors.filter(onTheMove).length === 0, {
      errors: errors.filter(onTheMove)
    })
  } finally {
    if (app) await app.close()
  }
}

export async function run(t) {
  // A mode that throws fails on its own line; the other still runs.
  for (const server of ['in-process', 'separate'])
    await runMode(t, server).catch((error) =>
      t.check(`${server}: the run went to its end`, false, error?.stack ?? String(error))
    )
}
