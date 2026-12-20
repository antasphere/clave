// Mistral Vibe's models, thinking levels, context and plan usage in Clave
// (PRDCT-6766), proved on what the agent PROCESS received (the stand-in's
// frames, the terminal's argv), on the record on disk and on what the window
// draws. `vibe-acp` on the PATH is a shell script that runs the stand-in ACP
// agent (tests/e2e/fixtures/acp-agent.mjs, its Vibe switch, which never calls
// a provider): two models, Stand-in Large (Medium, Low, High) and Stand-in
// Small (Low, High), a Pro plan 12.5 % into its month, a `usage_update` of
// 1200 more after every turn. A marker file at the root of the run changes the
// account for the whole app: `.vibe-account` holds an account switch
// (`api`), `.vibe-signed-out` refuses every session as a signed-out Vibe
// does. `vibe` is an argv recorder for the terminal side.
//
// The launcher lists Vibe's models before any Vibe session exists, read from a
// session that never runs a turn and is deleted; a model picked opens its tab
// on it, in the chat and in the terminal; a chat's level control follows the
// model; the context meter moves with a turn in the three views; a chat loaded
// back keeps the model and the level its session kept, even when its record
// says another; the usage page and the sidebar foot show the plan; Settings →
// Harnesses sets the model a click opens; the agents' launch listing names
// the models.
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
  markHarnessesInstalled,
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

export const deadlineMs = 18 * 60_000

