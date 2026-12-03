/**
 * What a successor starts on (PRDCT-5678): the launch a tab was RUNNING on,
 * read off its record, the same on every road. A Claude chat started with
 * the skip-permissions flag, then put in `plan` and on the `high` effort
 * (each change acknowledged by the stand-in CLI, so written back on the
 * record as a real chat writes it), hands over: its successor starts in
 * `plan` at `high`, not skipping permissions. A chat that still skips gives
 * a successor that skips. The way back to the skip mode is read on the
 * RECORD for a chat (`dangerousMode`: bypass available, what a Resume and
 * the next successor inherit): kept for a successor of a chat that left
 * skipping, absent otherwise, and absent when the call names a mode or the
 * skip flag. The CLI's flag for it is the chat view's own (every chat not
 * started in bypass carries it), checked once per setting so a change to
 * that rule shows. Proven on the Mac's served tools, on a Clave
 * server's own tools, and on the window's road for a tab of the Mac and a tab
 * of a connected server.
 *
 * The model, on the Mac's served tools: a chat started on one model and
 * switched to another hands over to a successor started and running on the
 * model it ran on (the stand-in reports its --model, then a confirmed switch).
 *
 * Also: a plain open of a server tab from a Mac (no handover) with no mode,
 * and with `permissionMode: "plan"`; and the view a successor is given
 * (step 10c): a successor of a chat is a chat, and a successor of a tab whose
 * record names no launch profile follows the machine's interaction mode.
 *
 * Fails if: a successor starts on its predecessor's launch flags rather than
 * on what it ran at, skips permissions after its predecessor left bypass,
 * loses the effort, keeps or loses the way back on its record against the
 * rule, is given a view other than the rule's, or a chat not started in
 * bypass stops carrying the chat view's way-back flag.
 *
 * Agents are stand-ins: `fixtures/claude-settings-stub.mjs` (answers the
 * mode and effort changes as Claude Code does, logs each process's argv in
 * its working directory) and a recording `claude` for terminal tabs. No
 * provider, no account, no network.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  REPO,
  until,
  toolPayload,
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  userDataDir,
  fixturePath,
  mcpEndpoint,
  mcpRoads,
  recordsRootOf,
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
import { writeRecordingCli, recordIn, mcpClient, errorText } from './nest-helpers.mjs'

export const deadlineMs = 12 * 60 * 1000

const STUB = path.join(REPO, 'tests/e2e/fixtures/claude-settings-stub.mjs')
const STUB_ID = 'handover-launch-stub'
const CHAT = `chat:claude:${STUB_ID}`
const STUB_PROFILE = {
  id: STUB_ID,
  name: 'Handover launch stub',
  family: 'claude',
  command: [process.execPath, STUB],
  additionalArgs: []
}
const PROCESSES = 'claude-settings-stub-processes.jsonl'

/** Each stand-in process started in `root`, oldest first. */
const processesIn = (root) => {
  const f = path.join(root, PROCESSES)
  return existsSync(f)
    ? readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
}
/** The argv a tab's CLI was started with: its MCP config names the tab. */
const argvOf = (root, id) =>
  processesIn(root).find((p) => p.argv.some((a) => a.includes(`${id}.json`)))?.argv ?? null
const after = (argv, flag) =>
  argv && argv.includes(flag) ? argv[argv.lastIndexOf(flag) + 1] : null
/** What a CLI was started in, as its flags say it. */
const launchOf = (argv) =>
  argv && {
    permissionMode: after(argv, '--permission-mode'),
    effort: after(argv, '--effort')
  }

/** Each frame the stand-ins in `root` received, oldest first. */
const inputsIn = (root) => {
  const f = path.join(root, 'claude-settings-stub-input.jsonl')
  return existsSync(f)
    ? readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
}
/** True once a tab's CLI has answered its first message: the init frame of
 *  that turn (which reports the mode the CLI was launched in) is out, so a
 *  later change of mode is not overwritten by it. */
