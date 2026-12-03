/**
 * A tab hands over to a successor in one call (PRDCT-5678): `clave_open_session`
 * with `handover` opens the successor and hands over, `clave_hand_over` with
 * `to` hands over to a tab that exists.
 *
 * 1. The desktop's served road, driven with an agent tab's own token: the
 *    fold (names protected from the auto-title, nest links, place, "parent"
 *    both ways), the launch a successor inherits, a repeat answering
 *    `changed: false` and writing nothing, every refusal in the rule's words
 *    (a refused open starting no tab), a second handover renumbering the
 *    chain with the numbered rows first in the nest, rank 1 then rank 2, and
 *    a restart of the app keeping the names, the links and "parent".
 * 2. A Clave server with no desktop: the tools are listed; the fold (the
 *    successor takes the name and the place, the tab and what was folded
 *    under it are nested under the successor and numbered `(k/N) <name>`,
 *    "parent" follows both ways), a second handover renumbering the chain, a
 *    repeat answering `changed: false` and writing nothing; a role handed
 *    over in one call, and a role offered, withdrawn, offered again and
 *    accepted, "parent" following it.
 * 3. A desktop attached to a Clave server, the handover made by a tab of the
 *    server on the server's own tools, twice: the desktop's sidebar shows,
 *    with no reload, the newest tab under the chain's name where the first
 *    one sat (same group, same place among its neighbours), its nest
 *    counting two, the two numbered tabs inside it (their order inside the
 *    nest is not read here). A tab of the server that carries no workspace
 *    hands over the same way once the server has one.
 * 4. The window's road, a Mac with a Clave server connected: the fold of a
 *    Mac tab, a server tab handed over from the desktop twice (the server's
 *    stored layout then lists the newest, (1/3), (2/3)), clave_hand_over
 *    between server tabs, a role offered and accepted, two machines refused.
 * 5. The Mac's served tools again, in whichever server mode the run names
 *    (in-process, or separate as the packaged app runs): "parent" after a
 *    handover a direct call to the app's server made (to the successor; the
 *    no-live-parent refusal when the handover leaves nobody to answer), a
 *    successor renamed then handed over to again (the earlier session
 *    follows the new name, the repeat changes nothing), and a rename in the
 *    middle of a chain (one numbering under the new name); a person's rename
 *    in the sidebar carries the chain the same way, and holds across a
 *    restart; a /clear detected in the holder (its name reset to its
 *    folder's) carries the chain too, and the next handover numbers once.
 *    A tab whose agent ended is handed over like any other (an open with
 *    handover, clave_hand_over to a running tab); a tab whose tmux session
 *    was lost at a restart is in no list, and a handover to it is refused by
 *    the lookup, no record changed.
 *
 * Every road refuses `handover` with `workspace`, and a server's own tools
 * refuse an id none of its tabs has, in the rule's words, starting no tab.
 *
 * After every two handovers the server's own stored layout is read as well
 * as the window's: the newest, then (1/3), then (2/3).
 *
 * Fails if: a tool or the argument is unlisted, a name, a nest link, an
 * opener or a place is not written (or not shown), the successor lands
 * anywhere but its predecessor's place, a repeat claims a change or writes,
 * a refused open starts a tab, a role is nested or not transferred, or a
 * refusal is lost or worded otherwise.
 *
 * Agents are stand-ins (nest-helpers.mjs on the desktop,
 * fixtures/claude-stream-stub.mjs on a server): no provider, no account, no
 * network.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  REPO,
  until,
  toolPayload,
  toolErrored,
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  userDataDir,
  fixturePath,
  callMcp,
  mcpEndpoint,
  mcpRoads,
  serverDataDirOf,
  serverEndpoint,
  identityOf,
  windowLayout,
  recordsRootOf,
  spawnAgentTabIn,
  killLeakedE2eTmux
} from './harness.mjs'
import {
  fleetWorld,
  connectMac,
  eventually,
  request,
  owned,
  showServer
} from './fixtures/fleet-world.mjs'
import {
  writeRecordingCli,
  openTab,
  recordIn,
  mcpClient,
  errorText,
  setNestOpen,
  toggleOf,
  rowsOnScreen,
  ownRowSel
} from './nest-helpers.mjs'

export const deadlineMs = 15 * 60 * 1000

const CHAIN = 'Lane · Invoice export'
const ALREADY = 'That tab already handed over'
// The refusals, word for word (handover-rules.ts, handover-tools.ts).
const SELF = 'A tab cannot hand over to itself'
const WITH_ATTACH =
  'handover and attachToParent: true do not go together: a successor is never nested under the tab it takes over from'
const WITH_GROUP =
  'handover and groupId do not go together: the successor takes the place of the tab it takes over from'
const WITH_RESUME = 'handover and resume do not go together: a successor starts a new conversation'
const FOLDED_ALREADY = `"${CHAIN}" already has earlier sessions folded under it: a tab takes over from one tab. Nest this tab under it with clave_attach_session instead`
const TO_A_LANE =
  'That tab works on the lane "Ledger connector": a tab that works on no wave or lane cannot hand over to it'
const UNKNOWN = 'No session with id "no-such-tab"'
const NOT_ON_SERVER =
  'No tab of this server has the id "no-such-tab": a tab hands over to a tab of its own machine'
const WITH_WORKSPACE =
  'handover and workspace do not go together: the successor starts in the workspace of the tab it takes over from'

const DIR = userDataDir('handover')
const ROOT = fixturePath('handover-root')
const WS = { id: 'handover', name: 'Handover', rootDir: ROOT, profileFile: null, createdAt: 1 }
const STUB = path.join(REPO, 'tests/e2e/fixtures/claude-stream-stub.mjs')
/** Where the sidebar's pictures go, when the run names a folder for them. */
const SHOTS = process.env.CLAVE_E2E_HANDOVER_SHOTS || null

/** The stand-in's processes on a server, one line each (pid, argv). */
const stubLines = (root, file) => {
  const f = path.join(root, file)
  return existsSync(f)
    ? readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
}

/** A server tab's own MCP client, once its CLI has its config. */
async function agentOn(server, id) {
  const file = path.join(server.dataDir, 'mcp-configs', `${id}.json`)
  await eventually(() => existsSync(file), `the tab ${id} gets its MCP config`)
  const entry = JSON.parse(readFileSync(file, 'utf8')).mcpServers.clave
  const client = mcpClient(entry.url, entry.headers.Authorization.replace(/^Bearer /, ''))
  await client.init()
  return client
}

/** A chat started on the server by nobody (no opener), its CLI started by a
 *  first message, with its own MCP client. */
async function chatOn(server, profile, workspaceId) {
  const started = await request(server, '/sessions/start', {
    cwd: server.root,
    options: {
      claudeMode: true,
      launchProfileId: `chat:claude:${profile}`,
      ...(workspaceId ? { workspaceId } : {})
    }
  })
  await request(server, '/sessions/type', { id: started.id, text: 'first message' })
  return { id: started.id, mcp: await agentOn(server, started.id) }
}

/** The order of a group's tabs in the server's own sidebar layout. */
async function groupOrderOn(server, groupId) {
  const layouts = await request(server, '/sidebar/layouts')
  const all = Array.isArray(layouts) ? layouts : Object.values(layouts ?? {})
  for (const l of all) {
    const g = ((l.layout ?? l).groups ?? []).find((x) => x.id === groupId)
    if (g) return g.sessionIds ?? []
  }
  return null
}

/** Every row of a server's layouts, in order, groups flattened. */
async function layoutRowsOn(server) {
  const layouts = await request(server, '/sidebar/layouts')
  const all = Array.isArray(layouts) ? layouts : Object.values(layouts ?? {})
  return all.flatMap((l) => {
    const layout = l.layout ?? l
    const groups = new Map((layout.groups ?? []).map((g) => [g.id, g]))
    return (layout.displayOrder ?? []).flatMap((id) =>
      groups.has(id) ? [id, ...(groups.get(id).sessionIds ?? [])] : [id]
    )
  })
}

/** A picture of the sidebar's rows on screen, when the run asks for one. */
async function shot(win, name) {
  if (!SHOTS) return null
  mkdirSync(SHOTS, { recursive: true })
  const clip = await win.evaluate(() => {
    const visible = (el) =>
      !el.closest('[data-group-collapsed="true"]') && !el.closest('[data-nest-collapsed="true"]')
    const boxes = [
      ...[...document.querySelectorAll('[data-sidebar-item-id]')].filter(visible),
      ...document.querySelectorAll('.group-scope')
    ]
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.width > 0 && b.height > 0)
    const left = Math.min(...boxes.map((b) => b.left))
    const top = Math.min(...boxes.map((b) => b.top))
    const right = Math.max(...boxes.map((b) => b.right))
    const bottom = Math.max(...boxes.map((b) => b.bottom))
    return {
      x: Math.max(0, Math.floor(left - 10)),
      y: Math.max(0, Math.floor(top - 12)),
      width: Math.ceil(right - left + 20),
      height: Math.ceil(bottom - top + 26)
    }
  })
  const file = path.join(SHOTS, `${name}.png`)
  await win.screenshot({ path: file, clip })
  console.log(`        picture: ${file}`)
  return file
}

/** The ids of the rows drawn inside a tab's nest, top to bottom. */
const nestRows = (win, parent) =>
  win.evaluate(
    (parent) =>
      [...document.querySelectorAll(`[data-sidebar-nested-root="${parent}"]`)].map(
        (el) => el.dataset.sidebarItemId
      ),
    parent
  )

/** The name a row shows. */
const shownName = async (win, selector) => {
  const el = win.locator(`${selector} [data-testid="session-tab-name"]`).first()
  return (await el.count()) ? (await el.innerText()).trim() : null
}

