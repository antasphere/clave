import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resourceKey } from '@clave/contract/fleet'
import type { FleetSnapshot } from '../../../preload/fleet-types'
import type { Session } from './session-types'
import { sessionConnection, sessionConnectionLeft } from '../lib/session-connection'
let store: typeof import('./session-store')
let fleet: typeof import('./fleet-store')
const spawn = vi.fn()
const memory = new Map<string, string>()
let serial = 0
beforeAll(async () => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key)
  })
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('electronAPI', {
    spawnSession: spawn,
    killSession: vi.fn(),
    showNotification: async () => {},
    setSessionDisplayName: async () => {}
  })
  store = await import('./session-store')
  fleet = await import('./fleet-store')
})
beforeEach(() => {
  serial++
  spawn.mockClear()
  store.useSessionStore.setState({
    sessions: [],
    groups: [],
    displayOrder: [],
    selectedSessionIds: [],
    focusedSessionId: null,
    fileTabs: []
  })
})
const snapshot = (owner: string, state: 'idle' | 'ended' = 'idle'): FleetSnapshot => {
  const id = resourceKey('session', owner, 'same')
  const groupId = resourceKey('group', owner, 'g')
  return {
    serverId: owner,
    sessions: [
      {
        id,
        provider: 'codex',
        transport: 'events',
        cwd: '/server/repo',
        windowKey: 'other-mac',
        state,
        createdAt: 1,
        adapterId: 'codex',
        title: 'Remote'
      }
    ],
    records: [],
    layout: {
      windowKey: 'server',
      revision: 0,
      groups: [
        {
          id: groupId,
          name: 'Remote',
          cwd: '/server/repo',
          sessionIds: [id],
          terminals: [],
          collapsed: false
        }
      ],
      displayOrder: [groupId]
    }
  }
}
describe('desktop fleet adoption and shared-layout boundaries', () => {
  it('keeps colliding owners visible without spawning stopped records or stealing selection', () => {
    const a = snapshot(`a-${serial}`, 'ended')
    const b = snapshot(`b-${serial}`)
    const local = {
      id: 'same',
      name: 'Local',
      alive: true,
      workspaceId: 'mac-workspace'
    } as Session
    store.useSessionStore.setState({
      sessions: [local],
      selectedSessionIds: ['same'],
      focusedSessionId: 'same'
    })
    fleet.applyFleetSnapshot(a)
    fleet.applyFleetSnapshot(b)
    const state = store.useSessionStore.getState()
    expect(state.sessions.map((s) => s.id)).toEqual(['same', a.sessions[0].id, b.sessions[0].id])
    expect(state.sessions.find((s) => s.id === a.sessions[0].id)).toMatchObject({
      alive: false,
      dormant: false
    })
    expect(state.focusedSessionId).toBe('same')
    expect(spawn).not.toHaveBeenCalled()
    const serverWorkspace = resourceKey('workspace', a.serverId, 'server-ws')
    expect(store.inActiveWorkspace({ workspaceId: serverWorkspace }, 'mac-workspace')).toBe(false)
    expect(store.inActiveWorkspace({ workspaceId: serverWorkspace }, serverWorkspace)).toBe(true)
  })
  it('keeps a server’s toolbar terminal out of the tabs, the tab beside it in (PRDCT-5370)', () => {
    const a = snapshot(`a-${serial}`)
    const shell = resourceKey('session', a.serverId, 'toolbar-shell')
    fleet.applyFleetSnapshot({
      ...a,
      sessions: [
        ...a.sessions,
        { ...a.sessions[0], id: shell, provider: 'terminal', transport: 'pty', adapterId: 'pty' }
      ],
      records: [
        {
          id: shell,
          cwd: '/server/repo',
          folderName: 'repo',
          claudeMode: false,
          antigravityMode: false,
          codexMode: false,
          running: true,
          link: { kind: 'toolbar', key: 'pin-1:0' }
        } as FleetSnapshot['records'][number]
      ]
    })
    const ids = store.useSessionStore.getState().sessions.map((s) => s.id)
    expect(ids).toContain(a.sessions[0].id)
    expect(ids).not.toContain(shell)
  })
  it('preserves client collapse and selection when another client renames the shared group', () => {
    const a = snapshot(`a-${serial}`)
    fleet.applyFleetSnapshot(a)
    store.useSessionStore.getState().toggleGroupCollapsed(a.layout.groups[0].id)
    store.useSessionStore.setState({
      focusedSessionId: a.sessions[0].id,
      selectedSessionIds: [a.sessions[0].id]
    })
    const next = {
      ...a,
      layout: {
        ...a.layout,
        revision: 1,
        groups: [{ ...a.layout.groups[0], name: 'Renamed elsewhere' }]
      }
    }
    fleet.applyFleetSnapshot(next)
    const state = store.useSessionStore.getState()
    expect(state.groups[0]).toMatchObject({ name: 'Renamed elsewhere', collapsed: true })
    expect(state.focusedSessionId).toBe(a.sessions[0].id)
  })
  it('preserves remote groups through a local server layout push', () => {
    const a = snapshot(`a-${serial}`)
    fleet.applyFleetSnapshot(a)
    store.setSidebarBase({ windowKey: 'mac', revision: 0, groups: [], displayOrder: [] })
    store.applyServerLayout({ windowKey: 'mac', revision: 1, groups: [], displayOrder: [] })
    expect(store.useSessionStore.getState().groups.map((g) => g.id)).toContain(
      a.layout.groups[0].id
    )
    expect(store.useSessionStore.getState().sessions.map((s) => s.id)).toContain(a.sessions[0].id)
  })
  it('refuses to put two owners in one shared group', () => {
    const a = snapshot(`a-${serial}`)
    const b = snapshot(`b-${serial}`)
    fleet.applyFleetSnapshot(a)
    fleet.applyFleetSnapshot(b)
    const before = store.useSessionStore.getState().groups
    store.useSessionStore.getState().createGroup([a.sessions[0].id, b.sessions[0].id], 'Mixed')
    store.useSessionStore.getState().moveItems([a.sessions[0].id], b.layout.groups[0].id, 'inside')
    expect(store.useSessionStore.getState().groups).toBe(before)
  })
  it('persists owner-tagged metadata for offline startup without request responses', () => {
    const a = snapshot(`a-${serial}`)
    fleet.applyFleetSnapshot(a)
    const saved = JSON.parse(memory.get('clave-fleet-snapshots')!)
    expect(saved[a.serverId].sessions[0].id).toBe(a.sessions[0].id)
    expect(saved[a.serverId]).not.toHaveProperty('requests')
    expect(saved[a.serverId]).not.toHaveProperty('token')
  })
})

