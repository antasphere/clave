import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Backing } from '@clave/client/router'
import type { ElectronAPI } from './index.d'
import type { FleetSnapshot } from './fleet-types'
import type { Session } from '../shared/session-model'
import { createFleetDesktop } from './fleet-desktop'

/**
 * A read of a server's tabs that fails is read again by itself (PRDCT-5504,
 * Valentin's report #423): before, the window dropped it and kept what it
 * had until the server's next event, and a quiet server sends none, so a tab
 * started from the phone stayed missing and a finished turn showed as
 * working. The retry backs off from 2 s to once a minute, stops once a read
 * lands, and dies with the connection it was for.
 */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

const tab: Session = {
  id: 'phone-tab',
  provider: 'codex',
  transport: 'events',
  cwd: '/home/ubuntu',
  windowKey: 'server',
  state: 'idle',
  createdAt: 1,
  adapterId: 'codex-chat',
  title: 'ubuntu'
}

function quietServer(failing: number): {
  api: ElectronAPI
  snapshots: FleetSnapshot[]
  reads: () => number
  failNext: (n: number) => void
  hold: () => () => void
  open: () => void
  enable: () => void
} {
  let failures = failing
  let reads = 0
  let enabled = true
  let held: Promise<void> | null = null
  let onPushStatus: ((state: string, detail: Record<string, unknown>) => void) | null = null
  const snapshots: FleetSnapshot[] = []
  const b = {
    api: {
      dispose: async () => {},
      sessions: {
        list: async () => {
          reads++
          const gate = held
          const fail = failures > 0
          if (fail) failures--
          if (gate) await gate
          if (fail) throw new Error('The read timed out.')
          return [tab]
        },
        listAdoptable: async () => []
      },
      sidebar: {
        getLayout: async () => ({
          windowKey: 'server',
          revision: 0,
          groups: [],
          displayOrder: ['phone-tab']
        })
      },
      requests: { watch: () => () => {} }
    },
    push: {
      status: 'open',
      connect: () => undefined,
      close: () => undefined,
      probe: () => undefined,
      whenOpen: async () => {},
      onStatus: (callback: typeof onPushStatus) => {
        onPushStatus = callback
        return () => {
          onPushStatus = null
        }
      },
      onEvent: () => () => {},
      onRequest: () => () => {}
    }
  } as unknown as Backing
  const api = createFleetDesktop({} as ElectronAPI, {
    invoke: async (channel) => {
      if (channel === 'server:fleet:list')
        return [{ id: 'a', name: 'A', url: 'http://owner-a', enabled }]
      if (channel === 'server:fleet:disconnect') {
        enabled = false
        return
      }
      if (channel === 'server:fleet:connect') {
        enabled = true
        return
      }
      return { url: 'http://owner-a', token: 'test-only' }
    },
    connect: async () => b,
    changed: () => () => {}
  })
  api.onFleetSnapshot((snapshot) => snapshots.push(snapshot))
  return {
    api,
    snapshots,
    reads: () => reads,
    failNext: (n) => {
      failures = n
    },
    hold: () => {
      let release!: () => void
      held = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        held = null
        release()
      }
    },
    // The socket says open again: the welcome of a connection that replaced
    // the last one, which reads the server anew by itself.
    open: () => onPushStatus?.('open', {}),
    enable: () => {
      enabled = true
    }
  }
}

