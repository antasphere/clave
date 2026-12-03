/**
 * A window whose connection to a Clave server drops while the server's tabs
 * change shows each of them as the server has it once the connection is back
 * (PRDCT-5397). On the fleet harness: one standalone server, the window's push
 * socket cut in front of it by the forwarding observer while HTTP stays up
 * (a sleep, a network gone: the socket dies, the tabs go on), the tabs
 * changed on the server meanwhile, the socket let through again and the
 * window asked to look at once, as its focus does.
 *
 * Fails if any state the window held before the cut is still shown after the
 * reconnect: a background agent's card, the card of a subagent the turn
 * waited on (answered hundreds of events before the reconnect, in the Chat
 * and the Terminal view alike), a message waiting for the agent, a question
 * the agent stopped waiting on; or if what happened meanwhile is missing: the
 * card of a call started then, a message the agent handed back unsent (it
 * comes back to the composer), the turns said, the unread mark of a turn that
 * ended, whether the window saw it start or not; a tab renamed, closed or
 * opened on the server; the screen of a terminal.
 *
 * And what the server can tell again (PRDCT-5399): a limit its CLI reported,
 * and the account serving again, while the window was away (the limit card,
 * the open report); an account switch made in the window never brings its
 * old report back, through reads of the server and a reconnect; a group
 * renamed in the server's workspace file while away, and a reconnect with no
 * edit reading, writing and asking nothing; a lane opened on the server
 * showing as one entry, and the tab that joined it while away; a project
 * reading made while away naming the tab's project.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { REPO, callMcp, stubReviewDialog } from './harness.mjs'
import {
  connectMac,
  eventually,
  fleetWorld,
  owned,
  request,
  showServer
} from './fixtures/fleet-world.mjs'

const inject = (server, id, events) =>
  server.fixture.evaluate(
    ({ id, events }) => {
      for (const event of events) globalThis.__claveE2E.echo.inject(id, { kind: 'event', event })
    },
    { id, events }
  )

/** Whether `fn` comes true within four seconds, read every 100 ms: every
 *  check after the reconnect reads the window once its own re-reads ran. */
async function settles(fn) {
  for (let i = 0; i < 40; i++) {
    if (await fn()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// PRDCT-5399: the server's two Claude accounts, their tokens invented.
const WORK_TOKEN = `sk-ant-oat01-reconnect-work-${'w'.repeat(56)}`
const PLAY_TOKEN = `sk-ant-oat01-reconnect-play-${'p'.repeat(56)}`

/** The server's workspace file: one group with one terminal that runs on
 *  its own, an elevated file nobody trusted, so every read of it asks. */
const groupFile = (name, command) => ({
  $schema: 'clave/1.0',
  name,
  cwd: '.',
  color: 'teal',
  sessions: [],
  terminals: [{ command, commandMode: 'auto', cwd: '.', color: 'teal', icon: 'terminal' }]
})

/** A tab's record on the server's disk, by its id: what the server keeps
 *  without telling anyone, as another client's edit would. */
function serverRecordFile(server, id) {
  const stack = [server.dataDir]
  while (stack.length) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!['repo', 'node_modules', '.git'].includes(entry.name)) stack.push(full)
      } else if (dir.endsWith('session-records') && entry.name.endsWith('.json')) {
        if (JSON.parse(readFileSync(full, 'utf8')).id === id) return full
      }
    }
  }
  throw new Error(`no record of ${id} on the server`)
}

