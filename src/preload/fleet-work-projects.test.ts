/**
 * A server tab's work assignment and project reading on the fleet road
 * (PRDCT-5399): a connected server's `session.work_changed` and
 * `session.projects_read` reach the window keyed by that server, the tab a
 * handover came from keyed the same way, beside the local bridge's own
 * deliveries. Until then only this Mac's server's were heard, so a lane
 * opened on a server never showed as one entry in the window.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Backing } from '@clave/client/router'
import type { ServerEvent, ServerEventEnvelope } from '@clave/contract/events'
import type { WorkAssignment, WorkChange } from '@clave/contract/work-rules'
import type { TabProjects } from '@clave/contract/tab-projects-rules'
import { sessionKey } from '@clave/contract/fleet'
import { createFleetDesktop } from './fleet-desktop'
import type { ElectronAPI } from './index.d'

type WorkHeard = { id: string; work: WorkAssignment | null }
type ProjectsHeard = { id: string; projects: TabProjects | null }

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

/** What each server's `changeWork` was asked, and the records it says it
 *  rewrote (raw ids, as a server spells them). */
const asked: Array<{ owner: string; id: string; change: unknown }> = []
/** A server's listing of its records, held until a test lets it answer. */
let heldListing: Promise<void> | null = null

function fixture(): {
  api: ElectronAPI
  emit: (owner: string, event: ServerEvent) => void
  local: {
    work: (p: WorkHeard) => void
    projects: (p: ProjectsHeard) => void
    released: number
    changed: Array<{ id: string; change: unknown }>
  }
} {
  const events = new Map<string, (e: ServerEventEnvelope) => void>()
  const workListeners: Array<(p: WorkHeard) => void> = []
  const projectListeners: Array<(p: ProjectsHeard) => void> = []
  const local = {
    released: 0,
    changed: [] as Array<{ id: string; change: unknown }>,
    work: (p: WorkHeard): void => {
      for (const cb of workListeners) cb(p)
    },
    projects: (p: ProjectsHeard): void => {
      for (const cb of projectListeners) cb(p)
    }
  }
  const localApi = {
    sessionsChangeWork: async (id: string, change: unknown) => {
      local.changed.push({ id, change })
      return { changed: [], renamed: [], openers: [] }
    },
    onSessionWorkChanged: (cb: (p: WorkHeard) => void) => {
      workListeners.push(cb)
      return () => {
        workListeners.splice(workListeners.indexOf(cb), 1)
        local.released++
      }
    },
    onSessionProjectsRead: (cb: (p: ProjectsHeard) => void) => {
      projectListeners.push(cb)
      return () => {
        projectListeners.splice(projectListeners.indexOf(cb), 1)
        local.released++
      }
    }
  } as unknown as ElectronAPI
  const api = createFleetDesktop(localApi, {
    invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
      if (channel === 'server:fleet:list')
        return ['x', 'y'].map((id) => ({
          id,
          name: `Server ${id}`,
          enabled: true,
          url: `http://${id}`
        }))
      if (channel === 'window:identity') return { windowKey: 'win-7' }
      return { url: `http://${args[0]}`, token: 'test-only' }
    }),
    changed: () => () => {},
    connect: async (endpoint) => {
      const owner = new URL(endpoint.url).hostname
      return {
        api: {
          dispose: async () => {},
          sessions: {
            list: async () => [],
            listAdoptable: async () => {
              if (heldListing) await heldListing
              return []
            },
            changeWork: async (id: string, change: WorkChange) => {
              asked.push({ owner, id, change })
              if (id === 'gone-raw')
                throw Object.assign(new Error('{ "id": "gone-raw" }'), {
                  _tag: 'SessionNotFound',
                  id
                })
              if (id === 'refused-raw')
                throw Object.assign(new Error('A tab cannot hand its role over to itself'), {
                  _tag: 'WorkChangeRefused'
                })
              return {
                changed: [
                  { id, work: { ...lane, standing: 'superseded' } },
                  { id: 'successor-raw', work: { ...lane, from: id, standing: 'current' } }
                ],
                renamed: [{ id: 'successor-raw', name: 'Lane A' }],
                openers: [
                  { id: 'successor-raw', openedBy: 'opener-raw' },
                  { id: 'helper-raw', openedBy: null }
                ]
              }
            }
          },
          sidebar: {
            getLayout: async () => ({
              windowKey: 'server',
              revision: 0,
              groups: [],
              displayOrder: []
            })
          },
          requests: { watch: () => () => {} }
        },
        push: {
          status: 'open',
          connect: () => {},
          close: () => {},
          onRequest: () => () => {},
          whenOpen: () => Promise.resolve(),
          onStatus: () => () => {},
          onEvent: (cb: (e: ServerEventEnvelope) => void) => {
            events.set(owner, cb)
            return () => {}
          }
        }
      } as unknown as Backing
    }
  })
  const emit = (owner: string, event: ServerEvent): void =>
    events.get(owner)!({ id: 'test', seq: 1, at: 1, event })
  return { api, emit, local }
}

