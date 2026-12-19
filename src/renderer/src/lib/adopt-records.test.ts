/**
 * A launch's restore brings many records back at once (PRDCT-3527): every
 * row placed from its record before any spawn answers, marked restoring; a
 * few spawns in flight, never one after the other and never all of them;
 * each tab settled the moment its spawn answers, a spawn that hangs holding
 * back only itself; a failed spawn's row removed; the first tab focused when
 * asked; one kernel read for all of them.
 * The store reads localStorage and the preload bridge at import time, so
 * both are stubbed first, as server-layout-apply.test.ts does.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkAssignment } from '@clave/contract/work-rules'
import type { TabProjects } from '@clave/contract/tab-projects-rules'
import type { ElectronAPI, SessionRecord } from '../../../preload/index.d'
import type { Session, SessionGroup } from '../store/session-types'

let useSessionStore: typeof import('../store/session-store').useSessionStore
let placeRecords: typeof import('./adopt-record').placeRecords
let adoptRecord: typeof import('./adopt-record').adoptRecord
let adoptServerStartedSessions: typeof import('./adopt-record').adoptServerStartedSessions
let RESTORE_CONCURRENCY: number
let startServerChatSync: typeof import('./server-chat-sync').startServerChatSync

/** Each spawn waits for the test to answer it, by session id. */
const pending = new Map<string, (ok: boolean) => void>()
let inFlight = 0
let maxInFlight = 0
let listCalls = 0
const killed: string[] = []
/** Every spawn asked for, by the id it adopts, in order. */
const spawned: string[] = []
/** The options each of those spawns was asked with, by id. */
const spawnOptions = new Map<string, Record<string, unknown>>()
/** What the by-id records read answers. */
let byIdRecords: SessionRecord[] = []
/** What every spawn answers besides its id and folder (PRDCT-5166). */
let spawnAnswerExtra: Record<string, unknown> = {}
/** What the kernel's session list answers: id and state. */
let kernel: { id: string; state: string }[] = []
/** When set, the kernel's answer waits for the test to release it: the
 *  snapshot is taken when asked and arrives after whatever the test does. */
let listGate: { release: () => void; promise: Promise<void> } | null = null
const holdList = (): void => {
  let release = (): void => {}
  const promise = new Promise<void>((resolve) => (release = resolve))
  listGate = { release, promise }
}

beforeAll(async () => {
  const mem = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  }
  ;(globalThis as unknown as { window: unknown }).window = globalThis
  ;(globalThis as unknown as { electronAPI: unknown }).electronAPI = {
    killSession: async (id: string) => {
      killed.push(id)
    },
    captureTabClosed: () => {},
    sessionsList: async () => {
      listCalls++
      const answer = kernel
      if (listGate) await listGate.promise
      return answer
    },
    listSessionRecords: async (filter?: { ids?: string[] }) =>
      byIdRecords.filter((r) => !filter?.ids || filter.ids.includes(r.id)),
    spawnSession: (cwd: string, options: { adoptSessionId: string }) => {
      spawned.push(options.adoptSessionId)
      spawnOptions.set(options.adoptSessionId, options)
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      return new Promise((resolve, reject) => {
        pending.set(options.adoptSessionId, (ok) => {
          inFlight--
          pending.delete(options.adoptSessionId)
          if (!ok) return reject(new Error('refused'))
          resolve({
            id: options.adoptSessionId,
            cwd,
            folderName: 'w',
            alive: true,
            claudeSessionId: null,
            piSessionId: null,
            ...spawnAnswerExtra
          })
        })
      })
    }
  }
  useSessionStore = (await import('../store/session-store')).useSessionStore
  const lib = await import('./adopt-record')
  placeRecords = lib.placeRecords
  adoptRecord = lib.adoptRecord
  adoptServerStartedSessions = lib.adoptServerStartedSessions
  RESTORE_CONCURRENCY = lib.RESTORE_CONCURRENCY
  startServerChatSync = (await import('./server-chat-sync')).startServerChatSync
})

beforeEach(() => {
  useSessionStore.setState({
    sessions: [],
    groups: [],
    selectedSessionIds: [],
    focusedSessionId: null
  })
  pending.clear()
  inFlight = 0
  maxInFlight = 0
  listCalls = 0
  killed.length = 0
  spawned.length = 0
  spawnOptions.clear()
  byIdRecords = []
  kernel = []
  spawnAnswerExtra = {}
  listGate = null
})

const record = (id: string): SessionRecord =>
  ({ id, cwd: '/w', folderName: 'w', claudeMode: true, live: false }) as SessionRecord
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
const ids = (): string[] => useSessionStore.getState().sessions.map((s) => s.id)
const restoring = (): string[] =>
  useSessionStore
    .getState()
    .sessions.filter((s) => s.restoring)
    .map((s) => s.id)