it('retains a remote group when its owning server refuses the close', async () => {
  const a = snapshot(`offline-${serial}`)
  fleet.applyFleetSnapshot(a)
  const bridge = window.electronAPI
  const original = bridge.killSession
  bridge.killSession = vi.fn().mockRejectedValue(new Error('disconnected'))
  try {
    const { performGroupDissolve } = await import('../lib/group-dissolve')
    await performGroupDissolve(a.layout.groups[0].id, 'delete')
    expect(store.useSessionStore.getState().groups.map((g) => g.id)).toContain(
      a.layout.groups[0].id
    )
    expect(store.useSessionStore.getState().sessions.map((s) => s.id)).toContain(a.sessions[0].id)
  } finally {
    bridge.killSession = original
  }
})

it('does not bind a directly added remote tab to a Mac workspace', async () => {
  const { useWorkspaceStore } = await import('./workspace-store')
  const previous = useWorkspaceStore.getState().activeWorkspaceId
  useWorkspaceStore.setState({ activeWorkspaceId: 'mac-home' })
  try {
    const id = resourceKey('session', `direct-${serial}`, 'same')
    store.useSessionStore
      .getState()
      .addSession({ id, name: 'Remote', cwd: '/server/repo', alive: true } as Session)
    const tab = store.useSessionStore.getState().sessions.find((s) => s.id === id)!
    expect(tab.workspaceId).toBeUndefined()
    expect(store.inActiveWorkspace(tab, 'another-mac-workspace')).toBe(false)
    expect(
      store.inActiveWorkspace(tab, resourceKey('workspace', `direct-${serial}`, 'any-ws'))
    ).toBe(true)
  } finally {
    useWorkspaceStore.setState({ activeWorkspaceId: previous })
  }
})

it('retains refused remote closes when resetting the desktop sessions', async () => {
  const a = snapshot(`reset-${serial}`)
  fleet.applyFleetSnapshot(a)
  const bridge = window.electronAPI
  const original = bridge.killSession
  bridge.killSession = vi.fn().mockRejectedValue(new Error('disconnected'))
  try {
    await store.useSessionStore.getState().resetSessions()
    expect(store.useSessionStore.getState().sessions.map((s) => s.id)).toContain(a.sessions[0].id)
    expect(store.useSessionStore.getState().groups.map((g) => g.id)).toContain(
      a.layout.groups[0].id
    )
  } finally {
    bridge.killSession = original
  }
})

it('keeps remote file tabs local when another client changes their group', () => {
  const a = snapshot(`file-group-${serial}`)
  fleet.applyFleetSnapshot(a)
  const file = resourceKey('file', a.serverId, '/server/repo/notes.txt')
  store.useSessionStore.getState().addFileTab({ id: file, filePath: file, name: 'notes.txt' })
  store.useSessionStore.setState((state) => ({
    groups: state.groups.map((g) =>
      g.id === a.layout.groups[0].id ? { ...g, sessionIds: [...g.sessionIds, file] } : g
    )
  }))
  fleet.applyFleetSnapshot({
    ...a,
    layout: {
      ...a.layout,
      revision: 1,
      groups: [{ ...a.layout.groups[0], name: 'Renamed remotely' }]
    }
  })
  expect(
    store.useSessionStore.getState().groups.find((g) => g.id === a.layout.groups[0].id)?.sessionIds
  ).toContain(file)
  expect(store.useSessionStore.getState().focusedSessionId).toBe(file)
})

it('does not discard a remote tab that appears while reset closes earlier tabs', async () => {
  const a = snapshot(`reset-race-${serial}`)
  fleet.applyFleetSnapshot(a)
  let finish!: () => void
  const bridge = window.electronAPI
  const original = bridge.killSession
  bridge.killSession = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  try {
    const pending = store.useSessionStore.getState().resetSessions()
    const id = resourceKey('session', a.serverId, 'new-from-other-client')
    store.useSessionStore.getState().addSession({ id, name: 'New', alive: true } as Session)
    finish()
    await pending
    expect(store.useSessionStore.getState().sessions.map((s) => s.id)).toContain(id)
  } finally {
    bridge.killSession = original
  }
})

