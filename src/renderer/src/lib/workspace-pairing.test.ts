import { beforeAll, describe, expect, it, vi } from 'vitest'
import { resourceKey } from '@clave/contract/fleet'
import type { Workspace } from '../../../shared/workspace-types'

// The module reaches the stores, which read the bridge at import time.
let proposePairings: typeof import('./workspace-pairing').proposePairings
let pairingStore: typeof import('../store/pairing-store')
const remoteReads: string[] = []
beforeAll(async () => {
  const memory = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key)
  })
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('electronAPI', {
    gitRemoteUrl: async (key: string) => {
      remoteReads.push(key)
      return null
    }
  })
  ;({ proposePairings } = await import('./workspace-pairing'))
  pairingStore = await import('../store/pairing-store')
})

describe('a pairing change recomputes the proposals (round 2)', () => {
  it('reads the roots again when main answers a change, without a reload', async () => {
    const { useWorkspaceStore } = await import('../store/workspace-store')
    useWorkspaceStore.setState({ workspaces: [ws('mac-a', '/Users/me/.antasphere')] })
    remoteReads.length = 0
    pairingStore.applyServerPairings({
      version: 1,
      servers: { studio: { combine: true, color: '#5e6ad2', pairs: {}, declined: [] } }
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(remoteReads).toEqual(['/Users/me/.antasphere'])
  })
})

const ws = (id: string, rootDir: string): Workspace => ({
  id,
  name: id,
  rootDir,
  profileFile: null,
  createdAt: 1
})
const serverWs = (server: string, id: string, rootDir: string): Workspace =>
  ws(resourceKey('workspace', server, id), rootDir)
const remotes: Record<string, string | null> = {
  '/Users/me/.antasphere': 'github.com/antasphere/workspace',
  '/Users/me/other': 'github.com/acme/other',
  '/Users/me/plain': null,
  [resourceKey('file', 'studio', '/home/me/.antasphere')]: 'github.com/antasphere/workspace',
  [resourceKey('file', 'studio', '/srv/scratch')]: null,
  [resourceKey('file', 'vps', '/opt/.antasphere')]: 'github.com/antasphere/workspace'
}
const input = {
  localWorkspaces: [
    ws('mac-a', '/Users/me/.antasphere'),
    ws('mac-b', '/Users/me/other'),
    ws('mac-c', '/Users/me/plain')
  ],
  serverWorkspaces: {
    studio: [
      serverWs('studio', 'ws-1', '/home/me/.antasphere'),
      serverWs('studio', 'ws-2', '/srv/scratch')
    ],
    vps: [serverWs('vps', 'ws-9', '/opt/.antasphere')]
  },
  connected: () => true,
  remoteOf: (key: string) => remotes[key]
}

describe('proposePairings (PRDCT-4151)', () => {
  it('pairs a server workspace with the Mac workspace of the same remote, per connected server', () => {
    expect(proposePairings({ ...input, servers: {} })).toEqual([
      {
        serverId: 'studio',
        serverWorkspaceId: resourceKey('workspace', 'studio', 'ws-1'),
        localWorkspaceId: 'mac-a',
        remote: 'github.com/antasphere/workspace'
      },
      {
        serverId: 'vps',
        serverWorkspaceId: resourceKey('workspace', 'vps', 'ws-9'),
        localWorkspaceId: 'mac-a',
        remote: 'github.com/antasphere/workspace'
      }
    ])
    expect(
      proposePairings({ ...input, servers: {}, connected: (id) => id === 'vps' })
    ).toHaveLength(1)
  })

  it('proposes nothing already paired, declined, or on a server turned off', () => {
    const entry = { color: '#5e6ad2', pairs: {}, declined: [] as string[] }
    expect(
      proposePairings({
        ...input,
        servers: { studio: { ...entry, pairs: { 'ws-1': 'mac-a' } } }
      }).map((p) => p.serverId)
    ).toEqual(['vps'])
    expect(
      proposePairings({ ...input, servers: { studio: { ...entry, declined: ['ws-1'] } } }).map(
        (p) => p.serverId
      )
    ).toEqual(['vps'])
    expect(
      proposePairings({ ...input, servers: { studio: { ...entry, combine: false } } }).map(
        (p) => p.serverId
      )
    ).toEqual(['vps'])
    // Turned on by hand before any pairing: proposals come.
    expect(
      proposePairings({ ...input, servers: { studio: { ...entry, combine: true } } }).map(
        (p) => p.serverId
      )
    ).toEqual(['studio', 'vps'])
  })

  it('pairs one Mac workspace with one workspace per server, and never a root without a remote', () => {
    const twice = {
      ...input,
      serverWorkspaces: {
        studio: [
          serverWs('studio', 'ws-1', '/home/me/.antasphere'),
          serverWs('studio', 'ws-3', '/home/me/again')
        ]
      },
      remoteOf: (key: string) =>
        key === resourceKey('file', 'studio', '/home/me/again')
          ? 'github.com/antasphere/workspace'
          : remotes[key]
    }
    expect(proposePairings({ ...twice, servers: {} }).map((p) => p.serverWorkspaceId)).toEqual([
      resourceKey('workspace', 'studio', 'ws-1')
    ])
    expect(
      proposePairings({
        ...input,
        localWorkspaces: [ws('mac-c', '/Users/me/plain')],
        servers: {}
      })
    ).toEqual([])
  })
})

describe('proposePairings on a workspace key (PRDCT-5822)', () => {
  const keyed = (w: Workspace, key: string): Workspace => ({ ...w, key })
  const noRemote = (): null => null

  it('pairs a server workspace and a Mac workspace of one key, with no git remote at all', () => {
    expect(
      proposePairings({
        localWorkspaces: [ws('mac-x', '/Users/me/x'), keyed(ws('mac-a', '/Users/me/a'), 'acme')],
        serverWorkspaces: {
          studio: [keyed(serverWs('studio', 'ws-1', '/srv/somewhere-else'), 'acme')]
        },
        servers: {},
        connected: () => true,
        remoteOf: noRemote
      })
    ).toEqual([
      {
        serverId: 'studio',
        serverWorkspaceId: resourceKey('workspace', 'studio', 'ws-1'),
        localWorkspaceId: 'mac-a',
        key: 'acme'
      }
    ])
  })

  it('never pairs on different keys, nor a key on one side only, without a remote', () => {
    expect(
      proposePairings({
        localWorkspaces: [keyed(ws('mac-a', '/Users/me/a'), 'acme'), ws('mac-b', '/Users/me/b')],
        serverWorkspaces: {
          studio: [
            keyed(serverWs('studio', 'ws-1', '/srv/one'), 'project-a'),
            keyed(serverWs('studio', 'ws-2', '/srv/two'), 'project-b')
          ]
        },
        servers: {},
        connected: () => true,
        remoteOf: noRemote
      })
    ).toEqual([])
  })

  it('a key beats a remote: the keyed Mac workspace is proposed though another shares the remote', () => {
    // mac-a has the server root's remote; mac-k has its key, and no remote.
    const proposals = proposePairings({
      localWorkspaces: [
        ws('mac-a', '/Users/me/.antasphere'),
        keyed(ws('mac-k', '/Users/me/k'), 'acme')
      ],
      serverWorkspaces: {
        studio: [keyed(serverWs('studio', 'ws-1', '/home/me/.antasphere'), 'acme')]
      },
      servers: {},
      connected: () => true,
      remoteOf: (key: string) => remotes[key]
    })
    expect(proposals).toEqual([
      {
        serverId: 'studio',
        serverWorkspaceId: resourceKey('workspace', 'studio', 'ws-1'),
        localWorkspaceId: 'mac-k',
        key: 'acme'
      }
    ])
  })

  it('a Mac workspace taken by a key pair is not proposed again on a remote', () => {
    const proposals = proposePairings({
      localWorkspaces: [keyed(ws('mac-a', '/Users/me/.antasphere'), 'acme')],
      serverWorkspaces: {
        studio: [
          // Listed first, same remote, no key: it would have taken mac-a.
          serverWs('studio', 'ws-0', '/home/me/.antasphere'),
          keyed(serverWs('studio', 'ws-1', '/srv/acme'), 'acme')
        ]
      },
      servers: {},
      connected: () => true,
      remoteOf: (key: string) => remotes[key]
    })
    expect(proposals.map((p) => [p.serverWorkspaceId, p.localWorkspaceId])).toEqual([
      [resourceKey('workspace', 'studio', 'ws-1'), 'mac-a']
    ])
  })

  it('keeps the declined, the paired, the taken and the switched-off rules for a key pair', () => {
    const local = keyed(ws('mac-a', '/Users/me/a'), 'acme')
    const base = {
      localWorkspaces: [local],
      serverWorkspaces: { studio: [keyed(serverWs('studio', 'ws-1', '/srv/acme'), 'acme')] },
      connected: () => true,
      remoteOf: noRemote
    }
    const entry = { color: '#5e6ad2', pairs: {}, declined: [] as string[] }
    expect(
      proposePairings({ ...base, servers: { studio: { ...entry, declined: ['ws-1'] } } })
    ).toEqual([])
    expect(
      proposePairings({ ...base, servers: { studio: { ...entry, pairs: { 'ws-1': 'mac-a' } } } })
    ).toEqual([])
    // The Mac workspace is already paired with another workspace of that server.
    expect(
      proposePairings({ ...base, servers: { studio: { ...entry, pairs: { 'ws-9': 'mac-a' } } } })
    ).toEqual([])
    expect(proposePairings({ ...base, servers: { studio: { ...entry, combine: false } } })).toEqual(
      []
    )
    expect(proposePairings({ ...base, servers: {}, connected: () => false })).toEqual([])
    expect(proposePairings({ ...base, servers: {} })).toHaveLength(1)
  })
})