const AGENT = path.join(REPO, 'tests/e2e/fixtures/acp-agent.mjs')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MODEL_ROWS = ['Default', 'Stand-in Large', 'Stand-in Small']
/** The longest a part may take before it fails and the next one runs. */
const PART_MS = 4 * 60_000
const SIGN_IN = 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.'
const API_KEY = 'Vibe is using an API key, billed per use. Plan limits do not apply.'

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`

const jsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []

/** Every session record file in a user-data folder that carries this tab's id. */
function recordFilesOf(folder, id) {
  const dir = path.join(folder, 'session-records')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => path.join(dir, name))
    .filter((file) => {
      try {
        return JSON.parse(readFileSync(file, 'utf8')).id === id
      } catch {
        return false
      }
    })
}

/** One server mode's world: its user data, its root, the stand-in's state. */
function worldOf(server) {
  const name = `vibe-models-${server}`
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
      id: `vibe-models-${server}-ws`,
      name: 'Vibe models',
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
  for (const folder of ['levels', 'meter'])
    mkdirSync(path.join(w.ROOT, folder), { recursive: true })
  seedWorkspaces(w.DIR, { workspaces: [w.WS], activeWorkspaceId: w.WS.id, fresh: true })
  seedTrustedRoots(w.DIR, [w.ROOT])
  writeFileSync(
    `${w.ROOT}/bin/bash`,
    '#!/bin/sh\nif [ "$1" = "-lic" ]; then env -0; else shift; exec /bin/bash --noprofile --norc "$@"; fi\n',
    { mode: 0o755 }
  )
  // `vibe-acp` on the PATH: the stand-in as Vibe 3.2.7. The read of the
  // models and the plan runs in a private folder of the app's, so the
  // account's markers sit at the root of the run, for every process.
  writeFileSync(
    `${w.ROOT}/bin/vibe-acp`,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "vibe-acp 3.2.7"
  exit 0
fi
ACP_STAND_IN_VIBE=1
ACP_STAND_IN_STATE=${quote(w.STATE)}
export ACP_STAND_IN_VIBE ACP_STAND_IN_STATE
if [ -f ${quote(path.join(w.ROOT, '.vibe-account'))} ]; then
  ACP_STAND_IN_VIBE_ACCOUNT=$(cat ${quote(path.join(w.ROOT, '.vibe-account'))})
  export ACP_STAND_IN_VIBE_ACCOUNT
fi
if [ -e ${quote(path.join(w.ROOT, '.vibe-signed-out'))} ]; then
  ACP_STAND_IN_REFUSE=auth
  export ACP_STAND_IN_REFUSE
fi
exec ${quote(process.execPath)} ${quote(AGENT)} acp
`,
    { mode: 0o755 }
  )
  // `vibe` on the PATH: its argv and the tab it runs for noted in a file of
  // the run, then the tab stays up as the real CLI waits at its prompt.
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
const firstLines = (texts) => texts.map((text) => text.split('\n')[0].trim())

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
  const isSet = (f, sessionId, configId) =>
    f?.method === 'session/set_config_option' &&
    f.params?.sessionId === sessionId &&
    (configId === undefined || f.params?.configId === configId)
  let app = null
  let win = null
  const errors = []
  // Which part a page error came in, for its report.
  let phase = 'launch'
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
  /** A part that throws, or outlives its deadline, fails on its own line;
   *  the next part still runs. */
  const part = async (name, body, deadline = PART_MS) => {
    phase = name
    let timer
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve('late'), deadline)
    })
    const done = body().then(
      () => 'done',
      (error) => error
    )
    const outcome = await Promise.race([done, late])
    clearTimeout(timer)
    if (outcome === 'late')
      check(`${name}: the part went to its end within ${deadline / 1000} s`, false, {
        onScreen: await screenText()
      })
    else if (outcome !== 'done')
      check(`${name}: the part went to its end`, false, {
        error: String(outcome?.stack ?? outcome)
          .split('\n')
          .slice(0, 8)
          .join('\n'),
        onScreen: await screenText()
      })
  }
  /** What the window shows, for a part that failed: its size, whether it is
   *  shown, what covers its middle, its last words. */
  const screenText = async () =>
    win
      ? {
          window: await win
            .evaluate(() => {
              const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
              return {
                width: innerWidth,
                height: innerHeight,
                visibility: document.visibilityState,
                middle: top ? `${top.tagName}.${String(top.className).slice(0, 80)}` : null,
                dialogs: [...document.querySelectorAll('[role="dialog"]')].map((d) =>
                  (d.textContent ?? '').slice(0, 120)
                )
              }
            })
            .catch((error) => String(error)),
          text: (
            await win
              .locator('body')
              .innerText({ timeout: 2_000 })
              .catch(() => '')
          ).slice(-600)
        }
      : null
  /** The app closed, or its process stopped when it will not close. */
  const closeApp = async () => {
    if (!app) return
    const closing = app
    app = null
    let timer
    const closed = await Promise.race([
      closing.close().then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), 45_000)
      })
    ])
    clearTimeout(timer)
    if (!closed) {
      check('the app closed within 45 s', false)
      closing.process()?.kill('SIGKILL')
    }
  }
  const launch = async (settleMs = 0) => {
    const launched = await launchApp(w.DIR, {
      server,
      args: ['--test-no-machine-usage'],
      env,
      settleMs
    })
    app = launched.app
    win = launched.win
    watch(win)
    await until(async () => {
      try {
        return await callMcp(app, 'list', {})
      } catch {
        return false
      }
    })
    // A relaunch after a tab died with the app (the part 2 terminal, no tmux)
    // asks whether to bring it back: the app's own question, answered Restore,
    // which also brings back every chat.
    const prompt = win.locator('[role="dialog"]').filter({ hasText: 'Restore previous session?' })
    if (
      await prompt
        .first()
        .isVisible()
        .catch(() => false)
    )
      await prompt
        .getByRole('button', { name: 'Restore', exact: true })
        .click({ timeout: 10_000 })
        .catch(() => undefined)
  }
  let userData = w.DIR
  const folders = () => [...new Set([userData, w.DIR, separateServerDataDir(w.DIR)])]
  const recordFiles = (id) => folders().flatMap((folder) => recordFilesOf(folder, id))
  const records = (id) => recordFiles(id).map((file) => JSON.parse(readFileSync(file, 'utf8')))
  const pane = (id) => win.locator(`.chat-host[data-session-id="${id}"]`)
  const chat = (id) => pane(id).locator('[data-testid="chat-view"]').first()
  // By their label in the DOM: a chat restored behind another view still names them.
  const modelChip = (id) => chat(id).locator('button[aria-label="Model"]').first()
  const levelChip = (id) => chat(id).locator('button[aria-label="Reasoning effort"]').first()
  const chipText = async (chip) => (await chip.innerText({ timeout: 1_000 }).catch(() => '')).trim()
  /** The chat's buttons and its last words, for a check that failed. */
  const chatSays = async (id) => ({
    visible: await chat(id)
      .isVisible()
      .catch(() => null),
    buttons: await chat(id)
      .locator('button[aria-label]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
      .catch(() => null),
    text: (
      await chat(id)
        .innerText({ timeout: 2_000 })
        .catch(() => '')
    ).slice(-400)
  })
  const tabIds = async () => (await callMcp(app, 'list', {})).sessions.map((s) => s.id)
  const newTab = async (before) =>
    until(async () => (await tabIds()).find((id) => !before.includes(id)) ?? null, { tries: 80 })
  /** The Vibe session a chat's record keeps, once it has one. */
  const sessionOf = async (id) =>
    (
      await until(async () => records(id).find((r) => UUID.test(r.vibeSessionId ?? '')), {
        tries: 80
      })
    )?.vibeSessionId
  const setMode = async (mode) => {
    await win.evaluate(
      (mode) => window.electronAPI.launchSettingsSet({ interactionMode: mode }),
      mode
    )
    await until(async () =>
      (await win.evaluate(() => window.electronAPI.launchSettingsGet())).interactionMode === mode
        ? true
        : null
    )
    await win.waitForTimeout(300)
  }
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
  /** The launcher's menu, the Vibe row hovered: its model rows once read. */
  const vibeRows = async () => {
    await markHarnessesInstalled(win)
    if ((await win.locator('[data-harness-row="vibe"]').count()) === 0) {
      await win.click('.launcher-caret')
      await win.locator('[data-harness-row="vibe"]').first().waitFor({ timeout: 10_000 })
    }
    await win.locator('[data-harness-row="vibe"]').first().hover()
    const rows = win.locator('[role="menu"] [data-harness-model]')
    return until(
      async () => {
        const keys = await rows.evaluateAll((els) =>
          els.map((el) => el.getAttribute('data-harness-model'))
        )
        return keys.length > 0 && !keys.includes('loading') ? rows : null
      },
      { tries: 120 }
    )
  }
  const closeMenus = async () => {
    for (let i = 0; i < 3 && (await win.locator('[role="menu"]').count()) > 0; i++) {
      await win.keyboard.press('Escape').catch(() => undefined)
      await win.waitForTimeout(200)
    }
  }
  const openLevelMenu = async (id) => {
    await levelChip(id).click()
    const menu = win.locator('.chat-model-menu[aria-label="Reasoning efforts"]')
    await menu.waitFor({ timeout: 10_000 })
    return menu
  }
  const footer = () => win.locator('.sidebar-footer-line[data-usage-provider="vibe"]').first()
  const back = () =>
    win.getByRole('button', { name: 'Back to sessions', exact: true }).click({ timeout: 10_000 })
  /** Settings → Usage, Vibe's page, opened from the foot's Settings button. */
  const vibeUsagePage = async () => {
    // A window just relaunched may take the click before it can act on it
    // (seen once at a load average of 77): the click is made again until the
    // settings are there.
    const row = win.locator('[data-settings-nav-row="usage"]')
    await until(
      async () => {
        if (await row.isVisible().catch(() => false)) return true
        await win
          .click('.sidebar-footer-btn[aria-label="Settings"]', { timeout: 5_000 })
          .catch(() => undefined)
        return row
          .waitFor({ timeout: 5_000 })
          .then(() => true)
          .catch(() => null)
      },
      { tries: 5 }
    )
    await row.click()
    const page = win.locator('[data-settings-page="usage"]')
    await page.waitFor({ timeout: 10_000 })
    await page.getByRole('button', { name: 'Vibe', exact: true }).first().click()
    const panel = win.locator('div[data-usage-provider="vibe"]')
    await panel.waitFor({ timeout: 10_000 })
    return panel
  }
  const panelText = async (panel) => (await panel.innerText().catch(() => '')).replace(/\s+/g, ' ')

  // The tabs the later parts come back to.
  let smallTab = null // part 2: opened from the launcher on Stand-in Small
  let levelsTab = null // part 3: Stand-in Small at High
  let smallSid = null
  let levelsSid = null
  try {
    await launch()
    await win.evaluate(() => window.electronAPI.preferencesSet('tmuxMode', false))
    userData = await app.evaluate(({ app }) => app.getPath('userData'))

    await part('1. the launcher lists the models', async () => {
      const rows = await vibeRows()
      const labels = rows ? firstLines(await rows.allInnerTexts()) : []
      equal(
        'the Vibe row offers Default, Stand-in Large, Stand-in Small',
        JSON.stringify(labels),
        JSON.stringify(MODEL_ROWS)
      )
      const all = frames()
      const readAt = all.findIndex(
        (f) =>
          f?.method === 'session/new' &&
          typeof f.params?.cwd === 'string' &&
          !f.params.cwd.startsWith(w.ROOT) &&
          path.basename(f.params.cwd).startsWith('clave-vibe-')
      )
      const deleted = all.slice(readAt + 1).find((f) => f?.method === '_session/delete')
      const readSid = deleted?.params?.sessionId
      check(
        'the read opened a session in a folder of its own and deleted it',
        readAt >= 0 && UUID.test(readSid ?? ''),
        all.map((f) => ({ method: f?.method, cwd: f?.params?.cwd }))
      )
      check(
        'the read sent no prompt',
        !all.some((f) => f?.method === 'session/prompt'),
        all.map((f) => f?.method)
      )
      const accountReads = all.filter(
        (f) => f?.method === '_account/read' && f.params?.sessionId === readSid
      ).length
      check('the account was read on that session, or not at all', accountReads <= 1, accountReads)
      const tabs = await win.evaluate(() => window.electronAPI.sessionsList())
      equal(
        'no Vibe tab was opened by the read',
        tabs.filter((s) => s.adapterId === 'vibe-chat' || s.provider === 'vibe').length,
        0
      )
    })

    await part('2. a model picked in the launcher opens its tab on it', async () => {
      await closeMenus()
      await setMode('chat')
      const before = await tabIds()
      const rows = await vibeRows()
      await rows.filter({ hasText: 'Stand-in Small' }).first().click()
      smallTab = await newTab(before)
      check('the chat tab opened', !!smallTab)
      await chat(smallTab).waitFor({ timeout: 20_000 })
      smallSid = await sessionOf(smallTab)
      const reads = await until(
        async () =>
          (await chipText(modelChip(smallTab))).includes('Stand-in Small') ? true : null,
        { tries: 60 }
      )
      check(
        'the chat’s model control reads Stand-in Small',
        !!reads,
        await chipText(modelChip(smallTab))
      )
      const record = await until(async () =>
        records(smallTab).find((r) => r.model === 'stand-in-small')
      )
      check(
        'the record has model: stand-in-small',
        !!record,
        records(smallTab).map((r) => ({ model: r.model, adapterId: r.adapterId }))
      )
      const set = frames().find(
        (f) => isSet(f, smallSid, 'model') && f.params?.value === 'stand-in-small'
      )
      check('the stand-in was set to stand-in-small', !!set, {
        sid: smallSid,
        sets: frames()
          .filter((f) => isSet(f, smallSid))
          .map((f) => `${f.params?.configId}=${f.params?.value}`)
      })

      await setMode('terminal')
      const argvBefore = jsonLines(w.ARGV).length
      const beforeTerm = await tabIds()
      const again = await vibeRows()
      await again.filter({ hasText: 'Stand-in Small' }).first().click()
      const term = await newTab(beforeTerm)
      if (term) await callMcp(app, 'focus', { sessionId: term }).catch(() => undefined)
      const ran = await until(() => jsonLines(w.ARGV).slice(argvBefore)[0] ?? null, {
        tries: 80
      })
      check(
        'in the terminal mode, vibe was started with --model stand-in-small',
        after(ran?.argv ?? [], '--model') === 'stand-in-small',
        ran?.argv
      )
      await setMode('chat')
    })

    await part('3. the thinking level follows the model', async () => {
      levelsTab = await openChat('levels', { model: 'stand-in-large' }, 'Vibe levels')
      levelsSid = await sessionOf(levelsTab)
      await until(async () => ((await levelChip(levelsTab).count()) > 0 ? true : null), {
        tries: 60
      })
      let menu = await openLevelMenu(levelsTab)
      equal(
        'on Stand-in Large the level control offers Medium, Low, High',
        JSON.stringify(firstLines(await menu.getByRole('menuitem').allInnerTexts())),
        JSON.stringify(['Medium', 'Low', 'High'])
      )
      await closeMenus()
      await modelChip(levelsTab).click()
      await win.locator('.chat-model-provider[data-adapter="vibe-chat"]').first().click()
      const models = win.locator('.chat-model-menu[aria-label="Models"]')
      await models.waitFor({ timeout: 10_000 })
      await models
        .getByRole('menuitem', { name: /Stand-in Small/ })
        .first()
        .click()
      const moved = await until(
        async () =>
          (await chipText(modelChip(levelsTab))).includes('Stand-in Small') &&
          (await chipText(levelChip(levelsTab))) === 'Low'
            ? true
            : null,
        { tries: 60 }
      )
      check('the chat moved to Stand-in Small, its level back on Low', !!moved, {
        model: await chipText(modelChip(levelsTab)),
        level: await chipText(levelChip(levelsTab))
      })
      await closeMenus()
      menu = await openLevelMenu(levelsTab)
      const offered = firstLines(await menu.getByRole('menuitem').allInnerTexts())
      equal(
        'on Stand-in Small the level control offers Low and High, no Medium',
        JSON.stringify(offered),
        JSON.stringify(['Low', 'High'])
      )
      await menu.getByRole('menuitem', { name: /High/ }).first().click()
      const sent = await until(
        () =>
          frames().find((f) => isSet(f, levelsSid, 'thinking') && f.params?.value === 'high') ??
          null,
        { tries: 60 }
      )
      check('the stand-in was sent thinking=high', !!sent, {
        sets: frames()
          .filter((f) => isSet(f, levelsSid))
          .map((f) => `${f.params?.configId}=${f.params?.value}`)
      })
      const record = await until(async () => records(levelsTab).find((r) => r.effort === 'high'))
      check(
        'the record’s effort is high',
        !!record,
        records(levelsTab).map((r) => ({ model: r.model, effort: r.effort }))
      )
    })

    await part('4. the context meter', async () => {
      const id = await openChat('meter', {}, 'Vibe meter')
      // A chat opened with no model named starts on the model and the level
      // last picked in a Vibe chat (part 3: Stand-in Small, High), and says
      // both on the tab.
      const sid = await sessionOf(id)
      const picked = await until(
        async () =>
          (await chipText(modelChip(id))).includes('Stand-in Small') &&
          (await chipText(levelChip(id))) === 'High'
            ? true
            : null,
        { tries: 60 }
      )
      check('a new chat opens on the model and the level last picked, and says both', !!picked, {
        model: await chipText(modelChip(id)),
        level: await chipText(levelChip(id))
      })
      equal(
        'the new session was set to them: stand-in-small, then high',
        JSON.stringify(
          frames()
            .filter((f) => isSet(f, sid, 'model') || isSet(f, sid, 'thinking'))
            .map((f) => `${f.params?.configId}=${f.params?.value}`)
        ),
        JSON.stringify(['model=stand-in-small', 'thinking=high'])
      )
      const count = chat(id).locator('.chat-context-count')
      const start = await until(async () => {
        const text = (await count.innerText().catch(() => '')).trim()
        return text === '0/400k' ? text : null
      })
      check(
        'after session/new the chat view’s meter reads 0/400k',
        !!start,
        await count.innerText().catch(() => null)
      )
      await win.evaluate(
        ({ id }) => window.electronAPI.sessionsWrite(id, { type: 'user_message', text: 'hello' }),
        { id }
      )
      const moved = await until(
        async () => ((await count.innerText().catch(() => '')).trim() === '1k/400k' ? true : null),
        { tries: 60 }
      )
      check(
        'after one message the chat view’s meter reads 1k/400k (used 1200 of 400000)',
        !!moved,
        await count.innerText().catch(() => null)
      )
      // The other two views, as the session menu switches them.
      const menu = win.locator('[role="menu"][aria-label="Session menu"]')
      const pick = async (name) => {
        let seen = null
        for (let attempt = 0; attempt < 3; attempt++) {
          await closeMenus()
          await pane(id)
            .getByLabel('Session menu', { exact: true })
            .first()
            .click({ timeout: 5_000 })
          await menu.waitFor({ timeout: 5_000 }).catch(() => undefined)
          seen = await menu
            .locator('.view-tile .view-tile-name')
            .allInnerTexts()
            .catch(() => null)
          const view = menu
            .locator('.view-tile')
            .filter({ has: win.locator('.view-tile-name', { hasText: new RegExp(`^${name}$`) }) })
          const clicked = await view
            .first()
            .click({ force: true, timeout: 5_000 })
            .then(() => true)
            .catch(() => false)
          if (clicked) return
        }
        throw new Error(`the session menu offered no ${name} to click: ${JSON.stringify(seen)}`)
      }
      await pick('Enclave')
      const enclave = pane(id).locator('[data-testid="terminal-view"]').first()
      const inEnclave = await until(async () => {
        if (!(await enclave.isVisible().catch(() => false))) return null
        const text = (
          await enclave
            .locator('.term-context')
            .first()
            .innerText()
            .catch(() => '')
        ).trim()
        return text.includes('1k/400k') ? text : null
      })
      check(
        'in the Enclave view the meter reads 1k/400k',
        !!inEnclave,
        await enclave
          .locator('.term-context')
          .first()
          .innerText()
          .catch(() => null)
      )
      await win.keyboard.press('Escape').catch(() => undefined)
      await pick('Folio')
      const folio = pane(id).locator('[data-testid="folio-view"]').first()
      const inFolio = await until(async () => {
        if (!(await folio.isVisible().catch(() => false))) return null
        const text = (
          await folio
            .locator('.chat-context-count')
            .first()
            .innerText()
            .catch(() => '')
        ).trim()
        return text === '1k/400k' ? text : null
      })
      check(
        'in the Folio view the meter reads 1k/400k',
        !!inFolio,
        await folio
          .locator('.chat-context-count')
          .first()
          .innerText()
          .catch(() => null)
      )
      await win.keyboard.press('Escape').catch(() => undefined)
      await pick('Chat')
      await chat(id).waitFor({ timeout: 10_000 })
      await win.keyboard.press('Escape').catch(() => undefined)
    })

    await part('7. the sidebar foot', async () => {
      await callMcp(app, 'focus', { sessionId: levelsTab })
      const line = await until(async () => {
        const text =
          (await footer()
            .textContent()
            .catch(() => '')) ?? ''
        return text.includes('% left') ? text : null
      })
      check(
        'the foot of a focused Vibe tab says 88% left · Vibe · Monthly · Pro',
        !!line && line.includes('88% left') && line.includes('Vibe · Monthly · Pro'),
        line ??
          (await footer()
            .textContent()
            .catch(() => null))
      )
      equal(
        'the foot names the cap Monthly · Pro',
        await footer()
          .getAttribute('data-usage-cap', { timeout: 5_000 })
          .catch(() => null),
        'Monthly · Pro'
      )
    })

    await part('6. the usage panel shows the plan', async () => {
      await footer().click()
      const panel = win.locator('div[data-usage-provider="vibe"]')
      await panel.waitFor({ timeout: 10_000 })
      const column = panel.locator('[data-usage-window="vibe-monthly"]')
      await until(async () => ((await column.count()) > 0 ? true : null), { tries: 60 })
      equal('one column', await panel.locator('[data-usage-window]').count(), 1)
      equal(
        'at the stand-in’s 12.5 %, rounded by the panel',
        await column
          .first()
          .locator('[aria-label]')
          .first()
          .getAttribute('aria-label')
          .catch(() => null),
        '13% used'
      )
      check(
        'the page names the window Monthly · Pro',
        (await panelText(panel)).includes('Monthly · Pro'),
        (await panelText(panel)).slice(0, 600)
      )
      await back()
    })

    await part('8. Settings → Harnesses sets the model a click opens', async () => {
      await win.click('.sidebar-footer-btn[aria-label="Settings"]')
      await win.locator('[data-settings-nav-row="agents"]').click()
      const select = win.locator('[data-settings-select="harness-model-vibe"]')
      await select.waitFor({ timeout: 30_000 })
      await select.click()
      const menu = win.locator('.select-menu')
      await menu.waitFor({ timeout: 10_000 })
      const options = menu.locator('.select-option')
      equal(
        'the select offers Default, Stand-in Large, Stand-in Small',
        JSON.stringify(firstLines(await options.allInnerTexts())),
        JSON.stringify(MODEL_ROWS)
      )
      await options.filter({ hasText: 'Stand-in Small' }).first().click()
      const saved = await until(async () =>
        (await win.evaluate(() => window.electronAPI.launchSettingsGet())).harnesses?.vibe
          ?.preferredModel === 'stand-in-small'
          ? true
          : null
      )
      check('the setting holds stand-in-small', !!saved)
      await back()
      await markHarnessesInstalled(win)
      const before = await tabIds()
      const framesBefore = frames().length
      await win.click('.launcher-caret')
      const row = win.locator('[data-harness-row="vibe"]').first()
      await row.waitFor({ timeout: 10_000 })
      await row.click()
      const id = await newTab(before)
      check('a click on the Vibe row opened a tab', !!id)
      const sid = id ? await sessionOf(id) : null
      const set = await until(
        () =>
          frames()
            .slice(framesBefore)
            .find((f) => isSet(f, sid, 'model') && f.params?.value === 'stand-in-small') ?? null,
        { tries: 60 }
      )
      const record = id
        ? await until(async () => records(id).find((r) => r.model === 'stand-in-small'))
        : null
      check(
        'it opened on stand-in-small: set on the session and kept on the record',
        !!set && !!record,
        {
          sets: frames()
            .slice(framesBefore)
            .filter((f) => isSet(f, sid))
            .map((f) => `${f.params?.configId}=${f.params?.value}`),
          records: id ? records(id).map((r) => r.model) : null
        }
      )
      await win.evaluate(() =>
        window.electronAPI.launchSettingsSet({ harnesses: { vibe: { preferredModel: null } } })
      )
    })

    await part('9. the agents’ launch listing', async () => {
      const handed = frames()
        .filter(
          (f) =>
            (f?.method === 'session/new' && f.params?.cwd === path.join(w.ROOT, 'levels')) ||
            (f?.method === 'session/load' && f.params?.sessionId === levelsSid)
        )
        .map((f) => (f.params?.mcpServers ?? []).find((s) => s?.name === 'clave'))
        .filter((s) => s?.url)
        .at(-1)
      const auth = (handed?.headers ?? []).find((h) => /^authorization$/i.test(h?.name ?? ''))
      const token = String(auth?.value ?? '').replace(/^Bearer /, '')
      check('a Vibe tab was handed Clave’s server', !!handed?.url && !!token)
      const client = mcpHttpClient(handed.url, token)
      await client.init()
      // One call more when the first is refused. The tool answers nothing
      // when its reads pass its ten seconds (`Clave did not respond to
      // "launchOptions" within 10000ms`, twice in thirteen runs on the
      // separate server, under load, on a Mac with the real CLIs): its
      // reads beside the model lists have no budget (PRDCT-6810). The lists
      // are read on and kept, so a second call finds them. The first answer
      // is printed; a listing that cannot name Vibe's models fails both.
      const first = await client.call('clave_launch_options', {})
      const rpc = toolErrored(first) ? await client.call('clave_launch_options', {}) : first
      check('clave_launch_options answered', !toolErrored(rpc), {
        first: toolErrored(first) ? (first?.error ?? first?.result?.content ?? null) : 'answered',
        second: rpc === first ? null : (rpc?.error ?? rpc?.result?.content ?? null)
      })
      if (toolErrored(first))
        console.log(
          `  NOTE  ${server}: clave_launch_options was refused once: ${JSON.stringify(first?.error ?? first?.result?.content ?? null).slice(0, 400)}`
        )
      const vibe = toolPayload(rpc)?.harnesses?.find((h) => h.id === 'vibe')
      equal(
        'Vibe’s models are Default and the two stand-in models',
        JSON.stringify((vibe?.models ?? []).map((m) => m.label)),
        JSON.stringify(MODEL_ROWS)
      )
      equal(
        'by the aliases Vibe takes',
        JSON.stringify((vibe?.models ?? []).map((m) => m.id)),
        JSON.stringify([null, 'stand-in-large', 'stand-in-small'])
      )
    })

    await part('5. a resumed chat keeps its model and level', async () => {
      await closeApp()
      // The sharper case on the launcher's tab: its record says Stand-in
      // Large, as if Vibe's own terminal had moved the session since. The
      // levels tab's record is left as it was.
      const files = smallTab ? recordFiles(smallTab) : []
      for (const file of files) {
        const record = JSON.parse(readFileSync(file, 'utf8'))
        writeFileSync(file, JSON.stringify({ ...record, model: 'stand-in-large' }))
      }
      check('the launcher tab’s record was edited to stand-in-large', files.length > 0, files)
      const before = frames().length
      await launch(3000)
      phase = '5. a resumed chat keeps its model and level (relaunched)'
      for (const [id, sid, name] of [
        [levelsTab, levelsSid, 'the levels tab'],
        [smallTab, smallSid, 'the launcher tab, its record edited']
      ]) {
        const backAgain = await until(async () => ((await tabIds()).includes(id) ? true : null))
        check(`${name} is back under its own id`, !!backAgain)
        await callMcp(app, 'focus', { sessionId: id })
        const loaded = await until(
          () =>
            frames()
              .slice(before)
              .find((f) => f?.method === 'session/load' && f.params?.sessionId === sid) ?? null,
          { tries: 80 }
        )
        check(`${name}: session/load of its session`, !!loaded)
        await chat(id).waitFor({ timeout: 20_000 })
        const model = await until(
          async () => ((await chipText(modelChip(id))).includes('Stand-in Small') ? true : null),
          { tries: 60 }
        )
        check(`${name} reads the session’s model, Stand-in Small`, !!model, {
          chip: await chipText(modelChip(id)),
          ...(await chatSays(id))
        })
        await new Promise((resolve) => setTimeout(resolve, 1500))
        const sets = frames()
          .slice(before)
          .filter(
            (f) =>
              isSet(f, sid) && (f.params?.configId === 'model' || f.params?.configId === 'thinking')
          )
          .map((f) => `${f.params?.configId}=${f.params?.value}`)
        equal(`${name}: no set of model or thinking after the load`, JSON.stringify(sets), '[]')
      }
      const level = await until(
        async () => ((await chipText(levelChip(levelsTab))) === 'High' ? true : null),
        { tries: 60 }
      )
      check('the levels tab is back at High', !!level, {
        chip: await chipText(levelChip(levelsTab)),
        ...(await chatSays(levelsTab))
      })
      const rewritten = await until(async () =>
        records(smallTab).find((r) => r.model === 'stand-in-small')
      )
      check(
        'the edited record says the session’s model again',
        !!rewritten,
        records(smallTab).map((r) => r.model)
      )
    })

    await part('6. the usage page signed out', async () => {
      await closeApp()
      writeFileSync(path.join(w.ROOT, '.vibe-signed-out'), '')
      await launch()
      const panel = await vibeUsagePage()
      const said = await until(
        async () => ((await panelText(panel)).includes(SIGN_IN) ? true : null),
        { tries: 80 }
      )
      check('the page says to sign in', !!said, (await panelText(panel)).slice(0, 600))
      check(
        'and offers the retry',
        (await panel.getByRole('button', { name: 'Retry', exact: true }).count()) > 0
      )
      equal('no column', await panel.locator('[data-usage-window]').count(), 0)
    })

    await part('6. the usage page on an API key', async () => {
      await closeApp()
      rmSync(path.join(w.ROOT, '.vibe-signed-out'), { force: true })
      writeFileSync(path.join(w.ROOT, '.vibe-account'), 'api')
      await launch()
      const panel = await vibeUsagePage()
      const said = await until(
        async () => ((await panelText(panel)).includes(API_KEY) ? true : null),
        { tries: 80 }
      )
      check('the page says Vibe is on an API key', !!said, (await panelText(panel)).slice(0, 600))
      equal('no column', await panel.locator('[data-usage-window]').count(), 0)
    })

    // ── 10. No page error ──
    // A relaunch's window that asks its server before the server is up
    // raises one uncaught "Clave's server at <url> did not answer" in some
    // runs (PRDCT-4198, set apart the same way by vibe-chat.spec.mjs).
    const serverNotUp = (error) =>
      /: Clave's server at http:\/\/127\.0\.0\.1:\d+ did not answer$/.test(
        String(error).split('\n')[0]
      )
    // The same window may read a restored chat before the server holds its
    // tab: the server's word for that (`{ "id": "<tab>" }`) is left uncaught,
    // in some runs, on the separate server (one run in four on 19 December
    // 2026). It is the rejection a tab moved back to its chat leaves
    // (PRDCT-6781): set apart by its shape and by the parts that relaunch,
    // one at most for each of them; any other page error is a gate.
    const RELAUNCHES = [
      '5. a resumed chat keeps its model and level',
      '6. the usage page signed out',
      '6. the usage page on an API key'
    ]
    const relaunchOf = (error) => {
      const first = String(error).split('\n')[0]
      const part = RELAUNCHES.find((name) => first.startsWith(name))
      const rest = part ? first.slice(part.length).replace(/^ \(relaunched\)/, '') : ''
      return part && /^: \{ "id": "[0-9a-f-]+" \}$/.test(rest) ? part : null
    }
    const tabNotHeld = (error) => relaunchOf(error) !== null
    check(
      'no page error',
      errors.filter((error) => !serverNotUp(error) && !tabNotHeld(error)).length === 0,
      { errors, consoleErrors: consoleErrors.slice(-8) }
    )
    check(
      'at most one page error for a server not up yet at each relaunch',
      errors.filter(serverNotUp).length <= 3,
      { errors: errors.filter(serverNotUp) }
    )
    check(
      'at most one page error for a restored tab the server does not hold yet at each relaunch',
      RELAUNCHES.every((part) => errors.filter((error) => relaunchOf(error) === part).length <= 1),
      { errors: errors.filter(tabNotHeld) }
    )
  } finally {
    await closeApp()
  }
}

export async function run(t) {
  // A mode that throws fails on its own line; the other still runs.
  for (const server of ['in-process', 'separate'])
    await runMode(t, server).catch((error) =>
      t.check(`${server}: the run went to its end`, false, error?.stack ?? String(error))
    )
}