describe('ongoing server chat discovery', () => {
  const listeners = (): {
    registered: () => void
    connected: () => void
    api: Pick<ElectronAPI, 'adoptRunningChats' | 'onSessionRegistered' | 'onServerConnected'>
    read: ReturnType<typeof vi.fn<() => Promise<SessionRecord[]>>>
  } => {
    const read = vi.fn(async () => byIdRecords)
    const callbacks = { registered: () => {}, connected: () => {} }
    return {
      registered: () => callbacks.registered(),
      connected: () => callbacks.connected(),
      read,
      api: {
        adoptRunningChats: read,
        onSessionRegistered: (fn) => {
          callbacks.registered = fn
          return () => {
            callbacks.registered = () => {}
          }
        },
        onServerConnected: (fn) => {
          callbacks.connected = fn
          return () => {
            callbacks.connected = () => {}
          }
        }
      }
    }
  }

  it('discovers at connect and registration without changing focus, workspace or group placement', async () => {
    const { placed } = placeRecords([{ ...record('selected'), running: true }], 'shown', {
      focusFirst: true
    })
    expect(placed).toEqual(['selected'])
    const before = useSessionStore.getState()
    const events = listeners()
    const stop = startServerChatSync(events.api)
    await flush()
    byIdRecords = [
      {
        ...record('external'),
        transport: 'events',
        running: true,
        live: true,
        workspaceId: 'hidden'
      }
    ]
    kernel = [{ id: 'external', state: 'working' }]
    events.registered()
    await flush()
    events.connected()
    events.registered()
    await flush()
    const after = useSessionStore.getState()
    expect(ids()).toEqual(['selected', 'external'])
    expect(after.sessions.find((s) => s.id === 'external')).toMatchObject({
      workspaceId: 'hidden',
      alive: true,
      agentState: 'working'
    })
    expect(after.selectedSessionIds).toEqual(before.selectedSessionIds)
    expect(after.focusedSessionId).toEqual(before.focusedSessionId)
    expect(after.groups).toEqual(before.groups)
    expect(spawned).toEqual([])
    stop()
  })

  it('coalesces notifications while a read is out, and reconciles again after it', async () => {
    const events = listeners()
    let release!: (records: SessionRecord[]) => void
    events.read.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
    const stop = startServerChatSync(events.api)
    events.registered()
    events.connected()
    events.registered()
    expect(events.read).toHaveBeenCalledTimes(1)
    byIdRecords = [{ ...record('arrived-during-read'), running: true }]
    release([])
    await flush()
    expect(events.read).toHaveBeenCalledTimes(2)
    expect(ids()).toEqual(['arrived-during-read'])
    expect(spawned).toEqual([])
    stop()
  })

  it('withdraws listeners and discards an in-flight result after it stops', async () => {
    const events = listeners()
    let release!: (records: SessionRecord[]) => void
    events.read.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
    const stop = startServerChatSync(events.api)
    stop()
    release([{ ...record('late'), running: true }])
    events.connected()
    events.registered()
    await flush()
    expect(ids()).toEqual([])
    expect(events.read).toHaveBeenCalledTimes(1)
  })

  it('a launch reply racing discovery selects its one row and keeps its requested group', async () => {
    byIdRecords = [{ ...record('launching'), running: true }]
    const events = listeners()
    const stop = startServerChatSync(events.api)
    await flush()
    const session = useSessionStore.getState().sessions[0]
    useSessionStore.getState().addSession(session)
    expect(ids()).toEqual(['launching'])
    expect(useSessionStore.getState().focusedSessionId).toBe('launching')
    useSessionStore.setState({
      groups: [{ id: 'requested', sessionIds: [], terminals: [] } as unknown as SessionGroup]
    })
    useSessionStore.getState().addSessionInGroup(session, 'requested')
    useSessionStore.getState().addSessionInGroup(session, 'requested')
    expect(ids()).toEqual(['launching'])
    expect(useSessionStore.getState().groups[0].sessionIds).toEqual(['launching'])
    expect(useSessionStore.getState().displayOrder).not.toContain('launching')
    expect(spawned).toEqual([])
    stop()
  })

  it('a top-level launch reply moves its discovered row to the same first position as an ordinary launch', async () => {
    byIdRecords = ['older', 'launching'].map((id) => ({ ...record(id), running: true }))
    useSessionStore.setState({ displayOrder: [] })
    const stop = startServerChatSync(listeners().api)
    await flush()
    expect(useSessionStore.getState().displayOrder).toEqual(['older', 'launching'])
    const session = useSessionStore.getState().sessions.find((s) => s.id === 'launching')!
    useSessionStore.getState().addSession(session)
    expect(useSessionStore.getState().displayOrder).toEqual(['launching', 'older'])
    expect(ids().filter((id) => id === 'launching')).toHaveLength(1)
    stop()
  })
})