describe('inActiveWorkspace scopes remote tabs to their server workspace', () => {
  const serverWs = (server: string, id: string): string => resourceKey('workspace', server, id)
  const remoteTab = (
    server: string,
    workspaceId?: string
  ): { id: string; workspaceId?: string } => ({
    id: resourceKey('session', server, 'tab'),
    workspaceId
  })

  it('shows everything when no workspace is active', () => {
    expect(store.inActiveWorkspace(remoteTab('srv', serverWs('srv', 'ws')), null)).toBe(true)
    expect(store.inActiveWorkspace({ id: 'local', workspaceId: 'mac-ws' }, null)).toBe(true)
  })

  it('matches a stamped item to its own workspace only, local or server', () => {
    const ws = serverWs('srv', 'ws')
    expect(store.inActiveWorkspace(remoteTab('srv', ws), ws)).toBe(true)
    expect(store.inActiveWorkspace(remoteTab('srv', ws), serverWs('srv', 'other'))).toBe(false)
    expect(store.inActiveWorkspace(remoteTab('srv', ws), 'mac-ws')).toBe(false)
    expect(store.inActiveWorkspace({ id: 'local', workspaceId: 'mac-ws' }, 'mac-ws')).toBe(true)
    expect(store.inActiveWorkspace({ id: 'local', workspaceId: 'mac-ws' }, ws)).toBe(false)
  })

  it('shows an unstamped remote tab in any workspace of its own server and nowhere else', () => {
    expect(store.inActiveWorkspace(remoteTab('srv'), serverWs('srv', 'ws'))).toBe(true)
    expect(store.inActiveWorkspace(remoteTab('srv'), serverWs('other-srv', 'ws'))).toBe(false)
    expect(store.inActiveWorkspace(remoteTab('srv'), 'mac-ws')).toBe(false)
  })

  it('keeps the safety net for an unstamped local item', () => {
    expect(store.inActiveWorkspace({ id: 'local' }, 'mac-ws')).toBe(true)
    expect(store.inActiveWorkspace({ id: 'local', workspaceId: null }, serverWs('srv', 'ws'))).toBe(
      true
    )
  })
})

describe('the servers’ versions (issue #266)', () => {
  it('keeps the last decision per server, and drops a server main left out', () => {
    const base = { appVersion: '3.0.0-beta.9', automatic: true } as const
    fleet.applyServerVersions([
      { serverId: 'a', kind: 'match', serverVersion: '3.0.0-beta.9', ...base },
      {
        serverId: 'b',
        kind: 'manual',
        command: 'bash ~/install-server.sh --ref v3.0.0-beta.9',
        ...base
      }
    ])
    expect(Object.keys(fleet.useFleetStore.getState().versions)).toEqual(['a', 'b'])
    fleet.applyServerVersions([{ serverId: 'a', kind: 'upgrading', target: '3.0.1', ...base }])
    expect(fleet.useFleetStore.getState().versions).toEqual({
      a: { serverId: 'a', kind: 'upgrading', target: '3.0.1', ...base }
    })
  })
})