describe('a read of a server that fails is read again by itself (PRDCT-5504, #423)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads the server again 2 s after a failed read, with no event to prompt it', async () => {
    const h = quietServer(1)
    await h.api.fleetList()
    await flush()
    expect(h.reads()).toBe(1)
    expect(h.snapshots).toEqual([])
    await vi.advanceTimersByTimeAsync(1_999)
    expect(h.reads()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(h.reads()).toBe(2)
    expect(h.snapshots.at(-1)?.sessions.map((s) => s.title)).toEqual(['ubuntu'])
    await h.api.fleetDisconnect('a')
  })

  it('waits twice as long after each failure, up to once a minute, and stops once a read lands', async () => {
    const h = quietServer(8)
    await h.api.fleetList()
    await flush()
    // Read 1 failed at 0; the retries come at +2, +4, +8, +16, +32, +60, +60 s.
    const waits = [2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]
    for (const [index, wait] of waits.entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(h.reads()).toBe(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      await flush()
      expect(h.reads()).toBe(index + 2)
    }
    // Read 8 failed too; read 9, a minute later, lands.
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(h.reads()).toBe(9)
    expect(h.snapshots).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await flush()
    expect(h.reads()).toBe(9)
    await h.api.fleetDisconnect('a')
  })

  it('starts again from 2 s after a read landed', async () => {
    const h = quietServer(2)
    await h.api.fleetList()
    await flush()
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    await vi.advanceTimersByTimeAsync(4_000)
    await flush()
    expect(h.reads()).toBe(3)
    expect(h.snapshots).toHaveLength(1)
    // A later read fails (an event asked for it): the wait is 2 s again.
    h.failNext(1)
    await h.api.fleetSnapshot('a').catch(() => undefined)
    await flush()
    expect(h.reads()).toBe(4)
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(h.reads()).toBe(5)
    expect(h.snapshots).toHaveLength(2)
    await h.api.fleetDisconnect('a')
  })

  it('reads nothing more and keeps no timer once the server is disconnected', async () => {
    const h = quietServer(1)
    await h.api.fleetList()
    await flush()
    expect(h.reads()).toBe(1)
    const withRetry = vi.getTimerCount()
    await h.api.fleetDisconnect('a')
    await flush()
    expect(vi.getTimerCount()).toBe(withRetry - 1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await flush()
    expect(h.reads()).toBe(1)
    expect(h.snapshots).toEqual([])
  })

  it('a connection that replaces the last reads anew, and the old retry never fires', async () => {
    const h = quietServer(1)
    await h.api.fleetList()
    await flush()
    expect(h.reads()).toBe(1)
    // One second later the socket is replaced: its welcome reads the server.
    await vi.advanceTimersByTimeAsync(1_000)
    h.open()
    await flush()
    expect(h.reads()).toBe(2)
    expect(h.snapshots).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await flush()
    expect(h.reads()).toBe(2)
    await h.api.fleetDisconnect('a')
  })

  it('a read cancelled by a newer one is not tried again: the newer one stands', async () => {
    const h = quietServer(1)
    const release = h.hold()
    await h.api.fleetList()
    await flush()
    expect(h.reads()).toBe(1)
    // The first read hangs, then the connection is replaced: the welcome
    // reads anew, and this read lands once the first is let go.
    h.open()
    await flush()
    release()
    await flush()
    expect(h.reads()).toBe(2)
    expect(h.snapshots).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await flush()
    expect(h.reads()).toBe(2)
    await h.api.fleetDisconnect('a')
  })
})

/** A server whose every read of its tabs waits until the test settles it,
 *  one by one, so the reads can cross in any order (the lane's verifier,
 *  round 1, F1). */
function handServer(): {
  api: ElectronAPI
  snapshots: FleetSnapshot[]
  reads: { resolve(): void; reject(): void }[]
  open: () => void
} {
  let enabled = true
  let onPushStatus: ((state: string, detail: Record<string, unknown>) => void) | null = null
  const reads: { resolve(): void; reject(): void }[] = []
  const snapshots: FleetSnapshot[] = []
  const b = {
    api: {
      dispose: async () => {},
      sessions: {
        list: () =>
          new Promise<Session[]>((resolve, reject) => {
            reads.push({
              resolve: () => resolve([tab]),
              reject: () => reject(new Error('The read timed out.'))
            })
          }),
        listAdoptable: async () => []
      },
      sidebar: {
        getLayout: async () => ({
          windowKey: 'server',
          revision: 0,
          groups: [],
          displayOrder: ['phone-tab']
        })
      },
      requests: { watch: () => () => {} }
    },
    push: {
      status: 'open',
      connect: () => undefined,
      close: () => undefined,
      probe: () => undefined,
      whenOpen: async () => {},
      onStatus: (callback: typeof onPushStatus) => {
        onPushStatus = callback
        return () => {
          onPushStatus = null
        }
      },
      onEvent: () => () => {},
      onRequest: () => () => {}
    }
  } as unknown as Backing
  const api = createFleetDesktop({} as ElectronAPI, {
    invoke: async (channel) => {
      if (channel === 'server:fleet:list')
        return [{ id: 'a', name: 'A', url: 'http://owner-a', enabled }]
      if (channel === 'server:fleet:disconnect') {
        enabled = false
        return
      }
      return { url: 'http://owner-a', token: 'test-only' }
    },
    connect: async () => b,
    changed: () => () => {}
  })
  api.onFleetSnapshot((snapshot) => snapshots.push(snapshot))
  return { api, snapshots, reads, open: () => onPushStatus?.('open', {}) }
}

describe('a read that a newer one replaced is never tried again (PRDCT-5504, round 1)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('when the newer read lands first and the older fails after it', async () => {
    const h = handServer()
    await h.api.fleetList()
    await flush()
    expect(h.reads).toHaveLength(1)
    // The connection is replaced while the first read is out: its welcome reads anew.
    h.open()
    await flush()
    expect(h.reads).toHaveLength(2)
    h.reads[1].resolve()
    await flush()
    expect(h.snapshots).toHaveLength(1)
    h.reads[0].reject()
    await flush()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await flush()
    expect(h.reads).toHaveLength(2)
    await h.api.fleetDisconnect('a')
  })

  it('when the older fails while the newer is still out', async () => {
    const h = handServer()
    await h.api.fleetList()
    await flush()
    h.open()
    await flush()
    expect(h.reads).toHaveLength(2)
    h.reads[0].reject()
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()
    expect(h.reads).toHaveLength(2)
    h.reads[1].resolve()
    await flush()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await flush()
    expect(h.reads).toHaveLength(2)
    expect(h.snapshots).toHaveLength(1)
    await h.api.fleetDisconnect('a')
  })

  it('a read asked for after a disconnect leaves no timer behind', async () => {
    const h = handServer()
    await h.api.fleetList()
    await flush()
    h.reads[0].resolve()
    await flush()
    await h.api.fleetDisconnect('a')
    await flush()
    const timers = vi.getTimerCount()
    await h.api.fleetSnapshot('a').catch(() => undefined)
    await flush()
    expect(vi.getTimerCount()).toBe(timers)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(h.reads).toHaveLength(1)
  })
})