export async function run(t) {
  const world = await fleetWorld('reconnect-truth', { count: 1 })
  try {
    const [server] = world.servers
    const [observer] = await world.observeFiles()
    await request(server, '/launch-profiles', {
      profile: {
        id: 'reconnect-codex',
        name: 'Reconnect recording Codex',
        family: 'codex',
        command: [process.execPath, path.join(REPO, 'tests/e2e/fixtures/reconnect-codex.mjs')],
        additionalArgs: []
      }
    })
    // PRDCT-5399: the server's accounts, its usage reads answered here, never
    // a provider's; a Claude chat over a stand-in CLI; a workspace file.
    const answerUsageHere = () =>
      server.fixture.evaluate(() => {
        const { usageClock } = globalThis.__claveE2E
        if (!usageClock) throw new Error('the daemon has no usage clock fixture')
        usageClock.claude.source.read = async () => {
          const now = Date.now()
          return {
            windows: [
              {
                key: 'session:Current session (5h)',
                label: 'Current session (5h)',
                kind: 'session',
                scope: null,
                usedPercentage: 20,
                resetsAt: now + 3_600_000,
                severity: null
              }
            ],
            fetchedAt: now
          }
        }
      })
    await answerUsageHere()
    const work = await request(server, '/accounts/claude', { label: 'Work' })
    await request(server, '/accounts/claude/token', { id: work.id, token: WORK_TOKEN })
    const play = await request(server, '/accounts/claude', { label: 'Play' })
    await request(server, '/accounts/claude/token', { id: play.id, token: PLAY_TOKEN })
    await request(server, '/launch-profiles', {
      profile: {
        id: 'reconnect-claude',
        name: 'Reconnect recording Claude',
        family: 'claude',
        command: [process.execPath, path.join(REPO, 'tests/e2e/fixtures/reconnect-claude.mjs')],
        additionalArgs: []
      }
    })
    const profile = path.join(server.root, '.clave', 'workspaces', 'default.clave')
    mkdirSync(path.dirname(profile), { recursive: true })
    writeFileSync(profile, JSON.stringify(groupFile('Reconnect pin', 'echo one')))
    const mac = await world.mac('a')
    const { win } = mac
    // The trust question of the untrusted file, answered « Open safely ».
    const dialogs = await stubReviewDialog(mac.app, { response: 0, checkboxChecked: false })
    await connectMac(mac, world.servers, { ui: false })
    const owner = mac.owners[0].id
    const key = (id) => owned('session', owner, id)
    await win.evaluate(() => {
      globalThis.fleetStates = {}
      window.electronAPI.onFleetStatus((s) => {
        globalThis.fleetStates[s.serverId] = s.state
      })
    })
    const fleetState = () => win.evaluate((id) => globalThis.fleetStates[id] ?? null, owner)
    const start = (options = { claudeMode: true, launchProfileId: 'dev-echo-adapter' }) =>
      request(server, '/sessions/start', { cwd: server.root, options })
    const codex = () => start({ codexMode: true, launchProfileId: 'chat:codex:reconnect-codex' })
    const say = (id, text) =>
      request(server, '/sessions/write', { id, input: { type: 'user_message', text } })
    const serverState = async (id) =>
      (await request(server, '/sessions')).find((s) => s.id === id)?.state
    // Codex rests on idle, Claude on done (`shared/turn-state.ts`).
    const atRest = async (id) => ['idle', 'done'].includes(await serverState(id))
    const row = (id) => win.locator(`[data-sidebar-item-id="${key(id)}"]`)
    const status = (id) =>
      row(id)
        .locator('.sidebar-tab-status')
        .first()
        .getAttribute('data-status', { timeout: 2_000 })
        .catch(() => null)
    // The window's connection drops; `meanwhile` changes the server's tabs;
    // the connection comes back and the window looks at once.
    const away = async (meanwhile) => {
      const before = observer.pushConnections
      observer.pausePush()
      await eventually(
        async () => (await fleetState()) !== 'connected',
        'the window sees its connection go'
      )
      await meanwhile()
      observer.resumePush()
      await win.evaluate(() => window.dispatchEvent(new Event('focus')))
      await eventually(
        async () => (await fleetState()) === 'connected' && observer.pushConnections > before,
        'the window reconnects'
      )
    }

    // ── The tabs as the window first sees them ──
    const shown = await start()
    const other = await start()
    const closing = await start()
    // Two Codex tabs, which carry their state into the sidebar: one already
    // at work when the connection drops, one at rest until the window is away.
    const busy = await codex()
    const quiet = await codex()
    await showServer(mac, 0)
    for (const id of [shown.id, other.id, closing.id, busy.id, quiet.id]) await row(id).waitFor()
    await row(shown.id).click()
    const chat = win.locator(`[data-session-id="${key(shown.id)}"] [data-testid="chat-view"]`)
    await chat.waitFor()
    await inject(server, shown.id, [
      { type: 'state_change', state: 'working' },
      {
        type: 'background_tasks',
        tasks: [{ id: 'bg-1', kind: 'agent', description: 'a verifier', startedAt: Date.now() }]
      },
      {
        type: 'tool_call',
        id: 'fg-1',
        name: 'Agent',
        input: { subagent_type: 'Explore', description: 'a reviewer' }
      },
      {
        type: 'waiting_messages',
        messages: [
          { id: 'w-1', text: 'a message that waits for the agent' },
          { id: 'w-2', text: 'a second thought, handed back unsent' }
        ],
        takes: 'turn'
      },
      {
        type: 'permission_request',
        id: 'q-1',
        description: 'Run the probe?',
        toolName: 'Bash',
        input: { command: 'ls' },
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    ])
    await say(busy.id, '[slow] a turn that ends while the window is away')
    // Every view of a tab is mounted and all but one hidden: the checks read
    // the chat view on screen.
    const background = chat.locator('.work-card', { hasText: 'a verifier' })
    const subagent = chat.locator('.work-card', { hasText: 'a reviewer' })
    // The tab's Terminal view, mounted hidden beside its Chat view, keeps
    // its own cards from the same stream.
    const terminalView = win.locator(
      `[data-session-id="${key(shown.id)}"] [data-testid="terminal-view"]`
    )
    const subagentThere = terminalView.locator('.work-card', { hasText: 'a reviewer' })
    const startedAway = chat.locator('.work-card', { hasText: 'a tester' })
    const startedAwayThere = terminalView.locator('.work-card', { hasText: 'a tester' })
    const waiting = chat.locator('[data-waiting-message="w-1"]')
    const handedBack = chat.locator('[data-waiting-message="w-2"]')
    const composer = chat.getByRole('textbox', { name: 'Message' })
    const question = chat.locator('.chat-prompt', { hasText: '$ ls' })
    await eventually(async () => (await background.count()) === 1, 'the background card shows')
    await eventually(async () => (await subagent.count()) === 1, 'the subagent card shows')
    await eventually(
      async () => (await subagentThere.count()) === 1,
      'the subagent card shows in the Terminal view'
    )
    await eventually(async () => (await handedBack.count()) === 1, 'the second message waits')
    await eventually(async () => (await waiting.count()) === 1, 'the waiting message shows')
    await eventually(async () => (await question.count()) === 1, 'the question shows')
    await eventually(async () => (await status(busy.id)) === 'working', 'the busy tab works')
    // The quiet tab ran a turn the window saw end, and was looked at since:
    // at rest, with nothing new, before the connection drops.
    await say(quiet.id, 'a first turn the window sees')
    await eventually(async () => (await status(quiet.id)) === 'unread', 'the first turn is news')
    await row(quiet.id).click()
    await eventually(async () => (await status(quiet.id)) === 'idle', 'the news is read')
    await row(shown.id).click()
    await chat.waitFor()

    // ── Away: the turns go on, the tabs change ──
    await away(async () => {
      await inject(server, shown.id, [
        { type: 'background_tasks', tasks: [] },
        { type: 'tool_result', id: 'fg-1', output: 'reviewed' },
        // The turn goes on long after: more than a page of its timeline, in
        // words rather than calls, so no bound on the calls a host holds
        // could end the card in its stead.
        ...Array.from({ length: 300 }, (_, i) => ({
          type: 'assistant_text',
          delta: `a note on the way, number ${i}`,
          final: true
        })),
        {
          type: 'tool_call',
          id: 'fg-3',
          name: 'Agent',
          input: { subagent_type: 'Explore', description: 'a tester' }
        },
        {
          type: 'waiting_messages',
          messages: [{ id: 'w-2', text: 'a second thought, handed back unsent' }],
          takes: 'turn'
        },
        { type: 'user_message', text: 'a message that waits for the agent' },
        {
          type: 'waiting_messages',
          messages: [],
          takes: 'turn',
          returned: {
            why: 'refused',
            messages: [{ id: 'w-2', text: 'a second thought, handed back unsent' }]
          }
        },
        { type: 'permission_withdrawn', id: 'q-1' },
        { type: 'assistant_text', delta: 'answered while the window was away', final: true }
      ])
      await say(quiet.id, 'a whole turn while the window is away')
      await eventually(() => atRest(busy.id), 'the busy tab’s turn ends on the server')
      await eventually(
        async () =>
          (await atRest(quiet.id)) &&
          JSON.stringify(await request(server, `/sessions/history?id=${quiet.id}`)).includes(
            'Answered: a whole turn'
          ),
        'the quiet tab’s turn runs and ends on the server'
      )
      await request(server, '/sessions/rename', { id: other.id, name: 'Renamed while away' })
      await request(server, '/sessions/stop', { id: closing.id })
    })

    t.check(
      'a background agent that ended while the window was away leaves its card',
      await settles(async () => (await background.count()) === 0)
    )
    t.check(
      'a subagent the turn waited on that ended 300 events before the reconnect leaves its card, the turn still running',
      await settles(async () => (await subagent.count()) === 0)
    )
    t.check(
      'and it leaves the Terminal view’s cards too',
      await settles(async () => (await subagentThere.count()) === 0)
    )
    t.check(
      'a subagent started while the window was away has its card, in both views',
      await settles(
        async () => (await startedAway.count()) === 1 && (await startedAwayThere.count()) === 1
      )
    )
    t.check(
      'a message the agent took meanwhile leaves the waiting stack',
      await settles(async () => (await waiting.count()) === 0)
    )
    t.check(
      'a message the agent handed back unsent meanwhile leaves the stack and comes back to the composer',
      await settles(
        async () =>
          (await handedBack.count()) === 0 &&
          (await composer.inputValue()).includes('a second thought, handed back unsent')
      ),
      await composer.inputValue()
    )
    t.check(
      'a question the agent stopped waiting on meanwhile leaves the dock',
      await settles(async () => (await question.count()) === 0)
    )
    t.check(
      'the turns said meanwhile are in the chat',
      await settles(
        async () =>
          (await chat
            .locator('.chat-turn[data-role="assistant"]', {
              hasText: 'answered while the window was away'
            })
            .count()) === 1
      )
    )
    t.check(
      'a tab whose turn ended meanwhile, seen at work before the drop, is marked unread',
      await settles(async () => (await status(busy.id)) === 'unread'),
      await status(busy.id)
    )
    t.check(
      'a tab that ran a whole turn meanwhile is marked unread',
      await settles(async () => (await status(quiet.id)) === 'unread'),
      await status(quiet.id)
    )
    t.check(
      'a tab renamed on the server meanwhile carries its new name',
      await settles(async () => (await row(other.id).innerText()).includes('Renamed while away'))
    )
    t.check(
      'a tab closed on the server meanwhile leaves the sidebar',
      await settles(async () => (await row(closing.id).count()) === 0)
    )

    // ── A tab opened meanwhile, and a terminal's screen ──
    // A shell that prints its mark when the spec drops a file beside it: what
    // it prints while the window is away is the server's alone.
    const terminal = await start({
      claudeMode: false,
      initialCommand:
        'while :; do if [ -f go ]; then rm go; echo "MARK-$((40+2))-WHILE-AWAY"; fi; sleep 0.2; done',
      autoExecute: true
    })
    await row(terminal.id).waitFor()
    await row(terminal.id).click()
    const screen = win.locator(`[data-terminal-tile="${key(terminal.id)}"] .xterm-rows`)
    await screen.waitFor()
    let added
    await away(async () => {
      writeFileSync(path.join(server.root, 'go'), '')
      added = await start()
      await eventually(
        async () => !existsSync(path.join(server.root, 'go')),
        'the shell prints its mark on the server while the window is away'
      )
    })
    t.check(
      'a tab opened on the server meanwhile joins the sidebar',
      await settles(async () => (await row(added.id).count()) === 1)
    )
    t.check(
      'the terminal shows what it printed meanwhile',
      await settles(async () => (await screen.innerText()).includes('MARK-42-WHILE-AWAY')),
      await screen.innerText()
    )

    // ── PRDCT-5399: a server tab's lane, and its project reading ──
    const stored = (id) =>
      win.evaluate((tab) => {
        const s = window.__claveSessionStoreForTests.getState().sessions.find((x) => x.id === tab)
        return s
          ? {
              work: s.work ?? null,
              projects: s.projects ?? null,
              limitReported: s.limitReported ?? null,
              alive: s.alive,
              claudeProfileId: s.claudeProfileId ?? null
            }
          : null
      }, key(id))
    const lead = await start({ claudeMode: false })
    const verifier = await start({ claudeMode: false })
    for (const id of [lead.id, verifier.id]) await row(id).waitFor()
    const unit = 'reconnect-wave/lane-a'
    const assign = (id, role) =>
      request(server, '/sessions/work', {
        id,
        change: {
          type: 'assign',
          work: {
            unit,
            kind: 'lane',
            label: 'Lane A',
            wave: 'reconnect-wave',
            waveLabel: 'Reconnect wave',
            role
          }
        }
      })
    await assign(lead.id, 'lead')
    const entry = win.locator(`[data-work-unit="${unit}"]`)
    t.check(
      'a lane opened on the server shows as one entry in the window',
      await settles(async () => (await entry.count()) === 1),
      await entry.count()
    )
    const reading = {
      status: 'decided',
      picks: [{ file: '/w/quill/.clave/workspaces/default.clave', name: 'Quill', p: 0.95 }],
      fits: 0.92,
      readAt: 1_000,
      model: 'jev-1.14.0',
      basis: 'basis-quill'
    }
    await away(async () => {
      await assign(verifier.id, 'verifier')
      const file = serverRecordFile(server, lead.id)
      writeFileSync(
        file,
        JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), projects: reading })
      )
    })
    t.check(
      'right after a cut, the lane is still one entry, with the tab that joined it meanwhile',
      await settles(
        async () =>
          (await entry.count()) === 1 && (await stored(verifier.id))?.work?.role === 'verifier'
      ),
      JSON.stringify(await stored(verifier.id))
    )
    // The lane's menu acts through the window's own call: on a server tab,
    // the server that owns it changes its record.
    const serverWork = async (id) =>
      (await request(server, '/sessions/records')).find((r) => r.id === id)?.work ?? null
    await win.evaluate(
      (tab) => window.electronAPI.sessionsChangeWork(tab, { type: 'complete' }),
      key(verifier.id)
    )
    t.check(
      'a lane action made from the window on a server tab changes that server’s record',
      await settles(async () => (await serverWork(verifier.id))?.standing === 'completed'),
      JSON.stringify(await serverWork(verifier.id))
    )
    const listedProjects = async () =>
      (await callMcp(mac.app, 'list', {})).sessions.find((s) => s.id === key(lead.id))?.projects
    t.check(
      'a project reading made while the window was away names the tab’s project right after the reconnect',
      await settles(async () => (await listedProjects())?.names?.[0]?.name === 'Quill'),
      JSON.stringify(await listedProjects())
    )

    // ── PRDCT-5399: a group defined in the server's workspace file ──
    const picker = async (name) => {
      await win.getByRole('button', { name: 'Add a group', exact: true }).click()
      const dialog = win.getByRole('dialog', { name: 'Add a group', exact: true })
      try {
        return await settles(async () =>
          (await win.locator('.group-picker-card').allTextContents()).some((s) => s.includes(name))
        )
      } finally {
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
      }
    }
    t.check('the server’s group is listed as its file names it', await picker('Reconnect pin'))
    const asked = (await dialogs()).length
    const touched = (from) =>
      observer.entries
        .slice(from)
        .filter((e) => ['/workspace-files/read', '/workspace-files/write'].includes(e.path))
        .map((e) => e.path)
    const untouched = observer.entries.length
    await away(async () => {})
    await pause(1500)
    t.check(
      'a reconnect with no edit to the group file reads nothing, writes nothing and asks nothing',
      touched(untouched).length === 0 && (await dialogs()).length === asked,
      JSON.stringify({ touched: touched(untouched), asked, now: (await dialogs()).length })
    )
    await away(async () => {
      writeFileSync(profile, JSON.stringify(groupFile('Renamed while away', 'echo two')))
      await pause(600)
    })
    t.check(
      'a group renamed in the server’s file while away shows its new name right after the reconnect',
      await picker('Renamed while away')
    )

    // ── PRDCT-5399: a server tab's limit report ──
    const limitDir = path.join(server.root, 'limit-chat')
    mkdirSync(limitDir, { recursive: true })
    const control = (name) => path.join(limitDir, name)
    const chatTab = await request(server, '/sessions/start', {
      cwd: limitDir,
      options: {
        claudeMode: true,
        launchProfileId: 'chat:claude:reconnect-claude',
        claudeProfileId: work.id,
        claudeProfileLabel: 'Work'
      }
    })
    await row(chatTab.id).waitFor()
    await row(chatTab.id).click()
    const limitPane = win.locator(`[data-session-id="${key(chatTab.id)}"]`)
    await limitPane.locator('[data-testid="chat-view"]').first().waitFor()
    const ended = () =>
      limitPane
        .locator('[data-chat-ended]')
        .first()
        .getAttribute('data-chat-ended', { timeout: 500 })
        .catch(() => null)
    const record = async () =>
      (await request(server, '/sessions/records')).find((r) => r.id === chatTab.id)
    writeFileSync(control('out'), '')
    await away(async () => {
      await say(chatTab.id, 'a question the account refuses')
      await eventually(
        async () => (await record())?.limitReported?.scope === 'credits',
        'the server keeps the report on the tab’s record'
      )
      await eventually(
        async () => (await serverState(chatTab.id)) === 'ended',
        'the CLI ends at its limit on the server'
      )
    })
    t.check(
      'a limit reported while the window was away shows its card right after the reconnect',
      await settles(async () => (await ended()) === 'limit'),
      await ended()
    )
    rmSync(control('out'))
    await away(async () => {
      await request(server, '/sessions/restart', {
        id: chatTab.id,
        account: {},
        onlyIfStopped: true
      })
      await say(chatTab.id, 'the same question, the account back')
      await eventually(
        async () => (await record())?.limitReported == null,
        'the turn served closes the report on the record'
      )
    })
    t.check(
      'a limit cleared while the window was away is gone right after the reconnect',
      await settles(async () => {
        const tab = await stored(chatTab.id)
        return tab?.limitReported === null && tab.alive === true && (await ended()) === null
      }),
      JSON.stringify(await stored(chatTab.id))
    )
    // The account runs out again with the window there; the window moves the
    // tab to Play itself, and the restarted CLI takes eight seconds to answer:
    // until then the server's memory of the report stays open.
    writeFileSync(control('out'), '')
    await say(chatTab.id, 'a third question the account refuses')
    await eventually(async () => (await ended()) === 'limit', 'the window shows the limit card')
    rmSync(control('out'))
    writeFileSync(control('delay'), '8000')
    // The proposal in the tab's header, as a person accepts it.
    const moveToPlay = win
      .locator(`[data-account-proposal="${play.id}"] [data-account-proposal-accept]`)
      .first()
    // The agent's ask, proposed in the tab in the default mode (ADR 0002),
    // once the window has read the server's accounts.
    let refusal = null
    const offered = await settles(async () => {
      refusal = await callMcp(mac.app, 'switchAccount', {
        sessionId: key(chatTab.id),
        account: 'Play'
      }).then(
        () => null,
        (error) => String(error?.message ?? error)
      )
      return (await moveToPlay.count()) === 1
    })
    assert.ok(offered, `the tab offers Play: ${refusal ?? 'no refusal'}`)
    await moveToPlay.click()
    await eventually(
      async () => (await record())?.claudeProfileId === play.id,
      'the tab restarts on Play on the server'
    )
    // From the moment the window has made its own move: the tab on Play in
    // the window, its report closed there.
    await eventually(async () => {
      const tab = await stored(chatTab.id)
      return tab?.claudeProfileId === play.id && tab.limitReported === null
    }, 'the window applies its own move')
    const seen = []
    for (let i = 0; i < 30; i++) {
      if (i === 5) await request(server, '/sessions/rename', { id: chatTab.id, name: 'On Play' })
      if (i === 10) await away(async () => {})
      const tab = await stored(chatTab.id)
      seen.push(tab ? tab.limitReported : 'the tab left the window')
      await pause(100)
    }
    t.check(
      'an account switch made in the window never brings its old report back, through reads of the server and a reconnect',
      seen.every((report) => report === null) && (await record())?.limitReported == null,
      JSON.stringify(seen)
    )

    // A tab its server's restart left stopped is restarted from its record:
    // Play runs out as well, the server restarts, and the window moves the
    // stopped tab back to Work. The move closes the report on the record as
    // a live tab's move does.
    rmSync(control('delay'))
    await eventually(
      async () => (await stored(chatTab.id))?.alive === true,
      'the tab runs on Play again'
    )
    writeFileSync(control('out'), '')
    await say(chatTab.id, 'a fourth question, Play out as well')
    await eventually(
      async () =>
        (await record())?.limitReported?.scope === 'credits' &&
        (await serverState(chatTab.id)) === 'ended',
      'Play runs out and the CLI ends'
    )
    await world.restart(0)
    await answerUsageHere()
    await eventually(
      async () => (await fleetState()) === 'connected',
      'the window reconnects to the restarted server'
    )
    await eventually(async () => {
      const stopped = await record()
      return stopped?.running !== true && stopped?.limitReported?.scope === 'credits'
    }, 'the restarted server keeps the stopped tab’s report on its record')
    rmSync(control('out'))
    const moveToWork = win
      .locator(`[data-account-proposal="${work.id}"] [data-account-proposal-accept]`)
      .first()
    let refusedWork = null
    const offeredWork = await settles(async () => {
      refusedWork = await callMcp(mac.app, 'switchAccount', {
        sessionId: key(chatTab.id),
        account: 'Work'
      }).then(
        () => null,
        (error) => String(error?.message ?? error)
      )
      return (await moveToWork.count()) === 1
    })
    assert.ok(offeredWork, `the stopped tab offers Work: ${refusedWork ?? 'no refusal'}`)
    await moveToWork.click()
    await eventually(
      async () => (await record())?.claudeProfileId === work.id,
      'the stopped tab restarts on Work from its record'
    )
    await eventually(async () => {
      const tab = await stored(chatTab.id)
      return tab?.claudeProfileId === work.id && tab.limitReported === null
    }, 'the window applies its own move')
    const after = []
    for (let i = 0; i < 20; i++) {
      if (i === 5)
        await request(server, '/sessions/rename', { id: chatTab.id, name: 'Back on Work' })
      const tab = await stored(chatTab.id)
      after.push(tab ? tab.limitReported : 'the tab left the window')
      await pause(100)
    }
    t.check(
      'a tab its server’s restart left stopped, moved to another account by the window, carries no old report',
      after.every((report) => report === null) && (await record())?.limitReported == null,
      JSON.stringify({ after, record: (await record())?.limitReported ?? null })
    )
    assert.deepEqual(mac.errors, [])
  } finally {
    await world.close()
  }
}
