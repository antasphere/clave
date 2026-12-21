// A goal in a Mistral Vibe chat (PRDCT-6853), proved in the real app on what
// the person sees and on what the agent PROCESS received (the stand-in's
// frames). `vibe-acp` on the PATH is a shell script that runs the stand-in
// ACP agent (tests/e2e/fixtures/acp-agent.mjs, its Vibe switch) as vibe-acp
// 3.2.7 carries a goal: its command list does not name `/goal`, the model
// sets the goal with its own tool, the prompt is answered with the goal
// active, and Vibe then starts the next turns by itself with no prompt in
// flight. The first of those turns runs a shell call for three seconds, so a
// person has the time to look, and to stop it.
//
// The composer offers /goal and inserts it; the message sent is that text;
// the chat names the goal, active; while Vibe works on its own turn the tab
// is working and the send button is the stop button; once Vibe has marked the
// goal complete the chip says so and the tab is done, with one prompt sent in
// all. The Enclave and Folio views show the same goal. In a second chat the
// stop button is pressed during a turn Vibe started: the agent gets a
// `session/cancel`, the chip says paused, the chat says why it cannot be
// resumed from here, and Vibe starts nothing more.
//
// The whole list runs once on the in-process server and once on the app's
// own separate server (where the goal crosses the wire contract), each on
// its own user-data folder, root and state. tmux is off for the run.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  REPO,
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  callMcp,
  until,
  userDataDir,
  fixturePath
} from './harness.mjs'

export const deadlineMs = 6 * 60_000