const lane: WorkAssignment = {
  unit: 'wave/lane-a',
  kind: 'lane',
  label: 'Lane A',
  role: 'lead',
  standing: 'pending',
  joinedAt: 1,
  since: 2,
  from: '0b7d4c1e-5f6a-4b3c-8d2e-1f0a9b8c7d6e'
}
const reading: TabProjects = {
  status: 'decided',
  picks: [{ file: '/w/quill/.clave/workspaces/default.clave', name: 'Quill', p: 0.9 }],
  fits: 0.9,
  readAt: 3,
  model: 'jev',
  basis: 'b'
}

let h: ReturnType<typeof fixture>
afterEach(async () => {
  asked.length = 0
  heldListing = null
  vi.restoreAllMocks()
  await h.api.fleetDisconnect('x')
  await h.api.fleetDisconnect('y')
})

describe('a server tab’s work and reading on the fleet road', () => {
  it('a work change arrives keyed by its server, the handover’s tab keyed the same way; the local bridge’s as it came', async () => {
    h = fixture()
    const heard: WorkHeard[] = []
    const off = h.api.onSessionWorkChanged((p) => heard.push(p))
    await h.api.fleetList()
    await flush()
    h.emit('x', { _tag: 'session.work_changed', id: 's1', work: lane })
    h.emit('y', { _tag: 'session.work_changed', id: 's1', work: null })
    const { from: _from, ...alone } = lane
    void _from
    h.emit('x', { _tag: 'session.work_changed', id: 's2', work: alone })
    h.local.work({ id: 'mine', work: lane })
    expect(heard).toEqual([
      {
        id: sessionKey({ serverId: 'x', sessionId: 's1' }),
        work: {
          ...lane,
          from: sessionKey({ serverId: 'x', sessionId: '0b7d4c1e-5f6a-4b3c-8d2e-1f0a9b8c7d6e' })
        }
      },
      { id: sessionKey({ serverId: 'y', sessionId: 's1' }), work: null },
      { id: sessionKey({ serverId: 'x', sessionId: 's2' }), work: alone },
      { id: 'mine', work: lane }
    ])
    off()
    h.emit('x', { _tag: 'session.work_changed', id: 's3', work: null })
    h.local.work({ id: 'late', work: null })
    expect(heard).toHaveLength(4)
    expect(h.local.released).toBe(1)
  })

  it('a reading arrives keyed by its server, its projects as the server read them', async () => {
    h = fixture()
    const heard: ProjectsHeard[] = []
    const off = h.api.onSessionProjectsRead((p) => heard.push(p))
    await h.api.fleetList()
    await flush()
    h.emit('x', { _tag: 'session.projects_read', id: 's1', projects: reading })
    h.emit('y', { _tag: 'session.projects_read', id: 's1', projects: null })
    h.local.projects({ id: 'mine', projects: reading })
    expect(heard).toEqual([
      { id: sessionKey({ serverId: 'x', sessionId: 's1' }), projects: reading },
      { id: sessionKey({ serverId: 'y', sessionId: 's1' }), projects: null },
      { id: 'mine', projects: reading }
    ])
    off()
    h.emit('x', { _tag: 'session.projects_read', id: 's2', projects: reading })
    expect(heard).toHaveLength(3)
    expect(h.local.released).toBe(1)
  })
})