describe('placeRecords', () => {
  it('shows every row from its record before any spawn answers', async () => {
    const records = Array.from({ length: 20 }, (_, i) => record(`s${i}`))
    const { placed, attached } = placeRecords(records, null)
    expect(placed).toEqual(records.map((r) => r.id))
    expect(ids()).toEqual(records.map((r) => r.id))
    expect(restoring()).toEqual(records.map((r) => r.id))
    let done = false
    void attached.then(() => (done = true))
    while (!done) {
      await flush()
      for (const answer of [...pending.values()]) answer(true)
    }
    expect(await attached).toHaveLength(20)
    expect(restoring()).toEqual([])
    expect(useSessionStore.getState().sessions.every((s) => s.alive)).toBe(true)
  })

  it('keeps a few spawns in flight, never one at a time and never all at once', async () => {
    const records = Array.from({ length: 20 }, (_, i) => record(`s${i}`))
    const { attached } = placeRecords(records, null)
    await flush()
    expect(inFlight).toBe(RESTORE_CONCURRENCY)
    expect(RESTORE_CONCURRENCY).toBeGreaterThan(1)
    while (pending.size > 0) {
      for (const answer of [...pending.values()]) answer(true)
      await flush()
    }
    expect(await attached).toHaveLength(20)
    expect(maxInFlight).toBe(RESTORE_CONCURRENCY)
    expect(listCalls).toBe(1)
  })

  it('settles each tab when its spawn answers, a hung spawn holding back only itself', async () => {
    const { attached } = placeRecords([record('slow'), record('a'), record('b')], null)
    await flush()
    pending.get('a')!(true)
    pending.get('b')!(true)
    await flush()
    expect(restoring()).toEqual(['slow'])
    pending.get('slow')!(true)
    expect((await attached).sort()).toEqual(['a', 'b', 'slow'])
    expect(restoring()).toEqual([])
  })

  /**
   * PRDCT-4236: a start the server refuses used to take the tab out of the
   * store (and the history ledger wrote it closed), so on a daemon, which
   * refuses to start any stopped record on a client's word, every chat left
   * the sidebar at every boot. The row stays as a stopped tab now: its name,
   * its place, Resume as the way back; nothing is killed, nothing discarded.
   */
  it('keeps the row of a record whose spawn is refused, as a stopped tab, and settles the rest', async () => {
    useSessionStore.setState({
      groups: [
        {
          id: 'g',
          name: 'Work',
          sessionIds: ['bad', 'good'],
          collapsed: false,
          cwd: null,
          terminals: []
        } as unknown as SessionGroup
      ]
    })
    const { attached } = placeRecords(
      [{ ...record('bad'), displayName: 'Odoo research' }, record('good')],
      null
    )
    await flush()
    pending.get('bad')!(false)
    pending.get('good')!(true)
    expect(await attached).toEqual(['good'])
    expect(ids().sort()).toEqual(['bad', 'good'])
    const bad = useSessionStore.getState().sessions.find((s) => s.id === 'bad')
    expect(bad?.alive).toBe(false)
    expect(bad?.restoring).toBeFalsy()
    expect(bad?.name).toBe('Odoo research')
    expect(useSessionStore.getState().groups[0].sessionIds).toEqual(['bad', 'good'])
    expect(killed).toEqual([])
  })

  it('a chat whose spawn is refused is stopped and settled: its pane mounts when shown and reads the end', async () => {
    const chat = { ...record('chat'), transport: 'events' } as SessionRecord
    const { attached } = placeRecords([chat], null)
    await flush()
    pending.get('chat')!(false)
    await attached
    const tab = useSessionStore.getState().sessions.find((s) => s.id === 'chat')
    expect(tab?.alive).toBe(false)
    expect(tab?.restoring).toBeFalsy()
  })

  it('a chat that is not running comes back dormant; a live one does not', async () => {
    const chat = { ...record('chat'), transport: 'events' } as SessionRecord
    const running = { ...record('running'), transport: 'events', live: true } as SessionRecord
    const { attached } = placeRecords([chat, running], null)
    await flush()
    for (const answer of [...pending.values()]) answer(true)
    await attached
    const byId = (id: string): Session | undefined =>
      useSessionStore.getState().sessions.find((s) => s.id === id)
    expect(byId('chat')?.dormant).toBe(true)
    expect(byId('running')?.dormant).toBeUndefined()
  })

  it('focuses the first row placed when asked, and only that one', async () => {
    const { attached } = placeRecords([record('x'), record('y')], null, { focusFirst: true })
    expect(useSessionStore.getState().selectedSessionIds).toEqual(['x'])
    await flush()
    for (const answer of [...pending.values()]) answer(true)
    await attached
    expect(useSessionStore.getState().selectedSessionIds).toEqual(['x'])
  })

  it('focuses nothing unless asked', async () => {
    const { attached } = placeRecords([record('x')], null)
    await flush()
    pending.get('x')!(true)
    await attached
    expect(useSessionStore.getState().selectedSessionIds).toEqual([])
  })

  it('ends the session of a tab closed while it was restoring, and adopts nothing for it', async () => {
    const { attached } = placeRecords([record('closed'), record('kept')], null)
    // The person closes the row before its spawn has answered.
    useSessionStore.setState((state) => ({
      sessions: state.sessions.filter((s) => s.id !== 'closed')
    }))
    await flush()
    for (const answer of [...pending.values()]) answer(true)
    expect(await attached).toEqual(['kept'])
    expect(killed).toEqual(['closed'])
    expect(ids()).toEqual(['kept'])
  })
})

/**
 * PRDCT-4236, round 1 F6: the re-home path (a tab or a group moved between
 * windows, a closing window's hand-over) adopts a record the same way the
 * boot does: a stopped record a Clave server owns is a stopped tab, and a
 * start the server refuses leaves a stopped tab, never nothing.
 */
describe('adoptRecord on a stopped record (PRDCT-4236)', () => {
  it('places a server-owned stopped record stopped, with no spawn', async () => {
    const owned = {
      ...record('moved'),
      transport: 'events',
      windowKey: 'server',
      running: false,
      displayName: 'Moved lane'
    } as SessionRecord
    expect(await adoptRecord(owned, null)).toBe('moved')
    expect(spawned).toEqual([])
    const tab = useSessionStore.getState().sessions.find((s) => s.id === 'moved')
    expect(tab?.alive).toBe(false)
    expect(tab?.name).toBe('Moved lane')
    expect(tab?.restoring).toBeFalsy()
  })

  it('keeps a record whose spawn is refused, as a stopped tab', async () => {
    const pending2 = adoptRecord({ ...record('refused'), displayName: 'Refused' }, null)
    await flush()
    pending.get('refused')!(false)
    expect(await pending2).toBe('refused')
    const tab = useSessionStore.getState().sessions.find((s) => s.id === 'refused')
    expect(tab?.alive).toBe(false)
    expect(tab?.name).toBe('Refused')
  })
})

/**
 * PRDCT-4236: a record a Clave server owns (its records carry the server's
 * own layout key) and does not run is a stopped tab by the server's rule:
 * only an explicit Resume starts it, and a start asked for it is refused.
 * The restore places it stopped, with its name and in its group, and asks
 * for no spawn; a running one is taken in as before.
 */
