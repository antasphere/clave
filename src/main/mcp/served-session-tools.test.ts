import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaveApiClient } from '@clave/client'
import type { LayoutSnapshot, SidebarGroup } from '@clave/contract/sidebar'
import type { Session } from '@clave/contract/sessions'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
import {
  HandoverSessionUnknown,
  handoverPlan,
  handoverPreview,
  type HandoverPlan,
  type HandoverRecord
} from '@clave/contract/handover-rules'
import { handoverLaunch } from '../sessions/handover-launch'
import type { SessionRecord } from '../sessions/adapters/pty-backend'
import type { PinnedBlueprint } from '../../shared/pinned-blueprint'
import { moveLayoutItems, type MovePosition } from '@clave/contract/sidebar/ops'
import {
  NOT_SERVED,
  type ServedContext,
  type ServedPoolAccount,
  type ServedShell,
  type ToolWindow
} from './served-core'
import { serveCommand } from './served-tools'
import { resetServedLaunchesForTests } from './served-session-tools'

vi.mock('./roads', () => ({ noteRoad: vi.fn() }))

/**
 * The last seven served tools on fakes (wave 4, PRDCT-3377): what each one
 * asks of the server, what it answers, what it refuses, and when it hands
 * the call back to the window. The texts are the renderer's handlers'.
 */
const group = (id: string, extra: Partial<SidebarGroup> = {}): SidebarGroup => ({
  ...{ id, name: id, sessionIds: [], collapsed: false, cwd: null, terminals: [] },
  ...extra
})
const layout = (windowKey: string, groups: SidebarGroup[]): LayoutSnapshot => ({
  ...{ windowKey, revision: 0, groups, displayOrder: groups.map((g) => g.id) }
})
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  ...{ id, provider: 'claude', transport: 'pty', cwd: '/work', windowKey: 'wA', state: 'idle' },
  ...{ createdAt: 0, adapterId: 'pty', title: `title-${id}` },
  ...extra
})
const CLAUDE = { claudeMode: true, antigravityMode: false, codexMode: false, piMode: false }
const record = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  ...{ id, cwd: '/work', folderName: 'work', ...CLAUDE, claudeAgentsMode: false },
  ...{ dangerousMode: false, displayName: `name-${id}` },
  ...extra
})

interface World {
  layouts: LayoutSnapshot[]
  sessions: Session[]
  records: Record<string, SessionRecord>
  accounts: Record<'claude' | 'codex', ServedPoolAccount[]>
  selected: Record<'claude' | 'codex', string | undefined>
  useRecommendedAccount: boolean
  switchMode: 'propose' | 'automatic'
  /** The chat profile the launcher would open, by `<family>@<workspace>`. */
  chatDefaults: Record<string, string | undefined>
  /** The model a launch naming none runs once spawned, by `<family>@<workspace>`. */
  launchModels: Record<string, string | undefined>
  pins: PinnedBlueprint[]
  /** The windows that are live, by key. */
  windows: string[]
  parents: Record<string, string>
  screen: string[] | null
  /** This Mac's stored provider connections (PRDCT-4496). */
  providerViews: ProviderConnectionView[]
  /** The Claude account label each workspace names (PRDCT-6183). */
  workspaceAccounts: Record<string, string | undefined>
}

interface Harness {
  w: World
  calls: [string, unknown][]
  impl: Record<string, (...args: never[]) => unknown>
  requestView: ReturnType<typeof vi.fn>
  argsOf: (name: string) => unknown[]
  names: () => string[]
  ctx: (over?: Partial<ServedContext>) => ServedContext
}

function setup(partial: Partial<World> = {}): Harness {
  const w: World = {
    layouts: [layout('wA', [])],
    sessions: [],
    records: {},
    accounts: {
      claude: [
        { id: 'default', label: 'Default', usable: true },
        { id: 'acc-2', label: 'Second', usable: true }
      ],
      codex: [{ id: 'default', label: 'Default', usable: true }]
    },
    selected: { claude: undefined, codex: undefined },
    useRecommendedAccount: false,
    switchMode: 'propose',
    chatDefaults: {},
    launchModels: {},
    pins: [],
    windows: ['wA', 'wB'],
    parents: {},
    screen: ['$ ls', 'a  b'],
    providerViews: [],
    workspaceAccounts: {},
    ...partial
  }
  const calls: [string, unknown][] = []
  const note = (name: string, arg?: unknown): void => void calls.push([name, arg])
  const notFound = (id: string): never => {
    throw Object.assign(new Error('nf'), { _tag: 'SessionNotFound', id })
  }
  const get = (id: string): Session => w.sessions.find((x) => x.id === id) ?? notFound(id)
  let started = 0
  const impl: Record<string, (...args: never[]) => unknown> = {
    'sidebar.getLayout': (key: string) =>
      w.layouts.find((l) => l.windowKey === key) ?? layout(key, []),
    'sidebar.listLayouts': () => w.layouts,
    'sidebar.placeSession': () => undefined,
    // The server's own move over the window's layout, so a placement can be
    // read back from where the rows end up.
    'sidebar.moveItems': (i: {
      windowKey: string
      itemIds: string[]
      targetId: string | null
      position: MovePosition
    }) => {
      const at = w.layouts.findIndex((l) => l.windowKey === i.windowKey)
      const current = at >= 0 ? w.layouts[at] : layout(i.windowKey, [])
      const next = moveLayoutItems(
        {
          groups: current.groups.map((g) => ({ ...g, sessionIds: [...g.sessionIds] })),
          displayOrder: [...current.displayOrder]
        },
        i.itemIds,
        i.targetId,
        i.position
      )
      const moved: LayoutSnapshot = next ? { ...current, ...next } : current
      if (at >= 0) w.layouts[at] = moved
      else w.layouts.push(moved)
      return moved
    },
    'sidebar.createGroup': (i: { group: Partial<SidebarGroup> }) => ({
      group: group('g-new', i.group as Partial<SidebarGroup>)
    }),
    'sessions.get': get,
    'sessions.list': () => w.sessions,
    'sessions.rename': (id: string) => get(id),
    'sessions.setPage': (id: string) => void get(id),
    'sessions.stop': () => undefined,
    'sessions.resize': () => undefined,
    'sessions.screen': (id: string) => {
      get(id)
      if (!w.screen)
        throw Object.assign(new Error('This session has no terminal screen to read'), {
          _tag: 'SessionScreenUnavailable',
          id
        })
      return { lines: w.screen, cols: 80, rows: 24 }
    },
    'sessions.type': (id: string) => {
      get(id)
      return { submitted: true, draftHandling: 'none' }
    },
    'sessions.restart': (id: string) => {
      get(id)
      return { id, resumed: true }
    },
    'sessions.start': (i: { cwd: string; windowKey?: string }) => {
      const id = `new-${++started}`
      w.sessions.push(session(id, { cwd: i.cwd, windowKey: i.windowKey ?? '' }))
      w.records[id] = record(id, { cwd: i.cwd, folderName: 'folder' })
      return { id, cwd: i.cwd, folderName: 'folder', alive: true }
    }
  }
  const recorder = (ns: string): unknown =>
    new Proxy(
      {},
      {
        get:
          (_t, method: string) =>
          async (...args: unknown[]): Promise<unknown> => {
            calls.push([`${ns}.${method}`, args.length === 1 ? args[0] : args])
            return impl[`${ns}.${method}`]?.(...(args as never[]))
          }
      }
    )
  const api = { sidebar: recorder('sidebar'), sessions: recorder('sessions') } as ClaveApiClient
  const windowOf: Record<string, ToolWindow> = { wA: { id: 1 }, wB: { id: 2 } }
  const shell: ServedShell = {
    keyOf: (win) => Object.keys(windowOf).find((k) => windowOf[k].id === win.id) ?? null,
    windowByKey: (key) => (w.windows.includes(key) ? (windowOf[key] ?? null) : null),
    liveWindows: () => w.windows.map((k) => windowOf[k]),
    workspaceOfWindow: (id) => (id === 1 ? 'ws1' : 'ws2'),
    workspaces: () => [
      { id: 'ws1', name: 'One', rootDir: '/one' },
      { id: 'ws2', name: 'Two', rootDir: '/two' }
    ],
    resolveWorkspaceId: (ref) => ({ ws1: 'ws1', One: 'ws1', ws2: 'ws2', Two: 'ws2' })[ref] ?? null,
    record: (id) => w.records[id],
    servingSessionsOf: (owner) =>
      Object.values(w.records)
        .filter((r) => r.link?.kind === 'session-view' && r.link.ownerId === owner)
        .map((r) => r.id),
    accountOf: () => null,
    statKind: async (p) => (p === '/ok/page.html' ? 'file' : null),
    startPty: (id, cols, rows) => note('startPty', [id, cols, rows]),
    awaitRehomed: async () => undefined,
    captureTabClosed: () => undefined,
    windowsListing: () => [],
    mintTerminalId: () => 'term-1',
    sleep: async () => undefined,
    accounts: (provider) => w.accounts[provider],
    providerConnectionViews: () => w.providerViews,
    selectedAccountId: (provider) => w.selected[provider],
    useRecommendedAccount: () => w.useRecommendedAccount,
    workspaceClaudeAccount: (id) => w.workspaceAccounts[id],
    workspaceName: (id) => ({ ws1: 'One', ws2: 'Two' })[id],
    switchMode: () => w.switchMode,
    launchProfiles: (family) =>
      family === 'claude'
        ? [{ id: 'claude-chat', name: 'Claude chat' }]
        : family === 'codex'
          ? [
              { id: 'codex-chat', name: 'Codex chat' },
              { id: 'chat:codex:yolo', name: 'yolo codex (chat)' },
              { id: 'strict', name: 'strict codex' }
            ]
          : [],
    chatDefault: (family, workspaceId) => w.chatDefaults[`${family}@${workspaceId ?? ''}`],
    launchModel: (family, launchProfileId, workspaceId) => {
      note('launchModel', [family, launchProfileId, workspaceId])
      return w.launchModels[`${family}@${workspaceId ?? ''}`]
    },
    pins: () => w.pins,
    parentOf: (id) => w.parents[id] ?? null,
    setParent: (child, parent) => {
      w.parents[child] = parent
      note('setParent', [child, parent])
    },
    forgetParent: (child) => {
      delete w.parents[child]
      note('forgetParent', child)
    },
    childrenOf: (parent) =>
      Object.entries(w.parents)
        .filter(([, p]) => p === parent)
        .map(([child]) => child),
    captureMessage: (payload) => note('captureMessage', payload),
    captureTabSpawn: (payload) => note('captureTabSpawn', payload),
    publish: (event, windowKey) => note('publish', [event, windowKey]),
    notify: (title, body) => note('notify', [title, body])
  }
  const requestView = vi.fn(async (): Promise<unknown> => ({})) as Harness['requestView']
  return {
    w,
    calls,
    impl,
    requestView,
    argsOf: (name: string) => calls.filter(([n]) => n === name).map(([, a]) => a),
    names: () => calls.map(([n]) => n),
    ctx: (over: Partial<ServedContext> = {}): ServedContext => ({
      api,
      shell,
      win: windowOf.wA,
      callerSessionId: 'caller',
      requestView: requestView as unknown as ServedContext['requestView'],
      ...over
    })
  }
}
const run = (
  h: Harness,
  command: string,
  p: Record<string, unknown>,
  over = {}
): Promise<unknown> => serveCommand(command, p, h.ctx(over))

afterEach(() => resetServedLaunchesForTests())

describe('rename of a tab', () => {
  it('renames through the server and answers the renderer shape', async () => {
    const h = setup({ sessions: [session('s1')] })
    expect(await run(h, 'rename', { target: 'session', id: 's1', name: 'Lane D' })).toEqual({
      renamed: 's1',
      name: 'Lane D'
    })
    expect(h.argsOf('sessions.rename')).toEqual([['s1', 'Lane D']])
    await expect(run(h, 'rename', { target: 'session', id: 'zz', name: 'x' })).rejects.toThrow(
      'No session with id "zz"'
    )
  })
  it('"mine" renames the calling tab, and is refused in one sentence with no tab identity (PRDCT-4507)', async () => {
    const h = setup({ sessions: [session('caller'), session('s1')] })
    expect(await run(h, 'rename', { target: 'session', id: 'mine', name: 'Me' })).toEqual({
      renamed: 'caller',
      name: 'Me'
    })
    expect(h.argsOf('sessions.rename')).toEqual([['caller', 'Me']])
    await expect(
      run(h, 'rename', { target: 'session', id: 'mine', name: 'x' }, { callerSessionId: undefined })
    ).rejects.toThrow('id "mine" needs a calling tab — this request has no tab identity')
    expect(h.argsOf('sessions.rename')).toHaveLength(1)
  })
})

describe('"mine" on every session tool of this road (PRDCT-4507)', () => {
  it('reads the calling tab', async () => {
    const h = setup({ sessions: [session('caller'), session('s1')] })
    const out = (await run(h, 'readSession', { sessionId: 'mine' })) as { sessionId: string }
    expect(out.sessionId).toBe('caller')
  })
  it('moves the calling tab', async () => {
    const h = setup({
      sessions: [session('caller')],
      layouts: [layout('wA', [group('g1', { sessionIds: [] })])]
    })
    const out = (await run(h, 'moveSession', { sessionId: 'mine', groupId: 'root' })) as {
      sessionId: string
    }
    expect(out.sessionId).toBe('caller')
  })
  it('refuses every one in the same sentence with no tab identity', async () => {
    const h = setup({ sessions: [session('s1')] })
    const none = { callerSessionId: undefined }
    for (const [command, p] of [
      ['readSession', { sessionId: 'mine' }],
      ['moveSession', { sessionId: 'mine', groupId: 'root' }],
      ['closeSession', { sessionId: 'mine' }],
      ['setSessionView', { sessionId: 'mine', url: null }],
      ['switchAccount', { sessionId: 'mine', account: 'any' }]
    ] as const) {
      await expect(run(h, command, p, none)).rejects.toThrow(
        'sessionId "mine" needs a calling tab — this request has no tab identity'
      )
    }
  })
})

