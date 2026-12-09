/**
 * What a window does with a copy of the registry and the pins that arrives
 * from outside: another window's change, the server's own copy read at the
 * push socket's welcome, or the answer of a write of its own (wave 5, lane A,
 * PRDCT-3405 and PRDCT-3264).
 *
 * The copy carries a stamp, the revision of the state in the process that
 * holds it and that process's id. The window keeps the last stamp it loaded,
 * wrote or took in: a copy that is not newer is dropped, which is what keeps
 * the catch-up read at a welcome from resetting the pins the boot refresh
 * wrote after the read went out; a copy that lands while the window's own
 * writes are in flight waits for the last of them; a landed write answers the
 * whole state as it left it and the window folds that answer like a change,
 * so a change of another window that landed between this window's read and
 * its write is not lost (round 1 of the lane's verifier); a copy from another
 * instance is merged in, the window keeping the partitions it wrote this
 * session and taking the other instance's copy of the rest. And a copy that
 * is folded is recorded as persisted BEFORE the store is set, so the
 * persistence subscriber writes nothing back (the fold's old order wrote
 * every folded partition back with this window's origin, one change landing
 * as three writes).
 *
 * The stores read localStorage and the preload bridge at import time, so
 * both are stubbed first, as group-dissolve.test.ts does; the bridge's
 * workspace writes answer when the test says, with the stamp it gives and
 * the state the server would hold after the write (this window's own, unless
 * the test names what else landed there).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resourceKey } from '@clave/contract/fleet'
import type { PinnedGroup } from '../store/session-types'

// The pinned store resolves a pin's account through the usage store, which
// binds window events at import; the test needs no account.
vi.mock('./switch-account', () => ({
  resolveAccountRef: () => ({ id: 'default', label: 'Default' })
}))

type Stamp = { revision: number; instance: string }
type State = { workspaces: unknown[]; pins: unknown[] } & Partial<Stamp>
/** What a landed write answers: its stamp, and the state after it (this
 *  window's own registry and pins unless the test names what else landed). */
type Answer = Stamp & { workspaces?: unknown[]; pins?: unknown[] }
type Write = {
  kind: 'pins' | 'registry'
  scope?: string | null
  pins?: unknown[]
  land: (answer: Answer | { ok: false }) => Promise<void>
  /** The write's promise rejects (a transport failure, not a refusal). */
  fail: (error: Error) => Promise<void>
}

const WS = { id: 'ws1', name: 'One', rootDir: '/w', profileFile: null, createdAt: 1 }
const WS2 = { id: 'ws2', name: 'Two', rootDir: '/w2', profileFile: null, createdAt: 2 }

/** The writes the bridge received and has not answered yet. */
const writes: Write[] = []
/** What `workspaceLoad` answers at the next boot. */
let loaded: State & { version: 1; lastActiveWorkspaceId: null; pinsMigrated: true } = boot(0)
/** The listener the module bound on `onWorkspaceStateChanged`. */
let fold: ((state: State) => void) | null = null
/** What the window told main it now shows (`windowSetWorkspace`). */
const switches: unknown[] = []

function boot(revision: number, pins: unknown[] = [], instance = 'main'): typeof loaded {
  return {
    version: 1,
    workspaces: [WS],
    lastActiveWorkspaceId: null,
    pinsMigrated: true,
    pins,
    revision,
    instance
  }
}

const pin = (id: string, name = id, workspaceId: string | null = 'ws1'): PinnedGroup =>
  ({
    id,
    name,
    cwd: '/w',
    color: null,
    prompt: null,
    sessions: [],
    terminals: [],
    createdAt: 1,
    filePath: null,
    rootDir: null,
    workspaceRoot: null,
    toolbar: false,
    logo: null,
    category: null,
    discoveredBy: null,
    workspaceId,
    activeGroupId: null,
    visible: false
  }) as unknown as PinnedGroup

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

let actions: typeof import('./workspace-actions')
let usePinnedStore: typeof import('../store/pinned-store').usePinnedStore
let serializePinnedGroups: typeof import('../store/pinned-store').serializePinnedGroups
let useWorkspaceStore: typeof import('../store/workspace-store').useWorkspaceStore

beforeAll(() => {
  const mem = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  }
  ;(globalThis as unknown as { window: unknown }).window = globalThis
  const pending = (kind: Write['kind'], extra: Partial<Write>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      writes.push({
        kind,
        ...extra,
        fail: async (error) => {
          reject(error)
          await tick()
        },
        land: async (answer) => {
          resolve(
            'ok' in answer
              ? answer
              : {
                  ok: true,
                  workspaces: answer.workspaces ?? useWorkspaceStore.getState().workspaces,
                  pins:
                    answer.pins ?? serializePinnedGroups(usePinnedStore.getState().pinnedGroups),
                  revision: answer.revision,
                  instance: answer.instance
                }
          )
          await tick()
        }
      })
    })
  ;(globalThis as unknown as { electronAPI: unknown }).electronAPI = {
    killSession: async () => undefined,
    captureTabClosed: () => {},
    windowIdentity: async () => ({
      windowId: 1,
      windowKey: 'win-1',
      workspaceId: 'ws1',
      isPrimary: true
    }),
    workspaceLoad: async () => loaded,
    workspaceUpdatePins: (scope: string | null, pins: unknown[]) =>
      pending('pins', { scope, pins }),
    workspaceUpdateRegistry: () => pending('registry', {}),
    windowSetWorkspace: async (id: unknown) => {
      switches.push(id)
      return { ok: true }
    },
    onWindowIdentityChanged: () => () => {},
    onWorkspaceStateChanged: (cb: (state: State) => void) => {
      fold = cb
      return () => {}
    },
    watchClaveFile: async () => undefined,
    unwatchClaveFile: async () => undefined
  }
})