describe('a stopped record the server owns (PRDCT-4236)', () => {
  const owned = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord =>
    ({
      ...record(id),
      transport: 'events',
      windowKey: 'server',
      running: false,
      live: false,
      displayName: `Lane · ${id}`,
      ...extra
    }) as SessionRecord

  it('is placed stopped, with its name and in its group, and no spawn is asked', async () => {
    useSessionStore.setState({
      groups: [
        {
          id: 'g',
          name: 'Server work',
          sessionIds: ['chat'],
          collapsed: false,
          cwd: null,
          terminals: []
        } as unknown as SessionGroup
      ]
    })
    const { placed, attached } = placeRecords([owned('chat')], null)
    expect(placed).toEqual(['chat'])
    expect(await attached).toEqual([])
    expect(spawned).toEqual([])
    const tab = useSessionStore.getState().sessions.find((s) => s.id === 'chat')
    expect(tab?.alive).toBe(false)
    expect(tab?.restoring).toBeFalsy()
    expect(tab?.name).toBe('Lane · chat')
    expect(tab?.claudeMode).toBe(true)
    expect(useSessionStore.getState().groups[0].sessionIds).toEqual(['chat'])
    expect(killed).toEqual([])
  })

  it('a stopped terminal of the server is placed stopped the same way', async () => {
    const term = owned('term', { transport: 'pty', claudeMode: false })
    const { attached } = placeRecords([term], null)
    expect(await attached).toEqual([])
    expect(spawned).toEqual([])
    const tab = useSessionStore.getState().sessions.find((s) => s.id === 'term')
    expect(tab?.alive).toBe(false)
    expect(tab?.claudeMode).toBe(false)
  })

  it('a record the server runs is taken in live, as before', async () => {
    const { attached } = placeRecords([owned('live', { running: true, live: true })], null)
    expect(await attached).toEqual(['live'])
    expect(spawned).toEqual([])
    expect(useSessionStore.getState().sessions.find((s) => s.id === 'live')?.alive).toBe(true)
  })

  it('a stopped record of this Mac still spawns, as before', async () => {
    const mine = { ...record('mine'), transport: 'events', windowKey: 'w1' } as SessionRecord
    const { attached } = placeRecords([mine], null)
    await flush()
    expect(spawned).toEqual(['mine'])
    pending.get('mine')!(true)
    expect(await attached).toEqual(['mine'])
  })
})

/**
 * Issue #183: after a renderer reload the server still holds every chat it
 * had registered, most of them with their provider never started. The restore
 * asked the server to spawn each of them again under the same id; every
 * spawn failed as a duplicate, and the failure took the tab out of the store
 * and out of its group. A record the host already runs (`running`) is taken
 * in from the record alone: no spawn, the same id, its group kept, and a chat
 * whose provider was not started stays dormant until it is opened.
 */