describe('a snapshot catches up on what happened while the desktop was away (PRDCT-4668)', () => {
  type WireState = FleetSnapshot['sessions'][number]['state']
  const at = (owner: string, state: WireState): FleetSnapshot => {
    const base = snapshot(owner)
    return { ...base, sessions: [{ ...base.sessions[0], state }] }
  }
  const tab = (owner: string): Session =>
    store.useSessionStore
      .getState()
      .sessions.find((s) => s.id === resourceKey('session', owner, 'same'))!

  it('marks unread a known tab that went from working to done, out of view', () => {
    const owner = `away-${serial}`
    fleet.applyFleetSnapshot(at(owner, 'working'))
    expect(tab(owner)).toMatchObject({ agentState: 'working', hasUnseenActivity: false })
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner)).toMatchObject({ agentState: 'done', hasUnseenActivity: true })
  })

  it('does not mark the tab in view', () => {
    const owner = `seen-${serial}`
    fleet.applyFleetSnapshot(at(owner, 'working'))
    store.useSessionStore.setState({ selectedSessionIds: [resourceKey('session', owner, 'same')] })
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner)).toMatchObject({ agentState: 'done', hasUnseenActivity: false })
  })

  it('leaves the mark as it was when the state did not change', () => {
    const owner = `same-${serial}`
    const id = resourceKey('session', owner, 'same')
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner).hasUnseenActivity).toBe(false)
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner).hasUnseenActivity).toBe(false)
    store.useSessionStore.setState((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, hasUnseenActivity: true } : s))
    }))
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner).hasUnseenActivity).toBe(true)
  })

  it('a first sight of a session at rest is not news', () => {
    const owner = `first-${serial}`
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner).hasUnseenActivity).toBe(false)
  })

  it('keeps the prompt this desktop derived from the stream', () => {
    const owner = `prompt-${serial}`
    const id = resourceKey('session', owner, 'same')
    fleet.applyFleetSnapshot(at(owner, 'blocked'))
    store.useSessionStore.setState((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, promptWaiting: 'Allow?' } : s))
    }))
    fleet.applyFleetSnapshot(at(owner, 'blocked'))
    expect(tab(owner).promptWaiting).toBe('Allow?')
  })

  it('a cached snapshot lists the sessions with no agent state, and a live one sets it', () => {
    const owner = `cached-${serial}`
    fleet.applyFleetSnapshot(at(owner, 'working'), { cached: true })
    expect(tab(owner)).toMatchObject({ agentState: undefined, hasUnseenActivity: false })
    fleet.applyFleetSnapshot(at(owner, 'working'))
    expect(tab(owner)).toMatchObject({ agentState: 'working', hasUnseenActivity: false })
  })

  it('a turn that ended while the app was quit is marked unread at the first live snapshot', () => {
    const owner = `quit-working-${serial}`
    fleet.applyFleetSnapshot(at(owner, 'working'), { cached: true })
    expect(tab(owner).agentState).toBeUndefined()
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner)).toMatchObject({ agentState: 'done', hasUnseenActivity: true })
  })

  it('a tab the cache already knew at rest gets no mark', () => {
    const owner = `quit-done-${serial}`
    fleet.applyFleetSnapshot(at(owner, 'done'), { cached: true })
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner)).toMatchObject({ agentState: 'done', hasUnseenActivity: false })
  })

  it('the cached state is the base of the first live snapshot only', () => {
    const owner = `quit-once-${serial}`
    const id = resourceKey('session', owner, 'same')
    fleet.applyFleetSnapshot(at(owner, 'working'), { cached: true })
    // The first live snapshot says the session has no state to tell (ended).
    fleet.applyFleetSnapshot(at(owner, 'ended'))
    expect(tab(owner)).toMatchObject({ agentState: undefined, hasUnseenActivity: false })
    // The second compares with the live state, not the cache's `working`.
    fleet.applyFleetSnapshot(at(owner, 'done'))
    expect(tab(owner)).toMatchObject({ agentState: 'done', hasUnseenActivity: false })
    expect(id).toBe(tab(owner).id)
  })

  // PRDCT-5397: a whole turn ran while the window was away, so no snapshot
  // ever showed the tab at work; only its server's stamp of the turn's end
  // moved between the snapshot before the drop and the catch-up after it.
  describe('a turn that ran whole while the window was away', () => {
    const ending = (owner: string, state: WireState, turnEndedAt?: number): FleetSnapshot => {
      const base = at(owner, state)
      return {
        ...base,
        sessions: [{ ...base.sessions[0], ...(turnEndedAt !== undefined ? { turnEndedAt } : {}) }]
      }
    }
    const reconnected = (owner: string): void =>
      fleet.noteFleetConnection({ serverId: owner, state: 'connected' })
    it('marks the tab unread out of view at the catch-up, from the stamp alone', () => {
      const owner = `whole-${serial}`
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100))
      expect(tab(owner).hasUnseenActivity).toBe(false)
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 200))
      expect(tab(owner)).toMatchObject({ agentState: 'idle', hasUnseenActivity: true })
    })
    it('marks a tab whose first turn since its server started ran meanwhile', () => {
      const owner = `whole-first-${serial}`
      fleet.applyFleetSnapshot(ending(owner, 'idle'))
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100))
      expect(tab(owner).hasUnseenActivity).toBe(true)
    })
    it('while connected the stamp is no news: a turn watched to its end in view stays read once left', () => {
      // The verifier's race of round 1: the turn ended in view, the tab was
      // left, and the snapshot the turn's end asked for landed after.
      const owner = `whole-live-${serial}`
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100))
      fleet.applyFleetSnapshot(ending(owner, 'idle', 200))
      expect(tab(owner).hasUnseenActivity).toBe(false)
      // Only the first snapshot after the connection opened catches up.
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 200))
      fleet.applyFleetSnapshot(ending(owner, 'idle', 300))
      expect(tab(owner).hasUnseenActivity).toBe(false)
    })
    it('does not mark the tab in view', () => {
      const owner = `whole-view-${serial}`
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100))
      store.useSessionStore.setState({ selectedSessionIds: [tab(owner).id] })
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 200))
      expect(tab(owner).hasUnseenActivity).toBe(false)
    })
    it('a stamp the same again, or gone because its server restarted, is no news', () => {
      const owner = `whole-same-${serial}`
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100))
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100))
      expect(tab(owner).hasUnseenActivity).toBe(false)
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle'))
      expect(tab(owner).hasUnseenActivity).toBe(false)
    })
    it('a cached stamp is the base of the first live snapshot', () => {
      const owner = `whole-quit-${serial}`
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100), { cached: true })
      expect(tab(owner).hasUnseenActivity).toBe(false)
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 300))
      expect(tab(owner).hasUnseenActivity).toBe(true)
    })
    it('a cached snapshot with no stamp, written before stamps existed, sets no base', () => {
      const owner = `whole-old-cache-${serial}`
      fleet.applyFleetSnapshot(ending(owner, 'idle'), { cached: true })
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 300))
      expect(tab(owner).hasUnseenActivity).toBe(false)
    })
    it('a tab that left its server’s list and came back is a first sight, its stamp no news', () => {
      const owner = `whole-back-${serial}`
      const gone: FleetSnapshot = { ...ending(owner, 'idle', 100), sessions: [], records: [] }
      fleet.applyFleetSnapshot(ending(owner, 'idle', 100))
      fleet.applyFleetSnapshot(gone)
      reconnected(owner)
      fleet.applyFleetSnapshot(ending(owner, 'idle', 200))
      expect(tab(owner).hasUnseenActivity).toBe(false)
    })
  })

  it('a cached snapshot is not written back over the stored one', () => {
    const owner = `cached-store-${serial}`
    fleet.applyFleetSnapshot(at(owner, 'working'), { cached: true })
    const saved = JSON.parse(memory.get('clave-fleet-snapshots') ?? '{}')
    expect(saved[owner]).toBeUndefined()
  })
})