const AGENT = path.join(REPO, 'tests/e2e/fixtures/acp-agent.mjs')
const PAUSED =
  "Vibe paused the goal when it was stopped. Only Vibe's own terminal or desktop app can resume it: a chat in Clave cannot, and Vibe refuses a new goal while this one is unfinished."

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`
const jsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []

function worldOf(server) {
  const name = `vibe-goal-${server}`
  const DIR = userDataDir(name)
  const ROOT = fixturePath(`${name}-root`)
  const STATE = path.join(ROOT, 'acp-state')
  return {
    DIR,
    ROOT,
    STATE,
    FRAMES: path.join(STATE, 'frames.jsonl'),
    WS: { id: `${name}-ws`, name: 'Vibe', rootDir: ROOT, profileFile: null, createdAt: 1 }
  }
}

function writeFixtures(w) {
  rmSync(w.DIR, { recursive: true, force: true })
  rmSync(w.ROOT, { recursive: true, force: true })
  mkdirSync(`${w.ROOT}/bin`, { recursive: true })
  mkdirSync(path.join(w.ROOT, 'vibe-home'), { recursive: true })
  for (const folder of ['goal', 'stop']) mkdirSync(path.join(w.ROOT, folder), { recursive: true })
  seedWorkspaces(w.DIR, { workspaces: [w.WS], activeWorkspaceId: w.WS.id, fresh: true })
  seedTrustedRoots(w.DIR, [w.ROOT])
  writeFileSync(
    `${w.ROOT}/bin/bash`,
    '#!/bin/sh\nif [ "$1" = "-lic" ]; then env -0; else shift; exec /bin/bash --noprofile --norc "$@"; fi\n',
    { mode: 0o755 }
  )
  // `vibe-acp` on the PATH: the stand-in as Vibe 3.2.7, its goal's own turns
  // half a second apart and its shell call three seconds long.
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
ACP_STAND_IN_GOAL_GAP_MS=500
ACP_STAND_IN_GOAL_TOOL_MS=3000
export ACP_STAND_IN_VIBE ACP_STAND_IN_STATE ACP_STAND_IN_VIBE_DEFAULT ACP_STAND_IN_GOAL_GAP_MS ACP_STAND_IN_GOAL_TOOL_MS
exec ${quote(process.execPath)} ${quote(AGENT)} acp
`,
    { mode: 0o755 }
  )
  writeFileSync(
    `${w.ROOT}/bin/vibe`,
    '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "vibe 3.2.7"\n  exit 0\nfi\nexec sleep 600\n',
    { mode: 0o755 }
  )
}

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
    VIBE_HOME: path.join(w.ROOT, 'vibe-home')
  }
  const frames = () => jsonLines(w.FRAMES).map((f) => f.frame)
  const count = (method, from = 0) =>
    frames()
      .slice(from)
      .filter((f) => f?.method === method).length
  let app = null
  const errors = []
  try {
    const launched = await launchApp(w.DIR, { server, args: ['--test-no-machine-usage'], env })
    app = launched.app
    const win = launched.win
    win.on('pageerror', (e) => errors.push(e.message))
    await win.evaluate(() => window.electronAPI.preferencesSet('tmuxMode', false))
    await until(async () => {
      try {
        return await callMcp(app, 'list', {})
      } catch {
        return false
      }
    })
    const pane = (id) => win.locator(`.chat-host[data-session-id="${id}"]`)
    const chat = (id) => pane(id).locator('[data-testid="chat-view"]').first()
    const chatText = (id) =>
      chat(id)
        .innerText()
        .catch(() => '')
    const stateOf = async (id) =>
      (await win.evaluate(() => window.electronAPI.sessionsList())).find((s) => s.id === id)?.state
    /** The goal chip a view draws, once it shows that status: its words. */
    const chip = async (view, kind, status) => {
      const el = view.locator(`.${kind}-goal[data-status="${status}"]`).first()
      const shown = await until(async () => ((await el.isVisible()) ? true : null), { tries: 80 })
      return shown ? (await el.innerText()).replace(/\s+/g, ' ').trim() : null
    }
    const sendButton = (id) => chat(id).locator('.chat-send').first()
    const openChat = async (folder, name) => {
      const opened = await callMcp(app, 'openSession', {
        cwd: path.join(w.ROOT, folder),
        mode: 'vibe',
        chat: true,
        name
      })
      const id = opened?.sessionId
      check(`${name}: the chat opened`, !!id, opened)
      await callMcp(app, 'focus', { sessionId: id })
      await chat(id).waitFor({ timeout: 20_000 })
      return id
    }

    // ── 1. The composer offers /goal, which Vibe's own list does not name ──
    const id = await openChat('goal', 'Vibe goal')
    const textarea = chat(id).locator('textarea:not(:disabled)')
    await textarea.waitFor({ timeout: 20_000 })
    await textarea.click()
    await win.keyboard.type('/go')
    const option = chat(id).locator('.chat-slash-option', { hasText: '/goal' }).first()
    const offered = await option
      .waitFor({ timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
    const optionText = offered ? (await option.innerText()).replace(/\s+/g, ' ').trim() : ''
    check(
      'the slash menu offers /goal with what it does',
      optionText.includes('/goal') &&
        optionText.includes('Set a goal Vibe keeps working on, turn after turn, until it is met'),
      optionText || (await chatText(id)).slice(-400)
    )
    if (offered) await option.click()
    equal(
      'picking it puts /goal and a space in the composer',
      await textarea.inputValue(),
      '/goal '
    )

    // ── 2. The goal is set, and the tab follows the turns Vibe starts itself ──
    await textarea.focus()
    await win.keyboard.type('ship it')
    await win.keyboard.press('Enter')
    const prompt = await until(() => frames().find((f) => f?.method === 'session/prompt') ?? null)
    equal(
      'the agent was sent the message as plain text',
      JSON.stringify(prompt?.params?.prompt),
      JSON.stringify([{ type: 'text', text: '/goal ship it' }])
    )
    equal(
      'the chat names the goal, active',
      await chip(chat(id), 'chat', 'active'),
      'Goal active ship it'
    )
    // Vibe's own turn: its text is in the chat, its shell call is running,
    // and the one prompt sent was answered before it began.
    const own = await until(async () => ((await chatText(id)).includes('Turn 2:') ? true : null), {
      tries: 80
    })
    check(
      'a turn Vibe started by itself is drawn in the chat',
      !!own,
      (await chatText(id)).slice(-400)
    )
    equal('one prompt was sent, and no more', count('session/prompt'), 1)
    equal('while Vibe works on its own turn, the tab is working', await stateOf(id), 'working')
    equal(
      'and the send button is the stop button',
      await sendButton(id).getAttribute('data-kind'),
      'stop'
    )
    equal(
      'once Vibe has marked the goal complete, the chat says so',
      await chip(chat(id), 'chat', 'complete'),
      'Goal complete ship it'
    )
    const settled = await until(async () => ((await stateOf(id)) === 'done' ? true : null), {
      tries: 80
    })
    check('and the tab is done', !!settled, await stateOf(id))
    const text2 = await chatText(id)
    check(
      'the three turns are in the conversation, in order',
      text2.indexOf('Turn 1: the first step.') >= 0 &&
        text2.indexOf('Turn 2:') > text2.indexOf('Turn 1: the first step.') &&
        text2.indexOf('Goal complete.') > text2.indexOf('Turn 3:'),
      text2.slice(-600)
    )
    equal('the whole goal took one prompt', count('session/prompt'), 1)
    equal('nothing was cancelled', count('session/cancel'), 0)
    equal(
      'the send button is the send button again',
      await sendButton(id).getAttribute('data-kind'),
      'send'
    )

    // ── 3. The Enclave and Folio views show the same goal ──
    const menu = win.locator('[role="menu"][aria-label="Session menu"]')
    const pick = async (name) => {
      const tile = menu
        .locator('.view-tile')
        .filter({ has: win.locator('.view-tile-name', { hasText: new RegExp(`^${name}$`) }) })
      const shown = () => tile.isVisible().catch(() => false)
      // The menu is opened until the tile is there: a click on its button
      // while it is still open would close it.
      const opened = await until(
        async () => {
          if (await shown()) return true
          await pane(id)
            .getByLabel('Session menu', { exact: true })
            .first()
            .click({ timeout: 5_000 })
            .catch(() => undefined)
          await win.waitForTimeout(400)
          return (await shown()) ? true : null
        },
        { tries: 10 }
      )
      check(`the session menu offers ${name}`, !!opened)
      if (!opened) return
      await win.waitForTimeout(300)
      await tile.click({ force: true, timeout: 5_000 }).catch(() => undefined)
      await win.keyboard.press('Escape').catch(() => undefined)
      await until(async () => ((await menu.isVisible().catch(() => false)) ? null : true), {
        tries: 20
      })
    }
    await pick('Enclave')
    equal(
      'the Enclave view shows the goal, complete',
      await chip(pane(id).locator('[data-testid="terminal-view"]').first(), 'term', 'complete'),
      'Goal complete ship it'
    )
    await pick('Folio')
    equal(
      'the Folio view shows the goal, complete',
      await chip(pane(id).locator('[data-testid="folio-view"]').first(), 'chat', 'complete'),
      'Goal complete ship it'
    )
    equal('a change of view sent the agent nothing more', count('session/prompt'), 1)

    // ── 4. Stop reaches a turn Vibe started by itself ──
    const from4 = frames().length
    const stop = await openChat('stop', 'Vibe goal stopped')
    await win.evaluate(
      ({ id, text }) => window.electronAPI.sessionsWrite(id, { type: 'user_message', text }),
      { id: stop, text: '/goal ship it' }
    )
    const running = await until(
      async () => ((await chatText(stop)).includes('Turn 2:') ? true : null),
      { tries: 80 }
    )
    check(
      "Vibe's own turn is running in the second chat",
      !!running,
      (await chatText(stop)).slice(-400)
    )
    equal('its prompt was answered: one sent, none cancelled', count('session/prompt', from4), 1)
    equal('nothing cancelled yet', count('session/cancel', from4), 0)
    const stopButton = chat(stop).locator('.chat-send[data-kind="stop"]').first()
    const canStop = await stopButton
      .waitFor({ timeout: 5_000 })
      .then(() => true)
      .catch(() => false)
    check('the stop button is offered while Vibe works on its own turn', canStop)
    if (canStop) await stopButton.click()
    const cancelled = await until(() => (count('session/cancel', from4) === 1 ? true : null))
    check('the agent got one session/cancel', !!cancelled, count('session/cancel', from4))
    equal(
      'the chat says the goal is paused',
      await chip(chat(stop), 'chat', 'paused'),
      'Goal paused ship it'
    )
    const told = await until(async () => ((await chatText(stop)).includes(PAUSED) ? true : null), {
      tries: 40
    })
    check('and why it cannot be resumed from here', !!told, (await chatText(stop)).slice(-500))
    const stopped = await until(async () => ((await stateOf(stop)) === 'done' ? true : null), {
      tries: 40
    })
    check('the tab is done', !!stopped, await stateOf(stop))
    // Paused: Vibe starts nothing more, however long one waits.
    await win.waitForTimeout(2_000)
    check(
      'Vibe started no further turn',
      !(await chatText(stop)).includes('Turn 3:'),
      (await chatText(stop)).slice(-400)
    )
    equal('the tab is still done', await stateOf(stop), 'done')
    equal('no page error', JSON.stringify(errors), '[]')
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