describe('a record the host already runs', () => {
  const chat = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord =>
    ({
      id,
      cwd: '/w',
      folderName: 'w',
      transport: 'events',
      running: true,
      live: false,
      claudeMode: true,
      codexMode: false,
      antigravityMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      ...extra
    }) as SessionRecord
  const claudeDormant = chat('claude-dormant', {
    claudeSessionId: '11111111-1111-4111-8111-111111111111',
    displayName: 'Renamed by the person',
    userRenamed: true,
    workspaceId: 'ws-a',
    view: { pluginId: 'clave.chat-view', viewId: 'chat' } as unknown as SessionRecord['view']
  })
  const codexDormant = chat('codex-dormant', {
    claudeMode: false,
    codexMode: true,
    codexThreadId: 'thread-1',
    codexAccountId: 'acct-2',
    codexAccountLabel: 'Work'
  })
  const claudeStarted = chat('claude-started', { live: true })
  const byId = (id: string): Session | undefined =>
    useSessionStore.getState().sessions.find((s) => s.id === id)
  const group = (sessionIds: string[]): SessionGroup => ({
    id: 'g1',
    name: 'Kept',
    sessionIds,
    collapsed: false,
    cwd: null,
    terminals: []
  })

  it('is placed and settled without a spawn, in the group that holds it', async () => {
    useSessionStore.setState({ groups: [group(['claude-dormant', 'codex-dormant'])] })
    const { placed, attached } = placeRecords([claudeDormant, codexDormant, claudeStarted], null)
    await flush()
    expect(spawned).toEqual([])
    expect(placed).toEqual(['claude-dormant', 'codex-dormant', 'claude-started'])
    expect((await attached).sort()).toEqual(['claude-dormant', 'claude-started', 'codex-dormant'])
    expect(ids()).toEqual(['claude-dormant', 'codex-dormant', 'claude-started'])
    expect(restoring()).toEqual([])
    expect(useSessionStore.getState().groups[0].sessionIds).toEqual([
      'claude-dormant',
      'codex-dormant'
    ])
  })

  it('keeps what the record says: names, workspace, view, provider refs', async () => {
    const { attached } = placeRecords([claudeDormant, codexDormant], 'ws-active')
    await attached
    expect(byId('claude-dormant')).toMatchObject({
      name: 'Renamed by the person',
      userRenamed: true,
      workspaceId: 'ws-a',
      claudeSessionId: '11111111-1111-4111-8111-111111111111',
      claudeMode: true,
      view: { pluginId: 'clave.chat-view', viewId: 'chat' }
    })
    expect(byId('codex-dormant')).toMatchObject({
      codexMode: true,
      claudeMode: false,
      codexAccountId: 'acct-2',
      codexAccountLabel: 'Work',
      workspaceId: 'ws-active'
    })
  })

  it('stays dormant when its provider was never started, and is alive (registered)', async () => {
    const { attached } = placeRecords([claudeDormant, codexDormant, claudeStarted], null)
    await attached
    expect(byId('claude-dormant')).toMatchObject({ dormant: true, alive: true })
    expect(byId('codex-dormant')).toMatchObject({ dormant: true, alive: true })
    expect(byId('claude-started')?.dormant).toBeUndefined()
    expect(byId('claude-started')?.alive).toBe(true)
  })

  it('is never spawned by a move either', async () => {
    expect(await adoptRecord(claudeDormant, null)).toBe('claude-dormant')
    expect(spawned).toEqual([])
    expect(byId('claude-dormant')).toMatchObject({ dormant: true, alive: true })
  })

  it('is taken in by the layout path with its dormancy', async () => {
    byIdRecords = [claudeDormant, claudeStarted, chat('cold', { running: undefined })]
    await adoptServerStartedSessions(['claude-dormant', 'claude-started', 'cold'])
    expect(spawned).toEqual([])
    // A record nothing runs is the restore's to bring back, not this path's.
    expect(ids()).toEqual(['claude-dormant', 'claude-started'])
    expect(byId('claude-dormant')).toMatchObject({ dormant: true, alive: true })
    expect(byId('claude-started')?.dormant).toBeUndefined()
  })

  it('keeps the tab that opened it, on both paths, so it folds under that parent (#259)', async () => {
    const parentId = '44444444-4444-4444-8444-444444444444'
    // A tab the server opened for an agent: taken in from its record alone.
    byIdRecords = [chat('delegated', { live: true, spawnedBy: parentId })]
    await adoptServerStartedSessions(['delegated'])
    expect(byId('delegated')?.spawnedBy).toBe(parentId)
    // A record the restore spawns: its placeholder and its settled tab alike.
    const { attached } = placeRecords([{ ...record('restored'), spawnedBy: parentId }], null)
    expect(byId('restored')?.spawnedBy).toBe(parentId)
    await flush()
    // The restore's spawn carries it as well: a later account switch
    // respawns from those options (V1-F1).
    expect(spawnOptions.get('restored')?.spawnedBy).toBe(parentId)
    for (const answer of [...pending.values()]) answer(true)
    await attached
    expect(byId('restored')?.spawnedBy).toBe(parentId)
    // A record without one opens as the user's own tab.
    byIdRecords = [chat('mine', { live: true })]
    await adoptServerStartedSessions(['mine'])
    expect(byId('mine')?.spawnedBy).toBeUndefined()
  })

  it('a terminal the host runs is placed live, in its group, without a spawn', async () => {
    useSessionStore.setState({ groups: [group(['term'])] })
    const term = {
      ...record('term'),
      tmuxName: 'clave-term',
      live: true,
      running: true
    } as SessionRecord
    const { attached } = placeRecords([term], null)
    expect(await attached).toEqual(['term'])
    expect(spawned).toEqual([])
    expect(byId('term')).toMatchObject({ alive: true })
    expect(byId('term')?.dormant).toBeUndefined()
    expect(useSessionStore.getState().groups[0].sessionIds).toEqual(['term'])
  })

  // A chat whose provider ended is still held by the host, unstarted to the
  // records (`live` false, as an unopened one). The kernel's own word tells
  // the two apart: an ended one comes back ended, never as a usable tab.
  it('comes back ended when the kernel says its session ended', async () => {
    kernel = [
      { id: 'claude-dormant', state: 'idle' },
      { id: 'codex-dormant', state: 'ended' }
    ]
    const { attached } = placeRecords([claudeDormant, codexDormant], null)
    await attached
    await flush()
    expect(byId('claude-dormant')).toMatchObject({ alive: true, dormant: true })
    expect(byId('codex-dormant')).toMatchObject({ alive: false, activityStatus: 'ended' })
    expect(spawned).toEqual([])
  })

  it('the layout path brings an ended chat back ended too', async () => {
    kernel = [{ id: 'claude-dormant', state: 'ended' }]
    byIdRecords = [claudeDormant]
    await adoptServerStartedSessions(['claude-dormant'])
    expect(byId('claude-dormant')).toMatchObject({ alive: false, activityStatus: 'ended' })
  })

  // V1-F3: the kernel's answer is a snapshot taken when asked. A word, or a
  // restart onto another account, that reaches the tab while it is on its way
  // is newer: an `ended` in the old snapshot must not end the tab under it.
  describe('an ended snapshot that arrives after a newer word', () => {
    const asked = async (): Promise<void> => {
      for (let i = 0; i < 20 && listCalls === 0; i++) await flush()
      expect(listCalls).toBe(1)
    }
    const working = (id: string): void => {
      useSessionStore.getState().setAgentState(id, 'working')
      useSessionStore.getState().setSessionActivity(id, 'working')
    }

    it('keeps a working word that came in meanwhile (layout path)', async () => {
      kernel = [{ id: 'claude-started', state: 'ended' }]
      byIdRecords = [claudeStarted]
      holdList()
      const adoption = adoptServerStartedSessions(['claude-started'])
      await asked()
      expect(byId('claude-started')?.alive).toBe(true)
      working('claude-started')
      listGate!.release()
      await adoption
      expect(byId('claude-started')).toMatchObject({
        alive: true,
        agentState: 'working',
        activityStatus: 'working'
      })
      expect(spawned).toEqual([])
    })

    it('keeps a restart onto another account, and its working word', async () => {
      kernel = [{ id: 'claude-started', state: 'ended' }]
      byIdRecords = [claudeStarted]
      holdList()
      const adoption = adoptServerStartedSessions(['claude-started'])
      await asked()
      useSessionStore.getState().applySessionRestart('claude-started', {
        claudeSessionId: null,
        claudeProfileId: 'new-test-profile'
      })
      working('claude-started')
      listGate!.release()
      await adoption
      expect(byId('claude-started')).toMatchObject({
        alive: true,
        agentState: 'working',
        activityStatus: 'working',
        restartEpoch: 1,
        claudeProfileId: 'new-test-profile'
      })
    })

    it('keeps a restart that came in meanwhile even before any word', async () => {
      kernel = [{ id: 'claude-started', state: 'ended' }]
      byIdRecords = [claudeStarted]
      holdList()
      const adoption = adoptServerStartedSessions(['claude-started'])
      await asked()
      useSessionStore.getState().applySessionRestart('claude-started', { claudeSessionId: null })
      listGate!.release()
      await adoption
      expect(byId('claude-started')).toMatchObject({ alive: true, restartEpoch: 1 })
    })

    it('keeps a working word that came in meanwhile (restore path)', async () => {
      kernel = [{ id: 'codex-dormant', state: 'ended' }]
      holdList()
      const { attached } = placeRecords([codexDormant], null)
      await attached
      await asked()
      working('codex-dormant')
      listGate!.release()
      for (let i = 0; i < 5; i++) await flush()
      expect(byId('codex-dormant')).toMatchObject({
        alive: true,
        agentState: 'working',
        activityStatus: 'working'
      })
    })

    it('still ends a tab nothing touched while the answer was on its way', async () => {
      kernel = [{ id: 'claude-started', state: 'ended' }]
      byIdRecords = [claudeStarted]
      holdList()
      const adoption = adoptServerStartedSessions(['claude-started'])
      await asked()
      listGate!.release()
      await adoption
      expect(byId('claude-started')).toMatchObject({ alive: false, activityStatus: 'ended' })
    })
  })

  it('a cold chat record still spawns, dormant, as before', async () => {
    const cold = chat('cold', { running: undefined })
    const { attached } = placeRecords([cold], null)
    await flush()
    expect(spawned).toEqual(['cold'])
    pending.get('cold')!(true)
    await attached
    expect(byId('cold')?.dormant).toBe(true)
  })

  it('a terminal record still spawns, live or dead, as before', async () => {
    const live = { ...record('pty-live'), tmuxName: 'clave-live', live: true } as SessionRecord
    const dead = record('pty-dead')
    const { attached } = placeRecords([live, dead], null)
    await flush()
    expect(spawned).toEqual(['pty-live', 'pty-dead'])
    for (const answer of [...pending.values()]) answer(true)
    expect((await attached).sort()).toEqual(['pty-dead', 'pty-live'])
  })

  it('closed while the restore runs: the close owns it, nothing is killed here', async () => {
    const { attached } = placeRecords([claudeDormant], null)
    useSessionStore.setState((state) => ({
      sessions: state.sessions.filter((s) => s.id !== 'claude-dormant')
    }))
    await attached
    expect(killed).toEqual([])
    expect(ids()).toEqual([])
  })
})

