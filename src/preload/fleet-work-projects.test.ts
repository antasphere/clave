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
import type { WorkAssignment } from '@clave/contract/work-rules'
import type { TabProjects } from '@clave/contract/tab-projects-rules'
import { sessionKey } from '@clave/contract/fleet'
import { createFleetDesktop } from './fleet-desktop'
import type { ElectronAPI } from './index.d'

type WorkHeard = { id: string; work: WorkAssignment | null }
type ProjectsHeard = { id: string; projects: TabProjects | null }

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

function fixture(): {
  api: ElectronAPI
  emit: (owner: string, event: ServerEvent) => void
  local: { work: (p: WorkHeard) => void; projects: (p: ProjectsHeard) => void; released: number }
} {
  const events = new Map<string, (e: ServerEventEnvelope) => void>()
  const workListeners: Array<(p: WorkHeard) => void> = []
  const projectListeners: Array<(p: ProjectsHeard) => void> = []
  const local = {
    released: 0,
    work: (p: WorkHeard): void => {
      for (const cb of workListeners) cb(p)
    },
    projects: (p: ProjectsHeard): void => {
      for (const cb of projectListeners) cb(p)
    }
  }
  const localApi = {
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
          sessions: { list: async () => [], listAdoptable: async () => [] },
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
