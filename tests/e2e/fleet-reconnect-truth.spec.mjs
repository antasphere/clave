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
 */
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { REPO } from './harness.mjs'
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
    const mac = await world.mac('a')
    const { win } = mac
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
    assert.deepEqual(mac.errors, [])
  } finally {
    await world.close()
  }
}