/**
 * Which wave or lane a tab works on (PRDCT-4123) is on its record, and the
 * restore keeps two copies of a tab built from one: `sessionFromRecord` (a
 * record the restore spawns, its placeholder and its settled tab) and
 * `sessionOfRecord` (a record the host already runs, on the restore and on
 * the layout path). Each must carry the assignment, or the sidebar draws the
 * tab as an ordinary row after a restart.
 */
describe('the work a record carries', () => {
  const work: WorkAssignment = {
    unit: 'lane-a',
    kind: 'lane',
    label: 'Pair the phone',
    wave: 'wave-1',
    waveLabel: 'Mobile beta',
    role: 'verifier',
    standing: 'current',
    joinedAt: 10,
    since: 20
  }
  const workOf = (id: string): Session['work'] =>
    useSessionStore.getState().sessions.find((s) => s.id === id)?.work

  it('a record the restore spawns keeps it, placed and once its spawn settles', async () => {
    const { placed, attached } = placeRecords([{ ...record('restored'), work }], null)
    expect(placed).toEqual(['restored'])
    expect(workOf('restored')).toEqual(work)
    await flush()
    expect(spawned).toEqual(['restored'])
    pending.get('restored')!(true)
    expect(await attached).toEqual(['restored'])
    expect(restoring()).toEqual([])
    expect(workOf('restored')).toEqual(work)
  })

  it('a record the host already runs keeps it on the restore', async () => {
    const running = { ...record('running'), live: true, running: true, work } as SessionRecord
    const { attached } = placeRecords([running], null)
    expect(await attached).toEqual(['running'])
    expect(spawned).toEqual([])
    expect(workOf('running')).toEqual(work)
  })

  it('a tab the server opened keeps it on the layout path', async () => {
    byIdRecords = [{ ...record('opened'), live: true, running: true, work } as SessionRecord]
    await adoptServerStartedSessions(['opened'])
    expect(spawned).toEqual([])
    expect(workOf('opened')).toEqual(work)
  })
})

/** Which projects a tab works on (PRDCT-5179) makes the same trip as its
 *  work: both copies of a tab built from its record carry it. */
describe('the projects a record carries', () => {
  const projects: TabProjects = {
    status: 'decided',
    picks: [{ file: '/w/atlas.clave', name: 'Atlas', p: 0.95 }],
    fits: 0.9,
    readAt: 10,
    model: 'jev-test',
    basis: 'basis-1'
  }
  const projectsOf = (id: string): Session['projects'] =>
    useSessionStore.getState().sessions.find((s) => s.id === id)?.projects

  it('a record the restore spawns keeps it', async () => {
    const { attached } = placeRecords([{ ...record('read'), projects }], null)
    expect(projectsOf('read')).toEqual(projects)
    await flush()
    pending.get('read')!(true)
    expect(await attached).toEqual(['read'])
    expect(projectsOf('read')).toEqual(projects)
  })

  it('a tab the server opened keeps it on the layout path', async () => {
    byIdRecords = [
      { ...record('opened-read'), live: true, running: true, projects } as SessionRecord
    ]
    await adoptServerStartedSessions(['opened-read'])
    expect(projectsOf('opened-read')).toEqual(projects)
  })
})

/** The plan the agent wrote makes the same trip (PRDCT-5399): both copies
 *  of a tab built from its record carry it, so a tab restored, re-homed or
 *  opened by the server shows its plan's button. Its limit report does not:
 *  this Mac's account policy acts on a report as news (a move, a proposal),
 *  and one a quit carried over may be hours old, the person's pin and
 *  dismissals gone with the window. */