describe('who opened a server tab, named as this window names it (PRDCT-4193)', () => {
  // The reach rule compares keys: a server record names its opener by the raw
  // id of its own store, so the window must wrap it in that server's key, or
  // a tab opened by an agent on the server would never reach its opener.
  const withRecord = (owner: string, extra: Record<string, unknown>): FleetSnapshot => {
    const base = snapshot(owner)
    return {
      ...base,
      records: [
        {
          id: base.sessions[0].id,
          cwd: '/server/repo',
          folderName: 'repo',
          running: true,
          ...extra
        } as unknown as FleetSnapshot['records'][number]
      ]
    }
  }
  it('maps the record’s openedBy and spawnedBy raw ids to keys of that server', () => {
    const owner = `s-${serial}`
    const a = withRecord(owner, { openedBy: 'opener-raw', spawnedBy: 'nester-raw' })
    fleet.applyFleetSnapshot(a)
    const session = store.useSessionStore.getState().sessions.find((s) => s.id === a.sessions[0].id)
    expect(session?.openedBy).toBe(resourceKey('session', owner, 'opener-raw'))
    expect(session?.spawnedBy).toBe(resourceKey('session', owner, 'nester-raw'))
  })
  // PRDCT-5166: the window's clave_list reads a server tab's style off it.
  it('carries the writing style its server record names, and none when it names none', () => {
    const styled = withRecord(`s-${serial}`, { writingStyle: 'quiet' })
    fleet.applyFleetSnapshot(styled)
    const tabOf = (snap: FleetSnapshot): Session | undefined =>
      store.useSessionStore.getState().sessions.find((s) => s.id === snap.sessions[0].id)
    expect(tabOf(styled)?.writingStyle).toBe('quiet')
    const plain = withRecord(`s-${serial}-plain`, {})
    fleet.applyFleetSnapshot(plain)
    expect(tabOf(plain)?.writingStyle).toBeUndefined()
  })
  // PRDCT-5397: the record is the server's word on the connection a Pi or
  // OpenCode tab runs on and on whether its process went off it (PRDCT-4540);
  // a window that was away when it went off, or came back on, learns it from
  // its next snapshot, and says it in the words a person reads.
  it('takes from each snapshot the tab’s connection, and whether its process left it', () => {
    const owner = `s-${serial}`
    const tabOf = (snap: FleetSnapshot): Session | undefined =>
      store.useSessionStore.getState().sessions.find((s) => s.id === snap.sessions[0].id)
    const onIt = { piMode: true, connectionId: 'conn-1', connectionLabel: 'Kimi at work' }
    const off = withRecord(owner, { ...onIt, connectionLeftFor: 'anthropic' })
    fleet.applyFleetSnapshot(off)
    expect(sessionConnectionLeft(tabOf(off))).toBe(
      "Pi runs on anthropic now, not on this tab's connection."
    )
    expect(sessionConnection(tabOf(off), {})).toBeNull()
    const back = withRecord(owner, onIt)
    fleet.applyFleetSnapshot(back)
    expect(sessionConnectionLeft(tabOf(back))).toBeNull()
    expect(sessionConnection(tabOf(back), {})).toEqual({ id: 'conn-1', label: 'Kimi at work' })
  })
  it('shows a server tab as a Vibe tab, by its record or, with none, by its wire provider', () => {
    const tabOf = (snap: FleetSnapshot): Session | undefined =>
      store.useSessionStore.getState().sessions.find((s) => s.id === snap.sessions[0].id)
    const recorded = withRecord(`s-${serial}`, {
      claudeMode: false,
      codexMode: false,
      vibeMode: true
    })
    fleet.applyFleetSnapshot(recorded)
    expect(tabOf(recorded)).toMatchObject({ vibeMode: true, claudeMode: false, codexMode: false })
    const base = snapshot(`s-${serial}-wire`)
    const wired: FleetSnapshot = {
      ...base,
      sessions: [{ ...base.sessions[0], provider: 'vibe', transport: 'pty', adapterId: 'pty' }]
    }
    fleet.applyFleetSnapshot(wired)
    expect(tabOf(wired)).toMatchObject({ vibeMode: true, claudeMode: false, opencodeMode: false })
  })
  it('leaves both undefined when the record names nobody', () => {
    const a = withRecord(`s-${serial}`, {})
    fleet.applyFleetSnapshot(a)
    const session = store.useSessionStore.getState().sessions.find((s) => s.id === a.sessions[0].id)
    expect(session?.openedBy).toBeUndefined()
    expect(session?.spawnedBy).toBeUndefined()
  })
  // PRDCT-4997. A snapshot reaches the store through the preload, which scopes
  // a record's `spawnedBy` to a key first (`scopeRecord`): the shape below is
  // the one the app delivers. Keyed a second time it named no tab, and a
  // server's nested tabs were never folded on a desktop.
  it('takes a link the preload already scoped as it is, never keyed twice', () => {
    const owner = `s-${serial}`
    const nester = resourceKey('session', owner, 'nester-raw')
    const a = withRecord(owner, { openedBy: 'opener-raw', spawnedBy: nester })
    fleet.applyFleetSnapshot(a)
    const session = store.useSessionStore.getState().sessions.find((s) => s.id === a.sessions[0].id)
    expect(session?.spawnedBy).toBe(nester)
    expect(session?.openedBy).toBe(resourceKey('session', owner, 'opener-raw'))
    // Applied again (every `session.*` event re-reads the server): the same.
    fleet.applyFleetSnapshot(a)
    expect(
      store.useSessionStore.getState().sessions.find((s) => s.id === a.sessions[0].id)?.spawnedBy
    ).toBe(nester)
  })
  it('names a tab of the snapshot itself, so the sidebar can fold under it', () => {
    const owner = `s-${serial}`
    const base = withRecord(owner, {})
    const parentId = base.sessions[0].id
    const childId = resourceKey('session', owner, 'child-raw')
    const a = {
      ...base,
      sessions: [...base.sessions, { ...base.sessions[0], id: childId }],
      records: [
        ...base.records,
        // As the preload delivers it: the child's link is its parent's key.
        { ...base.records[0], id: childId, spawnedBy: parentId }
      ]
    } as typeof base
    fleet.applyFleetSnapshot(a)
    const sessions = store.useSessionStore.getState().sessions
    const child = sessions.find((s) => s.id === childId)
    expect(child?.spawnedBy).toBe(parentId)
    expect(sessions.some((s) => s.id === child?.spawnedBy)).toBe(true)
  })
})