export async function run(t) {
  const eq = (name, actual, expected, detail) =>
    t.check(
      name,
      JSON.stringify(actual) === JSON.stringify(expected),
      detail ?? { expected, got: actual }
    )
  /** One refusal: an error whose text carries the rule's words. */
  const refused = (name, rpc, words) =>
    t.check(name, toolErrored(rpc) && errorText(rpc).includes(words), {
      words,
      got: errorText(rpc)
    })

  // ── 1. The desktop's served road ──
  {
    rmSync(DIR, { recursive: true, force: true })
    rmSync(ROOT, { recursive: true, force: true })
    mkdirSync(ROOT, { recursive: true })
    const env = writeRecordingCli(ROOT)
    seedWorkspaces(DIR, { workspaces: [WS], activeWorkspaceId: WS.id, fresh: true })
    seedTrustedRoots(DIR, [ROOT])
    killLeakedE2eTmux()
    let { app, win } = await launchApp(DIR, { env })
    try {
      const agent = await spawnAgentTabIn(app, win, serverDataDirOf(DIR))
      t.check('an agent tab holds its MCP token', !!agent?.token, agent)
      const O = agent.sessionId
      const o = mcpClient(mcpEndpoint(DIR), agent.token)
      await o.init()
      const tools = await o.tools()
      const byName = (n) => tools.find((x) => x.name === n)
      t.check(
        'the desktop lists clave_hand_over with sessionId, and handover in clave_open_session',
        'sessionId' in (byName('clave_hand_over')?.inputSchema?.properties ?? {}) &&
          'handover' in (byName('clave_open_session')?.inputSchema?.properties ?? {}),
        tools.map((x) => x.name)
      )
      const tokenOf = (id) => {
        const file = path.join(serverDataDirOf(DIR), 'mcp-configs', `${id}.json`)
        if (!existsSync(file)) return null
        return (
          JSON.parse(
            readFileSync(file, 'utf-8')
          ).mcpServers?.clave?.headers?.Authorization?.replace(/^Bearer /, '') ?? null
        )
      }
      const agentOf = async (id) => {
        const token = await until(() => tokenOf(id))
        if (!token) throw new Error(`no MCP token for ${id}`)
        const client = mcpClient(mcpEndpoint(DIR), token)
        await client.init()
        return client
      }
      const ok = async (mcp, tool, args) => {
        const rpc = await mcp.call(tool, args)
        if (toolErrored(rpc)) throw new Error(`${tool} ${JSON.stringify(args)}: ${errorText(rpc)}`)
        return toolPayload(rpc)
      }
      const record = (id) => recordIn(recordsRootOf(DIR), id)
      const listed = async () =>
        Object.fromEntries(
          (toolPayload(await o.call('clave_list', {}))?.sessions ?? []).map((s) => [s.id, s])
        )
      /** clave_list once it lists these tabs: it joins a tab a moment after
       *  its open answers (on a separate server, some tens of milliseconds:
       *  measured at 0 to 80 ms, on the base too). */
      const listedWith = async (ids) =>
        (await until(async () => {
          const l = await listed()
          return ids.every((id) => l[id]) ? l : null
        })) ?? (await listed())
      const tabCount = async () => ((await callMcp(app, 'list', {}))?.sessions ?? []).length
      const storeOrder = () =>
        win.evaluate(() => {
          const s = window.__claveSessionStoreForTests.getState()
          const groups = new Map((s.groups ?? []).map((g) => [g.id, g]))
          return (s.displayOrder ?? []).flatMap((id) =>
            groups.has(id) ? [id, ...(groups.get(id).sessionIds ?? [])] : [id]
          )
        })
      const consecutive = (order, ids) => {
        const at = order.indexOf(ids[0])
        return at >= 0 && ids.every((id, i) => order[at + i] === id)
      }
      /** The window's layout as it is stored, not as the window draws it: the
       *  app's server's, when the server holds the windows' layouts (the
       *  in-process server is handed main's instance); else main's own copy
       *  on disk, since a server running on its own keeps no layout of the
       *  Mac's windows (src/main/sidebar-layouts.ts). */
      const storedRows = async () => {
        const rows = await layoutRowsOn(serverEndpoint(DIR))
        if (rows.length) return { from: 'server', rows }
        const key = (await identityOf(win))?.windowKey
        const file = key ? windowLayout(DIR, key) : null
        const layout = file?.layout ?? file ?? {}
        const groups = new Map((layout.groups ?? []).map((g) => [g.id, g]))
        return {
          from: 'file',
          rows: (layout.displayOrder ?? []).flatMap((id) =>
            groups.has(id) ? [id, ...(groups.get(id).sessionIds ?? [])] : [id]
          )
        }
      }

      const { groupId } = await ok(o, 'clave_create_group', { name: 'Wave · Billing' })
      const openTerminal = async (mcp, name, extra = {}) =>
        (await ok(mcp, 'clave_open_session', { cwd: ROOT, mode: 'terminal', name, ...extra }))
          .sessionId
      const notes = await openTerminal(o, 'Release notes', { groupId })
      // The lane: an agent tab on a launch of its own, a successor inherits.
      const X = (
        await ok(o, 'clave_open_session', {
          cwd: ROOT,
          mode: 'claude',
          profile: 'builtin-claude',
          model: 'sonnet',
          name: CHAIN,
          groupId
        })
      ).sessionId
      const verifier = await openTerminal(o, 'Verifier · round 2', { groupId })
      const x = await agentOf(X)
      const helper = await openTerminal(x, 'Page · invoice export', { attachToParent: true })
      const sibling = await openTerminal(x, 'Ledger · fixtures')
      const worker = await openTerminal(o, 'Lane · Ledger connector')
      // A tab opened into a group enters as its first row: the verifier, the
      // lane with its helper right after it, the notes.
      {
        let order = []
        const set = await until(async () => {
          order = await storeOrder()
          return consecutive(order, [verifier, X, helper, notes]) ? true : null
        })
        t.check('before: the verifier, the lane and its helper, the notes', set === true, order)
      }

      // ── The fold ──
      // The window's list joins a tab a moment after its open answers (on a
      // separate server, some tens of milliseconds): count once it holds them
      // all.
      {
        const known = [O, notes, X, verifier, helper, sibling, worker]
        const held = await until(async () => {
          const ids = ((await callMcp(app, 'list', {}))?.sessions ?? []).map((s) => s.id)
          return known.every((id) => ids.includes(id)) ? true : null
        })
        t.check('the window’s list holds every tab opened so far', held === true, known)
      }
      const before = await tabCount()
      const opened = await ok(x, 'clave_open_session', { handover: 'mine' })
      const S = opened?.sessionId
      {
        // The window's list may join the tab a moment after the answer.
        const atOnce = await tabCount()
        let settled = atOnce
        await until(async () => {
          settled = await tabCount()
          return settled === before + 1 ? true : null
        })
        await win.waitForTimeout(300)
        settled = await tabCount()
        eq('one tab more', settled, before + 1, { before, atOnce, settled })
      }
      eq(
        'the answer says the fold',
        opened?.handover,
        {
          from: X,
          name: CHAIN,
          kind: 'fold',
          changed: true,
          renamed: [
            { sessionId: X, name: `(1/2) ${CHAIN}` },
            { sessionId: S, name: CHAIN }
          ],
          nested: [helper, X],
          parentId: O
        },
        { got: opened }
      )
      eq(
        'on the server road',
        (await mcpRoads(app)).filter((r) => r.command === 'openSession').at(-1)?.road ?? null,
        'server'
      )
      eq('in the tab’s group', opened?.groupId, groupId)
      // 1. The names, protected.
      {
        const l = await listed()
        eq(
          'the successor takes the name, the tab is numbered (1/2)',
          [l[S]?.name, l[X]?.name],
          [CHAIN, `(1/2) ${CHAIN}`]
        )
        const kept = await until(() =>
          record(S)?.userRenamed === true && record(X)?.userRenamed === true ? true : null
        )
        t.check('both names are protected from the auto-title', kept === true, {
          S: record(S)?.userRenamed,
          X: record(X)?.userRenamed
        })
        // 2. The nest.
        eq(
          'clave_list: the tab and its helper are nested under the successor',
          [l[X]?.nestedUnder, l[helper]?.nestedUnder, l[S]?.nestedUnder ?? null],
          [S, S, null]
        )
        eq('the records say spawnedBy', [record(X)?.spawnedBy, record(helper)?.spawnedBy], [S, S])
        eq('the helper keeps its name', l[helper]?.name, 'Page · invoice export')
        // 4. "parent".
        eq('the successor’s record says openedBy: the tab’s opener', record(S)?.openedBy, O)
        eq(
          'clave_list: the successor answers the opener, the tabs the old one opened answer the successor',
          [l[S]?.parentId, l[sibling]?.parentId, l[helper]?.parentId],
          [O, S, S]
        )
      }
      // 7. The successor runs on its predecessor's launch.
      {
        const launch = (r) => ({
          cwd: r?.cwd,
          claudeMode: r?.claudeMode,
          model: r?.model,
          launchProfileId: r?.launchProfileId,
          dangerousMode: r?.dangerousMode,
          permissionMode: r?.permissionMode,
          writingStyle: r?.writingStyle
        })
        eq('the predecessor runs on the model it was opened with', record(X)?.model, 'sonnet')
        eq(
          'the successor inherits its folder, harness, model, profile, permission flags and style',
          launch(record(S)),
          launch(record(X))
        )
      }
      // 3. The place.
      {
        let order = []
        const placed = await until(async () => {
          order = await storeOrder()
          return consecutive(order, [verifier, S, X, helper, notes]) ? true : null
        })
        t.check(
          'the successor sits where the tab sat, the tab and its helper right after it',
          placed === true,
          order
        )
        const shown = await until(async () => ((await toggleOf(win, S))?.count === 2 ? true : null))
        t.check('the window shows the successor’s nest counting two', shown === true, {
          toggle: await toggleOf(win, S)
        })
        eq(
          'its row shows the name',
          await until(async () => ((await shownName(win, ownRowSel(S))) === CHAIN ? CHAIN : null)),
          CHAIN
        )
        await setNestOpen(win, S, true)
        await win.waitForTimeout(400)
        eq('inside its nest: the tab, then its helper', await nestRows(win, S), [X, helper])
        await shot(win, 'part1-after-first-handover')
      }
      // "parent" from the successor reaches the opener.
      {
        const s = await agentOf(S)
        const sent = await s.call('clave_send_to_session', {
          sessionId: 'parent',
          message: 'handover parent check'
        })
        eq('"parent" from the successor lands in the opener', toolPayload(sent)?.sessionId, O, {
          got: toolPayload(sent) ?? errorText(sent)
        })
      }
      // 6. The same call again.
      {
        const stamps = () =>
          [X, S, helper, sibling].map((id) => {
            const r = record(id) ?? {}
            return [r.displayName, r.userRenamed, r.spawnedBy, r.openedBy, r.work ?? null]
          })
        const was = stamps()
        const orderWas = await storeOrder()
        const again = await o.call('clave_hand_over', { sessionId: X, to: S })
        eq(
          'clave_hand_over with the same tabs again answers changed: false',
          [toolPayload(again)?.handover?.changed, toolPayload(again)?.handover?.renamed],
          [false, []],
          { got: toolPayload(again) ?? errorText(again) }
        )
        eq('and writes nothing on the records', stamps(), was)
        await win.waitForTimeout(300)
        eq('and moves no row in the window', await storeOrder(), orderWas)
      }
      // The refusals, in the rule's words; a refused open starts no tab.
      {
        const n = await tabCount()
        refused(
          'a tab handing over to itself',
          await o.call('clave_hand_over', { sessionId: S, to: S }),
          SELF
        )
        refused(
          'an unknown successor',
          await o.call('clave_hand_over', { sessionId: notes, to: 'no-such-tab' }),
          UNKNOWN
        )
        refused(
          'an open with handover of an unknown tab',
          await o.call('clave_open_session', { handover: 'no-such-tab' }),
          UNKNOWN
        )
        refused(
          'a tab that already handed over, by clave_hand_over',
          await o.call('clave_hand_over', { sessionId: X, to: verifier }),
          ALREADY
        )
        refused(
          'a tab that already handed over, by an open with handover',
          await o.call('clave_open_session', { handover: X }),
          ALREADY
        )
        refused(
          'handover with attachToParent: true',
          await o.call('clave_open_session', { handover: S, attachToParent: true }),
          WITH_ATTACH
        )
        refused(
          'handover with groupId',
          await o.call('clave_open_session', { handover: S, groupId }),
          WITH_GROUP
        )
        refused(
          'handover with resume',
          await o.call('clave_open_session', { handover: S, resume: 'no-such-conversation' }),
          WITH_RESUME
        )
        refused(
          'handover with workspace',
          await o.call('clave_open_session', { handover: S, workspace: 'handover-elsewhere' }),
          WITH_WORKSPACE
        )
        refused(
          'a successor with earlier sessions folded under it',
          await o.call('clave_hand_over', { sessionId: notes, to: S }),
          FOLDED_ALREADY
        )
        await ok(o, 'clave_set_work', {
          sessionId: worker,
          unit: 'lane-ledger',
          kind: 'lane',
          label: 'Ledger connector',
          role: 'lead'
        })
        refused(
          'a plain tab handing over to a tab that works on a lane',
          await o.call('clave_hand_over', { sessionId: notes, to: worker }),
          TO_A_LANE
        )
        eq('the refused opens started no tab', await tabCount(), n)
        const l = await listed()
        eq(
          'and the refusals wrote nothing',
          [l[notes]?.name, l[notes]?.nestedUnder ?? null, l[S]?.name, l[worker]?.name],
          ['Release notes', null, CHAIN, 'Lane · Ledger connector']
        )
      }

      // 5. A second handover, from the successor.
      const s = await agentOf(S)
      const next = await ok(s, 'clave_open_session', { handover: 'mine' })
      const S2 = next?.sessionId
      // The stored layout as the call answers (acceptance C-2).
      const storedAtAnswer = await storedRows()
      {
        t.check(
          'the stored layout as the second handover answers: the newest, then (1/3), then (2/3)',
          consecutive(storedAtAnswer.rows, [S2, X, S]),
          { want: [S2, X, S], ...storedAtAnswer }
        )
        eq(
          'the second handover renumbers the chain',
          next?.handover?.renamed,
          [
            { sessionId: X, name: `(1/3) ${CHAIN}` },
            { sessionId: S, name: `(2/3) ${CHAIN}` },
            { sessionId: S2, name: CHAIN }
          ],
          { got: next }
        )
        const l = await listed()
        eq(
          'the chain and the helper are nested under the newest',
          [l[X]?.nestedUnder, l[S]?.nestedUnder, l[helper]?.nestedUnder],
          [S2, S2, S2]
        )
        eq('the helper is moved, not renamed', l[helper]?.name, 'Page · invoice export')
        eq('the newest answers the opener', [l[S2]?.parentId, record(S2)?.openedBy], [O, O])
        let order = []
        const placed = await until(async () => {
          order = await storeOrder()
          return consecutive(order, [verifier, S2, X, S, helper, notes]) ? true : null
        })
        t.check('the newest sits where the chain sat', placed === true, order)
        const shown = await until(async () =>
          (await toggleOf(win, S2))?.count === 3 ? true : null
        )
        t.check('the window shows its nest counting three', shown === true, {
          toggle: await toggleOf(win, S2)
        })
        await setNestOpen(win, S2, true)
        await win.waitForTimeout(400)
        const rows = await nestRows(win, S2)
        eq(
          'inside its nest, the numbered rows first, rank 1 then rank 2',
          rows.filter((id) => id === X || id === S),
          [X, S],
          { nest: rows }
        )
        eq(
          'the numbered rows come before the helper',
          rows.indexOf(helper) > rows.indexOf(S),
          true,
          {
            nest: rows
          }
        )
        await shot(win, 'part1-after-second-handover')
      }

      const openAgent = async (mcp, name) =>
        (
          await ok(mcp, 'clave_open_session', {
            cwd: ROOT,
            mode: 'claude',
            profile: 'builtin-claude',
            name
          })
        ).sessionId
      // "parent" after a handover another tab made: no restart in between.
      {
        const Y = await openAgent(o, 'Lane · Exports')
        const y = await agentOf(Y)
        const K = await openAgent(y, 'Exports · probe')
        const k = await agentOf(K)
        const made = await ok(o, 'clave_open_session', { handover: Y })
        const YS = made?.sessionId
        eq('the opener hands Y over to a successor', made?.handover?.from, Y, { got: made })
        const sent = await k.call('clave_send_to_session', {
          sessionId: 'parent',
          message: 'parent after another caller'
        })
        eq(
          'a tab the predecessor opened: "parent" reaches the successor',
          toolPayload(sent)?.sessionId,
          YS,
          { got: toolPayload(sent) ?? errorText(sent) }
        )
        eq('clave_list says so', (await listed())[K]?.parentId ?? null, YS)
      }
      // The successor makes sure of the fold itself, in one call.
      {
        const P = await openAgent(o, 'Lane · Imports')
        const Q = await openAgent(o, 'Imports · next')
        const q = await agentOf(Q)
        const mine = await q.call('clave_hand_over', { sessionId: P, to: 'mine' })
        t.check(
          'to: "mine" is read as the caller’s own tab on the Mac’s served tools',
          !toolErrored(mine) && toolPayload(mine)?.to === Q,
          { got: toolPayload(mine) ?? errorText(mine) }
        )
        const first = toolErrored(mine)
          ? await q.call('clave_hand_over', { sessionId: P, to: Q })
          : mine
        eq(
          'the successor makes the fold (changed: true)',
          toolPayload(first)?.handover?.changed,
          true,
          { got: toolPayload(first) ?? errorText(first) }
        )
        {
          const l = await listedWith([P, Q])
          eq(
            'exactly as if the predecessor had called it',
            [l[Q]?.name, l[P]?.name, l[P]?.nestedUnder, l[Q]?.parentId],
            ['Lane · Imports', '(1/2) Lane · Imports', Q, O]
          )
        }
        const facts = async () => {
          const l = await listed()
          return [
            [P, Q].map((id) => [l[id]?.name, l[id]?.nestedUnder, record(id)?.openedBy ?? null]),
            await storeOrder()
          ]
        }
        const was = await facts()
        const again = await q.call('clave_hand_over', {
          sessionId: P,
          to: toolErrored(mine) ? Q : 'mine'
        })
        eq(
          'when the fold was made already: changed: false',
          toolPayload(again)?.handover?.changed,
          false,
          { got: toolPayload(again) ?? errorText(again) }
        )
        eq('and nothing moves', await facts(), was)
      }
      // A successor with helpers of its own keeps them, nested and beside it.
      {
        const P = await openAgent(o, 'Lane · Uploads')
        const T = await openAgent(o, 'Uploads · next')
        const tt = await agentOf(T)
        const H = await openTerminal(tt, 'Uploads · helper', { attachToParent: true })
        const done = await ok(o, 'clave_hand_over', { sessionId: P, to: T })
        eq('a handover to a tab that has a helper of its own', done?.handover?.changed, true, {
          got: done
        })
        const l = await listedWith([H, P, T])
        eq(
          'its helper is still under it, the tab it took over from beside the helper',
          [l[H]?.nestedUnder ?? null, l[P]?.nestedUnder ?? null],
          [T, T]
        )
        let order = []
        const beside = await until(async () => {
          order = await storeOrder()
          const at = order.indexOf(T)
          return at >= 0 &&
            new Set(order.slice(at + 1, at + 3)).size === 2 &&
            order.slice(at + 1, at + 3).every((id) => id === H || id === P)
            ? true
            : null
        })
        t.check('and both sit right after it in the layout', beside === true, {
          order,
          T,
          H,
          P
        })
      }

      // 8. A restart keeps the names, the nest links and "parent".
      // The listing too (PRDCT-5686): a tab renamed, tabs opened with a name.
      await ok(o, 'clave_rename', { target: 'session', id: sibling, name: 'Ledger · seeds' })
      // The names as the records keep them and as the window shows them.
      const chainIds = [S2, X, S, helper]
      const facts = async () => {
        const l = await listed()
        const shownNames = await win.evaluate(
          (ids) =>
            ids.map(
              (id) =>
                window.__claveSessionStoreForTests.getState().sessions.find((x) => x.id === id)
                  ?.name ?? null
            ),
          chainIds
        )
        return {
          names: chainIds.map((id) => record(id)?.displayName ?? null),
          shown: shownNames,
          nested: [l[X]?.nestedUnder, l[S]?.nestedUnder, l[helper]?.nestedUnder],
          parents: [l[S2]?.parentId, l[sibling]?.parentId]
        }
      }
      const chainNames = [CHAIN, `(1/3) ${CHAIN}`, `(2/3) ${CHAIN}`, 'Page · invoice export']
      const want = {
        names: chainNames,
        shown: chainNames,
        nested: [S2, S2, S2],
        parents: [O, S2]
      }
      eq('before the restart', await facts(), want)
      await app.close()
      const again = await launchApp(DIR, { env, settleMs: 1500 })
      app = again.app
      win = again.win
      {
        const back = await until(
          async () => {
            try {
              const f = await facts()
              return JSON.stringify(f) === JSON.stringify(want) ? f : null
            } catch {
              return null
            }
          },
          { tries: 80 }
        )
        t.check('a restart keeps the names, the nest links and "parent"', !!back, {
          expected: want,
          got: await facts().catch((e) => String(e))
        })
        const shown = await until(async () =>
          (await toggleOf(win, S2))?.count === 3 ? true : null
        )
        t.check('and the window shows the nest again', shown === true, {
          toggle: await toggleOf(win, S2)
        })
        // The Mac's served clave_list gives each tab its own name (PRDCT-5686).
        const ids = [S2, X, S, helper, notes, sibling]
        const l = await listed()
        eq(
          'after the restart, clave_list names each tab: the chain, the numbered, a helper, a tab opened with a name, a renamed tab',
          ids.map((id) => l[id]?.name ?? null),
          [...chainNames, 'Release notes', 'Ledger · seeds']
        )
      }
    } finally {
      await app.close().catch(() => {})
      killLeakedE2eTmux()
    }
  }

  // ── 2. A Clave server with no desktop ──
  {
    const world = await fleetWorld('handover-server', { count: 1 })
    try {
      const [server] = world.servers
      await request(server, '/launch-profiles', {
        profile: {
          id: 'handover-stub',
          name: 'Handover stream stub',
          family: 'claude',
          command: [process.execPath, STUB],
          additionalArgs: []
        }
      })
      const PROFILE = 'chat:claude:handover-stub'
      const record = (id) => recordIn(server.dataDir, id)
      const nameOf = (id) => record(id)?.displayName ?? null
      const tabCount = async () => (await request(server, '/sessions')).length
      const listOn = async (mcp) =>
        Object.fromEntries(
          (toolPayload(await mcp.call('clave_list', {}))?.sessions ?? []).map((s) => [s.id, s])
        )

      // O: the tab that opens the lane, a chat nobody opened.
      const opener = await chatOn(server, 'handover-stub')
      const O = opener.id
      const o = opener.mcp
      const tools = await o.tools()
      const byName = (n) => tools.find((x) => x.name === n)
      t.check(
        'the server lists clave_set_work and clave_hand_over',
        !!byName('clave_set_work') && !!byName('clave_hand_over'),
        tools.map((x) => x.name)
      )
      t.check(
        'and handover in clave_open_session',
        'handover' in (byName('clave_open_session')?.inputSchema?.properties ?? {}),
        byName('clave_open_session')?.inputSchema?.properties
      )
      t.check(
        'clave_hand_over takes sessionId, to, accept and cancel',
        ['sessionId', 'to', 'accept', 'cancel'].every(
          (k) => k in (byName('clave_hand_over')?.inputSchema?.properties ?? {})
        ),
        byName('clave_hand_over')?.inputSchema
      )

      const ok = async (mcp, tool, args) => {
        const rpc = await mcp.call(tool, args)
        if (toolErrored(rpc)) throw new Error(`${tool} ${JSON.stringify(args)}: ${errorText(rpc)}`)
        return toolPayload(rpc)
      }
      const { groupId } = await ok(o, 'clave_create_group', { name: 'Wave · Billing' })
      const openTerminal = async (mcp, name, extra = {}) =>
        (
          await ok(mcp, 'clave_open_session', {
            cwd: server.root,
            mode: 'terminal',
            name,
            ...extra
          })
        ).sessionId
      const openChat = async (mcp, name, extra = {}) =>
        (
          await ok(mcp, 'clave_open_session', {
            cwd: server.root,
            mode: 'claude',
            profile: PROFILE,
            prompt: `${name}: first message`,
            ...(name ? { name } : {}),
            ...extra
          })
        ).sessionId

      const notes = await openTerminal(o, 'Release notes', { groupId })
      const X = await openChat(o, CHAIN, { groupId })
      const verifier = await openTerminal(o, 'Verifier · round 2', { groupId })
      const x = await agentOn(server, X)
      // A helper X opens nested under it, and a tab X opens beside it.
      const helper = await openTerminal(x, 'Page · invoice export', { attachToParent: true })
      const sibling = await openTerminal(x, 'Ledger · fixtures')
      eq(
        'before: the group holds the notes, the lane and its helper, the verifier',
        await groupOrderOn(server, groupId),
        [notes, X, helper, verifier]
      )

      // ── The fold ──
      const before = await tabCount()
      const opened = await ok(x, 'clave_open_session', { handover: 'mine', prompt: 'take over' })
      const S = opened?.sessionId
      t.check('an open with handover opens the successor', typeof S === 'string', opened)
      eq('one tab more', await tabCount(), before + 1)
      eq('the answer says the fold', opened?.handover, {
        from: X,
        name: CHAIN,
        kind: 'fold',
        changed: true,
        renamed: [
          { sessionId: X, name: `(1/2) ${CHAIN}` },
          { sessionId: S, name: CHAIN }
        ],
        nested: [helper, X],
        parentId: O
      })
      eq('and the group the successor sits in', opened?.groupId, groupId)
      // 1. The names, protected from the auto-title.
      eq(
        'the successor takes the name, the tab is numbered (1/2)',
        [nameOf(S), nameOf(X)],
        [CHAIN, `(1/2) ${CHAIN}`]
      )
      eq(
        'both names are protected from the auto-title',
        [record(S)?.userRenamed, record(X)?.userRenamed],
        [true, true]
      )
      eq('the helper keeps its own name', nameOf(helper), 'Page · invoice export')
      // 2. The nest.
      {
        const l = await listOn(o)
        eq(
          'clave_list: the tab and its helper are nested under the successor, the successor under nothing',
          [l[X]?.nestedUnder, l[helper]?.nestedUnder, l[S]?.nestedUnder ?? null],
          [S, S, null]
        )
        eq('the records say spawnedBy', [record(X)?.spawnedBy, record(helper)?.spawnedBy], [S, S])
        // 4. "parent" follows.
        eq('the successor’s record says openedBy: the tab’s opener', record(S)?.openedBy, O)
        eq(
          'and the tabs the old tab opened answer the successor',
          [l[helper]?.parentId, l[sibling]?.parentId, record(sibling)?.openedBy],
          [S, S, S]
        )
        eq('clave_list gives the successor its parent', l[S]?.parentId, O)
      }
      // 3. The place: the successor where the tab sat, the fold right after it.
      eq(
        'the successor sits where the tab sat, the tab and its helper right after it',
        await groupOrderOn(server, groupId),
        [notes, S, X, helper, verifier]
      )
      // "parent" from the successor lands in O.
      {
        const s = await agentOn(server, S)
        const words = `handover parent check ${world.run.slice(-6)}`
        const sent = await s.call('clave_send_to_session', { sessionId: 'parent', message: words })
        eq('"parent" from the successor is the opener', toolPayload(sent)?.sessionId, O, {
          got: toolPayload(sent) ?? errorText(sent)
        })
        const oConfig = path.join(server.dataDir, 'mcp-configs', `${O}.json`)
        const oPids = new Set(
          stubLines(server.root, 'claude-stub-processes.jsonl')
            .filter((p) => p.argv.includes(oConfig))
            .map((p) => p.pid)
        )
        const landed = await until(() =>
          stubLines(server.root, 'claude-stub-input.jsonl').some(
            (i) => oPids.has(i.pid) && JSON.stringify(i.frame).includes(words)
          )
            ? true
            : null
        )
        t.check('and the message reaches the opener’s own process', landed === true, {
          oPids: [...oPids]
        })
      }
      // 6. The same call again: changed: false, nothing written.
      {
        const files = [X, S, helper, sibling].map((id) =>
          path.join(server.dataDir, 'session-records', `${id}.json`)
        )
        const stamps = () => files.map((f) => (existsSync(f) ? statSync(f).mtimeMs : null))
        const was = stamps()
        const orderWas = await groupOrderOn(server, groupId)
        await new Promise((r) => setTimeout(r, 50))
        const again = await o.call('clave_hand_over', { sessionId: X, to: S })
        eq(
          'clave_hand_over with the same tabs again answers changed: false',
          toolPayload(again)?.handover?.changed,
          false,
          { got: toolPayload(again) ?? errorText(again) }
        )
        eq(
          'and nothing is renamed or nested',
          [toolPayload(again)?.handover?.renamed, toolPayload(again)?.handover?.nested],
          [[], []]
        )
        eq('and writes no record', stamps(), was)
        {
          const orderNow = await groupOrderOn(server, groupId)
          eq('and moves no row', orderNow, [notes, S, X, helper, verifier], {
            before: orderWas,
            after: orderNow,
            names: { notes, S, X, helper, verifier }
          })
        }
      }
      // A refused open starts no tab.
      {
        const n = await tabCount()
        refused(
          'the tab that handed over cannot hand over again',
          await o.call('clave_open_session', { handover: X, prompt: 'again' }),
          ALREADY
        )
        refused(
          'an unknown tab',
          await o.call('clave_open_session', { handover: 'no-such-tab' }),
          NOT_ON_SERVER
        )
        refused(
          'clave_hand_over to an unknown tab',
          await o.call('clave_hand_over', { sessionId: notes, to: 'no-such-tab' }),
          NOT_ON_SERVER
        )
        refused(
          'clave_hand_over from an unknown tab',
          await o.call('clave_hand_over', { sessionId: 'no-such-tab', to: notes }),
          NOT_ON_SERVER
        )
        refused(
          'handover with workspace',
          await o.call('clave_open_session', { handover: S, workspace: 'handover-elsewhere' }),
          WITH_WORKSPACE
        )
        eq('the refused opens started no tab', await tabCount(), n)
      }

      // 5. A second handover, from the successor.
      {
        const s = await agentOn(server, S)
        const next = await ok(s, 'clave_open_session', { handover: 'mine', prompt: 'take over' })
        const S2 = next?.sessionId
        eq(
          'the second handover renames the chain',
          [nameOf(S2), nameOf(X), nameOf(S)],
          [CHAIN, `(1/3) ${CHAIN}`, `(2/3) ${CHAIN}`]
        )
        eq('the answer says the renumbering', next?.handover?.renamed, [
          { sessionId: X, name: `(1/3) ${CHAIN}` },
          { sessionId: S, name: `(2/3) ${CHAIN}` },
          { sessionId: S2, name: CHAIN }
        ])
        eq('and its parent is still the opener', next?.handover?.parentId, O)
        const l = await listOn(o)
        eq(
          'the chain and the helper are nested under the newest',
          [
            l[X]?.nestedUnder,
            l[S]?.nestedUnder,
            l[helper]?.nestedUnder,
            l[S2]?.nestedUnder ?? null
          ],
          [S2, S2, S2, null]
        )
        eq('the helper is moved, not renamed', nameOf(helper), 'Page · invoice export')
        eq(
          'the newest sits where the chain sat, the earlier sessions by rank after it',
          await groupOrderOn(server, groupId),
          [notes, S2, X, S, helper, verifier]
        )
        eq('its record says openedBy: the opener', record(S2)?.openedBy, O)
        eq(
          'the earlier successor keeps its opener, and what the old tab opened answers the newest',
          [record(S)?.openedBy, l[sibling]?.parentId],
          [O, S2]
        )
      }

      // ── The role in one call ──
      {
        const lead = await openChat(o, 'Lane · Ledger connector')
        await ok(o, 'clave_set_work', {
          sessionId: lead,
          unit: 'lane-ledger',
          kind: 'lane',
          label: 'Ledger connector',
          role: 'lead'
        })
        const done = await ok(o, 'clave_open_session', { handover: lead, prompt: 'take over' })
        const next = done?.sessionId
        eq('the role is handed over in one call', done?.handover, {
          from: lead,
          name: 'Lane · Ledger connector',
          kind: 'role',
          changed: true,
          renamed: [
            { sessionId: lead, name: '(1/2) Lane · Ledger connector' },
            { sessionId: next, name: 'Lane · Ledger connector' }
          ],
          nested: [],
          parentId: O
        })
        const l = await listOn(o)
        eq(
          'the successor holds the role, the tab is superseded',
          [l[next]?.work?.standing, l[next]?.work?.role, l[lead]?.work?.standing],
          ['current', 'lead', 'superseded']
        )
        eq(
          'nothing is nested',
          [l[next]?.nestedUnder ?? null, l[lead]?.nestedUnder ?? null],
          [null, null]
        )
        eq('"parent" follows', [l[next]?.parentId, record(next)?.openedBy], [O, O])
        eq(
          'the names are numbered',
          [nameOf(next), nameOf(lead)],
          ['Lane · Ledger connector', '(1/2) Lane · Ledger connector']
        )
      }

      // ── The role offered, withdrawn, offered again, accepted ──
      {
        const lead = await openChat(o, 'Lane · Reports')
        await ok(o, 'clave_set_work', {
          sessionId: lead,
          unit: 'lane-reports',
          kind: 'lane',
          label: 'Reports',
          role: 'lead'
        })
        const l2 = await agentOn(server, lead)
        const helped = await openTerminal(l2, 'Reports · fixtures')
        const heir = await chatOn(server, 'handover-stub')
        const T = heir.id
        const offered = await o.call('clave_hand_over', { sessionId: lead, to: T })
        t.check('a holder offers its role', !toolErrored(offered), errorText(offered))
        {
          const l = await listOn(o)
          eq(
            'offered: the holder keeps it, the successor shows as taking over',
            [l[lead]?.work?.standing, l[T]?.work?.standing],
            ['current', 'pending']
          )
          eq('and no name changes yet', nameOf(lead), 'Lane · Reports')
        }
        const cancelled = await o.call('clave_hand_over', { sessionId: lead, cancel: true })
        t.check('cancel: true withdraws it', !toolErrored(cancelled), errorText(cancelled))
        {
          const l = await listOn(o)
          eq(
            'withdrawn: the holder holds it, the other tab takes nothing',
            [l[lead]?.work?.standing, l[T]?.work?.standing ?? null],
            ['current', null]
          )
        }
        await ok(o, 'clave_hand_over', { sessionId: lead, to: T })
        const accepted = await heir.mcp.call('clave_hand_over', { accept: true })
        t.check('the successor accepts', !toolErrored(accepted), errorText(accepted))
        const l = await listOn(o)
        eq(
          'accepted: the successor holds it, the holder is superseded',
          [l[T]?.work?.standing, l[lead]?.work?.standing],
          ['current', 'superseded']
        )
        eq(
          'the names follow',
          [nameOf(T), nameOf(lead)],
          ['Lane · Reports', '(1/2) Lane · Reports']
        )
        eq(
          '"parent" follows the accept: the successor answers the holder’s opener',
          l[T]?.parentId ?? null,
          O
        )
        eq('and the tab the holder opened answers the successor', l[helped]?.parentId ?? null, T)
      }

      // ── "parent" after a handover another tab made ──
      {
        const Y = await openChat(o, 'Lane · Exports')
        const y = await agentOn(server, Y)
        const K = await openChat(y, 'Exports · probe')
        const k = await agentOn(server, K)
        const made = await ok(o, 'clave_open_session', { handover: Y, prompt: 'take over' })
        const YS = made?.sessionId
        eq('O hands Y over to a successor', made?.handover?.from, Y, { got: made })
        const words = `parent after another caller ${world.run.slice(-6)}`
        const sent = await k.call('clave_send_to_session', { sessionId: 'parent', message: words })
        eq(
          'a tab the predecessor opened: "parent" reaches the successor',
          toolPayload(sent)?.sessionId,
          YS,
          { got: toolPayload(sent) ?? errorText(sent) }
        )
        const ysConfig = path.join(server.dataDir, 'mcp-configs', `${YS}.json`)
        await eventually(() => existsSync(ysConfig), 'the successor’s CLI starts')
        const landed = await until(() => {
          const pids = new Set(
            stubLines(server.root, 'claude-stub-processes.jsonl')
              .filter((p) => p.argv.includes(ysConfig))
              .map((p) => p.pid)
          )
          return stubLines(server.root, 'claude-stub-input.jsonl').some(
            (i) => pids.has(i.pid) && JSON.stringify(i.frame).includes(words)
          )
            ? true
            : null
        })
        t.check('and the message reaches the successor’s own process', landed === true)
        eq('clave_list says so', (await listOn(o))[K]?.parentId ?? null, YS)
      }

      // ── The successor makes sure of the fold itself ──
      {
        const P = await openChat(o, 'Lane · Imports')
        const Q = await openChat(o, 'Imports · next')
        const q = await agentOn(server, Q)
        const first = await q.call('clave_hand_over', { sessionId: P, to: 'mine' })
        eq(
          'to: "mine" is the caller: the successor makes the fold (changed: true)',
          [toolPayload(first)?.to, toolPayload(first)?.handover?.changed],
          [Q, true],
          { got: toolPayload(first) ?? errorText(first) }
        )
        eq(
          'exactly as if the predecessor had called it',
          [nameOf(Q), nameOf(P), record(P)?.spawnedBy, (await listOn(o))[Q]?.parentId ?? null],
          ['Lane · Imports', '(1/2) Lane · Imports', Q, O]
        )
        const facts = async () => [
          ...[P, Q].map((id) => [nameOf(id), record(id)?.spawnedBy ?? null, record(id)?.openedBy]),
          await layoutRowsOn(server)
        ]
        const was = await facts()
        const again = await q.call('clave_hand_over', { sessionId: P, to: 'mine' })
        eq(
          'when the fold was made already: changed: false',
          toolPayload(again)?.handover?.changed,
          false,
          { got: toolPayload(again) ?? errorText(again) }
        )
        eq('and nothing moves', await facts(), was)
      }

      // ── A successor with helpers of its own keeps them, nested and beside it ──
      {
        const P = await openChat(o, 'Lane · Uploads')
        const T = await openChat(o, 'Uploads · next')
        const tt = await agentOn(server, T)
        const H = await openTerminal(tt, 'Uploads · helper', { attachToParent: true })
        const done = await ok(o, 'clave_hand_over', { sessionId: P, to: T })
        eq('a handover to a tab that has a helper of its own', done?.handover?.changed, true, {
          got: done
        })
        const l = await listOn(o)
        eq(
          'its helper is still under it, the tab it took over from beside the helper',
          [l[H]?.nestedUnder ?? null, l[P]?.nestedUnder ?? null],
          [T, T]
        )
        const rows = await layoutRowsOn(server)
        const at = rows.indexOf(T)
        eq(
          'and both sit right after it in the layout',
          rows.slice(at + 1, at + 3).sort(),
          [H, P].sort(),
          { rows, T, H, P }
        )
      }

      // ── A chain folded by hand, as agents did before the flag, continued ──
      /** The order of every row of the server's layouts, groups flattened. */
      const flatOn = async () => {
        const layouts = await request(server, '/sidebar/layouts')
        const all = Array.isArray(layouts) ? layouts : Object.values(layouts ?? {})
        return all.flatMap((l) => {
          const layout = l.layout ?? l
          const groups = new Map((layout.groups ?? []).map((g) => [g.id, g]))
          return (layout.displayOrder ?? []).flatMap((id) =>
            groups.has(id) ? [id, ...(groups.get(id).sessionIds ?? [])] : [id]
          )
        })
      }
      const handFolded = async (base) => {
        const older1 = await openTerminal(o, `${base} · first`)
        const older2 = await openTerminal(o, `${base} · second`)
        const holder = await openChat(o, base)
        for (const id of [older1, older2])
          await ok(o, 'clave_attach_session', { sessionId: id, to: holder })
        await ok(o, 'clave_rename', { target: 'session', id: older1, name: `(1/3) ${base}` })
        await ok(o, 'clave_rename', { target: 'session', id: older2, name: `(2/3) ${base}` })
        return { older1, older2, holder }
      }
      const PAY = 'Lane · Payments'
      const chain = await handFolded(PAY)
      eq(
        'a chain folded by hand: two numbered tabs nested under the one holding the name',
        [nameOf(chain.older1), nameOf(chain.older2), nameOf(chain.holder)],
        [`(1/3) ${PAY}`, `(2/3) ${PAY}`, PAY]
      )
      const continued = await ok(await agentOn(server, chain.holder), 'clave_open_session', {
        handover: 'mine',
        prompt: 'take over'
      })
      const P1 = continued?.sessionId
      eq('the flag continues it: changed: true', continued?.handover?.changed, true, {
        got: continued
      })
      eq(
        'the successor holds the name, the three are numbered (1/4), (2/4), (3/4)',
        [nameOf(P1), nameOf(chain.older1), nameOf(chain.older2), nameOf(chain.holder)],
        [PAY, `(1/4) ${PAY}`, `(2/4) ${PAY}`, `(3/4) ${PAY}`]
      )
      {
        const l = await listOn(o)
        eq(
          'all three nested under the successor',
          [
            l[chain.older1]?.nestedUnder,
            l[chain.older2]?.nestedUnder,
            l[chain.holder]?.nestedUnder
          ],
          [P1, P1, P1]
        )
        let order = []
        const kept = await until(async () => {
          order = await flatOn()
          const at = order.indexOf(P1)
          const want = [P1, chain.older1, chain.older2, chain.holder]
          return at >= 0 && want.every((id, i) => order[at + i] === id) ? true : null
        })
        t.check(
          'the successor first, the earlier ones after it in their order',
          kept === true,
          order
        )
      }
      // The same with a chain whose middle tab was closed before the handover.
      {
        const REF = 'Lane · Refunds'
        const gap = await handFolded(REF)
        await ok(o, 'clave_close_session', { sessionId: gap.older2 })
        const next = await ok(await agentOn(server, gap.holder), 'clave_open_session', {
          handover: 'mine',
          prompt: 'take over'
        })
        eq(
          'a chain with a gap keeps its ranks: (1/4) and (3/4), never (2/3)',
          [nameOf(next?.sessionId), nameOf(gap.older1), nameOf(gap.holder)],
          [REF, `(1/4) ${REF}`, `(3/4) ${REF}`],
          { got: next }
        )
      }

      // ── A restart of the server keeps the fold, and the chain continues ──
      await world.restart(0)
      {
        try {
          await request(server, '/launch-profiles', {
            profile: {
              id: 'handover-stub',
              name: 'Handover stream stub',
              family: 'claude',
              command: [process.execPath, STUB],
              additionalArgs: []
            }
          })
        } catch {
          // Kept across the restart already.
        }
        const after = await chatOn(server, 'handover-stub')
        eq(
          'after a restart, the names hold',
          [nameOf(P1), nameOf(chain.older1), nameOf(chain.older2), nameOf(chain.holder)],
          [PAY, `(1/4) ${PAY}`, `(2/4) ${PAY}`, `(3/4) ${PAY}`]
        )
        const l = await listOn(after.mcp)
        eq(
          'the nest links hold',
          [
            l[chain.older1]?.nestedUnder,
            l[chain.older2]?.nestedUnder,
            l[chain.holder]?.nestedUnder
          ],
          [P1, P1, P1]
        )
        eq(
          'and "parent": the successor answers the opener of the tab it took over from',
          l[P1]?.parentId ?? null,
          O
        )
        const further = await after.mcp.call('clave_open_session', {
          handover: P1,
          prompt: 'take over'
        })
        const P2 = toolPayload(further)?.sessionId
        eq(
          'a further handover continues the chain',
          [
            nameOf(P2),
            nameOf(chain.older1),
            nameOf(chain.older2),
            nameOf(chain.holder),
            nameOf(P1)
          ],
          [PAY, `(1/5) ${PAY}`, `(2/5) ${PAY}`, `(3/5) ${PAY}`, `(4/5) ${PAY}`],
          { got: toolPayload(further) ?? errorText(further) }
        )
      }
    } finally {
      await world.close()
    }
  }

  // ── 3. A desktop attached to a Clave server: the server's own tabs hand over ──
  {
    const world = await fleetWorld('handover-fleet', { count: 1 })
    try {
      const mac = await world.mac('handover')
      await connectMac(mac, world.servers, { ui: false })
      const [server] = world.servers
      const owner = mac.owners[0]
      const key = (id) => owned('session', owner.id, id)
      await request(server, '/launch-profiles', {
        profile: {
          id: 'handover-fleet-stub',
          name: 'Handover fleet stream stub',
          family: 'claude',
          command: [process.execPath, STUB],
          additionalArgs: []
        }
      })
      const ok = async (mcp, tool, args) => {
        const rpc = await mcp.call(tool, args)
        if (toolErrored(rpc)) throw new Error(`${tool} ${JSON.stringify(args)}: ${errorText(rpc)}`)
        return toolPayload(rpc)
      }
      // The desktop on the server's workspace, as the person works.
      const workspaceKey = await showServer(mac, 0)
      const workspace = decodeURIComponent(workspaceKey.split(':')[3])
      // The tab that runs out: an agent on the server, in that workspace,
      // with its own tools. It names its tab while its first turn's title is
      // still being made: a name a rename gave is never replaced by a title.
      // A tab nobody renames: it receives its automatic title.
      const untitled = await chatOn(server, 'handover-fleet-stub', workspace)
      const first = await chatOn(server, 'handover-fleet-stub', workspace)
      const C = first.id
      const record = (id) => recordIn(server.dataDir, id)
      await ok(first.mcp, 'clave_rename', { target: 'session', id: 'mine', name: CHAIN })
      const { groupId } = await ok(first.mcp, 'clave_create_group', { name: 'Wave · Billing' })
      const notes = (
        await ok(first.mcp, 'clave_open_session', {
          cwd: server.root,
          mode: 'terminal',
          name: 'Release notes',
          groupId
        })
      ).sessionId
      await ok(first.mcp, 'clave_move_session', { sessionId: 'mine', groupId })
      const verifier = (
        await ok(first.mcp, 'clave_open_session', {
          cwd: server.root,
          mode: 'terminal',
          name: 'Verifier · round 2',
          groupId
        })
      ).sessionId
      eq(
        'the server’s group: the notes, the lane, the verifier',
        await groupOrderOn(server, groupId),
        [notes, C, verifier]
      )

      const { win } = mac
      await eventually(
        async () =>
          (await win.locator(ownRowSel(key(C))).count()) === 1 &&
          (await win.locator(ownRowSel(key(verifier))).count()) === 1,
        'the server’s tabs are in the desktop’s sidebar'
      )
      const groupOf = (id) =>
        win.evaluate((id) => {
          const s = window.__claveSessionStoreForTests.getState()
          const g = s.groups.find((g) => (g.sessionIds ?? []).includes(id))
          return g ? { id: g.id, index: g.sessionIds.indexOf(id) } : null
        }, id)
      const neighbours = async (id) => {
        const rows = await rowsOnScreen(win)
        const at = rows.indexOf(id)
        return at < 0 ? null : [rows[at - 1] ?? null, id, rows[at + 1] ?? null]
      }
      const placeBefore = await groupOf(key(C))
      const rowsBefore = await neighbours(key(C))
      t.check('the lane sits in a group on the desktop', !!placeBefore, placeBefore)
      eq('between the notes and the verifier', rowsBefore, [key(notes), key(C), key(verifier)])

      eq(
        'the lane holds its name on the server, protected',
        [record(C)?.displayName, record(C)?.userRenamed],
        [CHAIN, true]
      )
      // Two handovers, each made by the tab that runs out, on the server's tools.
      const one = await ok(first.mcp, 'clave_open_session', {
        handover: 'mine',
        prompt: 'take over'
      })
      const S1 = one.sessionId
      eq(
        'the server answers the first handover, with no warning',
        [one.handover?.kind, one.handover?.name, one.handover?.changed, one.warnings ?? null],
        ['fold', CHAIN, true, null],
        { got: one }
      )
      const s1 = await agentOn(server, S1)
      const two = await ok(s1, 'clave_open_session', { handover: 'mine', prompt: 'take over' })
      const S2 = two.sessionId
      eq(
        'the server answers the second handover, with no warning',
        [two.handover?.kind, two.handover?.name, two.handover?.changed, two.warnings ?? null],
        ['fold', CHAIN, true, null],
        { got: two }
      )
      eq(
        'and its group holds the newest where the first sat',
        await groupOrderOn(server, groupId),
        [notes, S2, C, S1, verifier]
      )

      // The desktop, with no reload.
      const storeName = (id) =>
        win.evaluate((id) => {
          const s = window.__claveSessionStoreForTests.getState().sessions.find((x) => x.id === id)
          return s ? (s.name ?? s.displayName ?? s.title ?? null) : null
        }, id)
      const counted = await until(
        async () => ((await toggleOf(win, key(S2)))?.count === 2 ? true : null),
        { tries: 120 }
      )
      t.check(
        'the desktop shows the newest tab’s nest counting two, with no reload',
        counted === true,
        {
          toggle: await toggleOf(win, key(S2))
        }
      )
      await setNestOpen(win, key(S2), false)
      const placed = await until(async () => {
        const g = await groupOf(key(S2))
        return g && g.id === placeBefore?.id && g.index === placeBefore?.index ? g : null
      })
      t.check('the newest tab is in the same group, at the same index', !!placed, {
        before: placeBefore,
        after: await groupOf(key(S2))
      })
      const rowsAfter = await until(async () => {
        const n = await neighbours(key(S2))
        return JSON.stringify(n) === JSON.stringify([key(notes), key(S2), key(verifier)]) ? n : null
      })
      t.check('and between the same neighbours', !!rowsAfter, {
        rows: await rowsOnScreen(win)
      })
      eq(
        'its row shows the chain’s name',
        await until(async () =>
          (await shownName(win, ownRowSel(key(S2)))) === CHAIN ? CHAIN : null
        ),
        CHAIN
      )
      await setNestOpen(win, key(S2), true)
      await win.waitForTimeout(500)
      const inside = await until(async () => {
        const rows = await nestRows(win, key(S2))
        return rows.includes(key(C)) && rows.includes(key(S1)) ? rows : null
      })
      t.check('inside its nest, the two earlier sessions', !!inside, {
        nest: await nestRows(win, key(S2))
      })
      eq(
        'named (1/3) and (2/3)',
        [
          await shownName(
            win,
            `[data-sidebar-nested-root="${key(S2)}"][data-sidebar-item-id="${key(C)}"]`
          ),
          await shownName(
            win,
            `[data-sidebar-nested-root="${key(S2)}"][data-sidebar-item-id="${key(S1)}"]`
          )
        ],
        [`(1/3) ${CHAIN}`, `(2/3) ${CHAIN}`]
      )
      eq(
        'the store holds the same names',
        [await storeName(key(S2)), await storeName(key(C)), await storeName(key(S1))],
        [CHAIN, `(1/3) ${CHAIN}`, `(2/3) ${CHAIN}`]
      )
      await shot(win, 'part3-after-second-handover')

      // The automatic titles: the tab nobody renamed receives its own, and
      // the names the rename and the handovers gave stay through theirs (each
      // successor was sent its first message at its open).
      {
        const titled = await until(
          () => (record(untitled.id)?.displayName === 'claude stub title' ? true : null),
          { tries: 120 }
        )
        t.check('a tab nobody renamed receives its automatic title', titled === true, {
          record: record(untitled.id)?.displayName ?? null,
          store: await storeName(key(untitled.id)),
          title:
            (await request(server, '/sessions')).find((s) => s.id === untitled.id)?.title ?? null,
          inputs: stubLines(server.root, 'claude-stub-input.jsonl').length
        })
        // The successors' first turns ended after the control's: their titles
        // are given the time the control's took.
        await win.waitForTimeout(5000)
        const ids = [S2, C, S1]
        const want = [CHAIN, `(1/3) ${CHAIN}`, `(2/3) ${CHAIN}`]
        eq(
          'after the titles were made, the records keep the names, protected',
          ids.map((id) => [record(id)?.displayName, record(id)?.userRenamed]),
          want.map((n) => [n, true])
        )
        const rows = toolPayload(await first.mcp.call('clave_list', {}))?.sessions ?? []
        eq(
          'clave_list on the server too',
          ids.map((id) => rows.find((s) => s.id === id)?.title ?? null),
          want
        )
        eq(
          'and the sidebar',
          [await storeName(key(S2)), await storeName(key(C)), await storeName(key(S1))],
          want
        )
      }

      // A tab of the server that carries no workspace (started before any
      // existed) hands over the same way, once the server has a workspace.
      {
        const bare = await chatOn(server, 'handover-fleet-stub')
        const count = async () => (await request(server, '/sessions')).length
        const n = await count()
        const rpc = await bare.mcp.call('clave_open_session', {
          handover: 'mine',
          prompt: 'take over'
        })
        const answer = toolPayload(rpc)
        t.check(
          'a tab with no workspace hands over in one call, with no warning',
          !toolErrored(rpc) && answer?.handover?.changed === true && !answer?.warnings,
          { got: answer ?? errorText(rpc), tabsBefore: n, tabsAfter: await count() }
        )
        eq('and it opens the successor alone: no tab left over', await count(), n + 1)
      }
    } finally {
      await world.close()
    }
  }

  // ── 4. The window's road: a Mac with a Clave server connected ──
  {
    const world = await fleetWorld('handover-window', { count: 1 })
    try {
      const cliRoot = fixturePath(`${world.run}-cli`)
      mkdirSync(cliRoot, { recursive: true })
      const mac = await world.mac('window', { env: writeRecordingCli(cliRoot) })
      await connectMac(mac, world.servers, { ui: false })
      const [server] = world.servers
      const { app, win } = mac
      const owner = mac.owners[0]
      const key = (id) => owned('session', owner.id, id)
      const raw = (k) => k.slice(owned('session', owner.id, '').length)
      const SERVER_PROFILE = 'handover-window-stub'
      await request(server, '/launch-profiles', {
        profile: {
          id: SERVER_PROFILE,
          name: 'Handover window stream stub',
          family: 'claude',
          command: [process.execPath, STUB],
          additionalArgs: []
        }
      })
      const ok = async (mcp, tool, args) => {
        const rpc = await mcp.call(tool, args)
        if (toolErrored(rpc)) throw new Error(`${tool} ${JSON.stringify(args)}: ${errorText(rpc)}`)
        return toolPayload(rpc)
      }
      const tokenOf = (id) => {
        const file = path.join(serverDataDirOf(mac.dir), 'mcp-configs', `${id}.json`)
        if (!existsSync(file)) return null
        return (
          JSON.parse(
            readFileSync(file, 'utf-8')
          ).mcpServers?.clave?.headers?.Authorization?.replace(/^Bearer /, '') ?? null
        )
      }
      const macAgent = async (id) => {
        const token = await until(() => tokenOf(id))
        if (!token) throw new Error(`no MCP token for ${id}`)
        const client = mcpClient(mcpEndpoint(mac.dir), token)
        await client.init()
        return client
      }
      const macRecord = (id) => recordIn(recordsRootOf(mac.dir), id)
      const serverRecord = (k) => recordIn(server.dataDir, raw(k))
      const roadOf = async (command) =>
        (await mcpRoads(app)).filter((r) => r.command === command).at(-1)?.road ?? null
      const macCount = async () =>
        ((await callMcp(app, 'list', {}))?.sessions ?? []).filter(
          (s) => !String(s.id).startsWith('clave-owner:')
        ).length
      const serverCount = async () => (await request(server, '/sessions')).length
      /** True once the window's store holds these tabs: what the window's
       *  road resolves an id against (`resolveTargetSession`). */
      const windowHolds = async (ids) =>
        (await until(
          async () =>
            (await win.evaluate(
              (ids) =>
                ids.every((id) =>
                  window.__claveSessionStoreForTests.getState().sessions.some((s) => s.id === id)
                ),
              ids
            ))
              ? true
              : null,
          { tries: 120 }
        )) === true
      const storeOrder = () =>
        win.evaluate(() => {
          const s = window.__claveSessionStoreForTests.getState()
          const groups = new Map((s.groups ?? []).map((g) => [g.id, g]))
          return (s.displayOrder ?? []).flatMap((id) =>
            groups.has(id) ? [id, ...(groups.get(id).sessionIds ?? [])] : [id]
          )
        })
      const consecutive = (order, ids) => {
        const at = order.indexOf(ids[0])
        return at >= 0 && ids.every((id, i) => order[at + i] === id)
      }
      /** The store's rows, each with the name it shows: a failure reads. */
      const named = (order) =>
        win.evaluate(
          (order) =>
            order.map((id) => {
              const s = window.__claveSessionStoreForTests.getState()
              const g = (s.groups ?? []).find((g) => g.id === id)
              return g ? `group ${g.name ?? ''}` : (s.sessions.find((x) => x.id === id)?.name ?? id)
            }),
          order
        )
      const placedAs = async (ids) => {
        let order = []
        const ok = await until(async () => {
          order = await storeOrder()
          return consecutive(order, ids) ? true : null
        })
        return { ok: ok === true, order: await named(order), want: await named(ids) }
      }

      // O: an agent tab of this Mac, opened by the person's own tools.
      const state = JSON.parse(readFileSync(path.join(mac.dir, 'mcp-server.json'), 'utf8'))
      const shared = mcpClient(mcpEndpoint(mac.dir), state.token)
      await shared.init()
      const openLocal = async (mcp, name, extra = {}) =>
        (
          await ok(mcp, 'clave_open_session', {
            server: 'local',
            cwd: mac.root,
            mode: 'claude',
            profile: 'builtin-claude',
            name,
            ...extra
          })
        ).sessionId
      const terminalLocal = async (mcp, name, extra = {}) =>
        (
          await ok(mcp, 'clave_open_session', {
            server: 'local',
            cwd: mac.root,
            mode: 'terminal',
            name,
            ...extra
          })
        ).sessionId
      const O = await openLocal(shared, 'Coordinator')
      const o = await macAgent(O)
      const listed = async () =>
        Object.fromEntries(
          (toolPayload(await o.call('clave_list', {}))?.sessions ?? []).map((s) => [s.id, s])
        )
      const { groupId } = await ok(o, 'clave_create_group', { name: 'Wave · Billing' })
      const notes = await terminalLocal(o, 'Release notes', { groupId })
      const X = await openLocal(o, CHAIN, { model: 'sonnet', groupId })
      const verifier = await terminalLocal(o, 'Verifier · round 2', { groupId })
      const x = await macAgent(X)
      const helper = await terminalLocal(x, 'Page · invoice export', { attachToParent: true })
      const sibling = await terminalLocal(x, 'Ledger · fixtures')
      {
        const before = await placedAs([notes, X, helper, verifier])
        t.check(
          'window’s road, before: the notes, the lane and its helper, the verifier (a tab opened into a group on this road enters last)',
          before.ok,
          { got: before.order, want: before.want }
        )
      }

      // ── A Mac tab hands over to a successor it opens ──
      const macBefore = await macCount()
      const opened = await ok(x, 'clave_open_session', { handover: 'mine', prompt: 'take over' })
      const S = opened?.sessionId
      eq('window’s road: the open takes the window’s road', await roadOf('openSession'), 'window')
      eq('window’s road: one tab more', await macCount(), macBefore + 1)
      eq(
        'window’s road: the answer says the fold, in the other roads’ shape',
        opened?.handover,
        {
          from: X,
          name: CHAIN,
          kind: 'fold',
          changed: true,
          renamed: [
            { sessionId: X, name: `(1/2) ${CHAIN}` },
            { sessionId: S, name: CHAIN }
          ],
          nested: [helper, X],
          parentId: O
        },
        { got: opened }
      )
      eq('window’s road: in the tab’s group', opened?.groupId, groupId)
      {
        const l = await listed()
        eq(
          'window’s road: the successor takes the name, the tab is numbered (1/2)',
          [l[S]?.name, l[X]?.name],
          [CHAIN, `(1/2) ${CHAIN}`]
        )
        const kept = await until(() =>
          macRecord(S)?.userRenamed === true && macRecord(X)?.userRenamed === true ? true : null
        )
        t.check('window’s road: both names are protected from the auto-title', kept === true, {
          S: macRecord(S)?.userRenamed,
          X: macRecord(X)?.userRenamed
        })
        eq(
          'window’s road: the tab and its helper are nested under the successor',
          [l[X]?.nestedUnder, l[helper]?.nestedUnder, l[S]?.nestedUnder ?? null],
          [S, S, null]
        )
        eq(
          'window’s road: the records say spawnedBy',
          [macRecord(X)?.spawnedBy, macRecord(helper)?.spawnedBy],
          [S, S]
        )
        eq('window’s road: the helper keeps its name', l[helper]?.name, 'Page · invoice export')
        eq(
          'window’s road: the successor’s record says openedBy: the tab’s opener',
          macRecord(S)?.openedBy,
          O
        )
        eq(
          'window’s road: the successor answers the opener, the tabs the old one opened answer the successor',
          [l[S]?.parentId, l[sibling]?.parentId, l[helper]?.parentId],
          [O, S, S]
        )
        const launch = (r) => ({
          cwd: r?.cwd,
          claudeMode: r?.claudeMode,
          model: r?.model,
          launchProfileId: r?.launchProfileId,
          dangerousMode: r?.dangerousMode,
          permissionMode: r?.permissionMode,
          writingStyle: r?.writingStyle
        })
        eq('window’s road: the predecessor runs on sonnet', macRecord(X)?.model, 'sonnet')
        eq(
          'window’s road: the successor inherits its predecessor’s launch',
          launch(macRecord(S)),
          launch(macRecord(X))
        )
        const placed = await placedAs([notes, S, X, helper, verifier])
        t.check(
          'window’s road: the successor sits where the tab sat, the tab and its helper right after it',
          placed.ok,
          { got: placed.order, want: placed.want }
        )
        const shown = await until(async () => ((await toggleOf(win, S))?.count === 2 ? true : null))
        t.check('window’s road: the successor’s nest counts two', shown === true, {
          toggle: await toggleOf(win, S)
        })
      }
      // "parent" from the successor reaches the opener.
      const s = await macAgent(S)
      {
        const sent = await s.call('clave_send_to_session', {
          sessionId: 'parent',
          message: 'window road parent check'
        })
        eq(
          'window’s road: "parent" from the successor lands in the opener',
          toolPayload(sent)?.sessionId,
          O,
          { got: toolPayload(sent) ?? errorText(sent) }
        )
      }
      // The same call again.
      {
        const facts = async () => [
          [X, S, helper, sibling].map((id) => {
            const r = macRecord(id) ?? {}
            return [r.displayName, r.userRenamed, r.spawnedBy, r.openedBy]
          }),
          await storeOrder()
        ]
        const was = await facts()
        const again = await o.call('clave_hand_over', { sessionId: X, to: S })
        eq(
          'window’s road: the same clave_hand_over again answers changed: false',
          [toolPayload(again)?.handover?.changed, toolPayload(again)?.handover?.renamed],
          [false, []],
          { got: toolPayload(again) ?? errorText(again) }
        )
        await win.waitForTimeout(300)
        const now = await facts()
        eq('window’s road: and writes nothing on the records', now[0], was[0])
        eq('window’s road: and moves no row', await named(now[1]), await named(was[1]))
      }
      // The refused combinations: the same words, no tab started.
      {
        const n = await macCount()
        refused(
          'window’s road: handover with attachToParent: true',
          await o.call('clave_open_session', { handover: S, attachToParent: true }),
          WITH_ATTACH
        )
        refused(
          'window’s road: handover with groupId',
          await o.call('clave_open_session', { handover: S, groupId }),
          WITH_GROUP
        )
        refused(
          'window’s road: handover with resume',
          await o.call('clave_open_session', { handover: S, resume: 'no-such-conversation' }),
          WITH_RESUME
        )
        refused(
          'window’s road: handover with workspace',
          await o.call('clave_open_session', { handover: S, workspace: 'handover-elsewhere' }),
          WITH_WORKSPACE
        )
        refused(
          'window’s road: a tab that already handed over',
          await o.call('clave_open_session', { handover: X }),
          ALREADY
        )
        eq('window’s road: the refused opens started no tab', await macCount(), n)
      }

      // ── A second handover on this road ──
      const second = await ok(s, 'clave_open_session', { handover: 'mine', prompt: 'take over' })
      const S2 = second?.sessionId
      {
        eq(
          'window’s road: the second handover renumbers the chain',
          second?.handover?.renamed,
          [
            { sessionId: X, name: `(1/3) ${CHAIN}` },
            { sessionId: S, name: `(2/3) ${CHAIN}` },
            { sessionId: S2, name: CHAIN }
          ],
          { got: second }
        )
        const l = await listed()
        eq(
          'window’s road: the chain and the helper are nested under the newest',
          [l[X]?.nestedUnder, l[S]?.nestedUnder, l[helper]?.nestedUnder],
          [S2, S2, S2]
        )
        eq('window’s road: the newest answers the opener', l[S2]?.parentId, O)
        const placed = await placedAs([notes, S2, X, S, helper, verifier])
        t.check('window’s road: the newest sits where the chain sat', placed.ok, {
          got: placed.order,
          want: placed.want
        })
        const shown = await until(async () =>
          (await toggleOf(win, S2))?.count === 3 ? true : null
        )
        t.check('window’s road: its nest counts three', shown === true, {
          toggle: await toggleOf(win, S2)
        })
        await setNestOpen(win, S2, true)
        await win.waitForTimeout(400)
        const rows = await nestRows(win, S2)
        eq('window’s road: inside the nest, (1/3), (2/3), then the helper', rows, [X, S, helper])
        eq(
          'window’s road: the rows show the numbered names',
          [
            await shownName(win, `[data-sidebar-nested-root="${S2}"][data-sidebar-item-id="${X}"]`),
            await shownName(win, `[data-sidebar-nested-root="${S2}"][data-sidebar-item-id="${S}"]`)
          ],
          [`(1/3) ${CHAIN}`, `(2/3) ${CHAIN}`]
        )
        await shot(win, 'part4-after-second-handover')
      }

      // ── A successor with helpers of its own keeps them, nested and beside it ──
      {
        const P = await openLocal(o, 'Lane · Uploads')
        const T = await openLocal(o, 'Uploads · next')
        const tt = await macAgent(T)
        const H = await terminalLocal(tt, 'Uploads · helper', { attachToParent: true })
        const done = await o.call('clave_hand_over', { sessionId: P, to: T })
        eq(
          'window’s road: a handover to a tab that has a helper of its own',
          toolPayload(done)?.handover?.changed,
          true,
          { got: toolPayload(done) ?? errorText(done), road: await roadOf('handOver') }
        )
        const l = await listed()
        eq(
          'window’s road: its helper is still under it, the tab it took over from beside the helper',
          [l[H]?.nestedUnder ?? null, l[P]?.nestedUnder ?? null],
          [T, T]
        )
        let order = []
        const beside = await until(async () => {
          order = await storeOrder()
          const next = order.slice(order.indexOf(T) + 1, order.indexOf(T) + 3)
          return order.includes(T) && next.length === 2 && next.includes(H) && next.includes(P)
            ? true
            : null
        })
        t.check('window’s road: and both sit right after it in the layout', beside === true, {
          order,
          T,
          H,
          P
        })
      }
      // The successor makes sure of the fold itself: to: "mine".
      {
        const P = await openLocal(o, 'Lane · Imports')
        const Q = await openLocal(o, 'Imports · next')
        const q = await macAgent(Q)
        const first = await q.call('clave_hand_over', { sessionId: P, to: 'mine' })
        eq(
          'window’s road: to: "mine" is the caller, the successor makes the fold',
          [toolPayload(first)?.to, toolPayload(first)?.handover?.changed],
          [Q, true],
          { got: toolPayload(first) ?? errorText(first), road: await roadOf('handOver') }
        )
        const again = await q.call('clave_hand_over', { sessionId: P, to: 'mine' })
        eq(
          'window’s road: when the fold was made already, changed: false',
          toolPayload(again)?.handover?.changed,
          false,
          { got: toolPayload(again) ?? errorText(again) }
        )
      }

      // ── The server's tabs, handed over from the desktop ──
      const workspaceKey = await showServer(mac, 0)
      const workspace = decodeURIComponent(workspaceKey.split(':')[3])
      const SERVER_CHAT = `chat:claude:${SERVER_PROFILE}`
      const y = await chatOn(server, SERVER_PROFILE, workspace)
      const Y = y.id
      await ok(y.mcp, 'clave_rename', { target: 'session', id: 'mine', name: 'Lane · Exports' })
      const exports = (await ok(y.mcp, 'clave_create_group', { name: 'Wave · Exports' })).groupId
      const openOnServer = async (mcp, name, extra = {}) =>
        (
          await ok(mcp, 'clave_open_session', {
            cwd: server.root,
            mode: 'terminal',
            name,
            ...extra
          })
        ).sessionId
      const before2 = await openOnServer(y.mcp, 'Exports · notes', { groupId: exports })
      await ok(y.mcp, 'clave_move_session', { sessionId: 'mine', groupId: exports })
      const after2 = await openOnServer(y.mcp, 'Exports · verifier', { groupId: exports })
      const K = (
        await ok(y.mcp, 'clave_open_session', {
          cwd: server.root,
          mode: 'claude',
          profile: SERVER_CHAT,
          prompt: 'Exports · probe: first message',
          name: 'Exports · probe'
        })
      ).sessionId
      eq(
        'the server’s group: the notes, the lane, the verifier',
        await groupOrderOn(server, exports),
        [before2, Y, after2]
      )
      await eventually(
        async () => (await win.locator(ownRowSel(key(Y))).count()) === 1,
        'the server’s tab is in the desktop’s sidebar'
      )
      {
        const counts = [await macCount(), await serverCount()]
        const made = await o.call('clave_open_session', { handover: key(Y), prompt: 'take over' })
        const answer = toolPayload(made)
        const YS = answer?.sessionId ?? null
        t.check(
          'from the desktop: a server tab hands over to a successor opened ON the server',
          !toolErrored(made) &&
            typeof YS === 'string' &&
            YS.startsWith(owned('session', owner.id, '')),
          { got: answer ?? errorText(made) }
        )
        eq('from the desktop: on the window’s road', await roadOf('openSession'), 'window')
        eq(
          'from the desktop: one tab more on the server, none on the Mac',
          [await macCount(), await serverCount()],
          [counts[0], counts[1] + 1]
        )
        eq(
          'from the desktop: the answer says the fold, ids as the desktop names them',
          answer?.handover,
          {
            from: key(Y),
            name: 'Lane · Exports',
            kind: 'fold',
            changed: true,
            renamed: [
              { sessionId: key(Y), name: '(1/2) Lane · Exports' },
              { sessionId: YS, name: 'Lane · Exports' }
            ],
            nested: [key(Y)],
            parentId: null
          },
          { got: answer }
        )
        const row = (await request(server, '/sessions')).find((r) => r.id === raw(YS ?? ''))
        eq('from the desktop: in the server tab’s folder', row?.cwd ?? null, server.root)
        eq(
          'from the desktop: the server’s group holds the successor where the tab sat',
          await groupOrderOn(server, exports),
          [before2, raw(YS ?? ''), Y, after2]
        )
        eq(
          'from the desktop: the server’s records hold the names and the nest',
          [
            serverRecord(YS ?? '')?.displayName,
            serverRecord(key(Y))?.displayName,
            serverRecord(key(Y))?.spawnedBy
          ],
          ['Lane · Exports', '(1/2) Lane · Exports', raw(YS ?? '')]
        )
        const sl = Object.fromEntries(
          (toolPayload(await y.mcp.call('clave_list', {}))?.sessions ?? []).map((r) => [r.id, r])
        )
        eq(
          'from the desktop: the server’s own clave_list agrees',
          [sl[raw(YS ?? '')]?.title ?? null, sl[Y]?.title ?? null, sl[Y]?.nestedUnder ?? null],
          ['Lane · Exports', '(1/2) Lane · Exports', raw(YS ?? '')]
        )
        const counted = await until(
          async () => ((await toggleOf(win, YS))?.count === 1 ? true : null),
          { tries: 120 }
        )
        t.check('from the desktop: the sidebar shows the fold, with no reload', counted === true, {
          toggle: await toggleOf(win, YS)
        })
        eq(
          'from the desktop: the successor’s row shows the name',
          await until(async () =>
            (await shownName(win, ownRowSel(YS))) === 'Lane · Exports' ? 'Lane · Exports' : null
          ),
          'Lane · Exports'
        )
        await setNestOpen(win, YS, true)
        await win.waitForTimeout(400)
        await shot(win, 'part4-server-tab-handed-over-from-desktop')
        // "parent" on the server's own tools follows a handover another
        // caller (the desktop) made, with no restart.
        const k = await agentOn(server, K)
        const sent = await k.call('clave_send_to_session', {
          sessionId: 'parent',
          message: 'parent after the desktop handed over'
        })
        eq(
          'from the desktop: a tab the predecessor opened answers the successor on the server’s tools',
          toolPayload(sent)?.sessionId ?? null,
          raw(YS ?? ''),
          { got: toolPayload(sent) ?? errorText(sent) }
        )
        eq(
          'from the desktop: the server’s clave_list says so',
          sl[K]?.parentId ?? null,
          raw(YS ?? '')
        )

        // A second handover of the same chain from the desktop: the SERVER's
        // stored layout, read from the server, lists the newest, then (1/3),
        // then (2/3) (acceptance C-2: it stored (2/3) before (1/3)).
        const again = await o.call('clave_open_session', { handover: YS, prompt: 'take over' })
        const YS2 = toolPayload(again)?.sessionId ?? null
        // Read as the call answers, as the acceptance pass read it.
        const atAnswer = await groupOrderOn(server, exports)
        t.check(
          'from the desktop: the successor hands over in its turn, on the server',
          !toolErrored(again) &&
            typeof YS2 === 'string' &&
            YS2.startsWith(owned('session', owner.id, '')),
          { got: toolPayload(again) ?? errorText(again) }
        )
        eq(
          'from the desktop, after the second handover: the server’s records name the chain',
          [
            serverRecord(YS2 ?? '')?.displayName,
            serverRecord(key(Y))?.displayName,
            serverRecord(YS)?.displayName
          ],
          ['Lane · Exports', '(1/3) Lane · Exports', '(2/3) Lane · Exports']
        )
        {
          const want = [before2, raw(YS2 ?? ''), Y, raw(YS), after2]
          eq(
            'from the desktop, as the second handover answers: the server’s stored layout lists the newest, then (1/3), then (2/3)',
            atAnswer,
            want,
            {
              want,
              got: atAnswer,
              names: atAnswer.map((id) => recordIn(server.dataDir, id)?.displayName ?? id)
            }
          )
        }
      }

      // ── clave_hand_over between two tabs of the server, from a Mac tab ──
      {
        const p = await chatOn(server, SERVER_PROFILE, workspace)
        await ok(p.mcp, 'clave_rename', { target: 'session', id: 'mine', name: 'Lane · Refunds' })
        const q = await chatOn(server, SERVER_PROFILE, workspace)
        // The window names a server tab once it holds it, as clave_list
        // lists it to an agent: both rows are in the sidebar first.
        await eventually(
          async () =>
            (await win.locator(ownRowSel(key(p.id))).count()) === 1 &&
            (await win.locator(ownRowSel(key(q.id))).count()) === 1,
          'the two server tabs are in the desktop’s sidebar'
        )
        const done = await o.call('clave_hand_over', { sessionId: key(p.id), to: key(q.id) })
        eq(
          'from the desktop: two server tabs with no work hand over at once',
          [toolPayload(done)?.to ?? null, toolPayload(done)?.handover?.changed ?? null],
          [key(q.id), true],
          { got: toolPayload(done) ?? errorText(done), road: await roadOf('handOver') }
        )
        eq(
          'from the desktop: the server’s records say the fold',
          [
            recordIn(server.dataDir, q.id)?.displayName,
            recordIn(server.dataDir, p.id)?.displayName,
            recordIn(server.dataDir, p.id)?.spawnedBy
          ],
          ['Lane · Refunds', '(1/2) Lane · Refunds', q.id]
        )
        const counted = await until(
          async () => ((await toggleOf(win, key(q.id)))?.count === 1 ? true : null),
          { tries: 120 }
        )
        t.check('from the desktop: and the sidebar shows it', counted === true, {
          toggle: await toggleOf(win, key(q.id))
        })
      }
      {
        // A role: offered, then accepted, "parent" following the accept.
        const z = await chatOn(server, SERVER_PROFILE, workspace)
        const lead = (
          await ok(z.mcp, 'clave_open_session', {
            cwd: server.root,
            mode: 'claude',
            profile: SERVER_CHAT,
            prompt: 'Lane · Reports: first message',
            name: 'Lane · Reports'
          })
        ).sessionId
        const l2 = await agentOn(server, lead)
        const helped = await openOnServer(l2, 'Reports · fixtures')
        const heir = await chatOn(server, SERVER_PROFILE, workspace)
        // Named from a Mac tab, on the window's road: the window resolves a
        // server tab once its store holds it.
        t.check(
          'from the desktop: the window holds the lead and its successor',
          await windowHolds([key(lead), key(heir.id)])
        )
        await ok(o, 'clave_set_work', {
          sessionId: key(lead),
          unit: 'lane-reports',
          kind: 'lane',
          label: 'Reports',
          role: 'lead'
        })
        const offered = await o.call('clave_hand_over', { sessionId: key(lead), to: key(heir.id) })
        t.check('from the desktop: a server tab’s role is offered', !toolErrored(offered), {
          got: toolPayload(offered) ?? errorText(offered)
        })
        const standing = async () => {
          const l = Object.fromEntries(
            (toolPayload(await z.mcp.call('clave_list', {}))?.sessions ?? []).map((r) => [r.id, r])
          )
          return { l, s: [l[lead]?.work?.standing ?? null, l[heir.id]?.work?.standing ?? null] }
        }
        eq('from the desktop: offered, the holder keeps it', (await standing()).s, [
          'current',
          'pending'
        ])
        const accepted = await o.call('clave_hand_over', { sessionId: key(heir.id), accept: true })
        t.check('from the desktop: the successor’s accept', !toolErrored(accepted), {
          got: toolPayload(accepted) ?? errorText(accepted)
        })
        const { l, s } = await standing()
        eq('from the desktop: accepted, the successor holds it, the holder is superseded', s, [
          'superseded',
          'current'
        ])
        eq(
          'from the desktop: the names follow',
          [
            recordIn(server.dataDir, heir.id)?.displayName,
            recordIn(server.dataDir, lead)?.displayName
          ],
          ['Lane · Reports', '(1/2) Lane · Reports']
        )
        eq(
          'from the desktop: "parent" follows the accept',
          [l[heir.id]?.parentId ?? null, l[helped]?.parentId ?? null],
          [z.id, heir.id]
        )
      }

      // ── Two machines are refused, in words, and start nothing ──
      {
        const counts = async () => [await macCount(), await serverCount()]
        const n = await counts()
        const serverTab = (await chatOn(server, SERVER_PROFILE, workspace)).id
        // Both calls below come from a Mac tab, on the window's road, which
        // resolves a server tab once the window's store holds it: wait for
        // that, so the rule answers rather than the lookup.
        t.check(
          'two machines: the window holds the server tab',
          await windowHolds([key(serverTab)])
        )
        const n2 = await counts()
        refused(
          'two machines: a Mac tab handing over to a successor on the server',
          await o.call('clave_open_session', { handover: S2, server: owner.name }),
          'The two tabs are on different machines'
        )
        refused(
          'two machines: clave_hand_over from a Mac tab to a server tab',
          await o.call('clave_hand_over', { sessionId: notes, to: key(serverTab) }),
          'The two tabs are on different machines'
        )
        refused(
          'two machines: and the reverse',
          await o.call('clave_hand_over', { sessionId: key(serverTab), to: notes }),
          'The two tabs are on different machines'
        )
        eq('two machines: no tab started on either machine', await counts(), n2, {
          before: n,
          beforeRefusals: n2,
          after: await counts()
        })
      }
    } finally {
      await world.close()
    }
  }

  // ── 5. The Mac's served tools, in every server mode: a handover another
  // caller made, and a successor renamed ──
  {
    const DIR5 = userDataDir('handover-findings')
    const ROOT5 = fixturePath('handover-findings-root')
    rmSync(DIR5, { recursive: true, force: true })
    rmSync(ROOT5, { recursive: true, force: true })
    mkdirSync(ROOT5, { recursive: true })
    const env = writeRecordingCli(ROOT5)
    const WS5 = {
      id: 'handover-findings',
      name: 'Handover findings',
      rootDir: ROOT5,
      profileFile: null,
      createdAt: 1
    }
    seedWorkspaces(DIR5, { workspaces: [WS5], activeWorkspaceId: WS5.id, fresh: true })
    seedTrustedRoots(DIR5, [ROOT5])
    killLeakedE2eTmux()
    let { app, win } = await launchApp(DIR5, { env })
    try {
      const agent = await spawnAgentTabIn(app, win, serverDataDirOf(DIR5))
      t.check('findings: an agent tab holds its MCP token', !!agent?.token, agent)
      const o = mcpClient(mcpEndpoint(DIR5), agent.token)
      await o.init()
      const tokenOf = (id) => {
        const file = path.join(serverDataDirOf(DIR5), 'mcp-configs', `${id}.json`)
        if (!existsSync(file)) return null
        return (
          JSON.parse(
            readFileSync(file, 'utf-8')
          ).mcpServers?.clave?.headers?.Authorization?.replace(/^Bearer /, '') ?? null
        )
      }
      const agentOf = async (id) => {
        const token = await until(() => tokenOf(id))
        if (!token) throw new Error(`no MCP token for ${id}`)
        const client = mcpClient(mcpEndpoint(DIR5), token)
        await client.init()
        return client
      }
      const ok = async (mcp, tool, args) => {
        const rpc = await mcp.call(tool, args)
        if (toolErrored(rpc)) throw new Error(`${tool} ${JSON.stringify(args)}: ${errorText(rpc)}`)
        return toolPayload(rpc)
      }
      const record = (id) => recordIn(recordsRootOf(DIR5), id)
      const listedBy = async (mcp) =>
        Object.fromEntries(
          (toolPayload(await mcp.call('clave_list', {}))?.sessions ?? []).map((s) => [s.id, s])
        )
      const openAgent = async (mcp, name) =>
        (
          await ok(mcp, 'clave_open_session', {
            cwd: ROOT5,
            mode: 'claude',
            profile: 'builtin-claude',
            name
          })
        ).sessionId
      /** A direct call to the app's own server, wherever it runs: no tool of
       *  main is on the way, as for the window's road, a lane entry's menu or
       *  any other client of the server. */
      const handOverOnServer = async (from, to) => {
        const disc = serverEndpoint(DIR5)
        const res = await fetch(`${disc.url}/sessions/hand-over`, {
          method: 'POST',
          headers: { authorization: `Bearer ${disc.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from, to }),
          signal: AbortSignal.timeout(15_000)
        })
        const text = await res.text()
        let body = null
        try {
          body = text ? JSON.parse(text) : null
        } catch {
          body = { raw: text }
        }
        return { status: res.status, body }
      }
      const nestedName = (parent, id) =>
        shownName(win, `[data-sidebar-nested-root="${parent}"][data-sidebar-item-id="${id}"]`)
      const nestShown = async (parent, count) => {
        const shown = await until(async () =>
          (await toggleOf(win, parent))?.count === count ? true : null
        )
        await setNestOpen(win, parent, true)
        await win.waitForTimeout(400)
        return shown === true
      }

      // B1: "parent" after a handover another caller made. O opens A, A
      // opens K, O opens B; the server hands A over to B.
      {
        const A = await openAgent(o, 'Lane · Statements')
        const a = await agentOf(A)
        const K = await openAgent(a, 'Statements · probe')
        const k = await agentOf(K)
        const B = await openAgent(o, 'Statements · next')
        const made = await handOverOnServer(A, B)
        eq(
          'a direct call to the app’s server hands a tab over to another',
          [made.status, made.body?.changed ?? null],
          [200, true],
          { got: made }
        )
        // The records say it first; the tool then reads them.
        const said = await until(async () => ((await listedBy(k))[K]?.parentId === B ? true : null))
        t.check(
          'after a handover another caller made: clave_list gives the tab the predecessor opened the successor as parent',
          said === true,
          { got: (await listedBy(k))[K]?.parentId ?? null, A, B }
        )
        const sent = await k.call('clave_send_to_session', {
          sessionId: 'parent',
          message: 'parent after a direct call'
        })
        eq(
          'after a handover another caller made: "parent" from a tab the predecessor opened is delivered to the successor',
          [toolErrored(sent), toolPayload(sent)?.sessionId ?? null],
          [false, B],
          { got: toolPayload(sent) ?? errorText(sent), predecessor: A }
        )
      }

      // B1, the cleared case: R, a tab nobody opened, opens T; the server
      // hands R over to T, so T answers nobody.
      {
        const state = JSON.parse(readFileSync(path.join(DIR5, 'mcp-server.json'), 'utf8'))
        const shared = mcpClient(mcpEndpoint(DIR5), state.token)
        await shared.init()
        const R = await openAgent(shared, 'Lane · Reconciliation')
        eq('a tab the person opened has no opener', record(R)?.openedBy ?? null, null)
        const r = await agentOf(R)
        const T = await openAgent(r, 'Reconciliation · next')
        const tt = await agentOf(T)
        const made = await handOverOnServer(R, T)
        eq(
          'a direct call to the app’s server hands the tab over to the one it opened',
          [made.status, made.body?.changed ?? null],
          [200, true],
          { got: made }
        )
        const cleared = await until(async () =>
          ((await listedBy(tt))[T]?.parentId ?? null) === null ? true : null
        )
        t.check(
          'when the handover leaves nobody to answer: clave_list gives the successor no parent',
          cleared === true,
          { got: (await listedBy(tt))[T]?.parentId ?? null }
        )
        const sent = await tt.call('clave_send_to_session', {
          sessionId: 'parent',
          message: 'parent with nobody left'
        })
        t.check(
          'when the handover leaves nobody to answer: "parent" is the no-live-parent refusal, not a delivery to the tab it took over from',
          toolErrored(sent) && errorText(sent).includes('This session has no live parent'),
          { got: toolPayload(sent) ?? errorText(sent), predecessor: R }
        )
      }

      // N1: a repeat after the successor was renamed.
      {
        const BASE = 'Lane · Payroll'
        const RENAMED = 'Payroll · renamed by hand'
        const C = await openAgent(o, BASE)
        const D = await openAgent(o, 'Payroll · next')
        const first = await ok(o, 'clave_hand_over', { sessionId: C, to: D })
        eq('C hands over to D', first?.handover?.changed, true, { got: first })
        await ok(o, 'clave_rename', { target: 'session', id: D, name: RENAMED })
        const followed = await until(() =>
          record(C)?.displayName === `(1/2) ${RENAMED}` ? true : null
        )
        t.check(
          'a successor renamed: the tab it took over from reads (1/2) <new name> on its record at once',
          followed === true,
          { C: record(C)?.displayName ?? null, D: record(D)?.displayName ?? null }
        )
        const nest = await nestShown(D, 1)
        const shown = await until(async () =>
          (await nestedName(D, C)) === `(1/2) ${RENAMED}` ? true : null
        )
        t.check('and in the sidebar, inside the successor’s nest', nest && shown === true, {
          nest,
          shown: await nestedName(D, C),
          successor: await shownName(win, ownRowSel(D))
        })
        const again = await o.call('clave_hand_over', { sessionId: C, to: D })
        eq(
          'the same handover again, after the rename: changed: false, nothing renamed',
          [
            toolPayload(again)?.handover?.changed ?? null,
            toolPayload(again)?.handover?.renamed ?? null
          ],
          [false, []],
          { got: toolPayload(again) ?? errorText(again) }
        )
        await win.waitForTimeout(300)
        const l = await listedBy(o)
        eq(
          'and both names stay',
          [record(C)?.displayName, record(D)?.displayName, l[C]?.name, l[D]?.name],
          [`(1/2) ${RENAMED}`, RENAMED, `(1/2) ${RENAMED}`, RENAMED]
        )
      }

      // N2: a rename in the middle of a chain. E hands over to F, F is
      // renamed, F hands over to G.
      {
        const RENAMED = 'Tax filings · renamed by hand'
        const E = await openAgent(o, 'Lane · Tax filings')
        const F = await openAgent(o, 'Tax filings · next')
        const G = await openAgent(o, 'Tax filings · third')
        await ok(o, 'clave_hand_over', { sessionId: E, to: F })
        await ok(o, 'clave_rename', { target: 'session', id: F, name: RENAMED })
        const second = await ok(o, 'clave_hand_over', { sessionId: F, to: G })
        eq('F hands over to G', second?.handover?.changed, true, { got: second })
        const want = [RENAMED, `(1/3) ${RENAMED}`, `(2/3) ${RENAMED}`]
        eq(
          'a rename in the middle of a chain: G bears the new name, the rows under it read (1/3) and (2/3) of it, on the records',
          [G, E, F].map((id) => record(id)?.displayName ?? null),
          want
        )
        const l = await listedBy(o)
        eq(
          'both earlier sessions are nested under G',
          [l[E]?.nestedUnder ?? null, l[F]?.nestedUnder ?? null],
          [G, G]
        )
        const nest = await nestShown(G, 2)
        const rows = await nestRows(win, G)
        const order = rows.filter((id) => id === E || id === F)
        const shown = [await shownName(win, ownRowSel(G))]
        for (const id of order) shown.push(await nestedName(G, id))
        eq(
          'and in the sidebar: G bears the new name, its nest shows (1/3) then (2/3) of it',
          { nest, order, shown },
          { nest: true, order: [E, F], shown: want },
          { got: { nest, order, shown }, rows, toggle: await toggleOf(win, G) }
        )
      }

      // A person's rename, made in the sidebar (the window's store, then
      // the record), carries the chain the way clave_rename does.
      const renamed = await personRenames(t, {
        app,
        win,
        o,
        root: ROOT5,
        record,
        listedBy,
        nestedName,
        nestShown,
        ok,
        eq
      })

      // N12: a /clear detected in the holder. The window resets the tab's
      // name to its folder's (use-terminal.ts, onClearDetected); the chain
      // follows the name the holder now shows. The clear is the event main
      // sends, sent the way session-history.spec.mjs sends it.
      {
        const C1 = await openAgent(o, 'Lane · Receipts')
        const C2 = await openAgent(o, 'Receipts · next')
        const first = await ok(o, 'clave_hand_over', { sessionId: C1, to: C2 })
        eq('a /clear: C1 hands over to C2', first?.handover?.changed, true, { got: first })
        await until(async () => ((await shownName(win, ownRowSel(C2))) ? true : null))
        await callMcp(app, 'focus', { sessionId: C2 })
        await win.waitForTimeout(400)
        await app.evaluate(
          ({ BrowserWindow }, { id, stem }) => {
            BrowserWindow.getAllWindows()[0].webContents.send(`session:clear-detected:${id}`, stem)
          },
          { id: C2, stem: 'cleared-0001' }
        )
        const folder = await win.evaluate(
          (id) =>
            window.__claveSessionStoreForTests.getState().sessions.find((s) => s.id === id)
              ?.folderName ?? null,
          C2
        )
        const reset = await until(async () =>
          folder && (await shownName(win, ownRowSel(C2))) === folder ? true : null
        )
        t.check('a /clear in the holder: it shows its folder’s name', reset === true, {
          folder,
          shown: await shownName(win, ownRowSel(C2))
        })
        const followed = await until(() =>
          record(C1)?.displayName === `(1/2) ${folder}` ? true : null
        )
        t.check(
          'a /clear in the holder: the folded session reads (1/2) <that name> on its record',
          followed === true,
          { C1: record(C1)?.displayName ?? null, C2: record(C2)?.displayName ?? null, folder }
        )
        const l = await listedBy(o)
        eq(
          'and in clave_list',
          [l[C2]?.name ?? null, l[C1]?.name ?? null],
          [folder, `(1/2) ${folder}`]
        )
        const nest = await nestShown(C2, 1)
        const shown = await until(async () =>
          (await nestedName(C2, C1)) === `(1/2) ${folder}` ? true : null
        )
        t.check('and in the window, inside the holder’s nest', nest && shown === true, {
          nest,
          shown: await nestedName(C2, C1)
        })
        const C3 = await openAgent(o, 'Receipts · third')
        const second = await ok(o, 'clave_hand_over', { sessionId: C2, to: C3 })
        eq('a /clear: C2 hands over to C3', second?.handover?.changed, true, { got: second })
        const want = [folder, `(1/3) ${folder}`, `(2/3) ${folder}`]
        const l2 = await listedBy(o)
        const got = {
          records: [C3, C1, C2].map((id) => record(id)?.displayName ?? null),
          listed: [C3, C1, C2].map((id) => l2[id]?.name ?? null)
        }
        eq(
          'after the next handover: C3 bears the name, the rows read (1/3) and (2/3) of it, on the records and in clave_list',
          got,
          { records: want, listed: want }
        )
        const rank = (n) => /^\((\d+)\/\d+\) /.exec(n ?? '')?.[1] ?? null
        const ranks = got.records.slice(1).map(rank)
        t.check(
          'and no two rows carry the same number',
          ranks.every(Boolean) && new Set(ranks).size === ranks.length,
          got
        )
        const nest2 = await nestShown(C3, 2)
        const order = (await nestRows(win, C3)).filter((id) => id === C1 || id === C2)
        const shown2 = [await shownName(win, ownRowSel(C3))]
        for (const id of order) shown2.push(await nestedName(C3, id))
        eq(
          'and in the window: C3, then (1/3), then (2/3)',
          { nest: nest2, order, shown: shown2 },
          { nest: true, order: [C1, C2], shown: want }
        )
      }

      // A tab whose agent ended (its process gone, its row and record kept)
      // is handed over like any other: the app still holds it.
      {
        const listedWith = async (ids) =>
          (await until(async () => {
            const l = await listedBy(o)
            return ids.every((id) => l[id]) ? l : null
          })) ?? (await listedBy(o))
        const ended = async (name) => {
          const id = await openTab(app, ROOT5, name)
          await win.evaluate((id) => window.electronAPI.writeSession(id, 'quit\n'), id)
          const stopped = await until(async () =>
            ((await callMcp(app, 'list', {}))?.sessions ?? []).find((s) => s.id === id)?.alive ===
            false
              ? true
              : null
          )
          t.check(`an ended tab: "${name}" is stopped, its tab kept`, stopped === true)
          return id
        }
        const NAME = 'Lane · Archive'
        const D = await ended(NAME)
        const rpc = await o.call('clave_open_session', { handover: D })
        const answer = toolPayload(rpc)
        const S = answer?.sessionId ?? null
        t.check(
          'an ended tab: an open with handover of it answers a successor',
          !toolErrored(rpc) && !!S,
          {
            got: answer ?? errorText(rpc)
          }
        )
        const h = answer?.handover ?? {}
        eq(
          'an ended tab: the answer says the fold, the ended tab nested and both names given',
          {
            kind: h.kind,
            changed: h.changed,
            nested: (h.nested ?? []).includes(D),
            renamed: h.renamed
          },
          {
            kind: 'fold',
            changed: true,
            nested: true,
            renamed: [
              { sessionId: D, name: `(1/2) ${NAME}` },
              { sessionId: S, name: NAME }
            ]
          },
          { got: answer }
        )
        const l = await listedWith([D, S])
        eq(
          'an ended tab: the successor bears its name, it reads (1/2) on its record and in clave_list, nested under the successor',
          {
            records: [record(S)?.displayName ?? null, record(D)?.displayName ?? null],
            listed: [l[S]?.name ?? null, l[D]?.name ?? null],
            nestedUnder: l[D]?.nestedUnder ?? null
          },
          {
            records: [NAME, `(1/2) ${NAME}`],
            listed: [NAME, `(1/2) ${NAME}`],
            nestedUnder: S
          }
        )
        const nest = await nestShown(S, 1)
        eq(
          'an ended tab: and in the window, inside the successor’s nest',
          [nest, await nestedName(S, D)],
          [true, `(1/2) ${NAME}`]
        )
        eq(
          'an ended tab: the successor runs in its folder, on its harness',
          [l[S]?.cwd, l[S]?.mode, l[S]?.launchProfileId ?? null],
          [l[D]?.cwd, l[D]?.mode, l[D]?.launchProfileId ?? null]
        )
        // clave_hand_over from another ended tab to a running one.
        const NAME2 = 'Lane · Backups'
        const D2 = await ended(NAME2)
        const T = await openTab(app, ROOT5, 'Backups · next')
        const done = await o.call('clave_hand_over', { sessionId: D2, to: T })
        eq(
          'an ended tab handed over to a running one: changed: true, the ended tab nested',
          [
            toolPayload(done)?.handover?.changed ?? null,
            (toolPayload(done)?.handover?.nested ?? []).includes(D2)
          ],
          [true, true],
          { got: toolPayload(done) ?? errorText(done) }
        )
        const l2 = await listedWith([D2, T])
        eq(
          'and the names and the nest follow, on the records and in clave_list',
          {
            records: [record(T)?.displayName ?? null, record(D2)?.displayName ?? null],
            listed: [l2[T]?.name ?? null, l2[D2]?.name ?? null],
            nestedUnder: l2[D2]?.nestedUnder ?? null
          },
          {
            records: [NAME2, `(1/2) ${NAME2}`],
            listed: [NAME2, `(1/2) ${NAME2}`],
            nestedUnder: T
          }
        )
        const nest2 = await nestShown(T, 1)
        eq('and in the window', [nest2, await nestedName(T, D2)], [true, `(1/2) ${NAME2}`])
      }
      // A running tab kept across the restart below that loses its process.
      const lost = await openTab(app, ROOT5, 'Lane · Snapshots')

      // A restart keeps the names a person's rename carried, in the window
      // and in clave_list (the way Part 1 restarts the app).
      {
        await app.close()
        const again = await launchApp(DIR5, { env, settleMs: 1500 })
        app = again.app
        win = again.win
        const state = JSON.parse(readFileSync(path.join(DIR5, 'mcp-server.json'), 'utf8'))
        const person = mcpClient(mcpEndpoint(DIR5), state.token)
        await person.init()
        const facts = async () => {
          const l = await listedBy(person)
          return {
            shown: await win.evaluate(
              (ids) =>
                ids.map(
                  (id) =>
                    window.__claveSessionStoreForTests.getState().sessions.find((x) => x.id === id)
                      ?.name ?? null
                ),
              renamed.ids
            ),
            listed: renamed.ids.map((id) => l[id]?.name ?? null)
          }
        }
        const want = { shown: renamed.want, listed: renamed.want }
        const back = await until(
          async () => {
            try {
              const f = await facts()
              return JSON.stringify(f) === JSON.stringify(want) ? f : null
            } catch {
              return null
            }
          },
          { tries: 80 }
        )
        t.check(
          'after a restart, the names a person’s rename carried hold, in the window and in clave_list',
          !!back,
          { expected: want, got: await facts().catch((e) => String(e)) }
        )
      }

      // A restart that lost the tmux sessions: what the app does with a tab
      // whose process is gone at its start.
      {
        await app.close()
        killLeakedE2eTmux()
        const again = await launchApp(DIR5, { env, settleMs: 1500 })
        app = again.app
        win = again.win
        await win.waitForTimeout(3000)
        const state = JSON.parse(readFileSync(path.join(DIR5, 'mcp-server.json'), 'utf8'))
        const person = mcpClient(mcpEndpoint(DIR5), state.token)
        await person.init()
        const inWindow = ((await callMcp(app, 'list', {}))?.sessions ?? []).find(
          (s) => s.id === lost
        )
        const l = await listedBy(person)
        // Measured: the tab is left in neither list, its record kept.
        eq(
          'a tab whose tmux session was lost at a restart: in neither the window nor clave_list, its record kept',
          {
            window: !!inWindow,
            listed: !!l[lost],
            record: record(lost)?.displayName ?? null
          },
          { window: false, listed: false, record: 'Lane · Snapshots' }
        )
        // A running agent tab names it as the successor.
        const c = await agentOf(await openAgent(person, 'Snapshots · caller'))
        const fresh = await openTab(app, ROOT5, 'Snapshots · next')
        const files = () => [lost, fresh].map((id) => JSON.stringify(record(id) ?? null))
        const was = files()
        const rpc = await c.call('clave_hand_over', { sessionId: fresh, to: lost })
        console.log(
          `        clave_hand_over to it answers: ${JSON.stringify(toolErrored(rpc) ? { error: errorText(rpc) } : toolPayload(rpc))}`
        )
        // The lookup refuses it before the host: no tab has that id any more.
        refused('a handover to it is refused by the lookup', rpc, `No session with id "${lost}"`)
        eq('and no record changed', files(), was)
      }
    } finally {
      await app.close().catch(() => {})
      killLeakedE2eTmux()
    }
  }
}

/* Part 5's last scene lives in its own function so the part reads in order. */
async function personRenames(
  t,
  { app, win, o, root, record, listedBy, nestedName, nestShown, ok, eq }
) {
  /** A rename the way a person makes it: a double-click on the row's name in
   *  the sidebar, the new name typed, Enter. */
  const renameByHand = async (id, name) => {
    const label = win.locator(`${ownRowSel(id)} [data-testid="session-tab-name"]`).first()
    await label.waitFor({ state: 'visible', timeout: 10_000 })
    await label.dblclick()
    const input = win.locator(`${ownRowSel(id)} input`).first()
    await input.waitFor({ state: 'visible', timeout: 5_000 })
    await input.fill(name)
    await input.press('Enter')
  }
  const twice = /^\(\d+\/\d+\) \(\d+\/\d+\)/
  const RENAMED = 'Ledger · renamed in the sidebar'
  const U1 = await openTab(app, root, 'Lane · Ledger')
  const U2 = await openTab(app, root, 'Ledger · next')
  const first = await ok(o, 'clave_hand_over', { sessionId: U1, to: U2 })
  eq('a person’s rename: U1 hands over to U2', first?.handover?.changed, true, { got: first })
  await renameByHand(U2, RENAMED)
  {
    const followed = await until(() =>
      record(U1)?.displayName === `(1/2) ${RENAMED}` && record(U2)?.displayName === RENAMED
        ? true
        : null
    )
    t.check(
      'a person renames the successor in the sidebar: the folded tab reads (1/2) <new name> on its record',
      followed === true,
      { U1: record(U1)?.displayName ?? null, U2: record(U2)?.displayName ?? null }
    )
    const l = await listedBy(o)
    eq('and in clave_list', [l[U2]?.name, l[U1]?.name], [RENAMED, `(1/2) ${RENAMED}`])
    const nest = await nestShown(U2, 1)
    const shown = await until(async () =>
      (await nestedName(U2, U1)) === `(1/2) ${RENAMED}` ? true : null
    )
    t.check('and in the window, inside the successor’s nest', nest && shown === true, {
      nest,
      shown: await nestedName(U2, U1)
    })
  }
  const U3 = await openTab(app, root, 'Ledger · third')
  const second = await ok(o, 'clave_hand_over', { sessionId: U2, to: U3 })
  eq('a person’s rename: U2 hands over to U3', second?.handover?.changed, true, { got: second })
  const want = [RENAMED, `(1/3) ${RENAMED}`, `(2/3) ${RENAMED}`]
  const names = async () => {
    const l = await listedBy(o)
    return {
      records: [U3, U1, U2].map((id) => record(id)?.displayName ?? null),
      listed: [U3, U1, U2].map((id) => l[id]?.name ?? null)
    }
  }
  {
    const got = await names()
    eq(
      'after the second handover: (1/3) and (2/3) of the name the person gave, on the records and in clave_list',
      got,
      { records: want, listed: want }
    )
    t.check(
      'and no row is numbered twice',
      ![...got.records, ...got.listed].some((n) => twice.test(n ?? '')),
      got
    )
    const nest = await nestShown(U3, 2)
    const order = (await nestRows(win, U3)).filter((id) => id === U1 || id === U2)
    const shown = [await shownName(win, ownRowSel(U3))]
    for (const id of order) shown.push(await nestedName(U3, id))
    eq(
      'and in the window: the successor, then (1/3), then (2/3)',
      { nest, order, shown },
      { nest: true, order: [U1, U2], shown: want }
    )
  }
  // No automatic title here: the Mac's stand-in agent sets a terminal title
  // the sidebar does not take as a tab's name (measured: a tab nobody named
  // keeps its folder's name). Part 3 shows, on a server's stand-in, that the
  // automatic titles leave the chain's names as they are.
  return { ids: [U3, U1, U2], want }
}