// A lane of a server's tabs shows here with its menu: a handover completed or
// a role given from it, and the window's agent tools, change the work on the
// server that owns the tabs, never on this Mac's.
describe('a server tab’s work change, made from this window', () => {
  it('goes to the server that owns the tab, the tab named its own way, and comes back keyed by it', async () => {
    h = fixture()
    await h.api.fleetList()
    await flush()
    const id = sessionKey({ serverId: 'x', sessionId: 'lead-raw' })
    const to = sessionKey({ serverId: 'x', sessionId: 'successor-raw' })
    const answer = await h.api.sessionsChangeWork(id, { type: 'offer', to })
    expect(asked).toEqual([
      { owner: 'x', id: 'lead-raw', change: { type: 'offer', to: 'successor-raw' } }
    ])
    expect(answer).toEqual({
      changed: [
        {
          id,
          work: {
            ...lane,
            standing: 'superseded',
            from: sessionKey({ serverId: 'x', sessionId: '0b7d4c1e-5f6a-4b3c-8d2e-1f0a9b8c7d6e' })
          }
        },
        { id: to, work: { ...lane, from: id, standing: 'current' } }
      ],
      renamed: [{ id: to, name: 'Lane A' }],
      // The openers re-pointed, both ends keyed by the owner (PRDCT-5678).
      openers: [
        { id: to, openedBy: sessionKey({ serverId: 'x', sessionId: 'opener-raw' }) },
        { id: sessionKey({ serverId: 'x', sessionId: 'helper-raw' }), openedBy: null }
      ]
    })
    expect(h.local.changed).toEqual([])
    await h.api.sessionsChangeWork(id, { type: 'complete' })
    expect(asked.at(-1)).toEqual({ owner: 'x', id: 'lead-raw', change: { type: 'complete' } })
  })

  it('says a tab gone from its server in words, and keeps the server’s own sentence for a refusal', async () => {
    h = fixture()
    await h.api.fleetList()
    await flush()
    await expect(
      h.api.sessionsChangeWork(sessionKey({ serverId: 'x', sessionId: 'gone-raw' }), {
        type: 'complete'
      })
    ).rejects.toThrow('This tab is no longer on its server.')
    await expect(
      h.api.sessionsChangeWork(sessionKey({ serverId: 'x', sessionId: 'refused-raw' }), {
        type: 'complete'
      })
    ).rejects.toThrow('A tab cannot hand its role over to itself')
  })

  it('refuses a handover to a tab of another machine, and leaves this Mac’s own as they were', async () => {
    h = fixture()
    await h.api.fleetList()
    await flush()
    const id = sessionKey({ serverId: 'x', sessionId: 'lead-raw' })
    await expect(
      h.api.sessionsChangeWork(id, {
        type: 'offer',
        to: sessionKey({ serverId: 'y', sessionId: 'elsewhere' })
      })
    ).rejects.toThrow(/different machines/)
    await expect(h.api.sessionsChangeWork(id, { type: 'offer', to: 'mac-tab' })).rejects.toThrow(
      /different machines/
    )
    expect(asked).toEqual([])
    await h.api.sessionsChangeWork('mac-tab', { type: 'offer', to: 'mac-other' })
    expect(h.local.changed).toEqual([{ id: 'mac-tab', change: { type: 'offer', to: 'mac-other' } }])
  })
})

// The guard that keeps an old word off a tab compares the window's own words
// with the moment a read of the server BEGAN: a read stamped when it lands
// would pass for news over a move the window made while it was out.
describe('a read of a server, stamped', () => {
  it('carries the moment it began, not the moment it landed', async () => {
    h = fixture()
    await h.api.fleetList()
    await flush()
    let release!: () => void
    heldListing = new Promise<void>((resolve) => {
      release = resolve
    })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    const read = h.api.fleetSnapshot('x')
    await flush()
    clock.mockReturnValue(20_000)
    release()
    const snapshot = await read
    expect(snapshot.readAt).toBe(10_000)
  })
})
