import { describe, expect, it, vi } from 'vitest'
import type { ClaveApiClient } from '@clave/client'
import type { GroupTerminal, LayoutSnapshot, SidebarGroup } from '@clave/contract/sidebar'
import type { Session } from '@clave/contract/sessions'
import type { SessionRecord } from '../sessions/adapters/pty-backend'
import type { TabClosedCapturePayload } from '../exchange-capture/types'
import {
  NOT_SERVED,
  resolveGroupRef,
  serveCommand,
  type ServedContext,
  type ServedShell,
  type ToolWindow
} from './served-tools'

vi.mock('./roads', () => ({ noteRoad: vi.fn() }))
import { noteRoad } from './roads'
import type { ServedPoolAccount } from './served-core'
import { accountForLaunch } from './served-accounts'
import { HARNESSES } from '../../shared/harness'
import type { LaunchProfile } from '../../shared/agent-launch'
import { suggestedConnection, type LaunchOptions } from '../../shared/launch-options'
import type {
  CatalogModelView,
  ModelsCatalogView
} from '@clave/contract/settings/models-catalog-view'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
import { setWritingStylesSource } from '../writing-styles/source'
import { BUILT_IN_STYLES } from '../../shared/writing-styles'

const group = (id: string, extra: Partial<SidebarGroup> = {}): SidebarGroup => ({
  ...{ id, name: id, sessionIds: [], collapsed: false, cwd: null, terminals: [] },
  ...extra
})
const layout = (windowKey: string, groups: SidebarGroup[]): LayoutSnapshot => ({
  ...{ windowKey, revision: 0, groups, displayOrder: groups.map((g) => g.id) }
})
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  ...{ id, provider: '*', transport: 'pty', cwd: '/work', windowKey: 'wA', state: 'idle' },
  ...{ createdAt: 0, adapterId: 'pty', title: `title-${id}` },
  ...extra
})
const NO_MODE = { claudeMode: false, antigravityMode: false, codexMode: false, piMode: false }
const record = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  ...{ id, cwd: '/work', folderName: 'work', ...NO_MODE },
  ...{ claudeAgentsMode: false, dangerousMode: false },
  ...extra
})
const terminal = (id: string, serverUrl: string): GroupTerminal => ({
  ...{ id, command: 'dev', commandMode: 'auto', color: 'green', serverUrl, sessionId: null }
})

interface World {
  layouts: LayoutSnapshot[]
  sessions: Session[]
  records: Record<string, SessionRecord>
}
type Impl = (input: never) => unknown
/** `calls`: every client and shell call in order, `[name, first argument]`. */
interface Harness {
  calls: [string, unknown][]
  argsOf: (name: string) => unknown[]
  impl: Record<string, Impl>
  captured: TabClosedCapturePayload[]
  windows: Record<string, ToolWindow>
  requestView: ReturnType<typeof vi.fn>
  ctx: (over?: Partial<ServedContext>) => ServedContext
}

function setup(partial: Partial<World> = {}): Harness {
  const w: World = { layouts: [], sessions: [], records: {}, ...partial }
  const windows: Record<string, ToolWindow> = { wA: { id: 1 }, wB: { id: 2 } }
  const calls: [string, unknown][] = []
  const captured: TabClosedCapturePayload[] = []
  const snap = (key: string): LayoutSnapshot =>
    w.layouts.find((l) => l.windowKey === key) ?? layout(key, [])
  const get = (id: string): Session => {
    const s = w.sessions.find((x) => x.id === id)
    if (!s) throw Object.assign(new Error('nf'), { _tag: 'SessionNotFound', id })
    return s
  }
  let polls = 0
  const impl: Record<string, Impl> = {
    'sidebar.getLayout': (key: string) => snap(key),
    'sidebar.listLayouts': () => w.layouts,
    'sidebar.createGroup': (i: { group: Partial<SidebarGroup> }) => ({
      group: group('g-new', i.group)
    }),
    'sidebar.addTerminal': (i: { terminal: unknown }) => ({ terminal: i.terminal }),
    'sidebar.moveSessions': (i: { sessionIds: string[] }) => ({ moved: i.sessionIds, refused: [] }),
    'sessions.list': () => w.sessions,
    'sessions.get': get,
    'sessions.stop': (id: string) => void get(id),
    'sessions.start': () => ({ id: 'new-s' })
  }
  const recorder = (ns: string): unknown =>
    new Proxy(
      {},
      {
        get:
          (_t, method: string) =>
          async (...args: unknown[]): Promise<unknown> => {
            // One argument is recorded as itself, several as the list.
            calls.push([`${ns}.${method}`, args.length === 1 ? args[0] : args])
            return impl[`${ns}.${method}`]?.(...(args as [never]))
          }
      }
    )
  const api = { sidebar: recorder('sidebar'), sessions: recorder('sessions') } as ClaveApiClient
  const note = (name: string, arg?: unknown): void => void calls.push([name, arg])
  const shell: ServedShell = {
    keyOf: (win) => Object.keys(windows).find((k) => windows[k].id === win.id) ?? null,
    windowByKey: (key) => windows[key] ?? null,
    liveWindows: () => Object.values(windows),
    workspaceOfWindow: (id) => (id === 1 ? 'ws1' : 'ws2'),
    workspaces: () => [
      { id: 'ws1', name: 'One', rootDir: '/one' },
      { id: 'ws2', name: 'Two', rootDir: '/two' }
    ],
    resolveWorkspaceId: (ref) => ({ ws1: 'ws1', One: 'ws1', ws2: 'ws2', Two: 'ws2' })[ref] ?? null,
    record: (id) => w.records[id],
    servingSessionsOf: (owner) => (owner === 's1' ? ['srv'] : []),
    accountOf: () => null,
    statKind: async (p) => (p === '/ok/page.html' ? 'file' : null),
    startPty: (id, cols, rows) => note('startPty', [id, cols, rows]),
    awaitRehomed: async (ids) => note('awaitRehomed', ids),
    captureTabClosed: (payload) => void captured.push(payload),
    windowsListing: () => [{ id: 1 }],
    mintTerminalId: () => 'term-1',
    sleep: async () => {
      note('sleep')
      if (++polls === 2) w.sessions = w.sessions.map((s) => ({ ...s, state: 'ended' as const }))
    },
    // Wave 4's facts: nothing here reads them, the session tools' own test does.
    accounts: () => [],
    selectedAccountId: () => undefined,
    switchMode: () => 'propose',
    launchProfiles: () => [],
    chatDefault: () => undefined,
    pins: () => [],
    parentOf: () => null,
    setParent: (child, parent) => note('setParent', [child, parent]),
    forgetParent: (child) => note('forgetParent', child),
    childrenOf: () => [],
    captureMessage: (payload) => note('captureMessage', payload),
    captureTabSpawn: (payload) => note('captureTabSpawn', payload),
    publish: (event, windowKey) => note('publish', [event, windowKey]),
    notify: (title, body) => note('notify', [title, body])
  }
  const requestView = vi.fn(async () => ({ pinnedGroups: [{ id: 'p1' }], focusedSessionId: 'f1' }))
  return {
    calls,
    argsOf: (name) => calls.filter(([n]) => n === name).map(([, a]) => a),
    impl,
    captured,
    windows,
    requestView,
    ctx: (over = {}) => ({
      api,
      shell,
      win: windows.wA,
      callerSessionId: 'caller',
      requestView: requestView as ServedContext['requestView'],
      ...over
    })
  }
}