beforeEach(async () => {
  // Fresh module state per test: the stamp, the in-flight count, the written
  // partitions and the persisted record are the module's own.
  vi.resetModules()
  writes.length = 0
  switches.length = 0
  fold = null
  loaded = boot(0)
  actions = await import('./workspace-actions')
  const pinned = await import('../store/pinned-store')
  usePinnedStore = pinned.usePinnedStore
  serializePinnedGroups = pinned.serializePinnedGroups
  useWorkspaceStore = (await import('../store/workspace-store')).useWorkspaceStore
})

const names = (): string[] => usePinnedStore.getState().pinnedGroups.map((p) => p.name)
const registry = (): string[] => useWorkspaceStore.getState().workspaces.map((w) => w.id)
const landAll = async (answer: Answer): Promise<void> => {
  for (const w of writes.splice(0)) await w.land(answer)
}
const scopes = (): Array<string | null | 'registry'> =>
  writes.map((w) => (w.kind === 'pins' ? w.scope! : 'registry'))
const fromServer = (revision: number, pins: unknown[], instance = 'main'): State => ({
  workspaces: [WS],
  pins,
  revision,
  instance
})

describe('a fold is recorded as persisted before the store is set (PRDCT-3264)', () => {
  it('writes nothing back when it takes in another window’s change', async () => {
    loaded = boot(3, [pin('a', 'A')])
    await actions.bootWorkspaces()
    expect(writes).toHaveLength(0)
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 3, instance: 'main' })
    fold!(fromServer(4, [pin('a', 'A'), pin('b', 'B')]))
    await tick()
    expect(names()).toEqual(['A', 'B'])
    expect(writes).toHaveLength(0)
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 4, instance: 'main' })
    // A change of this window's own after the fold is written once, as before.
    usePinnedStore.getState().addPinnedGroup(pin('c', 'C'))
    expect(scopes()).toEqual(['ws1'])
  })

  it('keeps the runtime state of a pin it already shows, and takes a deletion made elsewhere', async () => {
    loaded = boot(1, [pin('a', 'A'), pin('b', 'B')])
    await actions.bootWorkspaces()
    usePinnedStore.getState().setActiveGroupId('a', 'g-live')
    usePinnedStore.getState().setVisible('a', true)
    fold!(fromServer(2, [pin('a', 'A renamed')]))
    expect(names()).toEqual(['A renamed'])
    expect(usePinnedStore.getState().pinnedGroups[0]).toMatchObject({
      activeGroupId: 'g-live',
      visible: true
    })
    expect(writes).toHaveLength(0)
  })

  it('writes nothing back on the answer of its own write either', async () => {
    loaded = boot(1, [pin('a', 'A')])
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B'))
    expect(scopes()).toEqual(['ws1'])
    await landAll({ revision: 2, instance: 'main' })
    expect(names()).toEqual(['A', 'B'])
    expect(writes).toHaveLength(0)
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 2, instance: 'main' })
  })
})