describe('the page on a tab', () => {
  const world = (): Partial<World> => ({
    sessions: [session('s1'), session('old-srv')],
    records: {
      s1: record('s1', { workspaceId: 'ws1' }),
      'old-srv': record('old-srv', { link: { kind: 'session-view', ownerId: 's1' } })
    }
  })
  it('checks the url and the command as the window did', async () => {
    const h = setup(world())
    const view = (p: Record<string, unknown>): Promise<unknown> =>
      run(h, 'setSessionView', { sessionId: 's1', ...p })
    await expect(view({ url: '/a/b.txt' })).rejects.toThrow(
      'A file view must be an .html/.htm file (or pass an http(s) URL)'
    )
    await expect(view({ url: '/no/page.html' })).rejects.toThrow('No file at "/no/page.html"')
    await expect(view({ url: '/ok/page.html', command: 'serve' })).rejects.toThrow(
      'A file view has no server — command only applies to http(s) URLs'
    )
    await expect(view({ url: 'ftp://x' })).rejects.toThrow(
      'url must be an http(s) URL or an absolute .html file path'
    )
    await expect(
      run(h, 'setSessionView', { sessionId: 'mine', url: null }, { callerSessionId: undefined })
    ).rejects.toThrow('sessionId "mine" needs a calling tab — this request has no tab identity')
    await expect(run(h, 'setSessionView', { sessionId: 'zz', url: null })).rejects.toThrow(
      'No session with id "zz"'
    )
    expect(h.argsOf('sessions.setPage')).toEqual([])
  })
  it('starts the serving session hidden and linked, sizes it, replaces the old one, and sets the page', async () => {
    const h = setup(world())
    const out = await run(h, 'setSessionView', {
      sessionId: 's1',
      url: ' http://127.0.0.1:4814 ',
      title: 'Lane D',
      command: 'exos workstream open',
      cwd: '/os'
    })
    expect(out).toEqual({
      sessionId: 's1',
      view: { url: 'http://127.0.0.1:4814', title: 'Lane D' }
    })
    expect(h.argsOf('sessions.stop')).toEqual(['old-srv'])
    expect(h.argsOf('sessions.start')).toEqual([
      {
        cwd: '/os',
        windowKey: 'wA',
        options: {
          claudeMode: false,
          initialCommand: 'exos workstream open',
          autoExecute: true,
          workspaceId: 'ws1',
          link: { kind: 'session-view', ownerId: 's1' }
        }
      }
    ])
    expect(h.argsOf('sessions.resize')).toEqual([['new-1', 120, 30]])
    expect(h.argsOf('sessions.setPage')).toEqual([
      [
        's1',
        {
          url: 'http://127.0.0.1:4814',
          title: 'Lane D',
          command: 'exos workstream open',
          cwd: '/os'
        },
        'new-1'
      ]
    ])
    const names = h.names()
    expect(names.indexOf('sessions.stop')).toBeLessThan(names.indexOf('sessions.start'))
  })
  it('sets the ports a localhost page names, and refuses them elsewhere before anything stops (PRDCT-4500)', async () => {
    const h = setup(world())
    await run(h, 'setSessionView', {
      sessionId: 's1',
      url: 'http://localhost:3000',
      ports: [4000, 3000, 4000]
    })
    expect(h.argsOf('sessions.setPage').at(-1)).toEqual([
      's1',
      { url: 'http://localhost:3000', ports: [4000] },
      null
    ])
    const stops = h.argsOf('sessions.stop').length
    const pages = h.argsOf('sessions.setPage').length
    await expect(
      run(h, 'setSessionView', { sessionId: 's1', url: 'https://docs.example.test', ports: [4000] })
    ).rejects.toThrow("ports applies to a page on this server's own localhost.")
    expect(h.argsOf('sessions.stop')).toHaveLength(stops)
    expect(h.argsOf('sessions.setPage')).toHaveLength(pages)
  })
  it('a file page needs no serving session; a detach stops the serving one and clears the page', async () => {
    const h = setup(world())
    expect(await run(h, 'setSessionView', { sessionId: 's1', url: '/ok/page.html' })).toEqual({
      sessionId: 's1',
      view: { url: '/ok/page.html', title: undefined }
    })
    expect(h.argsOf('sessions.start')).toEqual([])
    expect(h.argsOf('sessions.setPage').at(-1)).toEqual(['s1', { url: '/ok/page.html' }, null])
    expect(
      await run(h, 'setSessionView', { sessionId: 'mine', url: null }, { callerSessionId: 's1' })
    ).toEqual({
      sessionId: 's1',
      view: null
    })
    expect(h.argsOf('sessions.stop')).toEqual(['old-srv', 'old-srv'])
    expect(h.argsOf('sessions.setPage').at(-1)).toEqual(['s1', null, null])
  })
})

describe('who may reach whom', () => {
  const world = (): Partial<World> => ({
    layouts: [layout('wA', [group('g', { sessionIds: ['caller', 'mate'] })])],
    sessions: [
      session('caller'),
      session('mate'),
      session('child'),
      session('parent'),
      session('stranger')
    ],
    // Every open writes the opener on the record, beside main's memory of it.
    records: {
      caller: record('caller', { openedBy: 'parent' }),
      mate: record('mate'),
      child: record('child', { openedBy: 'caller' }),
      parent: record('parent'),
      stranger: record('stranger', { displayName: 'Far away' })
    },
    parents: { child: 'caller', caller: 'parent' }
  })
  it('reads a tab it opened, the tab that opened it, a group mate and a stranger (PRDCT-4236)', async () => {
    const h = setup(world())
    for (const target of ['child', 'parent', 'mate', 'caller', 'stranger']) {
      const out = (await run(h, 'readSession', { sessionId: target })) as { sessionId: string }
      expect(out.sessionId).toBe(target)
    }
    await expect(
      run(h, 'readSession', { sessionId: 'child' }, { callerSessionId: undefined })
    ).rejects.toThrow(
      'clave_read_session must be called from inside a Clave agent tab — this request has no tab identity.'
    )
  })
  it('reads its own group’s terminal and another group’s; sending to one stays refused', async () => {
    const terminal = (id: string, sessionId: string | null): SidebarGroup['terminals'][number] => ({
      ...{ id, command: 'npm run dev', commandMode: 'auto' as const, color: 'green' },
      sessionId
    })
    const h = setup({
      ...world(),
      layouts: [
        layout('wA', [
          group('g', {
            sessionIds: ['caller'],
            terminals: [terminal('t1', 'dev'), terminal('t2', null)]
          }),
          group('far', { sessionIds: ['stranger'], terminals: [terminal('t3', 'far-dev')] })
        ])
      ],
      sessions: [...world().sessions!, session('dev'), session('far-dev')],
      records: {
        ...world().records,
        dev: record('dev', { claudeMode: false }),
        'far-dev': record('far-dev', { claudeMode: false })
      }
    })
    expect((await run(h, 'readSession', { sessionId: 'dev' })) as object).toMatchObject({
      sessionId: 'dev'
    })
    expect((await run(h, 'readSession', { sessionId: 'far-dev' })) as object).toMatchObject({
      sessionId: 'far-dev'
    })
    await expect(run(h, 'sendToSession', { sessionId: 'dev', message: 'hi' })).rejects.toThrow(
      'Refusing to send to a plain terminal'
    )
    await expect(run(h, 'sendToSession', { sessionId: 'far-dev', message: 'hi' })).rejects.toThrow(
      'Refusing to send to a plain terminal'
    )
  })
  it('a tab reaches itself and any other tab outside any group', async () => {
    const h = setup({ ...world(), layouts: [layout('wA', [])] })
    expect((await run(h, 'readSession', { sessionId: 'caller' })) as object).toMatchObject({
      sessionId: 'caller'
    })
    expect((await run(h, 'readSession', { sessionId: 'mate' })) as object).toMatchObject({
      sessionId: 'mate'
    })
  })
  it('resolves "parent" from the record and a name from the records, the routed window first', async () => {
    const h = setup(world())
    // The twin in another window comes FIRST in the list: the routed window still wins.
    h.w.sessions.unshift(session('far-twin', { windowKey: 'wB' }))
    h.w.records['far-twin'] = record('far-twin', { displayName: 'name-mate' })
    expect((await run(h, 'readSession', { sessionId: 'parent' })) as object).toMatchObject({
      sessionId: 'parent'
    })
    expect((await run(h, 'readSession', { sessionId: 'name-mate' })) as object).toMatchObject({
      sessionId: 'mate'
    })
    // A reference no tab of this host carries is the window's to resolve: a
    // tab running on another server is known there alone (PRDCT-4166), and
    // the window says "no session" when it has none either.
    expect(await run(h, 'readSession', { sessionId: 'nobody' })).toBe(NOT_SERVED)
    expect(
      await run(h, 'readSession', {
        sessionId: 'clave-owner:session:server-1:81e34f37-0000-4000-8000-000000000000'
      })
    ).toBe(NOT_SERVED)
    // The record is the only word for a tab it names: one that names nobody
    // has no parent, whatever main's memory says (PRDCT-5678).
    h.w.records.caller = record('caller')
    await expect(run(h, 'readSession', { sessionId: 'parent' })).rejects.toThrow(
      'This session has no live parent'
    )
  })
  describe("the record first, main's memory only for a tab no record names (PRDCT-5678)", () => {
    // A handover made by another caller re-pointed K's record to B; main's
    // memory, which no event reached (a server running apart), still says A.
    const handedOver = (): Partial<World> => ({
      layouts: [layout('wA', [])],
      sessions: [session('K'), session('A'), session('B'), session('T'), session('R')],
      records: {
        K: record('K', { openedBy: 'B' }),
        A: record('A', { displayName: '(1/2) Lane · Ledger' }),
        B: record('B', { displayName: 'Lane · Ledger' }),
        T: record('T'),
        R: record('R')
      },
      parents: { K: 'A', T: 'R' }
    })
    const attachedWorld = (h: Harness): void => {
      // Attached, main keeps no record: the server's are fetched for the call.
      const records = Object.values(h.w.records)
      h.w.records = {}
      h.impl['sessions.listAdoptable'] = () => records
    }
    for (const road of ['in process', 'attached'] as const) {
      const over = road === 'attached' ? { attached: true } : {}
      it(`${road}: "parent" from K reaches the opener its record names, not main's memory`, async () => {
        const h = setup(handedOver())
        if (road === 'attached') attachedWorld(h)
        const out = await run(
          h,
          'sendToSession',
          { sessionId: 'parent', message: 'done' },
          {
            ...over,
            callerSessionId: 'K'
          }
        )
        expect(out).toMatchObject({ delivered: true, sessionId: 'B' })
        expect(h.argsOf('sessions.type').map((a) => (a as unknown[])[0])).toEqual(['B'])
      })
      it(`${road}: a record that names nobody has no parent, whatever main remembers`, async () => {
        const h = setup(handedOver())
        if (road === 'attached') attachedWorld(h)
        await expect(
          run(
            h,
            'sendToSession',
            { sessionId: 'parent', message: 'done' },
            {
              ...over,
              callerSessionId: 'T'
            }
          )
        ).rejects.toThrow('This session has no live parent')
      })
      it(`${road}: a tab no record names reads main's memory`, async () => {
        const h = setup(handedOver())
        if (road === 'attached') attachedWorld(h)
        h.w.sessions.push(session('X'))
        h.w.parents.X = 'A'
        const out = await run(
          h,
          'sendToSession',
          { sessionId: 'parent', message: 'done' },
          {
            ...over,
            callerSessionId: 'X'
          }
        )
        expect(out).toMatchObject({ delivered: true, sessionId: 'A' })
      })
    }
    it("the list gives the record's opener as parentId, and none for a record that names nobody", async () => {
      const h = setup(handedOver())
      h.w.sessions.push(session('X'))
      h.w.parents.X = 'A'
      const out = (await run(h, 'list', {}, { callerSessionId: 'K' })) as {
        sessions: { id: string; parentId?: string }[]
      }
      const parentOf = (id: string): string | undefined =>
        out.sessions.find((s) => s.id === id)?.parentId
      expect(parentOf('K')).toBe('B')
      expect(parentOf('T')).toBeUndefined()
      expect(parentOf('X')).toBe('A')
    })
  })
  it('after a restart, reads "parent" from the records (#259), and any other tab', async () => {
    // Main's lineage is memory, empty after a restart; the records still say.
    const h = setup({
      ...world(),
      layouts: [layout('wA', [])],
      parents: {},
      records: {
        caller: record('caller', { spawnedBy: 'parent' }),
        mate: record('mate'),
        child: record('child', { spawnedBy: 'caller' }),
        parent: record('parent'),
        stranger: record('stranger', { displayName: 'Far away' })
      }
    })
    expect((await run(h, 'readSession', { sessionId: 'parent' })) as object).toMatchObject({
      sessionId: 'parent'
    })
    expect((await run(h, 'readSession', { sessionId: 'child' })) as object).toMatchObject({
      sessionId: 'child'
    })
    expect((await run(h, 'readSession', { sessionId: 'stranger' })) as object).toMatchObject({
      sessionId: 'stranger'
    })
    // A parent that is gone stays gone: the record names it, no session answers.
    h.w.sessions = h.w.sessions.filter((s) => s.id !== 'parent')
    await expect(run(h, 'readSession', { sessionId: 'parent' })).rejects.toThrow(
      'This session has no live parent'
    )
  })
  it('after a restart, reads the opener of a tab opened unnested from its record (PRDCT-4192)', async () => {
    // A tab opened without attachToParent carries no spawnedBy: before
    // `openedBy`, its "parent" died with main's memory of the open.
    const h = setup({
      ...world(),
      layouts: [layout('wA', [])],
      parents: {},
      records: {
        caller: record('caller', { openedBy: 'parent' }),
        child: record('child', { openedBy: 'caller' }),
        parent: record('parent'),
        stranger: record('stranger', { displayName: 'Far away' })
      }
    })
    expect((await run(h, 'readSession', { sessionId: 'parent' })) as object).toMatchObject({
      sessionId: 'parent'
    })
    expect((await run(h, 'readSession', { sessionId: 'child' })) as object).toMatchObject({
      sessionId: 'child'
    })
    expect(
      (await run(h, 'sendToSession', { sessionId: 'child', message: 'hi' })) as object
    ).toMatchObject({ delivered: true, sessionId: 'child' })
    // The opener wins over the nesting parent when both are on the record.
    h.w.records.child = record('child', { openedBy: 'caller', spawnedBy: 'stranger' })
    expect((await run(h, 'readSession', { sessionId: 'child' })) as object).toMatchObject({
      sessionId: 'child'
    })
    expect((await run(h, 'readSession', { sessionId: 'stranger' })) as object).toMatchObject({
      sessionId: 'stranger'
    })
  })
  it('answers the screen as the window did, and says when a tab has none', async () => {
    const h = setup(world())
    expect(await run(h, 'readSession', { sessionId: 'child', lines: 7 })).toEqual({
      sessionId: 'child',
      name: 'name-child',
      mode: 'claude',
      alive: true,
      agentState: 'idle',
      lines: 2,
      text: '$ ls\na  b'
    })
    expect(h.argsOf('sessions.screen').at(-1)).toEqual(['child', 7])
    await run(h, 'readSession', { sessionId: 'child', lines: 900 })
    expect(h.argsOf('sessions.screen').at(-1)).toEqual(['child', 500])
    h.w.screen = null
    await expect(run(h, 'readSession', { sessionId: 'child' })).rejects.toThrow(
      'Session "name-child" has no terminal buffer (tab not mounted yet)'
    )
    h.impl['sessions.screen'] = () => {
      throw Object.assign(new Error('the renderer did not load'), {
        _tag: 'SessionScreenUnavailable',
        id: 'child'
      })
    }
    await expect(run(h, 'readSession', { sessionId: 'child' })).rejects.toThrow(
      'Session "name-child" could not be read: the renderer did not load'
    )
  })
})