describe('serveCommand', () => {
  it('attached, the wave 3 tools keep the window and the wave 4 tools are served', async () => {
    const h = setup({ sessions: [session('s1')] })
    expect(await serveCommand('createGroup', { name: 'x' }, h.ctx({ attached: true }))).toBe(
      NOT_SERVED
    )
    expect(
      await serveCommand(
        'rename',
        { target: 'group', id: 'g', name: 'x' },
        h.ctx({ attached: true })
      )
    ).toBe(NOT_SERVED)
    expect(h.calls).toEqual([])
    expect(
      await serveCommand(
        'rename',
        { target: 'session', id: 's1', name: 'N' },
        h.ctx({ attached: true })
      )
    ).toEqual({ renamed: 's1', name: 'N' })
    expect(h.argsOf('sessions.rename')).toEqual([['s1', 'N']])
  })

  it('createGroup stamps the caller workspace and answers the renderer shape', async () => {
    const h = setup({ records: { caller: record('caller', { workspaceId: 'ws2' }) } })
    const out = await serveCommand('createGroup', { name: 'Build', prompt: 'go' }, h.ctx())
    expect(h.argsOf('sidebar.createGroup')).toEqual([
      { windowKey: 'wA', group: { name: 'Build', prompt: 'go', workspaceId: 'ws2' } }
    ])
    expect(out).toEqual({ groupId: 'g-new', name: 'Build', workspaceId: 'ws2', prompt: 'go' })
    await expect(serveCommand('createGroup', {}, h.ctx({ win: null }))).rejects.toThrow(
      'Clave window not available'
    )
    await expect(
      serveCommand('createGroup', { name: 'x', workspace: 'No' }, h.ctx())
    ).rejects.toThrow('No workspace "No". Available: One, Two')
  })

  it('rename finds a group in another window; a session rename is served too (wave 4)', async () => {
    const h = setup({ layouts: [layout('wA', []), layout('wB', [group('g2')])] })
    const out = await serveCommand('rename', { target: 'group', id: 'g2', name: 'N' }, h.ctx())
    expect(out).toEqual({ renamed: 'g2', name: 'N' })
    expect(h.argsOf('sidebar.renameGroup')).toEqual([{ windowKey: 'wB', groupId: 'g2', name: 'N' }])
    await expect(
      serveCommand('rename', { target: 'group', id: 'zz', name: 'N' }, h.ctx())
    ).rejects.toThrow('No group with id "zz"')
    const asSession = await serveCommand(
      'rename',
      { target: 'session', id: 's', name: 'N' },
      h.ctx()
    )
    expect(asSession).toEqual({ renamed: 's', name: 'N' })
    expect(h.argsOf('sessions.rename')).toEqual([['s', 'N']])
  })

  it('setGroupView checks the url and marks only the terminal serving it', async () => {
    const terminals = [terminal('t1', 'http://x'), terminal('t2', 'http://y')]
    const h = setup({ layouts: [layout('wA', [group('g', { terminals })])] })
    const view = (p: Record<string, unknown>): Promise<unknown> =>
      serveCommand('setGroupView', { groupId: 'g', ...p }, h.ctx())
    await expect(view({ url: '/a/b.txt' })).rejects.toThrow(
      'A file view must be an .html/.htm file (or pass an http(s) URL)'
    )
    await expect(view({ url: '/no/page.html' })).rejects.toThrow('No file at "/no/page.html"')
    await expect(view({ url: 'ftp://x' })).rejects.toThrow(
      'url must be an http(s) URL or an absolute .html file path'
    )
    await expect(view({ url: 'http://x', terminalId: 'no' })).rejects.toThrow(
      'Group has no terminal "no"'
    )
    expect(await view({ url: ' /ok/page.html ' })).toEqual({
      groupId: 'g',
      view: { url: '/ok/page.html', title: undefined, terminalId: null }
    })
    await view({ url: 'http://x', terminalId: 't2' })
    expect(h.argsOf('sidebar.updateTerminal')).toEqual([])
    await view({ url: 'http://x', terminalId: 't1', title: 'T' })
    expect(h.argsOf('sidebar.setGroupView').at(-1)).toEqual({
      windowKey: 'wA',
      groupId: 'g',
      view: { url: 'http://x', title: 'T', terminalId: 't1' }
    })
    expect(h.argsOf('sidebar.updateTerminal')).toEqual([
      { windowKey: 'wA', groupId: 'g', terminalId: 't1', patch: { groupView: true } }
    ])
    expect(await view({ url: null })).toEqual({ groupId: 'g', view: null })
  })

  it('setGroupView carries the ports a localhost page names, and refuses them elsewhere (PRDCT-4500)', async () => {
    const h = setup({ layouts: [layout('wA', [group('g')])] })
    const view = (p: Record<string, unknown>): Promise<unknown> =>
      serveCommand('setGroupView', { groupId: 'g', ...p }, h.ctx())
    expect(await view({ url: 'http://localhost:3000', ports: [4000, 3000, 4000] })).toEqual({
      groupId: 'g',
      view: { url: 'http://localhost:3000', title: undefined, terminalId: null, ports: [4000] }
    })
    expect(h.argsOf('sidebar.setGroupView').at(-1)).toEqual({
      windowKey: 'wA',
      groupId: 'g',
      view: { url: 'http://localhost:3000', terminalId: null, ports: [4000] }
    })
    const before = h.argsOf('sidebar.setGroupView').length
    await expect(view({ url: 'https://docs.example.test', ports: [4000] })).rejects.toThrow(
      "ports applies to a page on this server's own localhost."
    )
    await expect(view({ url: 'http://localhost:3000', ports: 'many' })).rejects.toThrow(
      'ports must be a list'
    )
    expect(h.argsOf('sidebar.setGroupView')).toHaveLength(before)
  })

  describe('moveSession', () => {
    const world = (): Partial<World> => ({
      layouts: [
        layout('wA', [
          group('g1', { name: 'Build', workspaceId: 'ws1' }),
          group('g2', { workspaceId: 'ws2' })
        ]),
        layout('wB', [group('g3', { name: 'Far', workspaceId: 'ws2' })])
      ],
      sessions: [session('s1')],
      records: { s1: record('s1', { workspaceId: 'ws1' }) }
    })
    const move = (h: Harness, p: Record<string, unknown>, over = {}): Promise<unknown> =>
      serveCommand('moveSession', p, h.ctx(over))

    it('moves to root and into a group by name', async () => {
      const h = setup(world())
      const s1 = { sessionId: 's1' }
      expect(await move(h, { ...s1, groupId: 'root' })).toEqual({ ...s1, groupId: null })
      expect(await move(h, { ...s1, groupId: 'Build' })).toEqual({ ...s1, groupId: 'g1' })
      expect(h.argsOf('sidebar.moveItems')).toEqual([
        { windowKey: 'wA', itemIds: ['s1'], targetId: null, position: 'after' },
        { windowKey: 'wA', itemIds: ['s1'], targetId: 'g1', position: 'inside' }
      ])
      await expect(move(h, { sessionId: 'zz', groupId: 'root' })).rejects.toThrow(
        'No session with id "zz"'
      )
    })

    it('takes the tabs nested under the tab along, those its window holds only (PRDCT-5484)', async () => {
      // s1 stands at the top level with a tab nested under it, nested again
      // under that one; a tab of the other window is nested under s1 too.
      const h = setup({
        layouts: [
          {
            ...layout('wA', [group('g1', { name: 'Build', workspaceId: 'ws1' })]),
            displayOrder: ['g1', 's1', 'kid', 'other', 'grandkid']
          },
          { ...layout('wB', []), displayOrder: ['far-kid'] }
        ],
        sessions: ['s1', 'kid', 'grandkid', 'other', 'far-kid'].map((id) => session(id)),
        records: {
          s1: record('s1', { workspaceId: 'ws1' }),
          kid: record('kid', { workspaceId: 'ws1', spawnedBy: 's1' }),
          grandkid: record('grandkid', { workspaceId: 'ws1', spawnedBy: 'kid' }),
          other: record('other', { workspaceId: 'ws1' }),
          'far-kid': record('far-kid', { workspaceId: 'ws1', spawnedBy: 's1' })
        }
      })
      const s1 = { sessionId: 's1' }
      expect(await move(h, { ...s1, groupId: 'Build' })).toEqual({ ...s1, groupId: 'g1' })
      expect(await move(h, { ...s1, groupId: 'root' })).toEqual({ ...s1, groupId: null })
      expect(h.argsOf('sidebar.moveItems')).toEqual([
        { windowKey: 'wA', itemIds: ['s1', 'kid', 'grandkid'], targetId: 'g1', position: 'inside' },
        { windowKey: 'wA', itemIds: ['s1', 'kid', 'grandkid'], targetId: null, position: 'after' }
      ])
    })

    it('leaves a cross-workspace placement to the window', async () => {
      const h = setup(world())
      expect(await move(h, { sessionId: 's1', groupId: 'g2' })).toBe(NOT_SERVED)
      expect(h.argsOf('sidebar.moveItems')).toEqual([])
    })

    it('a cross-window move registers the rehome wait first, then places in the target', async () => {
      const h = setup(world())
      const out = await move(h, { sessionId: 's1', groupId: 'Far' }, { targetWindow: h.windows.wB })
      // Placed even across workspaces: after a move the placement finishes here.
      expect(out).toEqual({ sessionId: 's1', groupId: 'g3' })
      const names = h.calls.map(([n]) => n)
      expect(h.argsOf('awaitRehomed')).toEqual([['s1']])
      expect(names.indexOf('awaitRehomed')).toBeLessThan(names.indexOf('sidebar.moveSessions'))
      expect(h.argsOf('sidebar.moveSessions')).toEqual([
        { sessionIds: ['s1'], targetWindowKey: 'wB', focus: true }
      ])
      expect(h.argsOf('sidebar.moveItems')).toEqual([
        { windowKey: 'wB', itemIds: ['s1'], targetId: 'g3', position: 'inside' }
      ])
    })

    it('a refused cross-window move says why', async () => {
      const h = setup(world())
      h.impl['sidebar.moveSessions'] = () => ({
        moved: [],
        refused: [{ sessionId: 's1', reason: 'not-tmux' }]
      })
      await expect(
        move(h, { sessionId: 's1', groupId: 'root' }, { targetWindow: h.windows.wB })
      ).rejects.toThrow('This session is not tmux-backed and cannot move between windows')
    })
  })

  describe('addGroupTerminal', () => {
    const world = (): Partial<World> => ({
      layouts: [layout('wA', [group('g', { sessionIds: ['m'], workspaceId: 'ws1' })])],
      records: { m: record('m', { cwd: '/member' }) }
    })

    it('with launch false starts nothing', async () => {
      const h = setup(world())
      const p = { groupId: 'g', command: 'npm run dev', launch: false }
      const out = await serveCommand('addGroupTerminal', p, h.ctx())
      expect(out).toEqual({ terminalId: 'term-1', groupId: 'g', sessionId: null })
      expect(h.argsOf('sidebar.addTerminal')).toEqual([
        {
          windowKey: 'wA',
          groupId: 'g',
          terminal: {
            ...{ id: 'term-1', command: 'npm run dev', commandMode: 'auto', color: 'green' },
            ...{ icon: 'terminal', cwd: null, sessionId: null }
          }
        }
      ])
      expect(h.argsOf('sessions.start')).toEqual([])
      await expect(
        serveCommand('addGroupTerminal', { groupId: 'g', command: 'x', groupView: true }, h.ctx())
      ).rejects.toThrow('groupView requires a serverUrl — the group view shows that URL')
    })

    it('with launch starts a linked session, sizes it, then records it on the terminal', async () => {
      const h = setup(world())
      const p = { groupId: 'g', command: 'dev', serverUrl: 'http://l', groupView: true, cwd: '/o' }
      const out = await serveCommand('addGroupTerminal', p, h.ctx())
      expect(out).toEqual({ terminalId: 'term-1', groupId: 'g', sessionId: 'new-s' })
      expect(h.argsOf('sidebar.setGroupView')).toEqual([
        {
          windowKey: 'wA',
          groupId: 'g',
          view: { url: 'http://l', title: 'dev', terminalId: 'term-1' }
        }
      ])
      expect(h.argsOf('sessions.start')).toEqual([
        {
          cwd: '/o',
          windowKey: 'wA',
          options: {
            ...{ claudeMode: false, initialCommand: 'dev', autoExecute: true, workspaceId: 'ws1' },
            link: { kind: 'group-terminal', groupId: 'g', terminalId: 'term-1' }
          }
        }
      ])
      const names = h.calls.map(([n]) => n)
      expect(names.slice(-2)).toEqual(['startPty', 'sidebar.updateTerminal'])
      expect(h.argsOf('startPty')).toEqual([['new-s', 120, 30]])
      expect(h.argsOf('sidebar.updateTerminal')).toEqual([
        { windowKey: 'wA', groupId: 'g', terminalId: 'term-1', patch: { sessionId: 'new-s' } }
      ])
    })

    it("carries the ports with the group's page, and refuses them without groupView (PRDCT-4500)", async () => {
      const h = setup(world())
      const p = {
        groupId: 'g',
        command: 'dev',
        serverUrl: 'http://localhost:3000',
        groupView: true,
        ports: [3001],
        launch: false
      }
      await serveCommand('addGroupTerminal', p, h.ctx())
      expect(h.argsOf('sidebar.setGroupView')).toEqual([
        {
          windowKey: 'wA',
          groupId: 'g',
          view: { url: 'http://localhost:3000', title: 'dev', terminalId: 'term-1', ports: [3001] }
        }
      ])
      const added = h.argsOf('sidebar.addTerminal').length
      await expect(
        serveCommand('addGroupTerminal', { ...p, groupView: undefined }, h.ctx())
      ).rejects.toThrow("ports goes with groupView: they are the ports of the group's page.")
      await expect(
        serveCommand('addGroupTerminal', { ...p, serverUrl: 'https://docs.example.test' }, h.ctx())
      ).rejects.toThrow("ports applies to a page on this server's own localhost.")
      expect(h.argsOf('sidebar.addTerminal')).toHaveLength(added)
    })
  })

  describe('closeSession', () => {
    const world = (mode: Partial<SessionRecord>): Partial<World> => ({
      layouts: [layout('wB', [group('g', { name: 'G', sessionIds: ['s1'] })])],
      sessions: [session('s1', { windowKey: 'wB' }), session('caller'), session('srv')],
      records: {
        s1: record('s1', { ...mode, displayName: 'Worker', claudeSessionId: 'cs', model: 'opus' }),
        caller: record('caller', { claudeMode: true })
      }
    })

    it('captures an agent tab with its closer, stops, waits, stops the serving one, removes', async () => {
      const h = setup(world({ claudeMode: true }))
      expect(await serveCommand('closeSession', { sessionId: 's1' }, h.ctx())).toEqual({
        closed: 's1'
      })
      expect(h.captured).toHaveLength(1)
      expect(h.captured[0]).toMatchObject({ by: 'agent', closer: { sessionId: 'caller' } })
      expect(h.captured[0].session).toEqual({
        ...{ sessionId: 's1', name: 'Worker', mode: 'claude', cwd: '/work', claudeSessionId: 'cs' },
        ...{ groupId: 'g', groupName: 'G', model: 'opus' }
      })
      const names = h.calls.map(([n]) => n)
      expect(h.argsOf('sessions.stop')).toEqual(['s1', 'srv'])
      expect(names.filter((n) => n === 'sleep')).toHaveLength(2)
      expect(names.lastIndexOf('sleep')).toBeLessThan(names.lastIndexOf('sessions.stop'))
      expect(h.argsOf('sidebar.removeSession')).toEqual([{ windowKey: 'wB', sessionId: 's1' }])
    })

    it('does not capture a plain terminal', async () => {
      const h = setup(world({}))
      await serveCommand('closeSession', { sessionId: 's1' }, h.ctx())
      expect(h.captured).toEqual([])
    })

    it('"mine" needs a caller', async () => {
      const h = setup(world({}))
      await expect(
        serveCommand('closeSession', { sessionId: 'mine' }, h.ctx({ callerSessionId: undefined }))
      ).rejects.toThrow('sessionId "mine" needs a calling tab — this request has no tab identity')
    })
  })

  it('list merges every window and scopes "active" to the window workspace', async () => {
    const h = setup({
      layouts: [
        layout('wA', [group('gA', { sessionIds: ['caller'], workspaceId: 'ws1' })]),
        layout('wB', [group('gB', { workspaceId: 'ws2' })])
      ],
      sessions: [session('caller'), session('s2', { windowKey: 'wB', state: 'ended' })],
      records: {
        caller: record('caller', { workspaceId: 'ws1' }),
        s2: record('s2', { workspaceId: 'ws2', codexMode: true })
      }
    })
    type Listing = Record<string, { id: string; windowId: number }[]>
    const all = (await serveCommand('list', {}, h.ctx())) as Listing
    expect(all.sessions.map((s) => [s.id, s.windowId])).toEqual([
      ['caller', 1],
      ['s2', 2]
    ])
    expect(all.sessions[1]).toMatchObject({
      ...{ mode: 'codex', alive: false, agentState: null, groupId: null },
      ...{ workspaceId: 'ws2', workspaceName: 'Two', account: null, view: null }
    })
    expect(all.groups.map((g) => [g.id, g.windowId])).toEqual([
      ['gA', 1],
      ['gB', 2]
    ])
    expect(all).toMatchObject({
      ...{ activeWorkspaceId: 'ws1', callerGroupId: 'gA', callerWindowId: 1 },
      ...{ pinnedGroups: [{ id: 'p1' }], focusedSessionId: 'f1', windows: [{ id: 1 }] }
    })
    expect(all.workspaces).toContainEqual({ id: 'ws1', name: 'One', rootDir: '/one', active: true })
    const active = (await serveCommand('list', { workspace: 'active' }, h.ctx())) as Listing
    expect(active.sessions.map((s) => s.id)).toEqual(['caller'])
    expect(active.groups.map((g) => g.id)).toEqual(['gA'])
    expect(h.requestView).toHaveBeenLastCalledWith('wA', 'windowState', {
      workspace: 'ws1',
      callerSessionId: 'caller'
    })
  })

  it("names each tab's model and launch profile from its record, under the daemon's names (PRDCT-4496)", async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { sessionIds: ['pi', 'plain'] })])],
      sessions: [session('pi'), session('plain')],
      records: {
        // On a connection the record keeps the model's plain id.
        pi: record('pi', {
          piMode: true,
          model: 'k3',
          launchProfileId: 'pi-default',
          connectionId: 'c-kimi',
          connectionLabel: 'Moonshot'
        }),
        plain: record('plain', {})
      }
    })
    type Listing = { sessions: Record<string, unknown>[] }
    const all = (await serveCommand('list', {}, h.ctx())) as Listing
    expect(all.sessions.find((s) => s.id === 'pi')).toMatchObject({
      mode: 'pi',
      model: 'k3',
      launchProfileId: 'pi-default'
    })
    expect(all.sessions.find((s) => s.id === 'plain')).toMatchObject({
      model: null,
      launchProfileId: null
    })
    // PRDCT-4507: the tab's parent, as the daemon's road says it; since
    // PRDCT-5678 the record is the only word for a tab it names, so main's
    // lineage does not give a parent to a tab whose record names none.
    const shell = {
      ...h.ctx().shell,
      parentOf: (id: string) => (id === 'pi' ? 'opener-lineage' : null)
    }
    const withParents = (await serveCommand('list', {}, h.ctx({ shell }))) as Listing
    expect(withParents.sessions.find((s) => s.id === 'pi')).not.toHaveProperty('parentId')
    expect(withParents.sessions.find((s) => s.id === 'plain')).not.toHaveProperty('parentId')
  })

  it("names a tab's opener from its record after a restart, when the lineage in memory is gone (PRDCT-4507)", async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { sessionIds: ['opened', 'plain'] })])],
      sessions: [session('opened'), session('plain')],
      records: {
        opened: record('opened', { openedBy: 'opener-on-record' }),
        plain: record('plain', {})
      }
    })
    // No parent in memory: the shell's lineage answers null for every tab.
    const shell = { ...h.ctx().shell, parentOf: () => null }
    type Listing = { sessions: Record<string, unknown>[] }
    const listed = (await serveCommand('list', {}, h.ctx({ shell }))) as Listing
    expect(listed.sessions.find((s) => s.id === 'opened')?.parentId).toBe('opener-on-record')
    expect(listed.sessions.find((s) => s.id === 'plain')).not.toHaveProperty('parentId')
    // The record wins over the lineage in memory, which a handover made by
    // another caller may have left behind (PRDCT-5678).
    const both = { ...h.ctx().shell, parentOf: (id: string) => (id === 'opened' ? 'live' : null) }
    const withLineage = (await serveCommand('list', {}, h.ctx({ shell: both }))) as Listing
    expect(withLineage.sessions.find((s) => s.id === 'opened')?.parentId).toBe('opener-on-record')
  })

  it('says where each tab is nested, apart from who opened it (PRDCT-4997)', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { sessionIds: ['nested', 'opened', 'plain'] })])],
      sessions: [session('nested'), session('opened'), session('plain')],
      records: {
        nested: record('nested', { spawnedBy: 'lead', openedBy: 'opener' }),
        opened: record('opened', { openedBy: 'opener' }),
        plain: record('plain', {})
      }
    })
    const shell = { ...h.ctx().shell, parentOf: () => null }
    type Listing = { sessions: Record<string, unknown>[] }
    const listed = (await serveCommand('list', {}, h.ctx({ shell }))) as Listing
    expect(listed.sessions.find((s) => s.id === 'nested')).toMatchObject({
      nestedUnder: 'lead',
      parentId: 'opener'
    })
    expect(listed.sessions.find((s) => s.id === 'opened')).toMatchObject({
      nestedUnder: null,
      parentId: 'opener'
    })
    expect(listed.sessions.find((s) => s.id === 'plain')?.nestedUnder).toBeNull()
  })

  it('says which projects a tab works on as its record keeps the reading, and nothing when never read (PRDCT-5179)', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { sessionIds: ['read', 'unread'] })])],
      sessions: [session('read'), session('unread')],
      records: {
        read: record('read', {
          projects: {
            status: 'undecided',
            picks: [
              { file: '/w/quill/.clave/workspaces/default.clave', name: 'Quill', p: 0.55 },
              { file: '/w/atlas/.clave/workspaces/default.clave', name: 'Atlas', p: 0.3 }
            ],
            fits: 0.8,
            readAt: 1,
            model: 'jev-1.14.0',
            basis: 'b'
          }
        }),
        unread: record('unread', {})
      }
    })
    type Listing = { sessions: Record<string, unknown>[] }
    const listed = (await serveCommand('list', {}, h.ctx())) as Listing
    expect(listed.sessions.find((s) => s.id === 'read')?.projects).toEqual({
      status: 'undecided',
      names: [
        { name: 'Quill', share: 0.55 },
        { name: 'Atlas', share: 0.3 }
      ]
    })
    expect(listed.sessions.find((s) => s.id === 'unread')).not.toHaveProperty('projects')
  })

  it('says the limit a tab’s CLI reported while no turn has served since, null for none (PRDCT-5399)', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { sessionIds: ['out', 'fine'] })])],
      sessions: [session('out'), session('fine')],
      records: {
        out: record('out', { limitReported: { scope: { family: 'Fable' }, resetsAt: 9 } }),
        fine: record('fine', { limitReported: null })
      }
    })
    type Listing = { sessions: Record<string, unknown>[] }
    const listed = (await serveCommand('list', {}, h.ctx())) as Listing
    expect(listed.sessions.find((s) => s.id === 'out')?.limit).toEqual({
      scope: { family: 'Fable' },
      resetsAt: 9
    })
    expect(listed.sessions.find((s) => s.id === 'fine')?.limit).toBeNull()
  })

  it('says the writing style each tab was opened with, and no style key for a tab on none (PRDCT-5166)', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { sessionIds: ['styled', 'plain'] })])],
      sessions: [session('styled'), session('plain')],
      records: {
        styled: record('styled', { writingStyle: 'quiet' }),
        plain: record('plain', {})
      }
    })
    type Listing = { sessions: Record<string, unknown>[] }
    const listed = (await serveCommand('list', {}, h.ctx())) as Listing
    expect(listed.sessions.find((s) => s.id === 'styled')?.style).toBe('quiet')
    expect(listed.sessions.find((s) => s.id === 'plain')).not.toHaveProperty('style')
  })

  it('gives a tab nobody opened the tab it is nested under as its parent, as the other roads do (PRDCT-4997)', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { sessionIds: ['tucked', 'opened'] })])],
      sessions: [session('tucked'), session('opened')],
      records: {
        // A person's own tab, nested by hand: no opener on its record.
        tucked: record('tucked', { spawnedBy: 'lead' }),
        // An agent's tab nested elsewhere keeps its opener.
        opened: record('opened', { spawnedBy: 'lead', openedBy: 'opener' })
      }
    })
    const shell = { ...h.ctx().shell, parentOf: () => null }
    type Listing = { sessions: Record<string, unknown>[] }
    const listed = (await serveCommand('list', {}, h.ctx({ shell }))) as Listing
    expect(listed.sessions.find((s) => s.id === 'tucked')).toMatchObject({
      nestedUnder: 'lead',
      parentId: 'lead'
    })
    expect(listed.sessions.find((s) => s.id === 'opened')).toMatchObject({
      nestedUnder: 'lead',
      parentId: 'opener'
    })
  })
})