const answeredIn = (root, id) => {
  const pid = processesIn(root).find((p) => p.argv.some((a) => a.includes(`${id}.json`)))?.pid
  return pid !== undefined && inputsIn(root).some((i) => i.pid === pid && i.frame?.type === 'user')
}

/** The record of a live tab rewritten without its launch profile: a record
 *  written before launch profiles existed. The host reads the record from
 *  disk at each read (`pty-backend.ts` `readSessionRecord`). */
function dropProfile(recordsRoot, id) {
  const dir = path.join(recordsRoot, 'session-records')
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const file = path.join(dir, f)
    const r = JSON.parse(readFileSync(file, 'utf8'))
    if (r.id !== id) continue
    delete r.launchProfileId
    writeFileSync(file, JSON.stringify(r))
    return true
  }
  return false
}

/** The agent profiles of a Mac folder: the stand-in chat beside `extra`. */
function seedMacProfiles(dir, extra = []) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(
    path.join(dir, 'agent-launch-profiles.json'),
    JSON.stringify({
      version: 1,
      customProfiles: [STUB_PROFILE, ...extra],
      globalDefaults: {},
      workspaceOverrides: {}
    }),
    { mode: 0o600 }
  )
}

/** A first message typed into a Mac chat, as the person sends it from the
 *  composer: what starts a Mac chat's CLI. */
const typeInto = (win) => (id) =>
  win.evaluate(
    (id) => window.electronAPI.sessionsWrite(id, { type: 'user_message', text: 'first message' }),
    id
  )