describe('a message typed into a tab', () => {
  const world = (): Partial<World> => ({
    layouts: [layout('wA', [group('g', { sessionIds: ['caller', 'mate'] })])],
    sessions: [session('caller'), session('mate'), session('term'), session('menu')],
    records: {
      caller: record('caller', { displayName: 'Lane D' }),
      mate: record('mate', { displayName: 'Mate' }),
      term: record('term', { claudeMode: false }),
      menu: record('menu', { claudeMode: false, claudeAgentsMode: true })
    },
    parents: { term: 'caller', menu: 'caller' }
  })
  it('types the message under its provenance header, filtered apart, and records it', async () => {
    const h = setup(world())
    const out = await run(h, 'sendToSession', { sessionId: 'mate', message: 'go\x1b[201~on\nnow' })
    expect(h.argsOf('sessions.type')).toEqual([
      [
        'mate',
        '[Message from Clave tab "Lane D" — reply with clave_send_to_session sessionId="caller"]\ngo[201~on\nnow',
        'Lane D'
      ]
    ])
    expect(out).toEqual({
      delivered: true,
      sessionId: 'mate',
      name: 'Mate',
      mode: 'claude',
      agentState: 'idle',
      draftHandling: 'none'
    })
    expect(h.argsOf('captureMessage')).toEqual([
      expect.objectContaining({
        text: 'go[201~on\nnow',
        provenance:
          '[Message from Clave tab "Lane D" — reply with clave_send_to_session sessionId="caller"]',
        delivered: true,
        sender: expect.objectContaining({ sessionId: 'caller', name: 'Lane D' }),
        target: expect.objectContaining({ sessionId: 'mate', name: 'Mate', groupId: 'g' })
      })
    ])
  })
  it('refuses a plain terminal, a menu tab and an ended tab, typing nothing; a stranger is messaged', async () => {
    const h = setup(world())
    await expect(run(h, 'sendToSession', { sessionId: 'term', message: 'x' })).rejects.toThrow(
      'Refusing to send to a plain terminal'
    )
    await expect(run(h, 'sendToSession', { sessionId: 'menu', message: 'x' })).rejects.toThrow(
      'Refusing to send to a `claude agents` tab'
    )
    h.w.sessions.push(session('gone', { state: 'ended' }))
    h.w.records.gone = record('gone', { displayName: 'Gone' })
    h.w.parents.gone = 'caller'
    await expect(run(h, 'sendToSession', { sessionId: 'gone', message: 'x' })).rejects.toThrow(
      'Session "Gone" has ended'
    )
    expect(h.argsOf('sessions.type')).toEqual([])
    expect(h.argsOf('captureMessage')).toEqual([])
    // PRDCT-4236: a tab nothing relates to the caller is messaged like any other.
    h.w.sessions.push(session('stranger'))
    h.w.records.stranger = record('stranger')
    expect(
      (await run(h, 'sendToSession', { sessionId: 'stranger', message: 'x' })) as object
    ).toMatchObject({ delivered: true, sessionId: 'stranger' })
    expect(h.argsOf('sessions.type').map((a) => (a as unknown[])[0])).toEqual(['stranger'])
  })
  it('hands a name no tab of this host carries back to the window (PRDCT-4193)', async () => {
    // The window may know it as a tab of a Clave server; this host has none.
    const h = setup(world())
    expect(await run(h, 'sendToSession', { sessionId: 'Lane on the VPS', message: 'x' })).toBe(
      NOT_SERVED
    )
    expect(h.argsOf('sessions.type')).toEqual([])
  })
  it('refuses an ended tab with the way back; resume: true restarts it, then types (PRDCT-4193)', async () => {
    const h = setup(world())
    h.w.sessions.push(session('gone', { state: 'ended' }))
    h.w.records.gone = record('gone', { displayName: 'Gone' })
    h.w.parents.gone = 'caller'
    await expect(run(h, 'sendToSession', { sessionId: 'gone', message: 'x' })).rejects.toThrow(
      'Session "Gone" has ended; resume it with clave_resume_session, or pass resume: true to resume it and deliver.'
    )
    // Never a silent restart.
    expect(h.argsOf('sessions.restart')).toEqual([])
    h.impl['sessions.restart'] = (id: string) => {
      h.w.sessions = h.w.sessions.map((x) => (x.id === id ? { ...x, state: 'idle' } : x))
      return { id, resumed: true }
    }
    expect(
      await run(h, 'sendToSession', { sessionId: 'Gone', message: 'continue', resume: true })
    ).toMatchObject({ delivered: true, sessionId: 'gone', name: 'Gone', agentState: 'idle' })
    // A Resume, not a move: the host is told to refuse a running session.
    expect(h.argsOf('sessions.restart')).toEqual([['gone', {}, false, undefined, true]])
    expect(h.argsOf('sessions.type')).toEqual([
      ['gone', expect.stringMatching(/\ncontinue$/), 'Lane D']
    ])
    const names = h.names()
    expect(names.indexOf('sessions.restart')).toBeLessThan(names.indexOf('sessions.type'))
  })
  it('a self-addressed send is a checkpoint: logged, typed nowhere', async () => {
    const h = setup(world())
    for (const ref of ['mine', 'caller', 'Lane D']) {
      const out = await run(h, 'sendToSession', { sessionId: ref, message: 'STATUS · ok' })
      expect(out).toEqual({
        checkpoint: true,
        logged: true,
        delivered: false,
        sessionId: 'caller',
        name: 'Lane D',
        note: 'Checkpoint logged to the transport record; nothing was typed into any tab.'
      })
    }
    expect(h.argsOf('sessions.type')).toEqual([])
    expect(h.argsOf('captureMessage')).toHaveLength(3)
    expect(h.argsOf('captureMessage')[0]).toMatchObject({
      text: 'STATUS · ok',
      provenance: '[Checkpoint by Clave tab "Lane D" — logged, not delivered]',
      delivered: false
    })
  })
  it('says not delivered when the tab ended under the message, and records it so', async () => {
    const h = setup(world())
    h.impl['sessions.type'] = () => {
      h.w.sessions = h.w.sessions.map((s) => (s.id === 'mate' ? { ...s, state: 'ended' } : s))
      return { submitted: true, draftHandling: 'none' }
    }
    const out = (await run(h, 'sendToSession', { sessionId: 'mate', message: 'x' })) as {
      delivered: boolean
    }
    expect(out.delivered).toBe(false)
    expect(h.argsOf('captureMessage')).toEqual([expect.objectContaining({ delivered: false })])
  })
  it('filters the sender’s name in the header as it filters the message', async () => {
    const h = setup(world())
    h.w.records.caller = record('caller', { displayName: 'Lane\x1b[201~ D' })
    await run(h, 'sendToSession', { sessionId: 'mate', message: 'x' })
    const [, text, from] = h.argsOf('sessions.type')[0] as [string, string, string]
    expect(text.startsWith('[Message from Clave tab "Lane[201~ D" — reply with')).toBe(true)
    expect(from).toBe('Lane\x1b[201~ D')
  })
})

// PRDCT-4193: a tab of another Clave server, by the key clave_open_session
// returned for it, is the window's to reach: this process holds no
// connection to that server. Before, main answered "no session" for it, or
// acted on a local tab that happened to share the raw id.
describe("a tab of another server is the window's", () => {
  const SERVER_TAB = 'clave-owner:session:server-1:81e34f37-0000-4000-8000-000000000000'
  it.each([
    ['sendToSession', { sessionId: SERVER_TAB, message: 'hi' }],
    ['rename', { target: 'session', id: SERVER_TAB, name: 'Lane' }],
    ['setSessionView', { sessionId: SERVER_TAB, url: 'http://127.0.0.1:4814' }],
    ['switchAccount', { sessionId: SERVER_TAB, account: 'acc-2' }],
    ['closeSession', { sessionId: SERVER_TAB }],
    ['moveSession', { sessionId: SERVER_TAB, groupId: 'g' }],
    ['setWork', { sessionId: SERVER_TAB, work: { kind: 'idle' } }],
    ['handOver', { sessionId: 'caller', to: SERVER_TAB }],
    ['handOver', { sessionId: SERVER_TAB, to: 'caller' }]
  ])('%s answers NOT_SERVED for it, asking the server nothing', async (command, payload) => {
    const h = setup({
      layouts: [layout('wA', [group('g', { sessionIds: ['caller'] })])],
      sessions: [session('caller'), session('81e34f37-0000-4000-8000-000000000000')],
      records: { caller: record('caller') }
    })
    expect(await run(h, command, payload)).toBe(NOT_SERVED)
    expect(h.calls).toEqual([])
  })
  it('a group rename is not a tab: its id is never read as a server tab', async () => {
    const h = setup()
    // A group named like a key still renames here, through the layout.
    await run(h, 'rename', { target: 'group', id: SERVER_TAB, name: 'Lane' }).catch(() => undefined)
    expect(h.names().some((n) => n.startsWith('sidebar.'))).toBe(true)
  })
})