describe('resolveGroupRef', () => {
  const opts = {
    callerSessionId: 'c' as string | undefined,
    callerWorkspaceId: undefined as string | undefined,
    windowWorkspaceId: undefined as string | undefined,
    workspaceNameOf: (id: string | null | undefined): string | null =>
      id === 'ws1' ? 'One' : id === 'ws2' ? 'Two' : null
  }
  const layouts = [
    layout('wA', [
      group('a1', { name: 'Dup', workspaceId: 'ws1' }),
      group('a2', { name: 'Dup', workspaceId: 'ws2' })
    ]),
    layout('wB', [group('b1', { name: 'Only', sessionIds: ['c'] }), group('b2', { name: 'Dup' })])
  ]

  it('prefers the caller workspace, then the window workspace, else refuses with candidates', () => {
    const resolve = (o: Partial<typeof opts>): string =>
      resolveGroupRef(layouts, 'wA', 'Dup', { ...opts, ...o }).group.id
    expect(resolve({ callerWorkspaceId: 'ws2', windowWorkspaceId: 'ws1' })).toBe('a2')
    expect(resolve({ windowWorkspaceId: 'ws1' })).toBe('a1')
    expect(() => resolve({})).toThrow(
      'Group name "Dup" is ambiguous across workspaces — use an id. Candidates: One/Dup (a1), Two/Dup (a2)'
    )
  })

  it('resolves mine, ids and names held in other windows', () => {
    expect(resolveGroupRef(layouts, 'wA', 'mine', opts)).toMatchObject({
      windowKey: 'wB',
      group: { id: 'b1' }
    })
    expect(resolveGroupRef(layouts, 'wA', 'Only', opts).windowKey).toBe('wB')
    expect(resolveGroupRef(layouts, 'wB', 'Dup', opts).group.id).toBe('b2')
    expect(() =>
      resolveGroupRef(layouts, 'wA', 'mine', { ...opts, callerSessionId: undefined })
    ).toThrow('groupId "mine" requires the call to come from inside a Clave session')
    expect(() => resolveGroupRef(layouts, 'wA', 'nope', opts)).toThrow(
      'No group with id or name "nope"'
    )
  })
  // ── Round 1 of the verifier: the gaps it found, pinned ──

  it('records the server road only for a command it served, never for one it left to the window', async () => {
    vi.mocked(noteRoad).mockClear()
    const h = setup({
      layouts: [layout('wA', [group('gA', { workspaceId: 'ws2' })])],
      sessions: [session('s1')],
      records: { s1: record('s1', { workspaceId: 'ws1' }) }
    })
    // A cross-workspace placement is the window's: NOT_SERVED, no road recorded.
    expect(await serveCommand('moveSession', { sessionId: 's1', groupId: 'gA' }, h.ctx())).toBe(
      NOT_SERVED
    )
    expect(noteRoad).not.toHaveBeenCalled()
    await serveCommand('createGroup', { name: 'x' }, h.ctx())
    expect(noteRoad).toHaveBeenCalledWith('createGroup', 'server')
    expect(noteRoad).toHaveBeenCalledTimes(1)
  })

  it('lists an item with no workspace under a scoped listing, as the window did', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gNo'), group('gTwo', { workspaceId: 'ws2' })])],
      sessions: [session('sNo'), session('sTwo')],
      records: { sNo: record('sNo'), sTwo: record('sTwo', { workspaceId: 'ws2' }) }
    })
    type Listing = Record<string, { id: string }[]>
    const active = (await serveCommand('list', { workspace: 'active' }, h.ctx())) as Listing
    expect(active.sessions.map((s) => s.id)).toEqual(['sNo'])
    expect(active.groups.map((g) => g.id)).toEqual(['gNo'])
  })

  it('lists the groups of live windows only', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA')]), layout('wGone', [group('gOrphan')])]
    })
    type Listing = Record<string, { id: string }[]>
    const all = (await serveCommand('list', {}, h.ctx())) as Listing
    expect(all.groups.map((g) => g.id)).toEqual(['gA'])
  })

  it('a move whose window argument names the routed window itself stays in that window', async () => {
    const h = setup({
      layouts: [layout('wA', [group('gA', { workspaceId: 'ws1' })])],
      sessions: [session('s1')],
      records: { s1: record('s1', { workspaceId: 'ws1' }) }
    })
    const out = await serveCommand(
      'moveSession',
      { sessionId: 's1', groupId: 'gA', window: 1 },
      h.ctx({ targetWindow: h.windows.wA })
    )
    expect(out).toEqual({ sessionId: 's1', groupId: 'gA' })
    expect(h.argsOf('sidebar.moveSessions')).toEqual([])
    expect(h.argsOf('awaitRehomed')).toEqual([])
  })

  it('a move takes "mine" for the calling tab, as the window does (PRDCT-4507)', async () => {
    const h = setup({ sessions: [session('caller')] })
    expect(
      await serveCommand('moveSession', { sessionId: 'mine', groupId: 'root' }, h.ctx())
    ).toEqual({ sessionId: 'caller', groupId: null })
  })
})