describe('a window keeps the pins it just loaded (PRDCT-3405)', () => {
  it('drops a copy that is not newer than what it holds', async () => {
    loaded = boot(5, [pin('a', 'A')])
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B'))
    await landAll({ revision: 6, instance: 'main' })
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 6, instance: 'main' })
    // The server's copy read before the write and answered after it.
    fold!(fromServer(5, [pin('a', 'A')]))
    fold!(fromServer(6, [pin('a', 'A'), pin('b', 'B')]))
    expect(names()).toEqual(['A', 'B'])
    expect(writes).toHaveLength(0)
    // A newer one lands.
    fold!(fromServer(7, [pin('b', 'B')]))
    expect(names()).toEqual(['B'])
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 7, instance: 'main' })
  })

  it('holds a copy while its own write is in flight, and drops it once the write’s answer overtakes it', async () => {
    // The race lane C of wave 4 met: the catch-up read goes out, the boot
    // refresh adds a pin and writes, the read answers with the older copy.
    loaded = boot(5, [pin('a', 'A')])
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B'))
    expect(writes).toHaveLength(1)
    fold!(fromServer(5, [pin('a', 'A')]))
    // Held: nothing folded over the pin the window just added.
    expect(names()).toEqual(['A', 'B'])
    await landAll({ revision: 6, instance: 'main' })
    expect(names()).toEqual(['A', 'B'])
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 6, instance: 'main' })
    expect(writes).toHaveLength(0)
  })

  it('folds the newest copy held during its writes once they land, when it is still newer', async () => {
    loaded = boot(5, [pin('a', 'A')])
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B'))
    // Another window wrote twice meanwhile, the second after this window's
    // write landed on the server: 6 is this window's, 7 the other's.
    fold!(fromServer(7, [pin('a', 'A'), pin('b', 'B'), pin('c', 'C')]))
    fold!(fromServer(5, [pin('a', 'A')]))
    expect(names()).toEqual(['A', 'B'])
    await landAll({ revision: 6, instance: 'main' })
    expect(names()).toEqual(['A', 'B', 'C'])
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 7, instance: 'main' })
    expect(writes).toHaveLength(0)
  })

  it('waits for every write in flight, not the first to land', async () => {
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('a', 'A'))
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B', null))
    // The second change re-sends the ws1 partition too, its first write
    // still out (the persistence subscriber compares with what LANDED): three
    // writes in flight. The copy is held at a revision BETWEEN the landings
    // (round 1 of the verifier): released at the first landing it would be
    // applied as newer and reset the pins; released at the last, it is older
    // than the last answer and dropped.
    expect(scopes()).toEqual(['ws1', 'ws1', null])
    await writes[0].land({ revision: 2, instance: 'main' })
    fold!(fromServer(3, [pin('z', 'Z')]))
    expect(names()).toEqual(['A', 'B'])
    await writes[1].land({ revision: 4, instance: 'main' })
    expect(names()).toEqual(['A', 'B'])
    // The answers are held with the copy: nothing is known past the boot
    // read until the last write has landed.
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 1, instance: 'main' })
    await writes[2].land({ revision: 5, instance: 'main' })
    expect(names()).toEqual(['A', 'B'])
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 5, instance: 'main' })
  })

  it('learns through its write’s answer what another window wrote meanwhile', async () => {
    // Window B's write to ws2 lands at 6 while this window's ws1 write is
    // out; B's event is held and then older than this window's answer at 7.
    // The answer carries the whole state, B's pin and workspace with it
    // (round 1 of the verifier, F1).
    loaded = boot(5, [pin('a', 'A')])
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B'))
    fold!({
      workspaces: [WS, WS2],
      pins: [pin('a', 'A'), pin('c', 'C', 'ws2')],
      revision: 6,
      instance: 'main'
    })
    expect(names()).toEqual(['A', 'B'])
    await landAll({
      revision: 7,
      instance: 'main',
      workspaces: [WS, WS2],
      pins: [pin('a', 'A'), pin('c', 'C', 'ws2'), pin('b', 'B')]
    })
    expect(names()).toEqual(['A', 'C', 'B'])
    expect(registry()).toEqual(['ws1', 'ws2'])
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 7, instance: 'main' })
    expect(writes).toHaveLength(0)
    // The same with no hold: B's event arrives after the answer, is older,
    // and is dropped; the answer had already brought C.
    fold!({
      workspaces: [WS, WS2],
      pins: [pin('a', 'A'), pin('c', 'C', 'ws2')],
      revision: 6,
      instance: 'main'
    })
    expect(names()).toEqual(['A', 'C', 'B'])
    // And a later write of ws2 here carries C, not a stale copy without it.
    usePinnedStore.getState().addPinnedGroup(pin('d', 'D', 'ws2'))
    const ws2 = writes.find((w) => w.scope === 'ws2')
    expect((ws2?.pins as PinnedGroup[]).map((p) => p.name)).toEqual(['C', 'D'])
  })

  it('a window’s own answer never moves it off its workspace: the landing is its caller’s', async () => {
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    useWorkspaceStore.setState({ workspaces: [WS, WS2], activeWorkspaceId: 'ws2' })
    // The window removed ws2 itself: its answer lacks ws2, and the fold must
    // not land anywhere; removeWorkspace does, after the write.
    useWorkspaceStore.setState({ workspaces: [WS] })
    const written = actions.persistWorkspaceRegistry()
    await writes[0].land({ revision: 2, instance: 'main', workspaces: [WS], pins: [] })
    await written
    expect(switches).toEqual([])
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 2, instance: 'main' })
    // removeWorkspace lands the window itself, after the write; then another
    // window's change that removes the workspace it landed on does land it.
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws1' })
    fold!({ workspaces: [], pins: [], revision: 3, instance: 'main' })
    expect(switches).toEqual([null])
  })

  it('adopts a copy from another instance by partition: its own where it wrote, the copy’s elsewhere', async () => {
    // Attached, a window that booted on main's copy and reached the server
    // later: the server's stamp is another instance's. The window wrote ws1
    // this session (its boot refresh); ws2 and the registry it did not.
    loaded = boot(9, [pin('a', 'A'), pin('old', 'Old', 'ws2')], 'main')
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B'))
    await landAll({ revision: 10, instance: 'main' })
    fold!({
      workspaces: [WS, WS2],
      pins: [pin('x', 'X'), pin('y', 'Y', 'ws2')],
      revision: 5,
      instance: 'server'
    })
    // ws1 is this window's (X is not taken); ws2 is the server's (Old goes,
    // Y comes); the registry is the server's.
    expect(names()).toEqual(['Y', 'A', 'B'])
    expect(registry()).toEqual(['ws1', 'ws2'])
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 5, instance: 'server' })
    // Only what is this window's own is written to the new source.
    expect(scopes()).toEqual(['ws1'])
    expect((writes[0].pins as PinnedGroup[]).map((p) => p.name)).toEqual(['A', 'B'])
    await landAll({ revision: 6, instance: 'server' })
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 6, instance: 'server' })
    // From then on the server's revisions are the ones compared.
    fold!(fromServer(6, [], 'server'))
    expect(names()).toEqual(['Y', 'A', 'B'])
    fold!(fromServer(7, [pin('b', 'B')], 'server'))
    expect(names()).toEqual(['B'])
  })

  it('writes the registry it changed and a partition it emptied to the instance it adopts', async () => {
    // Both workspaces registered at boot: a pin of an unregistered one is
    // dropped by the boot's reconciliation.
    loaded = { ...boot(1, [pin('a', 'A'), pin('q', 'Q', 'ws2')], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    const renamed = actions.renameWorkspace('ws2', 'Deux')
    await landAll({ revision: 2, instance: 'main' })
    await renamed
    usePinnedStore.getState().removePinnedGroup('q')
    expect(scopes()).toEqual(['ws2'])
    await landAll({ revision: 3, instance: 'main' })
    // The answer's fold records the emptied partition as empty: nothing goes
    // out again (the first fix round sent it empty at every answer, without end).
    expect(writes).toHaveLength(0)
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 3, instance: 'main' })
    fold!({
      workspaces: [WS],
      pins: [pin('q', 'Q', 'ws2'), pin('s', 'S')],
      revision: 0,
      instance: 'server'
    })
    // The emptied ws2 is this window's and goes out empty (Q is not taken);
    // ws1, which this window never wrote, is the copy's (A gives way to S);
    // the registry it renamed goes out too and is kept over the copy's.
    expect(names()).toEqual(['S'])
    expect(useWorkspaceStore.getState().workspaces.map((w) => w.name)).toEqual(['One', 'Deux'])
    expect(scopes().sort()).toEqual(['registry', 'ws2'])
    expect(writes.find((w) => w.scope === 'ws2')!.pins).toEqual([])
    expect(switches).toEqual([])
  })

  it('adopts the instance a write of its own landed on, without rewriting that partition', async () => {
    loaded = boot(4, [pin('a', 'A')], 'main')
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B', null))
    expect(scopes()).toEqual([null])
    // The answer is the server's state: the null partition as written, and
    // a ws1 of its own, taken since this window did not write ws1.
    await landAll({
      revision: 1,
      instance: 'server',
      workspaces: [WS],
      pins: [pin('s', 'S'), pin('b', 'B', null)]
    })
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 1, instance: 'server' })
    expect(names()).toEqual(['S', 'B'])
    // Nothing of this window's is left to write: the null partition just landed.
    expect(writes).toHaveLength(0)
  })

  it('takes the registry a fold carries, and the stamp of a registry write', async () => {
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    fold!({ workspaces: [WS, WS2], pins: [], revision: 2, instance: 'main' })
    expect(registry()).toEqual(['ws1', 'ws2'])
    const renamed = actions.renameWorkspace('ws2', 'Deux')
    expect(scopes()).toEqual(['registry'])
    await writes[0].land({ revision: 3, instance: 'main' })
    await renamed
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 3, instance: 'main' })
  })

  it('folds a copy with no stamp as before', async () => {
    loaded = boot(1, [pin('a', 'A')])
    await actions.bootWorkspaces()
    fold!({ workspaces: [WS], pins: [pin('z', 'Z')] })
    expect(names()).toEqual(['Z'])
    expect(writes).toHaveLength(0)
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 1, instance: 'main' })
  })

  it('takes a refused write in silence, and another window’s pins of that partition with it', async () => {
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    usePinnedStore.getState().addPinnedGroup(pin('a', 'A'))
    const write = writes.splice(0)[0]
    // A rejected write (not a refusal): the hold is released, the partition
    // goes out again at the next change, and the failure is said.
    fold!(fromServer(2, [pin('a', 'A'), pin('b', 'B')]))
    expect(names()).toEqual(['A'])
    await write.land({ ok: false })
    expect(error).not.toHaveBeenCalled()
    expect(names()).toEqual(['A', 'B'])
    // The copy already held A, so nothing is sent again.
    expect(writes).toHaveLength(0)
    error.mockRestore()
  })

  it('says a rejected write in the console (round 2 of the verifier, G1)', async () => {
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    usePinnedStore.getState().addPinnedGroup(pin('a', 'A'))
    await writes.splice(0)[0].fail(new Error('the server went away'))
    expect(error).toHaveBeenCalledWith('[workspace] the pins write failed:', expect.any(Error))
    expect(names()).toEqual(['A'])
    error.mockRestore()
  })

  it('lands elsewhere when its own write’s answer says another window removed the shown workspace (F6)', async () => {
    // Round 2 of the verifier: the remover's change is held behind this
    // window's write and then older than its answer; the answer carries the
    // removal, and the window must land, as it did on the base.
    loaded = { ...boot(1, [], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('b', 'B'))
    fold!({ workspaces: [WS2], pins: [], revision: 2, instance: 'main' })
    await landAll({ revision: 3, instance: 'main', workspaces: [WS2], pins: [pin('b', 'B')] })
    expect(switches).toEqual(['ws2'])
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('ws2')
  })

  it('keeps and sends again a partition whose write was refused while another was in flight (F7)', async () => {
    // Round 2 of the verifier: the other write's answer, applied after the
    // last landing, does not hold the refused partition's content; on the
    // fix commit the pin vanished and was never sent again.
    loaded = { ...boot(1, [], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('a', 'A'))
    usePinnedStore.getState().addPinnedGroup(pin('c', 'C', 'ws2'))
    expect(scopes()).toEqual(['ws1', 'ws1', 'ws2'])
    const [first, second, refused] = writes.splice(0)
    await first.land({ revision: 2, instance: 'main', pins: [pin('a', 'A')] })
    await second.land({ revision: 3, instance: 'main', pins: [pin('a', 'A')] })
    expect(names()).toEqual(['A', 'C'])
    await refused.land({ ok: false })
    expect(names()).toEqual(['A', 'C'])
    // Sent again at once, its content kept.
    expect(scopes()).toEqual(['ws2'])
    expect((writes[0].pins as PinnedGroup[]).map((p) => p.name)).toEqual(['C'])
    await landAll({ revision: 4, instance: 'main', pins: [pin('a', 'A'), pin('c', 'C', 'ws2')] })
    expect(names()).toEqual(['A', 'C'])
    expect(writes).toHaveLength(0)
  })

  it('keeps its own edit of a pin whose partition’s write failed (F7b)', async () => {
    loaded = { ...boot(1, [pin('a', 'A'), pin('c', 'C', 'ws2')], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    usePinnedStore.getState().renamePinnedGroup('a', 'A2')
    usePinnedStore.getState().addPinnedGroup(pin('d', 'D', 'ws2'))
    // The second change re-sends ws1 too, its first write still out.
    expect(scopes()).toEqual(['ws1', 'ws1', 'ws2'])
    const [renamed, again, added] = writes.splice(0)
    await renamed.land({ ok: false })
    await again.land({ ok: false })
    // The other write's answer holds the source's A, not this window's A2.
    await added.land({
      revision: 2,
      instance: 'main',
      pins: [pin('a', 'A'), pin('c', 'C', 'ws2'), pin('d', 'D', 'ws2')]
    })
    expect(names()).toEqual(['A2', 'C', 'D'])
    expect(scopes()).toEqual(['ws1'])
    expect((writes[0].pins as PinnedGroup[]).map((p) => p.name)).toEqual(['A2'])
  })

  it('marks a rejected write as failed, and forgets a failed partition once a copy covers it (G3)', async () => {
    loaded = { ...boot(1, [], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    usePinnedStore.getState().addPinnedGroup(pin('a', 'A'))
    usePinnedStore.getState().addPinnedGroup(pin('c', 'C', 'ws2'))
    const [first, second, rejected] = writes.splice(0)
    await first.land({ revision: 2, instance: 'main', pins: [pin('a', 'A')] })
    await second.land({ revision: 3, instance: 'main', pins: [pin('a', 'A')] })
    await rejected.fail(new Error('gone'))
    // Rejected, not refused: still marked, so C is kept and sent again.
    expect(names()).toEqual(['A', 'C'])
    expect(scopes()).toEqual(['ws2'])
    await landAll({ revision: 4, instance: 'main', pins: [pin('a', 'A'), pin('c', 'C', 'ws2')] })
    // Settled: another window deleting C later is taken, C does not come back.
    fold!(fromServer(5, [pin('a', 'A')]))
    expect(names()).toEqual(['A'])
    expect(writes).toHaveLength(0)
    error.mockRestore()
  })

  it('lets another window’s edit of a pin it did not touch stand in a failed partition (F8)', async () => {
    loaded = { ...boot(1, [pin('a', 'A'), pin('x', 'X', 'ws2')], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('c', 'C'))
    usePinnedStore.getState().addPinnedGroup(pin('d', 'D', 'ws2'))
    expect(scopes()).toEqual(['ws1', 'ws1', 'ws2'])
    const [refused, again, other] = writes.splice(0)
    await refused.land({ ok: false })
    await again.land({ ok: false })
    // Another window renamed A meanwhile; the answer of the ws2 write says so.
    await other.land({
      revision: 3,
      instance: 'main',
      pins: [pin('a', 'A renamed'), pin('x', 'X', 'ws2'), pin('d', 'D', 'ws2')]
    })
    expect(names()).toEqual(['A renamed', 'X', 'D', 'C'])
    expect(scopes()).toEqual(['ws1'])
    expect((writes[0].pins as PinnedGroup[]).map((p) => p.name)).toEqual(['A renamed', 'C'])
  })

  it('keeps a pin it removed out when its removal failed', async () => {
    loaded = {
      ...boot(1, [pin('a', 'A'), pin('r', 'R'), pin('x', 'X', 'ws2')], 'main'),
      workspaces: [WS, WS2]
    }
    await actions.bootWorkspaces()
    usePinnedStore.getState().removePinnedGroup('r')
    usePinnedStore.getState().addPinnedGroup(pin('d', 'D', 'ws2'))
    const [refused, again, other] = writes.splice(0)
    await refused.land({ ok: false })
    await again.land({ ok: false })
    await other.land({
      revision: 2,
      instance: 'main',
      pins: [pin('a', 'A'), pin('r', 'R'), pin('x', 'X', 'ws2'), pin('d', 'D', 'ws2')]
    })
    expect(names()).toEqual(['A', 'X', 'D'])
    expect(scopes()).toEqual(['ws1'])
    expect((writes[0].pins as PinnedGroup[]).map((p) => p.name)).toEqual(['A'])
  })

  it('keeps the first failure’s base through a second failure (G4)', async () => {
    loaded = { ...boot(1, [pin('a', 'A'), pin('x', 'X', 'ws2')], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('c', 'C'))
    await writes.splice(0)[0].land({ ok: false })
    // A copy applied re-sends ws1 (C is not on the source); that fails too.
    fold!(fromServer(2, [pin('a', 'A'), pin('x', 'X', 'ws2')]))
    expect(scopes()).toEqual(['ws1'])
    await writes.splice(0)[0].land({ ok: false })
    // Another window renames A, which this window never touched: it stands.
    fold!(fromServer(3, [pin('a', 'A-other'), pin('x', 'X', 'ws2')]))
    expect(names()).toEqual(['A-other', 'X', 'C'])
    expect((writes.at(-1)!.pins as PinnedGroup[]).map((p) => p.name)).toEqual(['A-other', 'C'])
  })

  it('keeps a pin it moved between partitions when one of the two writes fails (G4)', async () => {
    loaded = { ...boot(1, [pin('p', 'P'), pin('x', 'X', 'ws2')], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    usePinnedStore.getState().updatePinnedGroup('p', { workspaceId: 'ws2' })
    expect(scopes().sort()).toEqual(['ws1', 'ws2'])
    const ws1 = writes.find((w) => w.scope === 'ws1')!
    const ws2 = writes.find((w) => w.scope === 'ws2')!
    writes.length = 0
    await ws1.land({ ok: false })
    // The source moved P with the ws2 write (an id lives in one partition).
    await ws2.land({
      revision: 2,
      instance: 'main',
      pins: [pin('x', 'X', 'ws2'), pin('p', 'P', 'ws2')]
    })
    expect(names()).toEqual(['X', 'P'])
    expect(usePinnedStore.getState().pinnedGroups.find((g) => g.id === 'p')?.workspaceId).toBe(
      'ws2'
    )
  })

  it('forgets a failed partition another window’s copy already settled (G3b)', async () => {
    loaded = { ...boot(1, [], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    usePinnedStore.getState().addPinnedGroup(pin('c', 'C'))
    await writes.splice(0)[0].land({ ok: false })
    // Another window wrote C too: its change holds this window's pin as it is.
    fold!(fromServer(2, [pin('c', 'C')]))
    expect(names()).toEqual(['C'])
    expect(writes).toHaveLength(0)
    // Settled: a later deletion by another window is taken, C stays gone.
    fold!(fromServer(3, []))
    expect(names()).toEqual([])
    expect(writes).toHaveLength(0)
  })

  it('lands elsewhere when it adopts a copy whose registry lacks the shown workspace (G2)', async () => {
    loaded = { ...boot(1, [], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    fold!({ workspaces: [WS2], pins: [], revision: 0, instance: 'server' })
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 0, instance: 'server' })
    expect(switches).toEqual(['ws2'])
  })

  it('folds the answer of the one-time migration write (G2)', async () => {
    loaded = { ...boot(1, [], 'main'), pinsMigrated: false } as unknown as typeof loaded
    const booted = actions.bootWorkspaces()
    await tick()
    expect(scopes()).toEqual(['all'])
    await writes
      .splice(0)[0]
      .land({ revision: 2, instance: 'main', workspaces: [WS, WS2], pins: [] })
    await booted
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 2, instance: 'main' })
    expect(registry()).toEqual(['ws1', 'ws2'])
  })

  it('writes the registry once when its own registry write reveals another instance (G2)', async () => {
    loaded = { ...boot(1, [], 'main'), workspaces: [WS, WS2] }
    await actions.bootWorkspaces()
    const renamed = actions.renameWorkspace('ws2', 'Deux')
    await writes.splice(0)[0].land({
      revision: 1,
      instance: 'server',
      workspaces: [WS, { ...WS2, name: 'Deux' }],
      pins: []
    })
    await renamed
    expect(actions.knownWorkspaceStamp()).toEqual({ revision: 1, instance: 'server' })
    expect(writes).toHaveLength(0)
  })
})

describe('server pin copies stay in this window', () => {
  it('never persists a server partition, even when its pins change', async () => {
    await actions.bootWorkspaces()
    const workspace = resourceKey('workspace', 'vps', 'w')
    usePinnedStore.getState().addPinnedGroup(pin('server-pin', 'Server pin', workspace))
    expect(writes).toHaveLength(0)
    usePinnedStore.getState().renamePinnedGroup('server-pin', 'Changed')
    expect(writes).toHaveLength(0)
  })
  it('keeps the exact server pins through an external copy and refuses server pins in that copy', async () => {
    await actions.bootWorkspaces()
    const workspace = resourceKey('workspace', 'vps', 'w')
    const own = pin('server-pin', 'Our server pin', workspace)
    usePinnedStore.setState({ pinnedGroups: [own] })
    fold!(fromServer(1, [pin('local'), pin('foreign-server', 'Foreign', workspace)]))
    expect(usePinnedStore.getState().pinnedGroups).toHaveLength(2)
    expect(usePinnedStore.getState().pinnedGroups.find((p) => p.id === own.id)).toBe(own)
    expect(usePinnedStore.getState().pinnedGroups.some((p) => p.id === 'foreign-server')).toBe(
      false
    )
    expect(writes).toHaveLength(0)
  })
})

it('an offline server does not reject the window pin refresh', async () => {
  await actions.bootWorkspaces()
  const id = resourceKey('workspace', 'vps', 'offline')
  useWorkspaceStore.setState({
    activeWorkspaceId: id,
    serverWorkspaces: {
      vps: [{ id, name: 'Offline', rootDir: '/repo', profileFile: null, createdAt: 1 }]
    }
  })
  window.electronAPI.discoverClaveFiles = vi.fn(async () => {
    throw new Error('server did not answer')
  })
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await expect(actions.refreshActiveWorkspacePins()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledOnce()
    expect(writes).toHaveLength(0)
  } finally {
    log.mockRestore()
  }
})

describe('workspace changes keep file viewers reachable', () => {
  it('stamps unscoped file viewers when the first workspace is added', async () => {
    const { useSessionStore } = await import('../store/session-store')
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
    useSessionStore.setState({
      sessions: [],
      groups: [],
      fileTabs: [{ id: 'file-legacy', filePath: '/note.md', name: 'Note' }]
    })
    window.electronAPI.discoverClaveFiles = vi.fn(async () => [])
    // The server adds it (PRDCT-5822) and answers the state it left.
    const first = {
      id: 'ws-first',
      name: 'First',
      rootDir: '/first',
      profileFile: null,
      createdAt: 1
    }
    window.electronAPI.workspaceAdd = vi.fn(async () => ({
      ok: true as const,
      created: true,
      workspace: first,
      workspaces: [first],
      pins: [],
      revision: 1,
      instance: 'main'
    }))
    const adding = actions.addWorkspace('/first', null)
    await tick()
    await landAll({ revision: 2, instance: 'main' })
    expect(await adding).toEqual({ ok: true, workspace: first })
    expect(window.electronAPI.workspaceAdd).toHaveBeenCalledWith({
      rootDir: '/first',
      profileFile: null
    })
    expect(registry()).toEqual(['ws-first'])
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('ws-first')
    expect(useSessionStore.getState().fileTabs[0].workspaceId).toBe('ws-first')
    expect(switches).toContain('ws-first')
    useSessionStore.setState({ fileTabs: [] })
  })

  // Verifier F7 (M44): a window in no-workspace mode whose add the server
  // answers with a workspace it already held still leaves that mode.
  it('makes an existing workspace active and claims it when the add answers it', async () => {
    const { useSessionStore } = await import('../store/session-store')
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
    useSessionStore.setState({
      sessions: [],
      groups: [],
      fileTabs: [{ id: 'file-legacy', filePath: '/note.md', name: 'Note' }]
    })
    window.electronAPI.discoverClaveFiles = vi.fn(async () => [])
    const held = { id: 'ws-held', name: 'Held', rootDir: '/held', profileFile: null, createdAt: 1 }
    window.electronAPI.workspaceAdd = vi.fn(async () => ({
      ok: true as const,
      created: false,
      workspace: held,
      workspaces: [held],
      pins: [],
      revision: 1,
      instance: 'main'
    }))
    const adding = actions.addWorkspace('/held', null)
    await tick()
    await landAll({ revision: 2, instance: 'main' })
    expect(await adding).toEqual({ ok: true, workspace: held })
    expect(registry()).toEqual(['ws-held'])
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('ws-held')
    // Claimed once: the fold of its own answer does not land it a second
    // time (round 3 of the verifier, P5).
    expect(switches.filter((id) => id === 'ws-held')).toHaveLength(1)
    expect(useSessionStore.getState().fileTabs[0].workspaceId).toBe('ws-held')
    useSessionStore.setState({ fileTabs: [] })
  })

  // Round 2 of the verifier: a window with no workspace that HEARS one
  // added elsewhere (a `clave workspace add` on a fresh Mac) leaves
  // no-workspace mode as its own add does.
  it('lands on a workspace another writer added while it had none', async () => {
    const { useSessionStore } = await import('../store/session-store')
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
    useSessionStore.setState({
      sessions: [],
      groups: [],
      fileTabs: [{ id: 'file-legacy', filePath: '/note.md', name: 'Note' }]
    })
    window.electronAPI.discoverClaveFiles = vi.fn(async () => [])
    window.electronAPI.claveFileExists = vi.fn(async () => false)
    const added = {
      id: 'ws-cli',
      name: 'Cli',
      rootDir: '/cli',
      profileFile: '/cli/default.clave',
      createdAt: 1
    }
    fold!({ workspaces: [added], pins: [], revision: 2, instance: 'main' })
    await tick()
    expect(registry()).toEqual(['ws-cli'])
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('ws-cli')
    // Its pins are read as a first add's are (round 3 of the verifier, P8).
    await vi.waitFor(() =>
      expect(window.electronAPI.claveFileExists).toHaveBeenCalledWith('/cli/default.clave')
    )
    expect(switches).toContain('ws-cli')
    expect(useSessionStore.getState().fileTabs[0].workspaceId).toBe('ws-cli')
    useSessionStore.setState({ fileTabs: [] })
  })

  // Round 3 of the verifier (P4): a window with no workspace OF THIS MAC
  // that shows a server's stays on it when a Mac workspace is added.
  it('stays on the server workspace it shows when a Mac workspace is added', async () => {
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    const onServer = resourceKey('workspace', 'vps', 'w')
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: onServer })
    const added = { id: 'ws-cli', name: 'Cli', rootDir: '/cli', profileFile: null, createdAt: 1 }
    fold!({ workspaces: [added], pins: [], revision: 2, instance: 'main' })
    await tick()
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(onServer)
    expect(switches).not.toContain('ws-cli')
  })

  it('stays on its workspace when it hears another one added', async () => {
    loaded = boot(1, [])
    await actions.bootWorkspaces()
    const shown = useWorkspaceStore.getState().activeWorkspaceId
    const added = { id: 'ws-cli', name: 'Cli', rootDir: '/cli', profileFile: null, createdAt: 1 }
    fold!({ workspaces: [WS, added], pins: [], revision: 2, instance: 'main' })
    await tick()
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(shown)
    expect(switches).not.toContain('ws-cli')
  })

  it('changes nothing on a refused add, and answers the server’s sentence (PRDCT-5822)', async () => {
    const { useSessionStore } = await import('../store/session-store')
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
    useSessionStore.setState({
      sessions: [],
      groups: [],
      fileTabs: [{ id: 'file-legacy', filePath: '/note.md', name: 'Note' }]
    })
    window.electronAPI.workspaceAdd = vi.fn(async () => ({
      ok: false as const,
      reason: 'overlap' as const,
      message: 'That folder overlaps a workspace already on this server.'
    }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // The server's own sentence, for the caller to show (verifier F4).
      expect(await actions.addWorkspace('/first/sub', null, undefined, 'acme')).toEqual({
        ok: false,
        message: 'That folder overlaps a workspace already on this server.'
      })
    } finally {
      warn.mockRestore()
    }
    expect(window.electronAPI.workspaceAdd).toHaveBeenCalledWith({
      rootDir: '/first/sub',
      profileFile: null,
      key: 'acme'
    })
    expect(registry()).toEqual([])
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBeNull()
    expect(useSessionStore.getState().fileTabs[0].workspaceId).toBeUndefined()
    expect(writes).toHaveLength(0)
    useSessionStore.setState({ fileTabs: [] })
  })
  it.each([false, true])(
    'reassigns file viewers when their workspace is removed, last=%s',
    async (last) => {
      const { useSessionStore } = await import('../store/session-store')
      useWorkspaceStore.setState({ workspaces: last ? [WS] : [WS, WS2], activeWorkspaceId: WS.id })
      useSessionStore.setState({
        sessions: [],
        groups: [],
        fileTabs: [{ id: 'file-owned', filePath: '/note.md', name: 'Note', workspaceId: WS.id }]
      })
      const removing = actions.removeWorkspace(WS.id)
      await tick()
      await landAll({ revision: 1, instance: 'main' })
      await removing
      expect(useSessionStore.getState().fileTabs[0].workspaceId).toBe(last ? undefined : WS2.id)
      useSessionStore.setState({ fileTabs: [] })
    }
  )
})