describe('an account switch', () => {
  const world = (): Partial<World> => ({
    sessions: [session('s1'), session('t1'), session('far', { windowKey: 'gone' })],
    records: {
      s1: record('s1', { claudeProfileId: 'default', workspaceId: 'ws1' }),
      t1: record('t1', { claudeMode: false }),
      far: record('far', { claudeProfileId: 'default' })
    },
    windows: ['wA']
  })
  // PRDCT-6183, verifier F1 and F4: on a tab of a workspace naming a Claude
  // account, `any` is that account, not the pool's next; a label moves it.
  it('"any" on a tab of a workspace naming a Claude account stays on it and says why; a label moves it', async () => {
    const h = setup({
      ...world(),
      switchMode: 'automatic',
      workspaceAccounts: { ws1: 'Build login' }
    })
    h.w.accounts.claude = [
      { id: 'default', label: 'Default', usable: true },
      { id: 'acc-2', label: 'Second', usable: true },
      { id: 'acc-build', label: 'Build login', usable: true }
    ]
    h.w.records.s1.claudeProfileId = 'acc-build'
    expect(await run(h, 'switchAccount', { sessionId: 's1', account: 'any' })).toEqual({
      sessionId: 's1',
      account: { id: 'acc-build', label: 'Build login' },
      resumed: false,
      switched: false,
      proposed: false,
      reason:
        'The workspace "One" names the Claude account "Build login": "any" stays on it. Name another account to move this tab.'
    })
    expect(h.argsOf('sessions.restart')).toEqual([])
    // A tab moved off it by a person: `any` brings it back to the workspace's.
    h.w.records.s1.claudeProfileId = 'acc-2'
    expect(await run(h, 'switchAccount', { sessionId: 's1', account: 'any' })).toMatchObject({
      account: { id: 'acc-build' },
      switched: true
    })
    // An explicit label still moves it.
    h.w.records.s1.claudeProfileId = 'acc-build'
    expect(await run(h, 'switchAccount', { sessionId: 's1', account: 'Second' })).toMatchObject({
      account: { id: 'acc-2' },
      switched: true
    })
    expect(h.argsOf('sessions.restart').at(-1)).toEqual([
      's1',
      { claudeProfileId: 'acc-2', claudeProfileLabel: 'Second' }
    ])
    // A label that no longer resolves refuses `any` in its sentence.
    h.w.workspaceAccounts.ws1 = 'Gone login'
    await expect(run(h, 'switchAccount', { sessionId: 's1', account: 'any' })).rejects.toThrow(
      'The workspace "One" names the Claude account "Gone login"'
    )
  })
  it('ignores Fable-only exhaustion when an Opus tab switches to any account', async () => {
    const h = setup({ ...world(), switchMode: 'automatic' })
    h.w.records.far.model = 'claude-opus-5-5'
    const windows = [
      { kind: 'weekly_all', scope: null, usedPercentage: 25, severity: 'normal' },
      { kind: 'weekly_scoped', scope: 'Fable', usedPercentage: 100, severity: 'critical' }
    ]
    h.w.accounts.claude[1] = { ...h.w.accounts.claude[1], usage: { tightest: windows[1], windows } }
    expect(await run(h, 'switchAccount', { sessionId: 'far', account: 'any' })).toMatchObject({
      account: { id: 'acc-2' },
      switched: true
    })
  })
  it('moves a tab to the open account with the most of its week left, not the next in the ring', async () => {
    const h = setup({ ...world(), switchMode: 'automatic' })
    const week = (used: number): ServedPoolAccount['usage'] => {
      const w = { kind: 'weekly_all', scope: null, usedPercentage: used, severity: 'normal' }
      return { tightest: w, windows: [w] }
    }
    h.w.accounts.claude = [
      { id: 'default', label: 'Default', usable: true, usage: week(97) },
      { id: 'acc-2', label: 'Second', usable: true, usage: week(80) },
      { id: 'acc-3', label: 'Third', usable: true, usage: week(10) }
    ]
    expect(await run(h, 'switchAccount', { sessionId: 'far', account: 'any' })).toMatchObject({
      account: { id: 'acc-3' }
    })
  })
  it('opens a tab on the account judged for the model it will run: a spent Fable week skips the account on Fable only', async () => {
    const h = setup(world())
    const week = { kind: 'weekly_all', scope: null, usedPercentage: 40, severity: 'normal' }
    const fable = {
      kind: 'weekly_scoped',
      scope: 'Fable',
      usedPercentage: 100,
      severity: 'critical'
    }
    const open = { kind: 'weekly_all', scope: null, usedPercentage: 10, severity: 'normal' }
    h.w.accounts.claude = [
      {
        id: 'default',
        label: 'Default',
        usable: true,
        usage: { tightest: week, windows: [week, fable] }
      },
      { id: 'acc-2', label: 'Second', usable: true, usage: { tightest: open, windows: [open] } }
    ]
    h.w.selected.claude = 'default'
    const chosen = (): string =>
      (h.argsOf('sessions.start').at(-1) as { options: Record<string, string> }).options
        .claudeProfileId
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', model: 'claude-fable-5-1' })
    expect(chosen()).toBe('acc-2')
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', model: 'claude-opus-5-5' })
    expect(chosen()).toBe('default')
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'claude',
      model: 'claude-fable-5-1',
      account: 'any'
    })
    expect(chosen()).toBe('acc-2')
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude' })
    expect(chosen()).toBe('default')
  })
  it('with no model named, judges the account for the chat model main will start the tab on', async () => {
    // Main gives a chat naming no model the one last picked in its composer
    // (`pty-manager.ts`): the pick must judge that model, not the shared caps.
    const h = setup(world())
    const week = { kind: 'weekly_all', scope: null, usedPercentage: 40, severity: 'normal' }
    const fable = {
      kind: 'weekly_scoped',
      scope: 'Fable',
      usedPercentage: 100,
      severity: 'critical'
    }
    const open = { kind: 'weekly_all', scope: null, usedPercentage: 10, severity: 'normal' }
    h.w.accounts.claude = [
      {
        id: 'default',
        label: 'Default',
        usable: true,
        usage: { tightest: week, windows: [week, fable] }
      },
      { id: 'acc-2', label: 'Second', usable: true, usage: { tightest: open, windows: [open] } }
    ]
    h.w.selected.claude = 'default'
    const options = (): Record<string, unknown> =>
      (h.argsOf('sessions.start').at(-1) as { options: Record<string, unknown> }).options
    h.w.launchModels = { 'claude@ws1': 'claude-fable-5-1' }
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', chat: true })
    expect(options().claudeProfileId).toBe('acc-2')
    // The spawn is still told no model: main applies the remembered one itself.
    expect(options().model).toBeUndefined()
    expect(h.calls.filter(([n]) => n === 'launchModel').at(-1)?.[1]).toEqual([
      'claude',
      'claude-chat',
      'ws1'
    ])
    // Remembered Opus: the Fable cap is not this tab's, the selected account stays.
    h.w.launchModels = { 'claude@ws1': 'claude-opus-5-5' }
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', chat: true })
    expect(options().claudeProfileId).toBe('default')
    // A resumed conversation keeps its own model, unknown here: shared caps.
    h.w.launchModels = { 'claude@ws1': 'claude-fable-5-1' }
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'claude',
      chat: true,
      resumeSessionId: '11111111-1111-4111-8111-111111111111'
    })
    expect(options().claudeProfileId).toBe('default')
  })
  it('judges a Codex tab for its model on a switch and an open: Spark’s bucket is a family', async () => {
    const h = setup({ ...world(), switchMode: 'automatic' })
    const week = { kind: 'weekly_all', scope: null, usedPercentage: 30, severity: 'normal' }
    const spark = { kind: 'session', scope: 'Spark', usedPercentage: 100, severity: 'critical' }
    const open = { kind: 'weekly_all', scope: null, usedPercentage: 10, severity: 'normal' }
    const half = { kind: 'weekly_all', scope: null, usedPercentage: 50, severity: 'normal' }
    // The tab leaves c2. Default is next in the ring and has the most of its
    // week, but its Spark block is spent: a Spark tab must go past it to c3,
    // a tab on another model takes it.
    h.w.accounts.codex = [
      {
        id: 'default',
        label: 'Default',
        usable: true,
        usage: { tightest: week, windows: [week, spark] }
      },
      { id: 'c2', label: 'Second', usable: true, usage: { tightest: open, windows: [open] } },
      { id: 'c3', label: 'Third', usable: true, usage: { tightest: half, windows: [half] } }
    ]
    h.w.selected.codex = 'default'
    h.w.sessions.push(session('cx'))
    h.w.records.cx = record('cx', { claudeMode: false, codexMode: true, codexAccountId: 'c2' })
    h.w.records.cx.model = 'gpt-5.3-codex-spark'
    expect(await run(h, 'switchAccount', { sessionId: 'cx', account: 'any' })).toMatchObject({
      account: { id: 'c3' }
    })
    h.w.records.cx.codexAccountId = 'c2'
    h.w.records.cx.model = 'gpt-5.3-codex'
    expect(await run(h, 'switchAccount', { sessionId: 'cx', account: 'any' })).toMatchObject({
      account: { id: 'default' }
    })
    const chosen = (): string =>
      (h.argsOf('sessions.start').at(-1) as { options: Record<string, string> }).options
        .codexAccountId
    await run(h, 'openSession', { cwd: '/proj', mode: 'codex', model: 'gpt-5.3-codex-spark' })
    expect(chosen()).toBe('c2')
    await run(h, 'openSession', { cwd: '/proj', mode: 'codex', model: 'gpt-5.3-codex' })
    expect(chosen()).toBe('default')
  })
  it('refuses what is not an account tab, an unknown account, and a pool with no headroom', async () => {
    const h = setup(world())
    await expect(run(h, 'switchAccount', { sessionId: 't1', account: 'any' })).rejects.toThrow(
      'Only a tab on a harness with a connection pool (Claude Code, Codex) runs on a connection'
    )
    await expect(run(h, 'switchAccount', { sessionId: 'zz', account: 'any' })).rejects.toThrow(
      'Unknown session "zz"'
    )
    await expect(run(h, 'switchAccount', { sessionId: 's1', account: 'Third' })).rejects.toThrow(
      'Unknown Claude account "Third". Available: "Default" (default), "Second" (acc-2)'
    )
    h.w.accounts.claude[1] = { ...h.w.accounts.claude[1], usable: false }
    await expect(run(h, 'switchAccount', { sessionId: 's1', account: 'any' })).rejects.toThrow(
      'No other account of this provider has headroom'
    )
    expect(h.argsOf('sessions.restart')).toEqual([])
  })
  it('asks the live window for the tab’s pin and mode: pinned refuses, propose keeps the window', async () => {
    const h = setup(world())
    h.requestView.mockResolvedValueOnce({ pinned: true, mode: null })
    await expect(run(h, 'switchAccount', { sessionId: 's1', account: 'Second' })).rejects.toThrow(
      'This tab is pinned to its account; the user can unpin it from the tab menu'
    )
    expect(h.requestView).toHaveBeenCalledWith(
      'wA',
      'sessionSwitchState',
      { sessionId: 's1' },
      2000
    )
    h.requestView.mockResolvedValueOnce({ pinned: false, mode: 'propose' })
    expect(await run(h, 'switchAccount', { sessionId: 's1', account: 'Second' })).toBe(NOT_SERVED)
    // The preference says propose: the window's too.
    h.requestView.mockResolvedValueOnce({ pinned: false, mode: null })
    expect(await run(h, 'switchAccount', { sessionId: 's1', account: 'Second' })).toBe(NOT_SERVED)
    // A window that does not answer keeps the whole call, whatever the
    // preference says: the pin is known to that window alone.
    h.requestView.mockRejectedValueOnce(new Error('timeout'))
    expect(await run(h, 'switchAccount', { sessionId: 's1', account: 'Second' })).toBe(NOT_SERVED)
    h.w.switchMode = 'automatic'
    h.requestView.mockRejectedValueOnce(new Error('timeout'))
    expect(await run(h, 'switchAccount', { sessionId: 's1', account: 'Second' })).toBe(NOT_SERVED)
    expect(h.argsOf('sessions.restart')).toEqual([])
  })
  it('restarts the tab on the named account in automatic mode, the tab’s own or the preference’s', async () => {
    const h = setup(world())
    h.requestView.mockResolvedValueOnce({ pinned: false, mode: 'automatic' })
    expect(
      await run(
        h,
        'switchAccount',
        { sessionId: 'mine', account: 'second' },
        { callerSessionId: 's1' }
      )
    ).toEqual({
      sessionId: 's1',
      account: { id: 'acc-2', label: 'Second' },
      resumed: true,
      switched: true,
      proposed: false
    })
    expect(h.argsOf('sessions.restart')).toEqual([
      ['s1', { claudeProfileId: 'acc-2', claudeProfileLabel: 'Second' }]
    ])
    // No live window for the tab: the preference decides, and "any" is the pool's pick.
    h.w.switchMode = 'automatic'
    expect(await run(h, 'switchAccount', { sessionId: 'far', account: 'any' })).toMatchObject({
      account: { id: 'acc-2' },
      switched: true
    })
    expect(h.requestView).toHaveBeenCalledTimes(1)
    // The same account is no move.
    expect(await run(h, 'switchAccount', { sessionId: 'far', account: 'default' })).toMatchObject({
      resumed: true,
      switched: true
    })
    expect(h.argsOf('sessions.restart')).toHaveLength(2)
  })
  it('a restart the host refused is the error the window showed', async () => {
    const h = setup({ ...world(), switchMode: 'automatic', windows: [] })
    h.impl['sessions.restart'] = () => {
      throw Object.assign(new Error('This session cannot be restarted from here.'), {
        _tag: 'SessionStartFailed'
      })
    }
    await expect(run(h, 'switchAccount', { sessionId: 's1', account: 'Second' })).rejects.toThrow(
      'This session cannot be restarted from here.'
    )
  })
})

describe('an open whose tab exists never answers an error (PRDCT-4507)', () => {
  const failing = (): never => {
    throw new Error('made-up failure')
  }
  const open = (h: Harness, over: Partial<ServedContext> = {}): Promise<unknown> =>
    run(h, 'openSession', { cwd: '/proj', mode: 'terminal', name: 'Lane', groupId: 'g1' }, over)
  const world = (): Partial<World> => ({
    layouts: [layout('wA', [group('g1', { name: 'Build', workspaceId: 'ws1' })])],
    sessions: [session('caller')],
    records: { caller: record('caller', { workspaceId: 'ws1' }) }
  })
  it.each([
    ['records', 'The tab started but its record was not read again: made-up failure', 'g1'],
    ['name', 'The tab started but was not renamed: made-up failure', 'g1'],
    ['group', 'The tab started but was not placed in its group: made-up failure', null],
    ['size', 'The tab started but its terminal could not be sized to start: made-up failure', 'g1']
  ] as const)('a failed %s step: the id, and one sentence', async (step, sentence, groupId) => {
    const h = setup({ ...world(), ...(step === 'size' ? { windows: [] } : {}) })
    let over: Partial<ServedContext> = {}
    if (step === 'records') over = { shell: { ...h.ctx().shell, syncRecords: failing } }
    if (step === 'name') h.impl['sessions.rename'] = failing
    if (step === 'group') h.impl['sidebar.placeSession'] = failing
    if (step === 'size') h.impl['sessions.resize'] = failing
    const answer = await open(h, over)
    expect(answer).toEqual({ sessionId: 'new-1', groupId, warnings: [sentence] })
    expect(h.argsOf('sessions.start')).toHaveLength(1)
  })
  it('a place in no group that fails names the sidebar', async () => {
    const h = setup(world())
    h.impl['sidebar.placeSession'] = failing
    expect(await run(h, 'openSession', { cwd: '/proj', mode: 'terminal' })).toEqual({
      sessionId: 'new-1',
      groupId: null,
      warnings: ['The tab started but was not placed in the sidebar: made-up failure']
    })
  })
  it('every step failing: still the id, one sentence each', async () => {
    const h = setup({ ...world(), windows: [] })
    h.impl['sessions.rename'] = failing
    h.impl['sidebar.placeSession'] = failing
    h.impl['sessions.resize'] = failing
    const answer = (await open(h, { shell: { ...h.ctx().shell, syncRecords: failing } })) as {
      sessionId: string
      warnings: string[]
    }
    expect(answer.sessionId).toBe('new-1')
    expect(answer.warnings).toHaveLength(4)
  })
  it('an open where everything ran carries no warnings', async () => {
    const h = setup(world())
    expect(await open(h)).toEqual({ sessionId: 'new-1', groupId: 'g1' })
  })
})