export async function run(t) {
  const eq = (name, actual, expected, detail) =>
    t.check(
      name,
      JSON.stringify(actual) === JSON.stringify(expected),
      detail ?? { expected, got: actual }
    )

  /**
   * The cases on one road. `road` gives: `open(args)` (the tool call's rpc),
   * `chat(name, { dangerous } | { permissionMode })` (a chat started with its
   * first message, its id as the machine names it), `write(id, input)`,
   * `record(id)`, `root` (where the stand-ins log), `ref(id)` (the id as the
   * caller names it), `raw(ref)`, `kick(ref)` on a Mac (the first message
   * that starts a chat's CLI there) and `roadIs()`.
   *
   * The way back to the skip mode is read twice: the CLI's flag for it
   * (`--allow-dangerously-skip-permissions`, `claude-adapter.ts`) and the
   * record's `dangerousMode` (« bypass is available to this chat »,
   * `pty-manager.ts`, the record written at spawn), which is what a Resume
   * and the next successor inherit.
   */
  async function launchCases(label, road) {
    const ALLOW = '--allow-dangerously-skip-permissions'
    const wayBack = (argv, rec) => ({
      cliFlag: !!argv && argv.includes(ALLOW),
      record: rec?.dangerousMode === true
    })
    const settle = () => new Promise((r) => setTimeout(r, 1500))
    /** The successors that start in a mode short of bypass with no way back
     *  on their record: what their CLI was started with. */
    const notInBypass = []
    /** A chat launched with the skip flag whose person then chose plan (and
     *  High, when `effort`): each change acknowledged by the CLI. */
    const skipThenPlan = async (name, effort) => {
      const P = await road.chat(name, { dangerous: true })
      const started = await until(() =>
        road.record(P)?.permissionMode === 'bypassPermissions' ? true : null
      )
      t.check(`${label}: ${name} starts skipping permissions`, started === true, {
        record: road.record(P),
        argv: launchOf(argvOf(road.root, P))
      })
      // Its first turn answered (that turn's init frame reports the launch's
      // mode), then the person's picks.
      await until(() => (answeredIn(road.root, P) ? true : null), { tries: 120 })
      await settle()
      await road.write(P, { type: 'set_permission_mode', mode: 'plan' })
      if (effort) await road.write(P, { type: 'set_effort', effort })
      const moved = await until(
        () => {
          const r = road.record(P)
          return r?.permissionMode === 'plan' && (!effort || r?.effort === effort) ? true : null
        },
        { tries: 120 }
      )
      t.check(`${label}: ${name}'s record says plan, as the CLI acknowledged`, moved === true, {
        record: road.record(P)
      })
      return P
    }
    /** A handover of the tab the caller names `ref`, and what its successor
     *  was started with. */
    const handOver = async (ref, extra = {}) => {
      const rpc = await road.open({ handover: ref, prompt: 'take over', ...extra })
      const S = toolPayload(rpc)?.sessionId ?? null
      if (road.kick && S) await road.kick(S)
      const argv = S ? await until(() => argvOf(road.root, road.raw(S)), { tries: 120 }) : null
      const rec = S ? await until(() => road.record(road.raw(S))) : null
      return { S, argv, rec, got: toolPayload(rpc) ?? errorText(rpc) }
    }

    // The skip flag, then plan and High: the successor starts in plan at
    // High with the way back open, not skipping.
    const P = await skipThenPlan('Lane · Plan', 'high')
    const one = await handOver(road.ref(P))
    t.check(`${label}: the handover opens a successor`, !!one.S, one.got)
    if (road.roadIs) eq(`${label}: on the expected road`, await road.roadIs(), road.expectRoad)
    eq(
      `${label}: the successor starts in plan at high, not skipping permissions`,
      launchOf(one.argv),
      { permissionMode: 'plan', effort: 'high' },
      { argv: one.argv, record: one.rec }
    )
    eq(
      `${label}: its record says plan, with bypass available (the way back kept, as a Resume keeps it)`,
      [one.rec?.dangerousMode ?? false, one.rec?.permissionMode ?? null],
      [true, 'plan']
    )
    eq(`${label}: the way back is open, on the CLI and on the record`, wayBack(one.argv, one.rec), {
      cliFlag: true,
      record: true
    })
    eq(`${label}: a successor of a chat is a chat`, one.rec?.launchProfileId ?? null, CHAT)

    // A chain: that successor hands over in turn.
    await until(() => (answeredIn(road.root, road.raw(one.S ?? '')) ? true : null), {
      tries: 120
    })
    await until(() => (road.record(road.raw(one.S ?? ''))?.permissionMode === 'plan' ? true : null))
    await settle()
    {
      const third = await handOver(one.S)
      eq(
        `${label}: in a chain, the third tab still starts in plan with the way back open`,
        [launchOf(third.argv)?.permissionMode ?? null, wayBack(third.argv, third.rec)],
        ['plan', { cliFlag: true, record: true }],
        { argv: third.argv, record: third.rec, got: third.got }
      )
    }

    // A chat in plan never launched with the skip flag: no way back.
    {
      const N = await road.chat('Lane · Planned', { permissionMode: 'plan' })
      await until(() => (answeredIn(road.root, N) ? true : null), { tries: 120 })
      await until(() => (road.record(N)?.permissionMode === 'plan' ? true : null))
      await settle()
      const h = await handOver(road.ref(N))
      eq(
        `${label}: a chat in plan never launched skipping gives a successor in plan`,
        launchOf(h.argv)?.permissionMode ?? null,
        'plan',
        { argv: h.argv, record: h.rec }
      )
      eq(
        `${label}: with no way back on the record (dangerousMode false)`,
        wayBack(h.argv, h.rec).record,
        false,
        { record: h.rec }
      )
      notInBypass.push(h.argv)
    }

    // A call that names a mode or the skip flag inherits none of the three.
    {
      const A = await skipThenPlan('Lane · Accept')
      const h = await handOver(road.ref(A), { permissionMode: 'acceptEdits' })
      eq(
        `${label}: permissionMode "acceptEdits" named: the successor starts in acceptEdits`,
        launchOf(h.argv)?.permissionMode ?? null,
        'acceptEdits',
        { argv: h.argv, record: h.rec, got: h.got }
      )
      eq(
        `${label}: without the way back on the record (dangerousMode false)`,
        wayBack(h.argv, h.rec).record,
        false,
        { record: h.rec }
      )
      notInBypass.push(h.argv)
    }
    {
      const D = await skipThenPlan('Lane · Default')
      const h = await handOver(road.ref(D), { dangerous: false })
      const mode = launchOf(h.argv)?.permissionMode ?? null
      t.check(
        `${label}: dangerous: false named: the successor starts in the default mode, neither plan nor skipping`,
        !!h.argv && mode !== 'plan' && mode !== 'bypassPermissions',
        { mode, argv: h.argv, record: h.rec, got: h.got }
      )
      eq(
        `${label}: and without the way back on the record (dangerousMode false)`,
        wayBack(h.argv, h.rec).record,
        false,
        { record: h.rec }
      )
      notInBypass.push(h.argv)
    }
    {
      const B = await skipThenPlan('Lane · Skip again')
      const h = await handOver(road.ref(B), { dangerous: true })
      eq(
        `${label}: dangerous: true named: the successor skips permissions`,
        launchOf(h.argv)?.permissionMode ?? null,
        'bypassPermissions',
        { argv: h.argv, record: h.rec, got: h.got }
      )
    }

    // The chat view's own rule, not the handover's: every Claude chat that
    // does not start in bypass is given the CLI's flag that makes the switch
    // to bypass possible (`claude-adapter.ts`, « Every chat can reach bypass
    // from its mode menu »), whatever its predecessor was. Kept visible so a
    // change to that rule shows here.
    eq(
      `${label}: chat view rule (not the handover's): a chat not started in bypass carries ${ALLOW}`,
      notInBypass.map((argv) => !!argv && argv.includes(ALLOW)),
      [true, true, true],
      { argvs: notInBypass }
    )

    // A chat that still skips permissions gives a successor that skips.
    {
      const Q = await road.chat('Lane · Bypass', { dangerous: true })
      const skips = await until(() =>
        road.record(Q)?.permissionMode === 'bypassPermissions' ? true : null
      )
      t.check(`${label}: a chat still skips permissions`, skips === true, {
        record: road.record(Q)
      })
      const h = await handOver(road.ref(Q))
      eq(
        `${label}: its successor skips permissions too`,
        launchOf(h.argv)?.permissionMode ?? null,
        'bypassPermissions',
        { argv: h.argv, got: h.got }
      )
    }
  }

  // ── 1. The Mac's served tools (no server connected) ──
  {
    const DIR = userDataDir('handover-launch')
    const ROOT = fixturePath('handover-launch-root')
    mkdirSync(ROOT, { recursive: true })
    const env = writeRecordingCli(ROOT)
    const WS = {
      id: 'handover-launch',
      name: 'Launch',
      rootDir: ROOT,
      profileFile: null,
      createdAt: 1
    }
    seedWorkspaces(DIR, { workspaces: [WS], activeWorkspaceId: WS.id, fresh: true })
    seedTrustedRoots(DIR, [ROOT])
    seedMacProfiles(DIR)
    killLeakedE2eTmux()
    const { app, win } = await launchApp(DIR, { env })
    try {
      const state = JSON.parse(readFileSync(path.join(DIR, 'mcp-server.json'), 'utf8'))
      const shared = mcpClient(mcpEndpoint(DIR), state.token)
      await shared.init()
      const record = (id) => recordIn(recordsRootOf(DIR), id)
      const open = (args) => shared.call('clave_open_session', args)
      const kick = typeInto(win)
      const road = {
        root: ROOT,
        record,
        ref: (id) => id,
        raw: (id) => id,
        open,
        kick,
        chat: async (name, launch = { dangerous: true }) => {
          const id = toolPayload(
            await open({
              cwd: ROOT,
              mode: 'claude',
              profile: CHAT,
              ...launch,
              name
            })
          )?.sessionId
          await kick(id)
          return id
        },
        write: (id, input) =>
          win.evaluate(({ id, input }) => window.electronAPI.sessionsWrite(id, input), {
            id,
            input
          }),
        roadIs: async () =>
          (await mcpRoads(app)).filter((r) => r.command === 'openSession').at(-1)?.road ?? null,
        expectRoad: 'server'
      }
      await launchCases('served road, a Mac tab', road)

      // The model a tab RUNS on, as its CLI reports it (the stand-in reports
      // its last --model, then the model a confirmed switch named): a chat
      // started on one model, switched to another, hands over to a successor
      // on the model it ran on.
      {
        const STARTED = 'claude-haiku-4-5'
        const SWITCHED = 'claude-opus-5-5'
        const M = toolPayload(
          await open({
            cwd: ROOT,
            mode: 'claude',
            profile: CHAT,
            model: STARTED,
            name: 'Lane · Model'
          })
        )?.sessionId
        await kick(M)
        const runs = await until(() => (record(M)?.model === STARTED ? true : null), { tries: 120 })
        t.check(
          'served road: a chat started on a model runs on it, as its CLI reports',
          runs === true,
          {
            record: record(M)?.model ?? null,
            argv: after(argvOf(ROOT, M), '--model')
          }
        )
        await until(() => (answeredIn(ROOT, M) ? true : null), { tries: 120 })
        await new Promise((r) => setTimeout(r, 1500))
        await road.write(M, { type: 'set_model', model: SWITCHED })
        const switched = await until(() => (record(M)?.model === SWITCHED ? true : null), {
          tries: 120
        })
        t.check(
          'served road: the person switches its model, the CLI confirms it',
          switched === true,
          {
            record: record(M)?.model ?? null
          }
        )
        const rpc = await open({ handover: M, prompt: 'take over' })
        const S = toolPayload(rpc)?.sessionId ?? null
        if (S) await kick(S)
        const argv = S ? await until(() => argvOf(ROOT, S), { tries: 120 }) : null
        const reported = S
          ? await until(() => (record(S)?.model === SWITCHED ? true : null), { tries: 120 })
          : null
        eq(
          'served road: the successor starts and runs on the model its predecessor ran on',
          [after(argv, '--model'), reported === true ? SWITCHED : (record(S ?? '')?.model ?? null)],
          [SWITCHED, SWITCHED],
          { got: toolPayload(rpc) ?? errorText(rpc), argv, record: S ? record(S) : null }
        )
      }

      // Step 10c: a successor of a tab whose record names no launch profile.
      await viewCases('served road', {
        win,
        open,
        record,
        cwd: ROOT,
        raw: (id) => id,
        ref: (id) => id,
        recordsRoot: recordsRootOf(DIR)
      })
    } finally {
      await app.close().catch(() => {})
      killLeakedE2eTmux()
    }
  }

  /**
   * Step 10c on the Mac: a terminal Claude tab whose record names no launch
   * profile hands over under each interaction mode; its successor opens as
   * a plain open would (a chat where the launcher opens chats, a terminal
   * where it opens terminals).
   */
  async function viewCases(label, { win, open, record, cwd, raw, ref, recordsRoot }) {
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
    for (const mode of ['chat', 'terminal']) {
      await setMode('terminal')
      const P = toolPayload(
        await open({ cwd, mode: 'claude', chat: false, name: `Lane · No profile ${mode}` })
      )?.sessionId
      // An open stamps the launcher's profile (`builtin-claude`): the record
      // is rewritten as one written before launch profiles existed.
      await until(() => (record(raw(P ?? ''))?.launchProfileId ? true : null))
      dropProfile(recordsRoot, raw(P ?? ''))
      const before = record(raw(P ?? ''))
      t.check(
        `${label}: a Claude terminal tab whose record names no launch profile (${mode})`,
        !!before && !before.launchProfileId && before.claudeMode === true,
        before
      )
      await setMode(mode)
      const done = await open({ handover: ref(P), prompt: 'take over' })
      const S = toolPayload(done)?.sessionId ?? null
      const r = await until(() => record(raw(S ?? '')))
      // A chat runs on the events transport (the launcher's chat profile is
      // `claude-chat`), a terminal on a pty.
      const chat = r?.transport === 'events'
      eq(
        `${label}: under the ${mode} interaction mode its successor is ${mode === 'chat' ? 'a chat' : 'a terminal'}`,
        [chat, r?.claudeMode ?? null],
        [mode === 'chat', true],
        { record: r, got: toolPayload(done) ?? errorText(done) }
      )
    }
    await setMode('terminal')
  }

  // ── 2. A Clave server's own tools ──
  {
    const world = await fleetWorld('handover-launch-server', { count: 1 })
    try {
      const [server] = world.servers
      await request(server, '/launch-profiles', { profile: STUB_PROFILE })
      const started = await request(server, '/sessions/start', {
        cwd: server.root,
        options: { claudeMode: true, launchProfileId: CHAT }
      })
      await request(server, '/sessions/type', { id: started.id, text: 'first message' })
      const file = path.join(server.dataDir, 'mcp-configs', `${started.id}.json`)
      await eventually(() => existsSync(file), 'the caller gets its MCP config')
      const entry = JSON.parse(readFileSync(file, 'utf8')).mcpServers.clave
      const o = mcpClient(entry.url, entry.headers.Authorization.replace(/^Bearer /, ''))
      await o.init()
      const open = (args) => o.call('clave_open_session', args)
      await launchCases('server’s own tools', {
        root: server.root,
        record: (id) => recordIn(server.dataDir, id),
        ref: (id) => id,
        raw: (id) => id,
        open,
        chat: async (name, launch = { dangerous: true }) =>
          toolPayload(
            await open({
              cwd: server.root,
              mode: 'claude',
              profile: CHAT,
              ...launch,
              name,
              prompt: `${name}: first message`
            })
          )?.sessionId,
        write: (id, input) => request(server, '/sessions/write', { id, input })
      })
    } finally {
      await world.close()
    }
  }

  // ── 3. The window's road: a Mac with a Clave server connected ──
  {
    const world = await fleetWorld('handover-launch-window', { count: 1 })
    try {
      // The Mac's folder seeded here, with the stand-in chat among its profiles.
      const label = 'window'
      const dir = fixturePath(`${world.run}-mac-${label}`)
      const macRoot = fixturePath(`${world.run}-local-${label}`)
      mkdirSync(macRoot, { recursive: true })
      seedWorkspaces(dir, {
        workspaces: [
          {
            id: `mac-${label}`,
            name: `Mac ${label}`,
            rootDir: macRoot,
            profileFile: null,
            createdAt: 1
          }
        ],
        activeWorkspaceId: `mac-${label}`,
        fresh: true
      })
      seedTrustedRoots(dir, [macRoot])
      seedMacProfiles(dir)
      const cliRoot = fixturePath(`${world.run}-cli`)
      mkdirSync(cliRoot, { recursive: true })
      const mac = await world.mac(label, { reuse: dir, env: writeRecordingCli(cliRoot) })
      await connectMac(mac, world.servers, { ui: false })
      const [server] = world.servers
      const { app, win } = mac
      const owner = mac.owners[0]
      const key = (id) => owned('session', owner.id, id)
      const raw = (k) =>
        k.startsWith('clave-owner:') ? decodeURIComponent(k.split(':').at(-1)) : k
      await request(server, '/launch-profiles', { profile: STUB_PROFILE })
      const state = JSON.parse(readFileSync(path.join(mac.dir, 'mcp-server.json'), 'utf8'))
      const shared = mcpClient(mcpEndpoint(mac.dir), state.token)
      await shared.init()
      const open = (args) => shared.call('clave_open_session', args)
      const roadIs = async () =>
        (await mcpRoads(app)).filter((r) => r.command === 'openSession').at(-1)?.road ?? null
      const macRecord = (id) => recordIn(recordsRootOf(mac.dir), id)
      const serverRecord = (id) => recordIn(server.dataDir, id)

      // ── A plain open of a server tab from the Mac (no handover) ──
      for (const named of [undefined, 'plan']) {
        const rpc = await open({
          server: owner.name,
          cwd: server.root,
          mode: 'claude',
          profile: CHAT,
          name: `Plain open ${named ?? 'no mode'}`,
          prompt: 'plain open',
          ...(named ? { permissionMode: named } : {})
        })
        const id = raw(toolPayload(rpc)?.sessionId ?? '')
        const argv = await until(() => argvOf(server.root, id), { tries: 120 })
        const r = serverRecord(id)
        console.log(
          `        plain open ${named ?? '(no mode)'}: ${JSON.stringify({
            launch: launchOf(argv),
            record: {
              dangerousMode: r?.dangerousMode,
              permissionMode: r?.permissionMode,
              effort: r?.effort
            }
          })}`
        )
        eq(
          `a plain open of a server chat from the Mac, ${named ? 'permissionMode: "plan" named' : 'no mode named'}`,
          [launchOf(argv)?.permissionMode ?? null, r?.dangerousMode ?? false],
          [named ?? null, false],
          { argv, record: r, got: toolPayload(rpc) ?? errorText(rpc) }
        )
      }

      await launchCases('window’s road, a Mac tab', {
        root: macRoot,
        record: macRecord,
        ref: (id) => id,
        raw: (id) => id,
        open,
        kick: typeInto(win),
        chat: async (name, launch = { dangerous: true }) => {
          const id = toolPayload(
            await open({
              server: 'local',
              cwd: macRoot,
              mode: 'claude',
              profile: CHAT,
              ...launch,
              name
            })
          )?.sessionId
          await typeInto(win)(id)
          return id
        },
        write: (id, input) =>
          win.evaluate(({ id, input }) => window.electronAPI.sessionsWrite(id, input), {
            id,
            input
          }),
        roadIs,
        expectRoad: 'window'
      })

      await viewCases('window’s road', {
        win,
        open: (args) => open(args.handover ? args : { server: 'local', ...args }),
        record: macRecord,
        cwd: macRoot,
        raw: (id) => id,
        ref: (id) => id,
        recordsRoot: recordsRootOf(mac.dir)
      })

      // A tab of the server, handed over from the Mac.
      const workspaceKey = await showServer(mac, 0)
      const workspace = decodeURIComponent(workspaceKey.split(':')[3])
      await launchCases('window’s road, a server tab', {
        root: server.root,
        record: serverRecord,
        ref: key,
        raw,
        open,
        chat: async (name, launch = { dangerous: true }) => {
          const s = await request(server, '/sessions/start', {
            cwd: server.root,
            options: {
              claudeMode: true,
              launchProfileId: CHAT,
              ...(launch.dangerous ? { dangerousMode: true } : {}),
              ...(launch.permissionMode ? { permissionMode: launch.permissionMode } : {}),
              workspaceId: workspace
            }
          })
          await request(server, '/sessions/type', { id: s.id, text: `${name}: first message` })
          await eventually(
            async () => (await win.locator(`[data-sidebar-item-id="${key(s.id)}"]`).count()) > 0,
            'the server’s chat is in the desktop’s sidebar'
          )
          return s.id
        },
        write: (id, input) => request(server, '/sessions/write', { id, input }),
        roadIs,
        expectRoad: 'window'
      })
    } finally {
      await world.close()
    }
  }
}