describe('the plan a record carries, and the limit report it does not', () => {
  const report = { scope: 'credits' as const, resetsAt: 12 }
  const tabOf = (id: string): Session | undefined =>
    useSessionStore.getState().sessions.find((s) => s.id === id)

  it('a record the restore spawns keeps its plan and takes no report; a listing’s null is none', async () => {
    const { attached } = placeRecords(
      [
        { ...record('out'), limitReported: report, planFilePath: '/plans/out.md' },
        { ...record('fine'), limitReported: null, planFilePath: null }
      ],
      null
    )
    expect(tabOf('out')?.planFilePath).toBe('/plans/out.md')
    expect(tabOf('out')?.limitReported ?? null).toBeNull()
    await flush()
    pending.get('out')!(true)
    pending.get('fine')!(true)
    expect(await attached).toEqual(expect.arrayContaining(['out', 'fine']))
    expect(tabOf('out')?.planFilePath).toBe('/plans/out.md')
    expect(tabOf('out')?.limitReported ?? null).toBeNull()
    expect(tabOf('fine')?.limitReported ?? null).toBeNull()
    expect(tabOf('fine')?.planFilePath).toBeNull()
  })

  it('a tab the server opened keeps its plan on the layout path, and takes no report', async () => {
    byIdRecords = [
      {
        ...record('opened-out'),
        live: true,
        running: true,
        limitReported: report,
        planFilePath: '/plans/opened.md'
      } as SessionRecord
    ]
    await adoptServerStartedSessions(['opened-out'])
    expect(tabOf('opened-out')?.planFilePath).toBe('/plans/opened.md')
    expect(tabOf('opened-out')?.limitReported ?? null).toBeNull()
  })
})

/**
 * PRDCT-5166: the writing style a tab's agent was given rides on the tab, so
 * the window's `clave_list` says it. Each path that builds a tab from a record
 * must carry it: the restore spawn (from its answer), a record the host runs
 * and a tab the server opened (from the record).
 */
describe('the writing style a record carries', () => {
  const styleOf = (id: string): string | undefined =>
    useSessionStore.getState().sessions.find((s) => s.id === id)?.writingStyle

  it('a record the restore spawns is placed with it, then takes the style its spawn applied', async () => {
    const { attached } = placeRecords(
      [{ ...record('restored'), writingStyle: 'quiet' } as SessionRecord],
      null
    )
    expect(styleOf('restored')).toBe('quiet')
    await flush()
    spawnAnswerExtra = { writingStyle: 'quiet' }
    pending.get('restored')!(true)
    expect(await attached).toEqual(['restored'])
    expect(styleOf('restored')).toBe('quiet')
  })

  it('a restore whose spawn applied none has none, whatever the record said', async () => {
    const { attached } = placeRecords(
      [{ ...record('restored'), writingStyle: 'quiet' } as SessionRecord],
      null
    )
    await flush()
    pending.get('restored')!(true)
    expect(await attached).toEqual(['restored'])
    expect(styleOf('restored')).toBeUndefined()
  })

  it('a record the host already runs keeps it on the restore', async () => {
    const running = {
      ...record('running'),
      live: true,
      running: true,
      writingStyle: 'brief'
    } as SessionRecord
    const { attached } = placeRecords([running], null)
    expect(await attached).toEqual(['running'])
    expect(spawned).toEqual([])
    expect(styleOf('running')).toBe('brief')
  })

  it('a tab the server opened keeps it on the layout path, and one on none has none', async () => {
    byIdRecords = [
      { ...record('opened'), live: true, running: true, writingStyle: 'brief' } as SessionRecord,
      { ...record('plain'), live: true, running: true } as SessionRecord
    ]
    await adoptServerStartedSessions(['opened', 'plain'])
    expect(spawned).toEqual([])
    expect(styleOf('opened')).toBe('brief')
    expect(styleOf('plain')).toBeUndefined()
  })
})

/**
 * PRDCT-4236: the boot restore brings a chat back in the mode and at the
 * effort it was RUNNING in, the Resume's own rule (`runtimeChoices`), not
 * only on its launch flag.
 */
describe('the restore spawn keeps the record’s live mode and effort', () => {
  const spawnOf = async (over: Partial<SessionRecord>): Promise<Record<string, unknown>> => {
    const { attached } = placeRecords([{ ...record('r'), ...over } as SessionRecord], null)
    await flush()
    const options = spawnOptions.get('r') ?? {}
    for (const answer of [...pending.values()]) answer(true)
    await attached
    return options
  }

  it('a mode short of bypass is passed as the mode, bypass kept reachable when it was launched with it', async () => {
    const options = await spawnOf({ dangerousMode: true, permissionMode: 'plan', effort: 'high' })
    expect(options).toMatchObject({
      dangerousMode: false,
      permissionMode: 'plan',
      allowDangerous: true,
      effort: 'high'
    })
  })

  it('a reported bypass is the dangerous flag, no mode passed', async () => {
    const options = await spawnOf({ dangerousMode: false, permissionMode: 'bypassPermissions' })
    expect(options).toMatchObject({ dangerousMode: true })
    expect(options).not.toHaveProperty('permissionMode')
    expect(options).not.toHaveProperty('effort')
  })

  it('a record with no reported mode keeps its launch flag', async () => {
    const options = await spawnOf({ dangerousMode: true })
    expect(options).toMatchObject({ dangerousMode: true })
    expect(options).not.toHaveProperty('allowDangerous')
  })
})

// Lane D (PRDCT-4427): an OpenCode chat comes back on the OpenCode session its
// record keeps, as a Codex chat does on its thread.
describe('the restore spawn resumes an OpenCode chat’s session', () => {
  const spawnOf = async (over: Partial<SessionRecord>): Promise<Record<string, unknown>> => {
    const { attached } = placeRecords([{ ...record('r'), ...over } as SessionRecord], null)
    await flush()
    const options = spawnOptions.get('r') ?? {}
    for (const answer of [...pending.values()]) answer(true)
    await attached
    return options
  }

  it('passes the record’s OpenCode session as the resume', async () => {
    const options = await spawnOf({
      transport: 'events',
      claudeMode: false,
      opencodeMode: true,
      launchProfileId: 'opencode-chat',
      opencodeSessionId: 'ses_0abc'
    })
    expect(options).toMatchObject({ opencodeMode: true, resumeSessionId: 'ses_0abc' })
  })

  it('resumes nothing for an OpenCode record with no session yet', async () => {
    const options = await spawnOf({ claudeMode: false, opencodeMode: true })
    expect(options).not.toHaveProperty('resumeSessionId')
  })
})