describe('opening a session', () => {
  const world = (): Partial<World> => ({
    layouts: [
      layout('wA', [group('g1', { name: 'Build', workspaceId: 'ws1', sessionIds: ['caller'] })]),
      layout('wB', [group('g2', { name: 'Far', workspaceId: 'ws2' })])
    ],
    sessions: [session('caller')],
    records: { caller: record('caller', { workspaceId: 'ws1', displayName: 'Lane D' }) },
    selected: { claude: 'acc-2', codex: undefined }
  })
  it('resolves a duplicated group name in the legacy caller workspace', async () => {
    const h = setup({
      records: { caller: record('caller', { cwd: '/two/project' }) },
      layouts: [
        layout('wA', [
          group('a', { name: 'Build', workspaceId: 'ws1' }),
          group('b', { name: 'Build', workspaceId: 'ws2' })
        ])
      ]
    })
    await run(h, 'openSession', { cwd: '/outside', mode: 'terminal', groupId: 'Build' })
    expect(h.argsOf('sidebar.placeSession')[0]).toMatchObject({ groupId: 'b' })
  })
  it('keeps a legacy caller in its cwd workspace after its window switches', async () => {
    const h = setup({ records: { caller: record('caller', { cwd: '/two/project' }) } })
    await run(h, 'openSession', { cwd: '/outside', mode: 'terminal' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({ options: { workspaceId: 'ws2' } })
  })
  it('refuses a group and explicit workspace that disagree before starting', async () => {
    const h = setup({ layouts: [layout('wA', [group('g1', { workspaceId: 'ws1' })])] })
    await expect(
      run(h, 'openSession', {
        cwd: '/project',
        mode: 'terminal',
        groupId: 'g1',
        workspace: 'Two'
      })
    ).rejects.toThrow('workspace')
    expect(h.argsOf('sessions.start')).toHaveLength(0)
  })
  it.each(['claude', 'codex'] as const)(
    'applies the recommended default to implicit %s tool launches only',
    async (provider) => {
      const h = setup(world())
      const summary = (at: number): ServedPoolAccount['usage'] => ({
        tightest: { kind: 'weekly_all', usedPercentage: 30 },
        windows: [{ kind: 'weekly_all', usedPercentage: 30, resetsAt: at }]
      })
      h.w.accounts[provider] = [
        { id: 'default', label: 'Default', usable: true, usage: summary(5000) },
        { id: 'acc-2', label: 'Second', usable: true, usage: summary(1000) }
      ]
      h.w.selected[provider] = 'default'
      const chosen = (): string =>
        (h.argsOf('sessions.start').at(-1) as { options: Record<string, string> }).options[
          provider === 'claude' ? 'claudeProfileId' : 'codexAccountId'
        ]
      await run(h, 'openSession', { cwd: '/proj', mode: provider })
      expect(chosen()).toBe('default')
      h.w.useRecommendedAccount = true
      await run(h, 'openSession', { cwd: '/proj', mode: provider })
      expect(chosen()).toBe('acc-2')
      await run(h, 'openSession', { cwd: '/proj', mode: provider, account: 'default' })
      expect(chosen()).toBe('default')
      await run(h, 'openSession', { cwd: '/proj', mode: provider, account: 'any' })
      expect(chosen()).toBe('acc-2')
    }
  )
  // PRDCT-6183, verifier F2: an agent's open with nothing picked lands on
  // the account its workspace names, strictly, and a label that no longer
  // resolves refuses the open in the sentence, with nothing started.
  it("with nothing picked, in a workspace naming a Claude account, spawns on that account's id, at its limit too", async () => {
    const h = setup({ ...world(), workspaceAccounts: { ws1: 'Build login' } })
    const full = { kind: 'weekly_all', scope: null, usedPercentage: 100, severity: 'critical' }
    h.w.accounts.claude = [
      { id: 'default', label: 'Default', usable: true },
      { id: 'acc-2', label: 'Second', usable: true },
      {
        id: 'acc-build',
        label: 'Build login',
        usable: false,
        usage: { tightest: full, windows: [full] }
      }
    ]
    h.w.useRecommendedAccount = true
    const options = (): Record<string, unknown> =>
      (h.argsOf('sessions.start').at(-1) as { options: Record<string, unknown> }).options
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude' })
    expect(options()).toMatchObject({
      claudeProfileId: 'acc-build',
      claudeProfileLabel: 'Build login',
      workspaceId: 'ws1'
    })
    // An explicit pick still wins; `any` is not a pick and stays on it (F4).
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', account: 'Second' })
    expect(options()).toMatchObject({ claudeProfileId: 'acc-2' })
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', account: 'any' })
    expect(options()).toMatchObject({ claudeProfileId: 'acc-build' })
    // Codex keeps its own pool.
    await run(h, 'openSession', { cwd: '/proj', mode: 'codex' })
    expect(options()).toMatchObject({ codexAccountId: 'default' })
    expect(options()).not.toHaveProperty('claudeProfileId')
  })
  it('with nothing picked, a workspace label that no longer resolves refuses the open in one sentence', async () => {
    const h = setup({ ...world(), workspaceAccounts: { ws1: 'Gone login' } })
    await expect(run(h, 'openSession', { cwd: '/proj', mode: 'claude' })).rejects.toThrow(
      'The workspace "One" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
    expect(h.argsOf('sessions.start')).toHaveLength(0)
  })
  it('starts on the pool’s account with the caller’s workspace, names it, places it, links it, records it', async () => {
    const h = setup(world())
    const out = await run(h, 'openSession', {
      cwd: '/proj',
      name: 'Worker',
      attachToParent: true,
      prompt: 'do it',
      dangerous: true,
      model: 'opus',
      chat: true
    })
    // Opened nested, it lands right after its caller, in the caller's group,
    // and the answer says the group it landed in (PRDCT-5484).
    expect(out).toEqual({ sessionId: 'new-1', groupId: 'g1' })
    expect(h.argsOf('sessions.start')).toEqual([
      {
        cwd: '/proj',
        windowKey: 'wA',
        options: {
          claudeMode: true,
          antigravityMode: false,
          codexMode: false,
          piMode: false,
          opencodeMode: false,
          vibeMode: false,
          dangerousMode: true,
          model: 'opus',
          launchProfileId: 'claude-chat',
          claudeProfileId: 'acc-2',
          claudeProfileLabel: 'Second',
          autoExecute: false,
          initialPrompt: 'do it',
          workspaceId: 'ws1',
          spawnedBy: 'caller',
          openedBy: 'caller'
        }
      }
    ])
    expect(h.argsOf('sessions.rename')).toEqual([['new-1', 'Worker']])
    expect(h.argsOf('sidebar.placeSession')).toEqual([
      { windowKey: 'wA', sessionId: 'new-1', groupId: null }
    ])
    expect(h.argsOf('sidebar.moveItems')).toEqual([
      { windowKey: 'wA', itemIds: ['new-1'], targetId: 'caller', position: 'after' }
    ])
    expect(h.w.layouts[0].groups[0].sessionIds).toEqual(['caller', 'new-1'])
    expect(h.argsOf('setParent')).toEqual([['new-1', 'caller']])
    expect(h.argsOf('captureTabSpawn')).toEqual([
      expect.objectContaining({
        prompt: 'do it',
        model: 'opus',
        spawner: expect.objectContaining({ sessionId: 'caller', name: 'Lane D' }),
        session: expect.objectContaining({ sessionId: 'new-1' })
      })
    ])
    // A window is live: the pane starts the process at its real size.
    expect(h.argsOf('sessions.resize')).toEqual([])
  })
  it('puts a tab opened nested beside its caller only: never one opened apart, never past a group named', async () => {
    // A tab opened apart stays where it was placed: the first row.
    const apart = setup(world())
    expect(await run(apart, 'openSession', { cwd: '/proj', mode: 'terminal' })).toEqual({
      sessionId: 'new-1',
      groupId: null
    })
    expect(apart.argsOf('sidebar.moveItems')).toEqual([])
    // A group the call names wins over the caller's.
    const named = setup(world())
    expect(
      await run(named, 'openSession', {
        cwd: '/proj',
        mode: 'terminal',
        attachToParent: true,
        groupId: 'g2'
      })
    ).toEqual({ sessionId: 'new-1', groupId: 'g2' })
    expect(named.argsOf('sidebar.moveItems')).toEqual([])
    // A caller this window's layout does not show: the tab stays where it is.
    const unshown = setup({ ...world(), layouts: [layout('wA', [group('g1')])] })
    expect(
      await run(unshown, 'openSession', { cwd: '/proj', mode: 'terminal', attachToParent: true })
    ).toEqual({ sessionId: 'new-1', groupId: null })
    expect(unshown.argsOf('sidebar.moveItems')).toEqual([])
    // A caller at the top level: right after it, at the top level.
    const loose = setup({
      ...world(),
      layouts: [{ ...layout('wA', []), displayOrder: ['other', 'caller', 'last'] }]
    })
    expect(
      await run(loose, 'openSession', { cwd: '/proj', mode: 'terminal', attachToParent: true })
    ).toEqual({ sessionId: 'new-1', groupId: null })
    expect(loose.w.layouts[0].displayOrder).toEqual(['other', 'caller', 'new-1', 'last'])
  })
  it("opens a chat on the workspace's own chat profile, the one the launcher would", async () => {
    // The caller sits in ws1, whose Codex chats run on the person's yolo
    // profile; ws2 has no default of its own. An explicit profile still wins.
    const h = setup({
      ...world(),
      chatDefaults: { 'codex@ws1': 'chat:codex:yolo', 'codex@ws2': 'codex-chat' }
    })
    const started = (): Record<string, unknown>[] =>
      (h.argsOf('sessions.start') as { options: Record<string, unknown> }[]).map(
        (call) => call.options
      )
    await run(h, 'openSession', { cwd: '/proj', mode: 'codex', chat: true })
    expect(started()[0]).toMatchObject({
      codexMode: true,
      dangerousMode: false,
      launchProfileId: 'chat:codex:yolo',
      workspaceId: 'ws1'
    })
    await run(h, 'openSession', { cwd: '/proj', mode: 'codex', chat: true, workspace: 'ws2' })
    expect(started()[1]).toMatchObject({ launchProfileId: 'codex-chat', workspaceId: 'ws2' })
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'codex',
      chat: true,
      profile: 'codex-chat',
      dangerous: true
    })
    expect(started()[2]).toMatchObject({ launchProfileId: 'codex-chat', dangerousMode: true })
    // A terminal profile beside chat is refused, as before.
    await expect(
      run(h, 'openSession', { cwd: '/proj', mode: 'codex', chat: true, profile: 'strict' })
    ).rejects.toThrow(/drop profile/)
    // Without chat, the named terminal profile is the one that starts.
    await run(h, 'openSession', { cwd: '/proj', mode: 'codex', profile: 'strict' })
    expect(started()[3]).toMatchObject({ launchProfileId: 'strict' })
  })
  it.each([undefined, false, true])(
    'persists sidebar attachment only when attachToParent is true: %s',
    async (attachToParent) => {
      const h = setup(world())
      await run(h, 'openSession', { cwd: '/proj', attachToParent })
      const options = (h.argsOf('sessions.start')[0] as { options: Record<string, unknown> })
        .options
      if (attachToParent === true) expect(options.spawnedBy).toBe('caller')
      else expect(options).not.toHaveProperty('spawnedBy')
      // The opener remains reachable for messaging even for a separate sidebar tab.
      expect(h.argsOf('setParent')).toEqual([['new-1', 'caller']])
      expect(h.argsOf('captureTabSpawn')).toHaveLength(1)
    }
  )
  it('does not attach a session opened without an authenticated caller', async () => {
    const h = setup(world())
    await run(
      h,
      'openSession',
      { cwd: '/proj', attachToParent: true },
      { callerSessionId: undefined }
    )
    expect((h.argsOf('sessions.start')[0] as { options: unknown }).options).not.toHaveProperty(
      'spawnedBy'
    )
    // No caller, no opener on the record either (PRDCT-4192).
    expect((h.argsOf('sessions.start')[0] as { options: unknown }).options).not.toHaveProperty(
      'openedBy'
    )
    expect(h.argsOf('setParent')).toEqual([])
  })
  it('a group in another window: the tab opens there, in that group’s workspace', async () => {
    const h = setup(world())
    expect(
      await run(h, 'openSession', { cwd: '/p', mode: 'terminal', groupId: 'Far', command: 'ls' })
    ).toEqual({
      sessionId: 'new-1',
      groupId: 'g2'
    })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      windowKey: 'wB',
      options: { claudeMode: false, initialCommand: 'ls', autoExecute: true, workspaceId: 'ws2' }
    })
    expect(h.argsOf('sidebar.placeSession')).toEqual([
      { windowKey: 'wB', sessionId: 'new-1', groupId: 'g2' }
    ])
    // A terminal is not a delegation.
    expect(h.argsOf('captureTabSpawn')).toEqual([])
  })
  it('refuses what the window refused: an unknown profile, an account on a terminal, an unknown group', async () => {
    const h = setup(world())
    await expect(run(h, 'openSession', { cwd: '/p', profile: 'nope' })).rejects.toThrow(
      'Unknown claude launch profile "nope"'
    )
    await expect(
      run(h, 'openSession', { cwd: '/p', mode: 'terminal', account: 'x' })
    ).rejects.toThrow(
      'The account argument applies to harnesses with a connection pool (Claude Code, Codex, Pi, OpenCode); a terminal runs no harness.'
    )
    await expect(
      run(h, 'openSession', { cwd: '/p', mode: 'antigravity', account: 'x' })
    ).rejects.toThrow(
      'The account argument applies to harnesses with a connection pool (Claude Code, Codex, Pi, OpenCode); Antigravity runs on the login inside the harness.'
    )
    // Pi takes a stored connection (PRDCT-4496): this Mac stores none.
    await expect(run(h, 'openSession', { cwd: '/p', mode: 'pi', account: 'x' })).rejects.toThrow(
      'No stored connection serves Pi yet: add one in Settings → Connections.'
    )
    await expect(run(h, 'openSession', { cwd: '/p', groupId: 'zz' })).rejects.toThrow(
      'No group with id or name "zz"'
    )
    await expect(run(h, 'openSession', { cwd: '/p', account: 'Third' })).rejects.toThrow(
      'Unknown Claude account "Third"'
    )
    expect(h.argsOf('sessions.start')).toEqual([])
  })
  // Lane C of the harness wave (PRDCT-4496): Pi and OpenCode on this Mac's stored connections
  it('opens Pi and OpenCode on the stored connection named by id, label or "any", and refuses an unknown one or none with the list', async () => {
    const stored = (
      id: string,
      company: ProviderConnectionView['company'],
      label: string,
      hasKey = true
    ): ProviderConnectionView => ({
      id,
      label,
      company,
      pool: company,
      kind: 'key',
      endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://e2e-made-up.example/v1' }],
      needsKey: true,
      hasKey,
      keySetAt: null,
      createdAt: 0
    })
    const h = setup({
      ...world(),
      providerViews: [
        stored('c-ds', 'deepseek', 'No key yet', false),
        stored('c-kimi', 'moonshot', 'Kimi work')
      ]
    })
    const opened = (n: number): Record<string, unknown> =>
      (h.argsOf('sessions.start')[n] as { options: Record<string, unknown> }).options
    await run(h, 'openSession', { cwd: '/p', mode: 'pi', account: 'c-kimi' })
    expect(opened(0)).toMatchObject({
      piMode: true,
      connectionId: 'c-kimi',
      connectionLabel: 'Kimi work'
    })
    await run(h, 'openSession', { cwd: '/p', mode: 'opencode', account: 'KIMI work' })
    expect(opened(1)).toMatchObject({ opencodeMode: true, connectionId: 'c-kimi' })
    await run(h, 'openSession', { cwd: '/p', mode: 'pi', account: 'any' })
    expect(opened(2)).toMatchObject({ connectionId: 'c-kimi' })
    await run(h, 'openSession', { cwd: '/p', mode: 'pi' })
    expect(opened(3)).not.toHaveProperty('connectionId')
    await expect(
      run(h, 'openSession', { cwd: '/p', mode: 'pi', account: 'Nobody' })
    ).rejects.toThrow(
      'Unknown Pi connection "Nobody". Available: "Kimi work" (c-kimi), "No key yet" (c-ds)'
    )
    h.w.providerViews = [stored('c-ds', 'deepseek', 'No key yet', false)]
    await expect(run(h, 'openSession', { cwd: '/p', mode: 'pi', account: 'any' })).rejects.toThrow(
      'No stored connection of Pi has its key yet: set one in Settings → Connections.'
    )
    expect(h.argsOf('sessions.start')).toHaveLength(4)
    // PRDCT-4496: an agent's model reaches an OpenCode tab on the Mac's
    // served road too, as it is given (main puts a bare id under the
    // connection's provider).
    h.w.providerViews = [stored('c-kimi', 'moonshot', 'Kimi work')]
    await run(h, 'openSession', {
      cwd: '/p',
      mode: 'opencode',
      account: 'c-kimi',
      model: 'k-first'
    })
    expect(opened(4)).toMatchObject({
      opencodeMode: true,
      connectionId: 'c-kimi',
      model: 'k-first'
    })
  })
  it('a past conversation reopened carries its id to the start, and only then (PRDCT-4236)', async () => {
    const h = setup(world())
    const options = (n: number): Record<string, unknown> =>
      (h.argsOf('sessions.start')[n] as { options: Record<string, unknown> }).options
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', resumeSessionId: 'abc' })
    expect(options(0).resumeSessionId).toBe('abc')
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude' })
    expect(options(1)).not.toHaveProperty('resumeSessionId')
  })
  it('forwards the permission mode and the effort to the start; bypass is the flag (PRDCT-4236)', async () => {
    const h = setup(world())
    const options = (n: number): Record<string, unknown> =>
      (h.argsOf('sessions.start')[n] as { options: Record<string, unknown> }).options
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'claude',
      permissionMode: 'plan',
      allowDangerous: true,
      effort: 'high'
    })
    expect(options(0)).toMatchObject({
      permissionMode: 'plan',
      allowDangerous: true,
      effort: 'high',
      dangerousMode: false
    })
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'claude',
      dangerous: true,
      permissionMode: 'plan',
      effort: 'NOT AN EFFORT'
    })
    expect(options(1)).toMatchObject({ dangerousMode: true })
    expect(options(1)).not.toHaveProperty('permissionMode')
    expect(options(1)).not.toHaveProperty('effort')
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'claude',
      permissionMode: 'bypassPermissions'
    })
    expect(options(2)).not.toHaveProperty('permissionMode')
    // Antigravity left with none would run in Auto: what is named is never dropped.
    await run(h, 'openSession', { cwd: '/proj', mode: 'antigravity', permissionMode: 'plan' })
    expect(options(3)).toMatchObject({ permissionMode: 'plan' })
  })
  it('opens a Mistral Vibe terminal, its named policy in its own word', async () => {
    const h = setup(world())
    const options = (n: number): Record<string, unknown> =>
      (h.argsOf('sessions.start')[n] as { options: Record<string, unknown> }).options
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'vibe',
      permissionMode: 'smart-approve',
      effort: 'high',
      model: 'devstral-2'
    })
    expect(options(0)).toMatchObject({
      vibeMode: true,
      claudeMode: false,
      permissionMode: 'smart-approve',
      effort: 'high',
      model: 'devstral-2',
      dangerousMode: false
    })
    // A word Vibe does not know asks, never Vibe's own default.
    await run(h, 'openSession', { cwd: '/proj', mode: 'vibe', permissionMode: 'plan' })
    expect(options(1)).toMatchObject({ vibeMode: true, permissionMode: 'ask' })
    // The skip flag is its auto-approve, with no mode beside it.
    await run(h, 'openSession', {
      cwd: '/proj',
      mode: 'vibe',
      dangerous: true,
      permissionMode: 'ask'
    })
    expect(options(2)).toMatchObject({ vibeMode: true, dangerousMode: true })
    expect(options(2)).not.toHaveProperty('permissionMode')
    // No connection pool: an account is refused before anything starts.
    await expect(run(h, 'openSession', { cwd: '/p', mode: 'vibe', account: 'x' })).rejects.toThrow(
      'Mistral Vibe runs on the login inside the harness.'
    )
    expect(h.argsOf('sessions.start')).toHaveLength(3)
  })
  it('with no window to mount a pane, kicks the process at a plain size', async () => {
    const h = setup({ ...world(), windows: [] })
    await run(h, 'openSession', { cwd: '/p', mode: 'terminal' })
    expect(h.argsOf('sessions.resize')).toEqual([['new-1', 120, 30]])
  })
  it('a start the host refused is the error with the host’s words', async () => {
    const h = setup(world())
    h.impl['sessions.start'] = () => {
      throw Object.assign(new Error('no such directory'), { _tag: 'SessionStartFailed' })
    }
    await expect(run(h, 'openSession', { cwd: '/p' })).rejects.toThrow('no such directory')
    expect(h.argsOf('sidebar.placeSession')).toEqual([])
  })
})