// ── Wave 7, lane A: what a machine can launch, for clave_launch_options (PRDCT-4485) ──

describe('launchOptions, served: what this machine can launch', () => {
  const week = (used: number, resetsAt: number | null = null): ServedPoolAccount['usage'] => {
    const w = {
      kind: 'weekly_all',
      scope: null,
      usedPercentage: used,
      severity: used >= 100 ? 'critical' : 'normal',
      resetsAt
    }
    return { tightest: w, windows: [w] }
  }
  const NOW = Date.UTC(2026, 10, 13, 12)
  const profile = (
    id: string,
    family: LaunchProfile['family'],
    extra: Partial<LaunchProfile> = {}
  ): LaunchProfile => ({ id, name: id, family, command: [], additionalArgs: [], ...extra })
  /** The base shell with every lane A fact a Mac answers. */
  const full = (h: Harness, over: Partial<ServedShell> = {}): ServedContext => {
    const base = h.ctx()
    const accounts: Record<'claude' | 'codex', ServedPoolAccount[]> = {
      claude: [
        { id: 'default', label: 'Default', usable: true, usage: week(100, NOW + 3_600_000) },
        { id: 'acc-2', label: 'Second', usable: true, usage: week(20) }
      ],
      codex: [{ id: 'key', label: 'API key', usable: true, fallback: true }]
    }
    const shell: ServedShell = {
      ...base.shell,
      machine: () => ({ id: 'local', name: 'This Mac' }),
      presence: () => [
        { id: 'claude', installed: true, currentVersion: '3.1.0', lastCheckedAt: NOW },
        { id: 'codex', installed: true, currentVersion: '0.90.0', lastCheckedAt: NOW },
        { id: 'antigravity', installed: false, currentVersion: null, lastCheckedAt: NOW },
        { id: 'pi', installed: true, currentVersion: '1.2.0', lastCheckedAt: NOW },
        { id: 'opencode', installed: false, currentVersion: null, lastCheckedAt: null }
      ],
      models: async (harness) =>
        harness === 'codex'
          ? 'unavailable'
          : harness === 'claude'
            ? [{ id: 'opus', label: 'Opus', family: 'Opus' }]
            : [{ id: null, label: 'Default', family: 'Default' }],
      // The launcher's row passes sonnet; an open passing no model lands on
      // the remembered chat model, opus.
      harnessSettings: () => ({ claude: { preferredModel: 'sonnet' } }),
      launchModel: (pool) => (pool === 'claude' ? 'opus' : undefined),
      defaultProfileId: (family) => (family === 'claude' ? 'claude-chat' : undefined),
      launchProfileRows: (family) =>
        family === 'claude'
          ? [
              profile('builtin-claude', 'claude', { builtIn: true }),
              profile('claude-chat', 'claude')
            ]
          : [],
      accounts: (pool) => accounts[pool],
      selectedAccountId: (pool) => (pool === 'claude' ? 'default' : undefined),
      useRecommendedAccount: () => false,
      interactionMode: () => 'terminal',
      ...over
    }
    return { ...base, shell }
  }

  // The verifier's N1: main's own answer reads the sign-in from the rows its
  // harness usage gives; "Other sessions" carries a null connectionId too.
  it('never says "Other sessions" as the sign-in, whichever row comes first (PRDCT-4551)', async () => {
    const usageRow = (over: Record<string, unknown>): Record<string, unknown> => ({
      harness: 'pi',
      connectionId: null,
      label: 'Pi sign-in',
      billing: 'signIn',
      removed: false,
      requests: 1,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 7,
      cost: 0,
      sessions: 1,
      ...over
    })
    const other = usageRow({ label: 'Other sessions', other: true, requests: 9, totalTokens: 999 })
    const piOf = async (rows: Record<string, unknown>[]): Promise<Record<string, unknown>> => {
      const harnessUsage = async (): Promise<never> =>
        ({ range: 'today', rows, unavailable: [] }) as never
      const answer = (await serveCommand(
        'launchOptions',
        {},
        full(setup(), { harnessUsage } as Partial<ServedShell>)
      )) as LaunchOptions
      return answer.harnesses.find((x) => x.id === 'pi') as unknown as Record<string, unknown>
    }
    expect((await piOf([other, usageRow({})])).signInUsedToday).toEqual({
      line: '1 request · 7 tokens today',
      requests: 1,
      tokens: 7,
      cost: null
    })
    expect(await piOf([other])).not.toHaveProperty('signInUsedToday')
  })

  it('answers the machine, the harnesses in table order with their presence, and names the absent ones', async () => {
    vi.useFakeTimers({ now: NOW })
    try {
      const h = setup()
      const answer = (await serveCommand('launchOptions', {}, full(h))) as LaunchOptions
      expect(answer.machine).toEqual({ id: 'local', name: 'This Mac' })
      expect(answer.interactionMode).toBe('terminal')
      // Antigravity was checked and is absent; OpenCode was never checked, so it stays listed,
      // and Mistral Vibe, which the check does not know, too.
      expect(answer.harnesses.map((x) => [x.id, x.installed, x.version])).toEqual([
        ['claude', true, '3.1.0'],
        ['codex', true, '0.90.0'],
        ['pi', true, '1.2.0'],
        ['opencode', false, null],
        ['vibe', null, null]
      ])
      expect(answer.notInstalled).toEqual(['Antigravity'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks the suggested connection, the exhausted one with its windows, and the Default row when Codex has no list', async () => {
    vi.useFakeTimers({ now: NOW })
    try {
      const h = setup()
      const answer = (await serveCommand('launchOptions', {}, full(h))) as LaunchOptions
      const claude = answer.harnesses.find((x) => x.id === 'claude')!
      expect(claude.defaultModel).toBe('opus')
      expect(claude.launcherModel).toBe('sonnet')
      expect(
        claude.connections.map((c) => [c.id, c.suggested, c.exhausted, c.headroom !== null])
      ).toEqual([
        ['default', false, true, true],
        ['acc-2', true, false, true]
      ])
      expect(claude.connections[0].windows).toEqual([
        {
          name: 'Overall',
          kind: 'weekly_all',
          scope: null,
          leftPercent: 0,
          resetsAt: NOW + 3_600_000,
          resetIn: 'in 1h'
        }
      ])
      expect(claude.profiles).toEqual([
        { id: 'builtin-claude', name: 'builtin-claude', form: 'terminal', default: false },
        { id: 'claude-chat', name: 'claude-chat', form: 'chat', default: true }
      ])
      const codex = answer.harnesses.find((x) => x.id === 'codex')!
      expect(codex.models).toEqual([
        {
          id: null,
          label: 'Default',
          family: 'Default',
          served: true,
          reason: null,
          note: 'Pass no model and Codex starts on its own default.'
        }
      ])
      expect(codex.connections).toEqual([
        expect.objectContaining({ id: 'key', fallback: true, suggested: true, exhausted: false })
      ])
      const pi = answer.harnesses.find((x) => x.id === 'pi')!
      expect(pi.connections).toEqual([])
      expect(pi.connectionNote).toMatch(/runs on the login inside the harness/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('judges defaultModel on the chat default an open resolves in a chat mode, not on the default profile', async () => {
    vi.useFakeTimers({ now: NOW })
    try {
      const h = setup()
      // The default profile is the built-in terminal; the person's chat
      // default is the chat form of a profile of theirs, and only a chat
      // remembers a model.
      const asked: (string | undefined)[] = []
      const world = (mode: 'chat' | 'terminal'): Partial<ServedShell> => ({
        defaultProfileId: (family) => (family === 'claude' ? 'builtin-claude' : undefined),
        chatDefault: (family) => (family === 'claude' ? 'chat:claude:mine' : undefined),
        launchModel: (pool, profileId) => {
          if (pool !== 'claude') return undefined
          asked.push(profileId)
          return profileId === 'chat:claude:mine' ? 'opus' : undefined
        },
        interactionMode: () => mode
      })
      const claudeOf = async (
        mode: 'chat' | 'terminal'
      ): Promise<LaunchOptions['harnesses'][number]> =>
        (
          (await serveCommand('launchOptions', {}, full(h, world(mode)))) as LaunchOptions
        ).harnesses.find((x) => x.id === 'claude')!
      const chat = await claudeOf('chat')
      expect(chat.defaultModel).toBe('opus')
      expect(asked).toEqual(['chat:claude:mine'])
      expect(chat.profiles.find((p) => p.default)?.id).toBe('builtin-claude')
      const terminal = await claudeOf('terminal')
      expect(terminal.defaultModel).toBeNull()
      expect(asked[1]).toBe('builtin-claude')
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks the recommendation when the person opted in: what accountForLaunch picks, not the next along', async () => {
    vi.useFakeTimers({ now: NOW })
    try {
      const h = setup()
      // The selected one spent; next along "Later" (its week resets in five
      // days), the recommendation "Sooner" (its week resets in a day).
      const claude: ServedPoolAccount[] = [
        { id: 'default', label: 'Default', usable: true, usage: week(100, NOW + 86_400_000) },
        { id: 'later', label: 'Later', usable: true, usage: week(20, NOW + 5 * 86_400_000) },
        { id: 'sooner', label: 'Sooner', usable: true, usage: week(40, NOW + 86_400_000) }
      ]
      const world = (recommended: boolean): Partial<ServedShell> => ({
        accounts: (pool) => (pool === 'claude' ? claude : []),
        useRecommendedAccount: () => recommended
      })
      const suggested = async (recommended: boolean): Promise<string[]> =>
        (
          (await serveCommand('launchOptions', {}, full(h, world(recommended)))) as LaunchOptions
        ).harnesses
          .find((x) => x.id === 'claude')!
          .connections.filter((c) => c.suggested)
          .map((c) => c.id)
      const facts = {
        accounts: () => claude,
        selectedAccountId: () => 'default',
        useRecommendedAccount: () => true
      }
      expect(accountForLaunch(facts, 'claude', 'opus').id).toBe('sooner')
      expect(await suggested(true)).toEqual(['sooner'])
      expect(await suggested(false)).toEqual(['later'])
    } finally {
      vi.useRealTimers()
    }
  })

  // PRDCT-6183, verifier T1: the window's workspace naming a Claude account
  // is what an open naming none lands on, strictly, so it is the one
  // suggested, at its limit too; a label that no longer resolves is said.
  it("suggests the account the window's workspace names and no other, or says why it cannot", async () => {
    vi.useFakeTimers({ now: NOW })
    try {
      const h = setup()
      const claude: ServedPoolAccount[] = [
        { id: 'default', label: 'Default', usable: true, usage: week(20) },
        { id: 'build', label: 'Build login', usable: true, usage: week(100, NOW + 86_400_000) }
      ]
      const claudeOf = async (
        label: string | undefined
      ): Promise<LaunchOptions['harnesses'][number]> =>
        (
          (await serveCommand(
            'launchOptions',
            {},
            full(h, {
              accounts: (pool) => (pool === 'claude' ? claude : []),
              useRecommendedAccount: () => true,
              workspaceClaudeAccount: (id) => (id === 'ws1' ? label : undefined),
              workspaceName: (id) => (id === 'ws1' ? 'Client A' : undefined)
            })
          )) as LaunchOptions
        ).harnesses.find((x) => x.id === 'claude')!
      const named = await claudeOf('Build login')
      expect(named.connections.filter((c) => c.suggested).map((c) => c.id)).toEqual(['build'])
      expect(named.connectionNote).toBeNull()
      // No account named: the usual pick, off the spent one.
      const none = await claudeOf(undefined)
      expect(none.connections.filter((c) => c.suggested).map((c) => c.id)).toEqual(['default'])
      const gone = await claudeOf('Gone login')
      expect(gone.connections.some((c) => c.suggested)).toBe(false)
      expect(gone.connectionNote).toBe(
        'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
      )
    } finally {
      vi.useRealTimers()
    }
  })

  // PRDCT-5166: the machine's writing styles, asked of the server that
  // launches the tab, never of main's own process (a packaged app's server is
  // a process apart, and main then holds no store).
  describe("the machine's writing styles, from the server's API", () => {
    const withStyles = (
      h: ReturnType<typeof setup>,
      list: () => Promise<unknown>
    ): ReturnType<ReturnType<typeof setup>['ctx']> => {
      const base = h.ctx()
      const api = {
        ...base.api,
        settings: { writingStyles: { list } }
      } as unknown as ClaveApiClient
      return h.ctx({ api })
    }

    it('lists the styles and the default the server answers', async () => {
      const h = setup()
      const list = vi.fn(async () => ({
        styles: [
          ...BUILT_IN_STYLES,
          {
            id: 'terse',
            name: 'Terse',
            description: 'One line.',
            text: 'One line.',
            statusCard: false,
            builtIn: false
          }
        ],
        defaultStyleId: 'terse',
        claudeOutputStyle: null
      }))
      // A source in main's own process that disagrees: the listing must not
      // read it.
      setWritingStylesSource({
        view: () => ({
          styles: [...BUILT_IN_STYLES],
          defaultStyleId: 'quiet',
          claudeOutputStyle: null
        })
      })
      try {
        const answer = (await serveCommand(
          'launchOptions',
          {},
          withStyles(h, list)
        )) as LaunchOptions
        expect(list).toHaveBeenCalledTimes(1)
        expect(answer.styles.map((style) => style.id)).toEqual(['brief', 'quiet', 'terse'])
        expect(answer.defaultStyle).toBe('terse')
        expect(answer.styles.at(-1)).toEqual({
          id: 'terse',
          name: 'Terse',
          description: 'One line.',
          statusCard: false,
          default: true
        })
      } finally {
        setWritingStylesSource(null)
      }
    })

    it('offers no style when the server cannot answer, rather than failing', async () => {
      const h = setup()
      const answer = (await serveCommand(
        'launchOptions',
        {},
        withStyles(h, async () => {
          throw new Error('no such query')
        })
      )) as LaunchOptions
      expect(answer.styles).toEqual([])
      expect(answer.defaultStyle).toBeNull()
      expect(answer.harnesses.length).toBeGreaterThan(0)
    })
  })

  it('still answers on a shell with none of the lane A facts: installed unknown, models unavailable', async () => {
    const h = setup()
    const answer = (await serveCommand('launchOptions', {}, h.ctx())) as LaunchOptions
    expect(answer.machine).toEqual({ id: 'local', name: 'This Mac' })
    expect(answer.harnesses.map((x) => x.id)).toEqual(HARNESSES.map((x) => x.id))
    expect(answer.harnesses.every((x) => x.installed === null)).toBe(true)
    expect(answer.notInstalled).toEqual([])
    expect(answer.harnesses.find((x) => x.id === 'claude')!.models).toEqual([
      {
        id: null,
        label: 'Default',
        family: 'Default',
        served: true,
        reason: null,
        note: 'Pass no model and Claude Code starts on its own default.'
      }
    ])
    expect(answer.interactionMode).toBe('chat')
  })

  describe('Pi and OpenCode on stored connections, as the daemon lists them (PRDCT-4496)', () => {
    const catalogModel = (id: string): CatalogModelView => ({
      id,
      name: `${id} name`,
      reasoning: true,
      toolCall: true
    })
    const VIEW: ModelsCatalogView = {
      fetchedAt: 1,
      stale: false,
      providers: [
        { id: 'mistral', name: 'Mistral', models: [catalogModel('devstral')] },
        { id: 'deepseek', name: 'DeepSeek', models: [catalogModel('deepseek-chat')] }
      ]
    }
    const listed = [
      { id: 'c-mi', label: 'Mistral work', company: 'mistral' as const },
      { id: 'c-ds', label: 'DeepSeek', company: 'deepseek' as const }
    ]
    const view = (
      id: string,
      company: ProviderConnectionView['company'],
      hasKey = true
    ): ProviderConnectionView => ({
      id,
      label: `${id} label`,
      company,
      kind: 'key',
      pool: company,
      endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://made-up.invalid/v1' }],
      needsKey: company !== 'ollama',
      hasKey,
      keySetAt: hasKey ? 1 : null,
      createdAt: 1
    })
    const row = (
      id: string | null,
      label: string,
      family: string
    ): LaunchOptions['harnesses'][number]['models'][number] => ({
      id,
      label,
      family,
      served: true,
      reason: null
    })
    const defaultOf = (name: string): LaunchOptions['harnesses'][number]['models'][number] => ({
      ...row(null, 'Default', 'Default'),
      note: `Pass no model and ${name} starts on its own default.`
    })
    const asked: (readonly string[])[] = []
    const stored: Partial<ServedShell> = {
      catalog: async (ids) => {
        asked.push(ids)
        return VIEW
      },
      providerConnections: () => listed,
      launchProfileRows: (family) =>
        family === 'pi' ? [profile('pi-kimi', 'pi', { pi: { model: 'kimi-k2' } })] : []
    }
    const harnessOf = async (
      h: Harness,
      id: string,
      over: Partial<ServedShell> = stored
    ): Promise<LaunchOptions['harnesses'][number]> =>
      ((await serveCommand('launchOptions', {}, full(h, over))) as LaunchOptions).harnesses.find(
        (x) => x.id === id
      )!

    it("lists Pi's default, the catalogue models of each stored connection's company, then the pinned", async () => {
      asked.length = 0
      const pi = await harnessOf(setup(), 'pi')
      expect(pi.models).toEqual([
        defaultOf('Pi'),
        row('devstral', 'devstral name', 'Mistral'),
        row('deepseek-chat', 'deepseek-chat name', 'DeepSeek'),
        row('kimi-k2', 'kimi-k2', 'kimi-k2')
      ])
      expect(asked).toContainEqual(['mistral', 'deepseek'])
    })

    it("lists OpenCode's default and the catalogue models, no pinned model", async () => {
      const opencode = await harnessOf(setup(), 'opencode')
      expect(opencode.models).toEqual([
        defaultOf('OpenCode'),
        row('devstral', 'devstral name', 'Mistral'),
        row('deepseek-chat', 'deepseek-chat name', 'DeepSeek')
      ])
    })

    it('lists under a provider pool the stored connections of that company, usable when keyed or keyless', async () => {
      const views = [view('k1', 'moonshot'), view('k2', 'moonshot', false), view('o1', 'ollama')]
      const pi = await harnessOf(setup(), 'pi', { providerConnectionViews: () => views })
      expect(pi.connections.map((c) => [c.pool, c.id, c.usable])).toEqual([
        ['moonshot', 'k1', true],
        ['moonshot', 'k2', false],
        ['ollama', 'o1', true]
      ])
      // Without a store, no provider connection at all.
      expect((await harnessOf(setup(), 'pi', {})).connections).toEqual([])
    })
  })

  it("a model list that throws reads as unavailable, never as the tool's error", async () => {
    const h = setup()
    const answer = (await serveCommand(
      'launchOptions',
      {},
      full(h, {
        models: async () => {
          throw new Error('no app-server')
        }
      })
    )) as LaunchOptions
    expect(answer.harnesses.find((x) => x.id === 'claude')!.models.map((m) => m.label)).toEqual([
      'Default'
    ])
  })
})

describe('accountForLaunch follows the shared rule (PRDCT-4485)', () => {
  it('picks what suggestedConnection picks: the selected account spent, the next with headroom', () => {
    const spent = { kind: 'weekly_all', scope: null, usedPercentage: 100, severity: 'critical' }
    const open = { kind: 'weekly_all', scope: null, usedPercentage: 10, severity: 'normal' }
    const accounts: ServedPoolAccount[] = [
      { id: 'default', label: 'Default', usable: true, usage: { tightest: open, windows: [open] } },
      { id: 'main', label: 'Main', usable: true, usage: { tightest: spent, windows: [spent] } },
      { id: 'spare', label: 'Spare', usable: true, usage: { tightest: open, windows: [open] } }
    ]
    const facts = { accounts: () => accounts, selectedAccountId: () => 'main' }
    const shared = suggestedConnection(accounts, 'main', false, undefined)
    expect(shared).not.toBe('main')
    expect(accountForLaunch(facts, 'claude').id).toBe(shared)
  })
})