// An Antigravity chat comes back on the conversation its record keeps
// (`session/load` over `agy acp`).
describe('the restore spawn resumes an Antigravity chat’s conversation', () => {
  const spawnOf = async (over: Partial<SessionRecord>): Promise<Record<string, unknown>> => {
    const { attached } = placeRecords([{ ...record('r'), ...over } as SessionRecord], null)
    await flush()
    const options = spawnOptions.get('r') ?? {}
    for (const answer of [...pending.values()]) answer(true)
    await attached
    return options
  }

  it('passes the record’s Antigravity conversation as the resume', async () => {
    const options = await spawnOf({
      transport: 'events',
      claudeMode: false,
      antigravityMode: true,
      launchProfileId: 'antigravity-chat',
      antigravitySessionId: '70ec1049-f3e9-46a9-bd24-382267964044'
    })
    expect(options).toMatchObject({
      antigravityMode: true,
      resumeSessionId: '70ec1049-f3e9-46a9-bd24-382267964044'
    })
  })

  it('resumes nothing for an Antigravity record with no conversation yet', async () => {
    const options = await spawnOf({ claudeMode: false, antigravityMode: true })
    expect(options).not.toHaveProperty('resumeSessionId')
  })
})

// A Mistral Vibe tab comes back as a Vibe tab, on its session and on the
// policy and the thinking level it was running on; main decides whether the
// session can be resumed or starts fresh under that id.
describe('the restore spawn brings a Mistral Vibe tab back', () => {
  const spawnOf = async (over: Partial<SessionRecord>): Promise<Record<string, unknown>> => {
    const { attached } = placeRecords([{ ...record('r'), ...over } as SessionRecord], null)
    await flush()
    const options = spawnOptions.get('r') ?? {}
    for (const answer of [...pending.values()]) answer(true)
    await attached
    return options
  }
  const vibe = { claudeMode: false, vibeMode: true } as const

  it('as a Vibe tab, on its session, never as Claude', async () => {
    const options = await spawnOf({
      ...vibe,
      vibeSessionId: '0b8f5c1e-3d2a-4f6b-9c7d-1e2f3a4b5c6d'
    })
    expect(options).toMatchObject({
      vibeMode: true,
      claudeMode: false,
      resumeSessionId: '0b8f5c1e-3d2a-4f6b-9c7d-1e2f3a4b5c6d'
    })
    expect(useSessionStore.getState().sessions.find((s) => s.id === 'r')?.vibeMode).toBe(true)
  })

  it('keeps Ask as its mode and its thinking level as the effort', async () => {
    const options = await spawnOf({ ...vibe, permissionMode: 'ask', effort: 'high' })
    expect(options).toMatchObject({
      vibeMode: true,
      dangerousMode: false,
      permissionMode: 'ask',
      effort: 'high'
    })
  })

  it('reads auto-approve as the dangerous flag, no mode passed', async () => {
    const options = await spawnOf({ ...vibe, permissionMode: 'auto-approve' })
    expect(options).toMatchObject({ vibeMode: true, dangerousMode: true })
    expect(options).not.toHaveProperty('permissionMode')
  })

  it('carries no Antigravity setting, whatever the record holds', async () => {
    const options = await spawnOf({ ...vibe, permissionDefault: 'plan' })
    expect(options).not.toHaveProperty('permissionDefault')
  })

  it('resumes nothing for a Vibe record with no session', async () => {
    const options = await spawnOf({ ...vibe })
    expect(options).not.toHaveProperty('resumeSessionId')
  })
})

// A Vibe chat comes back on the `vibe-acp` session its record keeps, in the
// mode that was picked; a chat with none picked runs on Vibe's own, which the
// session keeps.
describe('the restore spawn brings a Mistral Vibe chat back', () => {
  const spawnOf = async (over: Partial<SessionRecord>): Promise<Record<string, unknown>> => {
    const { attached } = placeRecords([{ ...record('r'), ...over } as SessionRecord], null)
    await flush()
    const options = spawnOptions.get('r') ?? {}
    for (const answer of [...pending.values()]) answer(true)
    await attached
    return options
  }
  const chat = {
    adapterId: 'vibe-chat',
    transport: 'events',
    claudeMode: false,
    vibeMode: true,
    vibeSessionId: '6f1d2c3b-4a5e-4f60-8b7a-9c8d7e6f5a4b',
    launchProfileId: 'vibe-chat',
    dangerousMode: false
  } as const

  it('on its chat profile and its session, in the mode picked', async () => {
    const options = await spawnOf({ ...chat, permissionMode: 'accept-edits' })
    expect(options).toMatchObject({
      vibeMode: true,
      claudeMode: false,
      resumeSessionId: '6f1d2c3b-4a5e-4f60-8b7a-9c8d7e6f5a4b',
      permissionMode: 'accept-edits',
      dangerousMode: false,
      launchProfileId: 'vibe-chat'
    })
  })

  it('reads auto-approve on the record as the dangerous flag, no mode passed', async () => {
    const options = await spawnOf({ ...chat, permissionMode: 'auto-approve' })
    expect(options).toMatchObject({ dangerousMode: true, launchProfileId: 'vibe-chat' })
    expect(options).not.toHaveProperty('permissionMode')
  })

  it("passes neither a mode nor the dangerous flag when none was picked: Vibe's own stands", async () => {
    const options = await spawnOf({ ...chat })
    expect(options).toMatchObject({
      dangerousMode: false,
      resumeSessionId: '6f1d2c3b-4a5e-4f60-8b7a-9c8d7e6f5a4b'
    })
    expect(options).not.toHaveProperty('permissionMode')
  })
})