describe('launching a pinned group', () => {
  const pin = (id: string, extra: Partial<PinnedBlueprint> = {}): PinnedBlueprint => ({
    id,
    name: id,
    cwd: '/root/proj',
    workspaceId: 'ws1',
    workspaceRoot: '/root',
    sessions: [
      {
        cwd: '/root/proj',
        name: 'Agent',
        claudeMode: true,
        antigravityMode: false,
        codexMode: false,
        dangerousMode: true,
        prompt: 'The project at @project_path under @root_path',
        rootSession: true,
        account: 'Second'
      },
      {
        cwd: '/root/proj',
        name: 'Shell',
        claudeMode: false,
        antigravityMode: false,
        codexMode: false,
        dangerousMode: false
      }
    ],
    terminals: [
      {
        command: 'npm run dev',
        commandMode: 'auto',
        color: 'green',
        serverUrl: 'http://x',
        groupView: true
      }
    ],
    ...extra
  })
  const world = (): Partial<World> => ({
    pins: [
      pin('Clave'),
      pin('Twin', { name: 'Same', workspaceId: 'ws1' }),
      pin('Twin2', { name: 'Same', workspaceId: 'ws2' })
    ],
    records: { caller: record('caller', { workspaceId: 'ws2' }) },
    sessions: [session('caller')]
  })
  it('uses a legacy caller cwd to choose between duplicate pinned names', async () => {
    const h = setup({
      ...world(),
      records: { caller: record('caller', { cwd: '/two/project' }) },
      windows: []
    })
    expect(await run(h, 'launchGroup', { group: 'Same' })).toMatchObject({ pinnedId: 'Twin2' })
  })
  it('resolves by id, by name in the caller’s workspace, and refuses what is unknown or ambiguous', async () => {
    const h = setup({ ...world(), windows: [] })
    expect(await run(h, 'launchGroup', { group: 'same' })).toMatchObject({ pinnedId: 'Twin2' })
    expect(await run(h, 'launchGroup', { group: 'Same', workspace: 'One' })).toMatchObject({
      pinnedId: 'Twin'
    })
    await expect(run(h, 'launchGroup', { group: 'nope' })).rejects.toThrow(
      'No pinned group "nope". Available: Clave, Same, Same'
    )
    // Two pins of one name in the window's own workspace, no caller: nobody to pick.
    h.w.pins.push(pin('Twin3', { name: 'Same', workspaceId: 'ws2' }))
    await expect(
      run(h, 'launchGroup', { group: 'Same' }, { callerSessionId: undefined, win: { id: 2 } })
    ).rejects.toThrow(
      'Pinned group "Same" is ambiguous across workspaces — pass the workspace parameter or an id. Candidates: One/Same (Twin), Two/Same (Twin2), Two/Same (Twin3)'
    )
  })
  it('asks the live window: running answers as such, hidden keeps the window, idle launches', async () => {
    const h = setup(world())
    h.requestView.mockResolvedValueOnce({ state: 'active-visible', groupId: 'live-g' })
    expect(await run(h, 'launchGroup', { group: 'Clave' })).toEqual({
      pinnedId: 'Clave',
      groupId: 'live-g',
      status: 'already-running'
    })
    expect(h.requestView).toHaveBeenCalledWith('wA', 'pinnedState', { pinnedId: 'Clave' }, 2000)
    h.requestView.mockResolvedValueOnce({ state: 'active-hidden', groupId: 'live-g' })
    expect(await run(h, 'launchGroup', { group: 'Clave' })).toBe(NOT_SERVED)
    h.requestView.mockRejectedValueOnce(new Error('timeout'))
    expect(await run(h, 'launchGroup', { group: 'Clave' })).toBe(NOT_SERVED)
    expect(h.argsOf('sessions.start')).toEqual([])
    h.requestView.mockResolvedValueOnce({ state: 'idle', groupId: null })
    expect(await run(h, 'launchGroup', { group: 'Clave' })).toEqual({
      pinnedId: 'Clave',
      groupId: 'g-new',
      status: 'launched'
    })
  })
  it('starts a pinned Vibe tab as Vibe, never as Claude', async () => {
    const vibeTab = {
      cwd: '/root/proj',
      name: 'Vibe',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      dangerousMode: false,
      vibeMode: true
    }
    const h = setup({
      ...world(),
      pins: [pin('V', { sessions: [vibeTab], terminals: [] })],
      windows: []
    })
    await run(h, 'launchGroup', { group: 'V' })
    const [started] = h.argsOf('sessions.start') as { options: Record<string, unknown> }[]
    expect(started.options).toMatchObject({ claudeMode: false, vibeMode: true })
  })
  it('starts every session as the file says (root, prompt tokens, account by label), names them, makes the group, tells the windows', async () => {
    const h = setup({ ...world(), windows: [] })
    const out = await run(h, 'launchGroup', { group: 'Clave' })
    expect(out).toEqual({ pinnedId: 'Clave', groupId: 'g-new', status: 'launched' })
    expect(h.argsOf('sessions.start')).toEqual([
      {
        cwd: '/root',
        windowKey: 'wA',
        options: {
          claudeMode: true,
          antigravityMode: false,
          codexMode: false,
          dangerousMode: true,
          initialPrompt: 'The project at proj under /root',
          claudeProfileId: 'acc-2',
          claudeProfileLabel: 'Second',
          workspaceId: 'ws1'
        }
      },
      {
        cwd: '/root/proj',
        windowKey: 'wA',
        options: {
          claudeMode: false,
          antigravityMode: false,
          codexMode: false,
          dangerousMode: false,
          workspaceId: 'ws1'
        }
      }
    ])
    expect(h.argsOf('sessions.rename')).toEqual([
      ['new-1', 'Agent'],
      ['new-2', 'Shell']
    ])
    const made = h.argsOf('sidebar.createGroup')[0] as {
      windowKey: string
      group: Record<string, unknown>
    }
    expect(made.windowKey).toBe('wA')
    expect(made.group).toMatchObject({
      name: 'Clave',
      sessionIds: ['new-1', 'new-2'],
      cwd: '/root/proj',
      prompt: 'The project at @project_path under @root_path',
      rootSession: true,
      // The pin the group came from, so pinning it later shows that pin.
      templateId: 'Clave',
      workspaceId: 'ws1',
      view: { url: 'http://x', title: 'Clave' }
    })
    const terminals = made.group.terminals as { id: string; command: string; sessionId: null }[]
    expect(terminals).toHaveLength(1)
    expect(terminals[0]).toMatchObject({ command: 'npm run dev', sessionId: null })
    expect((made.group.view as { terminalId: string }).terminalId).toBe(terminals[0].id)
    expect(h.argsOf('publish')).toEqual([
      [
        { _tag: 'pinned_group.launched', pinnedId: 'Clave', groupId: 'g-new', windowKey: 'wA' },
        'wA'
      ]
    ])
    // No window: the processes are kicked at a plain size.
    expect(h.argsOf('sessions.resize')).toEqual([
      ['new-1', 120, 30],
      ['new-2', 120, 30]
    ])
    // With no window to ask, this process remembers the launch while the group lives.
    h.w.layouts = [layout('wA', [group('g-new')])]
    expect(await run(h, 'launchGroup', { group: 'Clave' })).toEqual({
      pinnedId: 'Clave',
      groupId: 'g-new',
      status: 'already-running'
    })
  })
  it('an account the Mac does not know falls back to the Default and says so; no session at all is an error', async () => {
    const h = setup({ ...world(), windows: [] })
    h.w.pins[0].sessions[0].account = 'Nobody'
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'default', claudeProfileLabel: 'Default' }
    })
    expect(h.argsOf('notify')).toEqual([
      [
        'Clave',
        'Account "Nobody" is not set up on this Mac: "Agent" starts on the Default account.'
      ]
    ])
    resetServedLaunchesForTests()
    h.impl['sessions.start'] = () => {
      throw new Error('no dir')
    }
    await expect(run(h, 'launchGroup', { group: 'Twin' })).rejects.toThrow(
      'Launching "Same" spawned no sessions — check that its directories exist'
    )
    expect(h.argsOf('sidebar.createGroup')).toHaveLength(1)
  })
  it('a pinned session naming no account starts on the account its workspace names, and a label that no longer resolves refuses it, never the Default (PRDCT-6183)', async () => {
    const h = setup({ ...world(), windows: [], workspaceAccounts: { ws1: 'Build login' } })
    h.w.accounts.claude = [
      { id: 'default', label: 'Default', usable: true },
      { id: 'acc-2', label: 'Second', usable: true },
      { id: 'acc-build', label: 'Build login', usable: true }
    ]
    h.w.pins[0].sessions[0].account = undefined
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: {
        claudeProfileId: 'acc-build',
        claudeProfileLabel: 'Build login',
        workspaceId: 'ws1'
      }
    })
    resetServedLaunchesForTests()
    h.calls.length = 0
    h.w.workspaceAccounts.ws1 = 'Gone login'
    await run(h, 'launchGroup', { group: 'Clave' })
    // The Agent is refused; the shell beside it still starts.
    const started = h.argsOf('sessions.start') as { options: Record<string, unknown> }[]
    expect(started).toHaveLength(1)
    expect(started[0].options.claudeMode).toBe(false)
    expect(h.argsOf('notify')).toEqual([
      [
        'Clave',
        'The workspace "One" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
      ]
    ])
  })
  // PRDCT-6183, verifier F2: a pin saved with its workspace's label, once
  // that label is gone, is refused with the workspace's sentence, never
  // started on the Default.
  it("a pinned session's saved label that is gone, in a workspace naming an account, is refused with the workspace's sentence, never the Default", async () => {
    const h = setup({ ...world(), windows: [], workspaceAccounts: { ws1: 'Gone login' } })
    h.w.pins[0].sessions[0].account = 'Gone login'
    await run(h, 'launchGroup', { group: 'Clave' })
    const started = h.argsOf('sessions.start') as { options: Record<string, unknown> }[]
    expect(started.map((s) => [s.options.claudeMode, s.options.claudeProfileId ?? null])).toEqual([
      [false, null]
    ])
    expect(h.argsOf('notify')).toEqual([
      [
        'Clave',
        'The workspace "One" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
      ]
    ])
  })
  it("a pinned session's saved label that is gone, in a workspace whose account resolves, starts on that account", async () => {
    const h = setup({ ...world(), windows: [], workspaceAccounts: { ws1: 'Build login' } })
    h.w.accounts.claude = [
      { id: 'default', label: 'Default', usable: true },
      { id: 'acc-build', label: 'Build login', usable: true }
    ]
    h.w.pins[0].sessions[0].account = 'Old login'
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'acc-build', claudeProfileLabel: 'Build login' }
    })
    expect(h.argsOf('notify')).toEqual([])
  })
  it('with the recommendation on, a saved label is not read in a workspace naming an account, and is read elsewhere', async () => {
    const accounts = [
      { id: 'default', label: 'Default', usable: true },
      { id: 'acc-build', label: 'Build login', usable: true },
      { id: 'acc-2', label: 'Second', usable: true }
    ]
    const h = setup({ ...world(), windows: [], workspaceAccounts: { ws1: 'Build login' } })
    h.w.accounts.claude = accounts
    h.w.useRecommendedAccount = true
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'acc-build', claudeProfileLabel: 'Build login' }
    })
    // The recommendation off, the label named explicitly wins.
    resetServedLaunchesForTests()
    h.calls.length = 0
    h.w.useRecommendedAccount = false
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'acc-2', claudeProfileLabel: 'Second' }
    })
    // Outside such a workspace the tools road reads it as before, recommendation on.
    resetServedLaunchesForTests()
    const outside = setup({ ...world(), windows: [] })
    outside.w.accounts.claude = accounts
    outside.w.useRecommendedAccount = true
    await run(outside, 'launchGroup', { group: 'Clave' })
    expect(outside.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'acc-2', claudeProfileLabel: 'Second' }
    })
  })
  it("a pinned session saved with no account follows the workspace's account when it changes", async () => {
    const h = setup({ ...world(), windows: [], workspaceAccounts: { ws1: 'Build login' } })
    h.w.accounts.claude = [
      { id: 'default', label: 'Default', usable: true },
      { id: 'acc-build', label: 'Build login', usable: true },
      { id: 'acc-new', label: 'New login', usable: true }
    ]
    h.w.pins[0].sessions[0].account = undefined
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'acc-build' }
    })
    // `clave workspace add --account "New login"` changed the workspace's account.
    resetServedLaunchesForTests()
    h.calls.length = 0
    h.w.workspaceAccounts.ws1 = 'New login'
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'acc-new', claudeProfileLabel: 'New login' }
    })
  })
  it("judges a pinned session's account for the model its chat will start on", async () => {
    // A pinned session names no model: it starts on the one its family's
    // selected profile remembers, as the window's pinned groups judge it.
    const h = setup({ ...world(), windows: [] })
    const week = { kind: 'weekly_all', scope: null, usedPercentage: 40, severity: 'normal' }
    const fable = {
      kind: 'weekly_scoped',
      scope: 'Fable',
      usedPercentage: 100,
      severity: 'critical'
    }
    const open = { kind: 'weekly_all', scope: null, usedPercentage: 10, severity: 'normal' }
    h.w.accounts.claude = [
      {
        id: 'default',
        label: 'Default',
        usable: true,
        usage: { tightest: week, windows: [week, fable] }
      },
      { id: 'acc-2', label: 'Second', usable: true, usage: { tightest: open, windows: [open] } }
    ]
    h.w.selected.claude = 'default'
    h.w.pins[0].sessions[0].account = undefined
    h.w.launchModels = { 'claude@ws1': 'claude-fable-5-1' }
    await run(h, 'launchGroup', { group: 'Clave' })
    expect(h.argsOf('sessions.start')[0]).toMatchObject({
      options: { claudeProfileId: 'acc-2', workspaceId: 'ws1' }
    })
    expect(h.calls.filter(([n]) => n === 'launchModel')[0]?.[1]).toEqual([
      'claude',
      undefined,
      'ws1'
    ])
  })
})

