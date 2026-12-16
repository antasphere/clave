import { afterEach, describe, expect, it } from 'vitest'
import { CapabilityUnavailable } from '@clave/contract/errors'
import { LoopbackForwardRefused } from '@clave/contract/loopback'
import {
  LoopbackForwardRefusal,
  startEmbedded,
  type EmbeddedServer,
  type LoopbackForwardService
} from '@clave/server'
import { FakeSource } from '@clave/server/test-support'
import { type ClaveApiClient, createApiClient } from './api'

/**
 * The loopback holds through the typed client (PRDCT-4500): each call
 * reaches the server's port, a port no page names is thrown as
 * `LoopbackForwardRefused` with its port, a server that carries no such page
 * as `CapabilityUnavailable`.
 */
let server: EmbeddedServer | undefined
let api: ClaveApiClient | undefined
afterEach(async () => {
  await api?.dispose()
  await server?.stop()
  api = server = undefined
})

const LEASE = 'cd'.repeat(16)
const port = (asked: unknown[]): LoopbackForwardService => ({
  hold: (p, holdId) => {
    asked.push(['hold', p, holdId])
    if (p !== 3000) throw new LoopbackForwardRefusal(p)
    return { holdId: holdId ?? 'h1', lease: LEASE, ttlMs: 90_000 }
  },
  release: (holdId) => void asked.push(['release', holdId])
})

describe('the loopback holds of the client', () => {
  it('reaches the port with each call and answers what it answered', async () => {
    const asked: unknown[] = []
    server = await startEmbedded({ ports: { sessions: new FakeSource(), loopback: port(asked) } })
    api = createApiClient({ url: server.url, token: server.token })
    expect(await api.loopback.hold(3000)).toEqual({ holdId: 'h1', lease: LEASE, ttlMs: 90_000 })
    expect((await api.loopback.hold(3000, 'h2')).holdId).toBe('h2')
    await api.loopback.release('h2')
    expect(asked).toEqual([
      ['hold', 3000, undefined],
      ['hold', 3000, 'h2'],
      ['release', 'h2']
    ])
    const refused = await api.loopback.hold(4000).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(LoopbackForwardRefused)
    expect((refused as LoopbackForwardRefused).port).toBe(4000)
    expect((refused as LoopbackForwardRefused).message).toBe(
      'No tab or group of this server has a page on port 4000.'
    )
  })

  it('throws CapabilityUnavailable from a server that carries no page of its loopback', async () => {
    server = await startEmbedded({ ports: { sessions: new FakeSource() } })
    api = createApiClient({ url: server.url, token: server.token })
    await expect(api.loopback.hold(3000)).rejects.toBeInstanceOf(CapabilityUnavailable)
    await expect(api.loopback.release('h1')).rejects.toBeInstanceOf(CapabilityUnavailable)
  })
})
