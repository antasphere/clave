/**
 * A tab hands over to a successor in one call (PRDCT-5678): `clave_open_session`
 * with `handover` opens the successor and hands over, `clave_hand_over` with
 * `to` hands over to a tab that exists.
 *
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
 *
 * Fails if: a tool or the argument is unlisted, a name, a nest link, an
 * opener or a place is not written (or not shown), the successor lands
 * anywhere but its predecessor's place, a repeat claims a change or writes,
 * a refused open starts a tab, a role is nested or not transferred, or a
 * refusal is lost or worded otherwise.
 *
 * Agents are stand-ins (fixtures/claude-stream-stub.mjs): no provider, no
 * account, no network.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { REPO, until, toolPayload, toolErrored } from './harness.mjs'
import {
  fleetWorld,
  connectMac,
  eventually,
  request,
  owned,
  showServer
} from './fixtures/fleet-world.mjs'
import {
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
        eq('and moves no row', await groupOrderOn(server, groupId), [notes, S, X, helper, verifier])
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
          'Unknown session "no-such-tab"'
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
      // with its own tools. Its first turn's title is let settle before the
      // agent names its tab.
      const first = await chatOn(server, 'handover-fleet-stub', workspace)
      const C = first.id
      const record = (id) => recordIn(server.dataDir, id)
      await until(() => (record(C)?.displayName ? true : null))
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
      }
    } finally {
      await world.close()
    }
  }
}