describe('a chat read through the served tools answers its history as lines (PRDCT-4199)', () => {
  it('reads the recent history of an events session instead of a screen', async () => {
    const h = setup({
      layouts: [layout('wA', [])],
      sessions: [session('caller')],
      records: { caller: record('caller') },
      parents: {}
    })
    h.w.sessions.push(
      session('chat', { transport: 'events', provider: 'claude', state: 'working' })
    )
    h.w.records.chat = record('chat', { displayName: 'A chat' })
    h.w.parents.chat = 'caller'
    h.impl['sessions.history'] = (id: string, before: unknown, limit: number) => {
      void before
      void id
      return {
        items: [
          { event: { type: 'user_message', text: 'ship it' }, at: 1 },
          { event: { type: 'tool_call', id: 't', name: 'Bash', input: {} }, at: 2 },
          // A streamed answer, one event per delta (PRDCT-4666).
          { event: { type: 'assistant_text', delta: 'Shi', final: false }, at: 3 },
          { event: { type: 'assistant_text', delta: 'pped', final: false }, at: 4 },
          { event: { type: 'assistant_text', delta: '.', final: true }, at: 5 }
        ].slice(0, limit),
        before: null
      }
    }
    const out = (await run(h, 'readSession', { sessionId: 'chat', lines: 20 })) as Record<
      string,
      unknown
    >
    expect(out).toMatchObject({
      sessionId: 'chat',
      name: 'A chat',
      alive: true,
      agentState: 'working',
      lines: 3,
      text: 'You: ship it\nTool: Bash\nAgent: Shipped.'
    })
    // The raw events stay out of an agent's context (PRDCT-4666).
    expect(out).not.toHaveProperty('history')
    expect(h.argsOf('sessions.history')).toEqual([['chat', undefined, 200]])
    expect(h.argsOf('sessions.screen')).toEqual([])
  })

  // PRDCT-5166: the card the agent ended on, as lines in the text and as data.
  it('reads a chat whose agent ended on a status card: the lines without the block, the status as data', async () => {
    const h = setup({
      layouts: [layout('wA', [])],
      sessions: [session('caller')],
      records: { caller: record('caller') },
      parents: {}
    })
    h.w.sessions.push(session('chat', { transport: 'events', provider: 'claude', state: 'idle' }))
    h.w.records.chat = record('chat', { displayName: 'A chat' })
    h.impl['sessions.history'] = () => ({
      items: [
        { event: { type: 'user_message', text: 'ship it' }, at: 1 },
        {
          event: {
            type: 'assistant_text',
            delta:
              'Shipped.\n\n```clave-status\ndoing: the release\ndecide: tag it today? Yes.\nnext: nothing\n```',
            final: true
          },
          at: 2
        }
      ],
      before: null
    })
    const out = (await run(h, 'readSession', { sessionId: 'chat' })) as Record<string, unknown>
    expect(out.text).toBe(
      'You: ship it\nAgent: Shipped.\n  Doing: the release\n  To decide: tag it today? Yes.\n  Next: nothing'
    )
    expect(out.status).toEqual({
      doing: 'the release',
      where: null,
      decide: ['tag it today? Yes.'],
      next: null,
      needsYou: true,
      answered: false
    })
  })

  it('answers status null for a chat whose agent wrote none', async () => {
    const h = setup({
      layouts: [layout('wA', [])],
      sessions: [session('caller')],
      records: { caller: record('caller') },
      parents: {}
    })
    h.w.sessions.push(session('chat', { transport: 'events', provider: 'claude', state: 'idle' }))
    h.w.records.chat = record('chat')
    h.impl['sessions.history'] = () => ({
      items: [{ event: { type: 'assistant_text', delta: 'Plain.', final: true }, at: 1 }],
      before: null
    })
    const out = (await run(h, 'readSession', { sessionId: 'chat' })) as Record<string, unknown>
    expect(out).toHaveProperty('status', null)
  })
})

// PRDCT-5166: an open names the writing style its tab starts with; the spawn
// resolves it, and its refusal is the tool's error.
describe('clave_open_session with a writing style, served', () => {
  const world = (): Partial<World> => ({
    layouts: [layout('wA', [group('g1', { name: 'Build', workspaceId: 'ws1' })])],
    sessions: [session('caller')],
    records: { caller: record('caller', { workspaceId: 'ws1' }) }
  })
  const startOptions = (h: Harness): Record<string, unknown> =>
    (h.argsOf('sessions.start').at(-1) as { options: Record<string, unknown> }).options

  it('hands the style to the start untouched, and nothing when none is named', async () => {
    const h = setup(world())
    await run(h, 'openSession', { cwd: '/proj', mode: 'codex', style: 'Quiet' })
    expect(startOptions(h).writingStyle).toBe('Quiet')
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude', style: 'none' })
    expect(startOptions(h).writingStyle).toBe('none')
    await run(h, 'openSession', { cwd: '/proj', mode: 'claude' })
    expect(startOptions(h)).not.toHaveProperty('writingStyle')
  })

  it('refuses a style on a terminal before anything starts', async () => {
    const h = setup(world())
    await expect(
      run(h, 'openSession', { cwd: '/proj', mode: 'terminal', style: 'brief' })
    ).rejects.toThrow('The style argument applies to agent modes only (got mode "terminal")')
    expect(h.argsOf('sessions.start')).toEqual([])
  })

  it("says the spawn's refusal of an unknown style in its own words", async () => {
    const h = setup(world())
    const reason = 'Unknown writing style "loud". This machine has: none, brief, quiet.'
    h.impl['sessions.start'] = () => {
      throw Object.assign(new Error(reason), { _tag: 'SessionStartFailed' })
    }
    await expect(
      run(h, 'openSession', { cwd: '/proj', mode: 'claude', style: 'loud' })
    ).rejects.toThrow(reason)
  })
})