// PRDCT-5399: what a server tab's record keeps beyond its name and state: the
// limit report still open, the plan its agent wrote, the wave or lane it
// works on, the projects Jev read. A window away when any of them was told
// learns it at its next read of the server; a read begun before the window's
// own word on a tab never overwrites that word.
describe('what a server tab’s record says, read at every snapshot (PRDCT-5399)', () => {
  const recordOf = (
    owner: string,
    extra: Record<string, unknown>,
    readAt?: number
  ): FleetSnapshot => {
    const base = snapshot(owner)
    return {
      ...base,
      ...(readAt !== undefined ? { readAt } : {}),
      records: [
        {
          id: base.sessions[0].id,
          cwd: '/server/repo',
          folderName: 'repo',
          claudeMode: true,
          running: true,
          ...extra
        } as unknown as FleetSnapshot['records'][number]
      ]
    }
  }
  const tabOf = (owner: string): Session | undefined =>
    store.useSessionStore
      .getState()
      .sessions.find((s) => s.id === resourceKey('session', owner, 'same'))
  const report = { scope: { family: 'Fable' }, resetsAt: 7_000 }

  it('the open limit report: taken when the record says it, closed when it says null', () => {
    const owner = `limit-${serial}`
    fleet.applyFleetSnapshot(recordOf(owner, { limitReported: report }))
    expect(tabOf(owner)?.limitReported).toEqual(report)
    fleet.applyFleetSnapshot(recordOf(owner, { limitReported: null }))
    expect(tabOf(owner)?.limitReported).toBeNull()
    fleet.applyFleetSnapshot(recordOf(owner, { limitReported: { scope: 'credits' } }))
    expect(tabOf(owner)?.limitReported).toEqual({ scope: 'credits' })
  })

  it('a record that does not say it (a server older than the field) leaves the window’s', () => {
    const owner = `older-${serial}`
    fleet.applyFleetSnapshot(recordOf(owner, {}))
    store.useSessionStore.setState((s) => ({
      sessions: s.sessions.map((x) =>
        x.id === resourceKey('session', owner, 'same') ? { ...x, limitReported: report } : x
      )
    }))
    fleet.applyFleetSnapshot(recordOf(owner, {}))
    expect(tabOf(owner)?.limitReported).toEqual(report)
    // A tab with no record at all says nothing either.
    fleet.applyFleetSnapshot({ ...snapshot(owner), records: [] })
    expect(tabOf(owner)?.limitReported).toEqual(report)
  })

  it('a read begun before the window heard the report live never takes it back; one begun after does', () => {
    vi.useFakeTimers()
    try {
      const owner = `race-${serial}`
      const id = resourceKey('session', owner, 'same')
      vi.setSystemTime(1_000)
      fleet.applyFleetSnapshot(recordOf(owner, { limitReported: null }, 900))
      vi.setSystemTime(2_000)
      store.useSessionStore.getState().setLimitReported(id, report)
      // A read that left before the report was heard lands after it.
      fleet.applyFleetSnapshot(recordOf(owner, { limitReported: null }, 1_500))
      expect(tabOf(owner)?.limitReported).toEqual(report)
      // The same moment is not after it either.
      fleet.applyFleetSnapshot(recordOf(owner, { limitReported: null }, 2_000))
      expect(tabOf(owner)?.limitReported).toEqual(report)
      // The read the report queued, begun after it, is the server's word.
      fleet.applyFleetSnapshot(recordOf(owner, { limitReported: null }, 2_001))
      expect(tabOf(owner)?.limitReported).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('an account switch made in the window never brings its old report back', () => {
    vi.useFakeTimers()
    try {
      const owner = `switch-${serial}`
      const id = resourceKey('session', owner, 'same')
      vi.setSystemTime(1_000)
      fleet.applyFleetSnapshot(
        recordOf(owner, { limitReported: report, claudeProfileId: 'work' }, 900)
      )
      expect(tabOf(owner)?.limitReported).toEqual(report)
      vi.setSystemTime(3_000)
      store.useSessionStore
        .getState()
        .applySessionRestart(id, { claudeProfileId: 'play', claudeProfileLabel: 'Play' })
      expect(tabOf(owner)?.limitReported).toBeNull()
      // A read that left before the move still says the old report.
      fleet.applyFleetSnapshot(
        recordOf(owner, { limitReported: report, claudeProfileId: 'work' }, 2_500)
      )
      expect(tabOf(owner)?.limitReported).toBeNull()
      // The server closed it on the record at the move: every later read agrees.
      fleet.applyFleetSnapshot(
        recordOf(owner, { limitReported: null, claudeProfileId: 'play' }, 3_100)
      )
      expect(tabOf(owner)?.limitReported).toBeNull()
      // A restart on the same account is no move: the window keeps the report
      // and later reads take the server's as usual.
      fleet.applyFleetSnapshot(
        recordOf(owner, { limitReported: report, claudeProfileId: 'play' }, 3_200)
      )
      expect(tabOf(owner)?.limitReported).toEqual(report)
      vi.setSystemTime(4_000)
      store.useSessionStore.getState().applySessionRestart(id, {})
      expect(tabOf(owner)?.limitReported).toEqual(report)
      fleet.applyFleetSnapshot(
        recordOf(owner, { limitReported: report, claudeProfileId: 'play' }, 3_900)
      )
      expect(tabOf(owner)?.limitReported).toEqual(report)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a move to the tab’s other view or to another provider closes the window’s report as the server closes it on the record; a Resume keeps it', () => {
    vi.useFakeTimers()
    try {
      const owner = `view-${serial}`
      const id = resourceKey('session', owner, 'same')
      vi.setSystemTime(1_000)
      fleet.applyFleetSnapshot(
        recordOf(owner, { limitReported: report, launchProfileId: 'chat:claude:x' }, 900)
      )
      store.useSessionStore.setState((s) => ({
        sessions: s.sessions.map((x) =>
          x.id === id ? { ...x, launchProfileId: 'chat:claude:x' } : x
        )
      }))
      vi.setSystemTime(2_000)
      // A Resume: the same profile, the same account.
      store.useSessionStore.getState().applySessionRestart(id, { launchProfileId: 'chat:claude:x' })
      expect(tabOf(owner)?.limitReported).toEqual(report)
      vi.setSystemTime(3_000)
      // The terminal of the same harness: another profile.
      store.useSessionStore.getState().applySessionRestart(id, { launchProfileId: 'claude' })
      expect(tabOf(owner)?.limitReported).toBeNull()
      // A read that left before the move still says the report: kept closed.
      fleet.applyFleetSnapshot(recordOf(owner, { limitReported: report }, 2_500))
      expect(tabOf(owner)?.limitReported).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a Resume heard with no profile named, or made on a tab whose profile the window does not know, keeps the report', () => {
    const owner = `resume-${serial}`
    const id = resourceKey('session', owner, 'same')
    fleet.applyFleetSnapshot(recordOf(owner, { limitReported: report }))
    const setProfile = (launchProfileId: string | undefined): void =>
      store.useSessionStore.setState((s) => ({
        sessions: s.sessions.map((x) => (x.id === id ? { ...x, launchProfileId } : x))
      }))
    // Heard from the server or another window: the account alone, unchanged.
    setProfile('chat:claude:x')
    store.useSessionStore.getState().applySessionRestart(id, {})
    expect(tabOf(owner)?.limitReported).toEqual(report)
    store.useSessionStore.getState().applySessionRestart(id, { launchProfileId: undefined })
    expect(tabOf(owner)?.limitReported).toEqual(report)
    // The window's own Resume, its answer naming the profile of a tab whose
    // profile this window never knew.
    setProfile(undefined)
    store.useSessionStore.getState().applySessionRestart(id, { launchProfileId: 'chat:claude:x' })
    expect(tabOf(owner)?.limitReported).toEqual(report)
  })

  it('the plan: the record’s path as a file of that server, and a record naming none leaves the window’s', () => {
    const owner = `plan-${serial}`
    fleet.applyFleetSnapshot(recordOf(owner, {}))
    expect(tabOf(owner)?.planFilePath).toBeNull()
    fleet.applyFleetSnapshot(recordOf(owner, { planFilePath: '/plans/one.md' }))
    expect(tabOf(owner)?.planFilePath).toBe(resourceKey('file', owner, '/plans/one.md'))
    fleet.applyFleetSnapshot(recordOf(owner, { planFilePath: null }))
    expect(tabOf(owner)?.planFilePath).toBe(resourceKey('file', owner, '/plans/one.md'))
    fleet.applyFleetSnapshot(recordOf(owner, { planFilePath: '/plans/two.md' }))
    expect(tabOf(owner)?.planFilePath).toBe(resourceKey('file', owner, '/plans/two.md'))
  })

  it('the work assignment, the tab a handover came from keyed as that server’s tabs are', () => {
    const owner = `work-${serial}`
    const work = {
      unit: 'wave/lane-a',
      kind: 'lane',
      label: 'Lane A',
      role: 'lead',
      standing: 'current',
      joinedAt: 1,
      since: 2,
      from: '0b7d4c1e-5f6a-4b3c-8d2e-1f0a9b8c7d6e'
    }
    fleet.applyFleetSnapshot(recordOf(owner, { work }))
    expect(tabOf(owner)?.work).toEqual({
      ...work,
      from: resourceKey('session', owner, '0b7d4c1e-5f6a-4b3c-8d2e-1f0a9b8c7d6e')
    })
    const { from: _from, ...alone } = work
    void _from
    fleet.applyFleetSnapshot(recordOf(owner, { work: alone }))
    expect(tabOf(owner)?.work).toEqual(alone)
    // The record says the tab left its lane: the entry goes with it.
    fleet.applyFleetSnapshot(recordOf(owner, {}))
    expect(tabOf(owner)?.work).toBeUndefined()
  })

  it('the project reading, and a read begun before the window heard a work change or a reading keeps the window’s', () => {
    vi.useFakeTimers()
    try {
      const owner = `projects-${serial}`
      const id = resourceKey('session', owner, 'same')
      const projects = {
        status: 'decided',
        picks: [{ file: '/w/quill/.clave/workspaces/default.clave', name: 'Quill', p: 0.9 }],
        fits: 0.9,
        readAt: 1,
        model: 'jev',
        basis: 'b'
      }
      vi.setSystemTime(1_000)
      fleet.applyFleetSnapshot(recordOf(owner, { projects }, 900))
      expect(tabOf(owner)?.projects).toEqual(projects)
      vi.setSystemTime(2_000)
      const lane = {
        unit: 'wave/lane-b',
        kind: 'lane' as const,
        label: 'Lane B',
        role: 'lead' as const,
        standing: 'current' as const,
        joinedAt: 1,
        since: 1
      }
      store.useSessionStore.getState().applyServedWork(id, lane)
      store.useSessionStore.getState().applyServedProjects(id, null)
      fleet.applyFleetSnapshot(recordOf(owner, { projects }, 1_900))
      expect(tabOf(owner)?.work).toEqual(lane)
      expect(tabOf(owner)?.projects).toBeUndefined()
      fleet.applyFleetSnapshot(recordOf(owner, { work: lane }, 2_100))
      expect(tabOf(owner)?.work).toEqual(lane)
      expect(tabOf(owner)?.projects).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})

/**
 * A server tab's web page shows beside its chat (PRDCT-6508): a live snapshot that brings a
 * new address on a tab the window knew shows the page, as an agent's attach does on this
 * Mac; a first sight never un-hides a page the person closed.
 */
describe('a server tab’s page in a snapshot (PRDCT-6508)', () => {
  const PAGE = 'http://localhost:4100/'
  const withPage = (owner: string, url: string | null): FleetSnapshot => {
    const base = snapshot(owner)
    return {
      ...base,
      records: [
        {
          id: base.sessions[0].id,
          cwd: '/server/repo',
          folderName: 'repo',
          claudeMode: true,
          running: true,
          ...(url ? { view: { url } } : {})
        } as unknown as FleetSnapshot['records'][number]
      ]
    }
  }
  const keyOf = (owner: string): string => resourceKey('session', owner, 'same')
  const view = async (): Promise<ReturnType<typeof import('./artefact-store').readView>> => {
    const { useArtefactStore } = await import('./artefact-store')
    const { hidden, split, pageHidden, front } = useArtefactStore.getState()
    return { hidden, split, pageHidden, front }
  }

  it('shows a page attached on a tab the window knew, and leaves a first sight alone', async () => {
    const { useArtefactStore } = await import('./artefact-store')
    const owner = `page-${serial}`
    const id = keyOf(owner)
    // The person closed this page in an earlier run of the window.
    useArtefactStore.getState().hidePage(id, PAGE)
    fleet.applyFleetSnapshot(withPage(owner, PAGE))
    expect((await view()).pageHidden[id]).toBe(PAGE)
    expect((await view()).front[id]).toBeUndefined()
    // The same address again is no news.
    fleet.applyFleetSnapshot(withPage(owner, PAGE))
    expect((await view()).pageHidden[id]).toBe(PAGE)
    // An agent attached another address: it shows, in front.
    fleet.applyFleetSnapshot(withPage(owner, 'http://localhost:4200/'))
    expect((await view()).pageHidden[id]).toBeUndefined()
    expect((await view()).front[id]).toBe('page')
  })

  it('a cached snapshot shows nothing', async () => {
    const owner = `page-cached-${serial}`
    const id = keyOf(owner)
    fleet.applyFleetSnapshot(withPage(owner, null), { cached: true })
    fleet.applyFleetSnapshot(withPage(owner, PAGE), { cached: true })
    expect((await view()).front[id]).toBeUndefined()
  })

  it('forgets the records of a page detached, and of a tab the server no longer lists', async () => {
    const { useArtefactStore } = await import('./artefact-store')
    const owner = `page-gone-${serial}`
    const id = keyOf(owner)
    fleet.applyFleetSnapshot(withPage(owner, null))
    fleet.applyFleetSnapshot(withPage(owner, PAGE))
    expect((await view()).front[id]).toBe('page')
    fleet.applyFleetSnapshot(withPage(owner, null))
    expect((await view()).front[id]).toBeUndefined()

    fleet.applyFleetSnapshot(withPage(owner, PAGE))
    useArtefactStore.getState().hidePage(id, PAGE)
    // Another server's snapshot is no word on this one's tabs.
    fleet.applyFleetSnapshot(snapshot(`other-${serial}`))
    expect((await view()).pageHidden[id]).toBe(PAGE)
    fleet.applyFleetSnapshot({ ...snapshot(owner), sessions: [], records: [] })
    expect((await view()).pageHidden[id]).toBeUndefined()
    expect((await view()).front[id]).toBeUndefined()
  })
})
