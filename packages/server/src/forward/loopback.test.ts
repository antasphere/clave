import { afterEach, describe, expect, it } from 'vitest'
import { deviceMayCall } from '../devices/scope'
import { startEmbedded, type EmbeddedServer } from '../embedded'
import { FakeSource } from '../test-support'
import { LoopbackHolds } from './loopback-holds'
import { ForwardRegistry } from './registry'
import { ask, startTestTarget, type TestTarget } from './test-target'

/**
 * The loopback domain over HTTP (PRDCT-4500): a hold on a port a page of this
 * server names answers a page lease the forward route then serves; a hold on
 * any other port is `LoopbackForwardRefused`; without the token nothing
 * answers; a server with nothing behind the port says so.
 */
let server: EmbeddedServer | undefined
let target: TestTarget | undefined
let holds: LoopbackHolds | undefined
afterEach(async () => {
  holds?.closeAll()
  await server?.stop()
  await target?.stop()
  server = target = holds = undefined
})

const post = (path: string, body: unknown, token = server!.token): Promise<Response> =>
  fetch(`${server!.url}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })

const start = async (allowed: () => ReadonlySet<number>): Promise<ForwardRegistry> => {
  target = await startTestTarget()
  const forwards = new ForwardRegistry()
  holds = new LoopbackHolds({ forwards, allowed, sweepMs: 0 })
  server = await startEmbedded({
    ports: { sessions: new FakeSource(), forwards, loopback: holds }
  })
  return forwards
}

describe('the loopback holds over HTTP', () => {
  it('answers a page lease for an allowed port, which the forward route then serves in page mode', async () => {
    const forwards = await start(() => new Set([target!.port]))
    const response = await post('/loopback/hold', { port: target!.port })
    expect(response.status).toBe(200)
    const held = (await response.json()) as { holdId: string; lease: string; ttlMs: number }
    expect(held.lease).toMatch(/^[0-9a-f]{32}$/)
    expect(held.ttlMs).toBe(90_000)
    expect(forwards.resolve(held.lease)).toMatchObject({ port: target!.port, mode: 'page' })
    const port = Number(new URL(server!.url).port)
    const page = await ask(port, `/forward/${held.lease}/echo`, {
      headers: {
        authorization: `Bearer ${server!.token}`,
        'x-clave-forward-host': `localhost:${target!.port}`
      }
    })
    expect(page.status).toBe(200)
    expect(JSON.parse(page.body.toString()).headers.host).toBe(`localhost:${target!.port}`)
    // Renewed under its id, the same lease; released, the road is gone.
    const renewed = (await (
      await post('/loopback/hold', { port: target!.port, holdId: held.holdId })
    ).json()) as { holdId: string; lease: string }
    expect(renewed).toMatchObject({ holdId: held.holdId, lease: held.lease })
    expect((await post('/loopback/release', { holdId: held.holdId })).status).toBe(204)
    expect(forwards.resolve(held.lease)).toBeUndefined()
  })

  it('refuses a port no page names, with the port and the sentence, and registers nothing', async () => {
    const forwards = await start(() => new Set([target!.port]))
    const other = target!.port === 65535 ? 65534 : target!.port + 1
    const response = await post('/loopback/hold', { port: other })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({
      _tag: 'LoopbackForwardRefused',
      port: other,
      message: `No tab or group of this server has a page on port ${other}.`
    })
    expect(forwards.size()).toBe(0)
  })

  it('refuses a payload that is not a port', async () => {
    const forwards = await start(() => new Set([target!.port]))
    for (const port of [0, 65536, 1.5, '3000'])
      expect((await post('/loopback/hold', { port })).status, String(port)).toBe(400)
    expect(forwards.size()).toBe(0)
  })

  it('answers nothing without the token', async () => {
    const forwards = await start(() => new Set([target!.port]))
    expect((await post('/loopback/hold', { port: target!.port }, 'nope')).status).toBe(401)
    expect((await post('/loopback/release', { holdId: 'x' }, 'nope')).status).toBe(401)
    const bare = await fetch(`${server!.url}/loopback/hold`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ port: target!.port })
    })
    expect(bare.status).toBe(401)
    expect(forwards.size()).toBe(0)
  })

  it("stays the owner's: a paired phone may call neither route", () => {
    for (const path of ['/loopback/hold', '/loopback/release'])
      for (const method of ['GET', 'POST'])
        expect(deviceMayCall(method, path), `${method} ${path}`).toBe(false)
  })

  it('says a server with nothing behind the port carries no such page', async () => {
    server = await startEmbedded({ ports: { sessions: new FakeSource() } })
    const response = await post('/loopback/hold', { port: 3000 })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ _tag: 'CapabilityUnavailable' })
  })
})