describe('a handover on the Mac’s served tools (PRDCT-5678)', () => {
  const NAME = 'Lane · Invoice export'
  /**
   * The caller is a Codex chat named "Lane · Invoice export", opened by a
   * coordinator, in group g1 of window wA with another tab and a helper nested
   * under it, the helper's own helper in window wB; main remembers it opened
   * the helper and a tab of a Clave server no record here names. The
   * server's fakes apply the real rules over the records and write what the
   * plan says.
   */
  function handoverWorld(): Harness {
    const h = setup({
      sessions: [
        session('coord'),
        session('caller', { provider: 'codex', cwd: '/lane' }),
        session('helper'),
        session('other'),
        session('far', { windowKey: 'wB' })
      ],
      records: {
        coord: record('coord', { workspaceId: 'ws2' }),
        caller: record('caller', {
          ...{ claudeMode: false, codexMode: true, cwd: '/lane', displayName: NAME },
          ...{ workspaceId: 'ws2', openedBy: 'coord', model: 'gpt-6.1-sol', effort: 'high' },
          ...{ launchProfileId: 'chat:codex:yolo', writingStyle: 'quiet', codexAccountId: 'spent' }
        }),
        helper: record('helper', { workspaceId: 'ws2', spawnedBy: 'caller', openedBy: 'caller' }),
        other: record('other', { workspaceId: 'ws2' }),
        far: record('far', { workspaceId: 'ws2', spawnedBy: 'helper' })
      },
      layouts: [layout('wA', [group('g1', { sessionIds: ['caller', 'other', 'helper'] })])],
      parents: { caller: 'coord', helper: 'caller', 'server-tab': 'caller' }
    })
    const rules = (): HandoverRecord[] =>
      h.w.sessions.map((s) => {
        const r = h.w.records[s.id]
        return {
          id: s.id,
          name: r?.displayName ?? s.title,
          under: r?.spawnedBy ?? null,
          openedBy: r?.openedBy ?? null,
          workspaceId: r?.workspaceId ?? null,
          windowKey: s.windowKey,
          work: r?.work ?? null
        }
      })
    const refused = (err: unknown): never => {
      if (err instanceof HandoverSessionUnknown)
        throw Object.assign(new Error(err.message), { _tag: 'SessionNotFound', id: err.id })
      throw Object.assign(new Error((err as Error).message), {
        _tag: 'HandoverRefused',
        message: (err as Error).message
      })
    }
    const start = h.impl['sessions.start'] as (i: {
      cwd: string
      windowKey?: string
      options?: Record<string, unknown>
    }) => { id: string }
    h.impl['sessions.start'] = (i: {
      cwd: string
      windowKey?: string
      options?: Record<string, unknown>
    }) => {
      const info = start(i)
      const o = i.options ?? {}
      h.w.records[info.id] = record(info.id, {
        cwd: i.cwd,
        displayName: '',
        ...(typeof o.workspaceId === 'string' ? { workspaceId: o.workspaceId } : {}),
        ...(typeof o.spawnedBy === 'string' ? { spawnedBy: o.spawnedBy } : {}),
        ...(typeof o.openedBy === 'string' ? { openedBy: o.openedBy } : {})
      })
      return info
    }
    // The launch as the host reads it, off the same record (step 17).
    h.impl['sessions.previewHandOver'] = (from: string) => {
      try {
        return {
          ...handoverPreview(rules(), from),
          launch: handoverLaunch(
            h.w.records[from],
            h.w.sessions.find((s) => s.id === from)
          )
        }
      } catch (err) {
        return refused(err)
      }
    }
    h.impl['sessions.handOver'] = (from: string, to: string, options: { name?: string }) => {
      let plan: HandoverPlan
      try {
        plan = handoverPlan(rules(), from, to, options, 1_000)
      } catch (err) {
        return refused(err)
      }
      const write = (id: string, over: Partial<SessionRecord>): void => {
        h.w.records[id] = { ...h.w.records[id], ...over }
      }
      for (const r of plan.renamed) write(r.id, { displayName: r.name })
      for (const n of plan.nested) write(n.id, { spawnedBy: n.under ?? undefined })
      for (const o of plan.openers) write(o.id, { openedBy: o.openedBy ?? undefined })
      return plan
    }
    return h
  }
  const startOptions = (h: Harness): Record<string, unknown> =>
    (h.argsOf('sessions.start').at(-1) as { options: Record<string, unknown> }).options
  const rowsOf = (h: Harness): readonly string[] =>
    h.w.layouts.find((l) => l.windowKey === 'wA')?.groups.find((g) => g.id === 'g1')?.sessionIds ??
    []

  it('opens the successor in the tab’s place, folds the tab under it and re-points the openers', async () => {
    const h = handoverWorld()
    const opened = await run(h, 'openSession', { handover: 'mine', name: 'Lane · Billing' })
    expect(opened).toEqual({
      sessionId: 'new-1',
      groupId: 'g1',
      handover: {
        from: 'caller',
        name: 'Lane · Billing',
        kind: 'fold',
        changed: true,
        renamed: [
          { sessionId: 'caller', name: '(1/2) Lane · Billing' },
          { sessionId: 'new-1', name: 'Lane · Billing' }
        ],
        nested: ['helper', 'caller'],
        parentId: 'coord'
      }
    })
    // The name is the handover's: the open itself renames nothing.
    expect(h.argsOf('sessions.rename')).toEqual([])
    expect(h.argsOf('sessions.handOver')).toEqual([['caller', 'new-1', { name: 'Lane · Billing' }]])
    // It starts in the tab's window and workspace, answering the tab's
    // opener, never the caller, and nested nowhere since the tab was not.
    const start = h.argsOf('sessions.start')[0] as { windowKey: string }
    expect(start.windowKey).toBe('wA')
    expect(startOptions(h).openedBy).toBe('coord')
    expect(startOptions(h)).not.toHaveProperty('spawnedBy')
    expect(startOptions(h).workspaceId).toBe('ws2')
    expect(rowsOf(h)).toEqual(['new-1', 'caller', 'helper', 'other'])
    // Main's memory: the successor answers the coordinator, the helper and
    // the server's tab main alone knows answer the successor; the tab taken
    // over from keeps its own opener.
    expect(h.w.parents).toEqual({
      caller: 'coord',
      helper: 'new-1',
      'server-tab': 'new-1',
      'new-1': 'coord'
    })
  })

  it('inherits the tab’s folder and launch where the call says nothing, never its connection', async () => {
    const h = handoverWorld()
    await run(h, 'openSession', { handover: 'caller' })
    expect((h.argsOf('sessions.start')[0] as { cwd: string }).cwd).toBe('/lane')
    expect(startOptions(h)).toMatchObject({
      codexMode: true,
      model: 'gpt-6.1-sol',
      launchProfileId: 'chat:codex:yolo',
      effort: 'high',
      writingStyle: 'quiet'
    })
    expect(startOptions(h).codexAccountId).not.toBe('spent')
    // The call's own win; on another harness the Codex values stay behind.
    const other = handoverWorld()
    await run(other, 'openSession', { handover: 'caller', mode: 'claude', effort: 'low' })
    expect(startOptions(other)).toMatchObject({
      claudeMode: true,
      codexMode: false,
      effort: 'low',
      writingStyle: 'quiet'
    })
    expect(startOptions(other).model).toBeUndefined()
    expect(startOptions(other).launchProfileId).not.toBe('chat:codex:yolo')
  })

  it('starts the successor on the launch the preview read, the one the tab was RUNNING on', async () => {
    // The host read it off the record: a Claude chat launched with the skip
    // flag, which the person then left for plan, at an effort.
    const planned = (): Harness => {
      const h = handoverWorld()
      const preview = h.impl['sessions.previewHandOver'] as (from: string) => object
      h.impl['sessions.previewHandOver'] = (from: string) => ({
        ...preview(from),
        launch: {
          cwd: '/lane',
          mode: 'claude',
          model: 'claude-opus-5-5',
          dangerous: false,
          permissionMode: 'plan',
          allowDangerous: true,
          effort: 'high'
        }
      })
      return h
    }
    const h = planned()
    await run(h, 'openSession', { handover: 'mine' })
    // The mode the person chose, and the way back a Resume would keep open.
    expect(startOptions(h)).toMatchObject({
      claudeMode: true,
      codexMode: false,
      model: 'claude-opus-5-5',
      dangerousMode: false,
      permissionMode: 'plan',
      allowDangerous: true,
      effort: 'high'
    })
    // A call naming its own mode takes neither the tab's mode nor its way back.
    const own = planned()
    await run(own, 'openSession', { handover: 'mine', permissionMode: 'acceptEdits' })
    expect(startOptions(own)).toMatchObject({ permissionMode: 'acceptEdits' })
    expect(startOptions(own)).not.toHaveProperty('allowDangerous')
  })

  it('reads the launch off the record as the preview does, from a server that sends none', async () => {
    // The Mac's own server released before the preview carried it: main
    // reads the same record with the host's own function, so the successor
    // starts the same.
    const withLaunch = handoverWorld()
    await run(withLaunch, 'openSession', { handover: 'mine' })
    const without = handoverWorld()
    const preview = without.impl['sessions.previewHandOver'] as (from: string) => {
      launch?: unknown
    }
    without.impl['sessions.previewHandOver'] = (from: string) => {
      const older = { ...preview(from) }
      delete older.launch
      return older
    }
    await run(without, 'openSession', { handover: 'mine' })
    expect(startOptions(without)).toEqual(startOptions(withLaunch))
    expect(startOptions(without)).toMatchObject({ codexMode: true, effort: 'high' })
  })

  it('refuses attachToParent, groupId, resume and the rule’s refusal, starting nothing', async () => {
    const h = handoverWorld()
    await expect(run(h, 'openSession', { handover: 'mine', attachToParent: true })).rejects.toThrow(
      'handover and attachToParent: true do not go together'
    )
    await expect(run(h, 'openSession', { handover: 'mine', groupId: 'g1' })).rejects.toThrow(
      'handover and groupId do not go together'
    )
    await expect(
      run(h, 'openSession', { handover: 'mine', resumeSessionId: 'abc' })
    ).rejects.toThrow('handover and resume do not go together')
    await expect(run(h, 'openSession', { handover: 'mine', workspace: 'ws2' })).rejects.toThrow(
      'handover and workspace do not go together: the successor starts in the workspace of the tab it takes over from'
    )
    await expect(run(h, 'openSession', { handover: 'ghost' })).rejects.toThrow(
      'No session with id "ghost"'
    )
    // The helper sits under a tab named otherwise: the rule's side refuses.
    h.w.records.helper = { ...h.w.records.helper, displayName: `(1/2) ${NAME}` }
    await expect(run(h, 'openSession', { handover: 'helper' })).rejects.toThrow(
      `That tab already handed over: "${NAME}" (caller) holds its role now. Hand over from that tab`
    )
    expect(h.argsOf('sessions.start')).toEqual([])
  })

  it('names the open tab when the handover itself fails after the start', async () => {
    const h = handoverWorld()
    h.impl['sessions.handOver'] = () => {
      throw Object.assign(new Error('x'), {
        _tag: 'HandoverRefused',
        message: 'The session new-1 keeps no record, so the handover cannot be kept'
      })
    }
    expect(await run(h, 'openSession', { handover: 'mine' })).toEqual({
      sessionId: 'new-1',
      groupId: null,
      warnings: [
        'The tab is open but the handover was not made: The session new-1 keeps no record, so the handover cannot be kept. Make it with clave_hand_over.'
      ]
    })
  })

  it('clave_hand_over reads to: "mine" as the caller’s own tab, a successor making sure of its fold', async () => {
    const h = handoverWorld()
    const answer = (await run(h, 'handOver', { sessionId: 'other', to: 'mine' })) as {
      to: string
      handover: { from: string; kind: string }
    }
    expect(answer.to).toBe('caller')
    expect(answer.handover).toMatchObject({ from: 'other', kind: 'fold' })
    expect(h.w.records.other.spawnedBy).toBe('caller')
  })

  it('clave_hand_over folds a plain tab at once, the subject named by sessionId', async () => {
    const h = handoverWorld()
    const answer = await run(h, 'handOver', { sessionId: 'helper', to: 'other' })
    expect(answer).toEqual({
      sessionId: 'helper',
      to: 'other',
      groupId: 'g1',
      handover: {
        from: 'helper',
        name: 'name-helper',
        kind: 'fold',
        changed: true,
        renamed: [
          { sessionId: 'helper', name: '(1/2) name-helper' },
          { sessionId: 'other', name: 'name-helper' }
        ],
        nested: ['other', 'far', 'helper'],
        parentId: 'caller'
      }
    })
    expect(h.w.records.other.spawnedBy).toBe('caller')
    expect(h.w.records.far.spawnedBy).toBe('other')
    expect(h.w.records.helper.spawnedBy).toBe('other')
    expect(h.w.parents.other).toBe('caller')
    // The tab nested from the other window stays in that window.
    expect(rowsOf(h)).toEqual(['caller', 'other', 'helper'])
  })

  it('places a successor that existed before with the tabs nested under it', async () => {
    const h = handoverWorld()
    h.w.sessions.push(session('aide'))
    h.w.records.aide = record('aide', { workspaceId: 'ws2', spawnedBy: 'other' })
    h.w.layouts = [
      layout('wA', [group('g1', { sessionIds: ['aide', 'caller', 'helper', 'other'] })])
    ]
    await run(h, 'handOver', { sessionId: 'helper', to: 'other' })
    expect(rowsOf(h)).toEqual(['caller', 'other', 'helper', 'aide'])
  })

  it('starts a nested tab’s successor nested where it sat, in its window, from any window', async () => {
    const h = handoverWorld()
    // Its workspace is the helper's own, never the caller's.
    h.w.records.helper = { ...h.w.records.helper, workspaceId: 'ws1' }
    await run(h, 'openSession', { handover: 'helper' }, { win: { id: 2 } })
    expect((h.argsOf('sessions.start')[0] as { windowKey: string }).windowKey).toBe('wA')
    expect(startOptions(h)).toMatchObject({
      spawnedBy: 'caller',
      openedBy: 'caller',
      workspaceId: 'ws1'
    })
    expect(rowsOf(h)).toEqual(['caller', 'other', 'new-1', 'helper'])
  })

  it('decides the successor’s view once its launch is inherited', async () => {
    // A chat tab's successor is the chat its profile opens, whatever the
    // person's launcher says.
    const chat = handoverWorld()
    const terminalLauncher = (h: Harness): Partial<ServedContext> => ({
      shell: { ...h.ctx().shell, interactionMode: () => 'terminal' }
    })
    await run(chat, 'openSession', { handover: 'mine' }, terminalLauncher(chat))
    expect(startOptions(chat).launchProfileId).toBe('chat:codex:yolo')
    // A tab whose record names no profile: its successor opens the way the
    // person's launcher does, a chat here, a terminal there.
    for (const [mode, profile] of [
      ['chat', 'codex-chat'],
      ['terminal', undefined]
    ] as const) {
      const h = handoverWorld()
      h.w.records.caller = { ...h.w.records.caller, launchProfileId: undefined }
      await run(
        h,
        'openSession',
        { handover: 'mine' },
        { shell: { ...h.ctx().shell, interactionMode: () => mode } }
      )
      expect(startOptions(h).launchProfileId).toBe(profile)
    }
  })

  it('starts the successor in the workspace the rule reads for the tab, none for none', async () => {
    // The rule reads a record with no workspace as its folder's; one under
    // no root as none, and the successor then starts in none, never the
    // caller's window's or record's.
    for (const workspaceId of ['ws1', null]) {
      const h = handoverWorld()
      const preview = h.impl['sessions.previewHandOver'] as (from: string) => object
      h.impl['sessions.previewHandOver'] = (from: string) => ({ ...preview(from), workspaceId })
      await run(h, 'openSession', { handover: 'mine' })
      if (workspaceId) expect(startOptions(h).workspaceId).toBe(workspaceId)
      else expect(startOptions(h)).not.toHaveProperty('workspaceId')
    }
  })

  it('stores the chain in rank order once a second handover answers', async () => {
    const h = handoverWorld()
    await run(h, 'openSession', { handover: 'mine', name: 'Lane · Billing' })
    await run(h, 'openSession', { handover: 'new-1' })
    expect(h.w.records.caller?.displayName).toBe('(1/3) Lane · Billing')
    expect(h.w.records['new-1']?.displayName).toBe('(2/3) Lane · Billing')
    // The layout the window store holds when the call answers: the newest,
    // then (1/3), then (2/3), then what sat under the chain.
    expect(rowsOf(h)).toEqual(['new-2', 'caller', 'new-1', 'helper', 'other'])
  })

  it('places the rows in the window that holds the tab, whatever window the call came from', async () => {
    const h = handoverWorld()
    await run(h, 'handOver', { sessionId: 'caller', to: 'other' }, { win: { id: 2 } })
    expect(rowsOf(h)).toEqual(['other', 'caller', 'helper'])
    expect(h.w.layouts.find((l) => l.windowKey === 'wB')).toBeUndefined()
  })

  it('opens a role’s successor right after the holder, nothing folded', async () => {
    const h = handoverWorld()
    // The work rules read the holder and its successor by their session ids,
    // UUIDs: the holder is a lead of a lane, between the caller and the rest.
    const LEAD = '11111111-1111-4111-8111-111111111111'
    const NEXT = '22222222-2222-4222-8222-222222222222'
    h.w.sessions.push(session(LEAD))
    h.w.records[LEAD] = record(LEAD, {
      workspaceId: 'ws2',
      work: {
        unit: 'lane-invoice',
        kind: 'lane',
        label: 'Invoice export',
        role: 'lead',
        standing: 'current',
        joinedAt: 1,
        since: 1
      }
    })
    h.w.layouts = [layout('wA', [group('g1', { sessionIds: ['caller', LEAD, 'other'] })])]
    const start = h.impl['sessions.start'] as (i: unknown) => { id: string }
    h.impl['sessions.start'] = (i: unknown) => {
      const info = start(i)
      const s = h.w.sessions.find((x) => x.id === info.id)!
      h.w.sessions = [...h.w.sessions.filter((x) => x !== s), { ...s, id: NEXT }]
      h.w.records[NEXT] = { ...h.w.records[info.id], id: NEXT }
      delete h.w.records[info.id]
      return { ...info, id: NEXT }
    }
    const opened = (await run(h, 'openSession', { handover: LEAD })) as {
      handover: { kind: string }
    }
    expect(opened.handover.kind).toBe('role')
    expect(rowsOf(h)).toEqual(['caller', LEAD, NEXT, 'other'])
  })

  it('forgets the successor’s opener when the tab it takes over from had none', async () => {
    const h = handoverWorld()
    h.w.parents.helper = 'caller'
    await run(h, 'handOver', { sessionId: 'other', to: 'helper' })
    expect(h.w.records.helper.openedBy).toBeUndefined()
    expect(h.w.parents).not.toHaveProperty('helper')
  })

  it('gives the successor the opener main remembers for the tab when only that memory linked them', async () => {
    const h = handoverWorld()
    h.w.parents.coord = 'other'
    h.w.parents.other = 'lead'
    await run(h, 'handOver', { sessionId: 'other', to: 'coord' })
    expect(h.w.records.coord.openedBy).toBeUndefined()
    expect(h.w.parents.coord).toBe('lead')
    const bare = handoverWorld()
    bare.w.parents.coord = 'other'
    await run(bare, 'handOver', { sessionId: 'other', to: 'coord' })
    expect(bare.w.parents).not.toHaveProperty('coord')
  })

  it('leaves main’s memory as it is when the handover was already made', async () => {
    const h = handoverWorld()
    await run(h, 'openSession', { handover: 'mine' })
    h.w.parents['opened-since'] = 'caller'
    const again = (await run(h, 'handOver', { sessionId: 'caller', to: 'new-1' })) as {
      handover: { changed: boolean }
    }
    expect(again.handover.changed).toBe(false)
    expect(h.w.parents['opened-since']).toBe('caller')
  })

  it('moves no row when the handover was already made, and still says the group', async () => {
    const h = handoverWorld()
    await run(h, 'openSession', { handover: 'mine' })
    const rows = rowsOf(h)
    const moves = h.argsOf('sidebar.moveItems').length
    const again = (await run(h, 'handOver', { sessionId: 'caller', to: 'new-1' })) as {
      groupId: string | null
      handover: { changed: boolean }
    }
    expect(again.handover.changed).toBe(false)
    expect(again.groupId).toBe('g1')
    expect(h.argsOf('sidebar.moveItems')).toHaveLength(moves)
    expect(rowsOf(h)).toEqual(rows)
  })
})
