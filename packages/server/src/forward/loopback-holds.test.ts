import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForwardRegistry } from './registry'
import { LoopbackForwardRefusal, LoopbackHolds } from './loopback-holds'

/** PRDCT-4500: the holds on a loopback port a page of this server names. */
let clock = 0
let allowed = new Set<number>()
let made: LoopbackHolds[] = []
afterEach(() => {
  for (const holds of made) holds.closeAll()
  made = []
  vi.useRealTimers()
})

const setup = (
  options: { ttlMs?: number; sweepMs?: number } = {}
): { holds: LoopbackHolds; forwards: ForwardRegistry } => {
  clock = 1_000
  allowed = new Set([3000, 4000])
  const forwards = new ForwardRegistry()
  const holds = new LoopbackHolds({
    forwards,
    allowed: () => allowed,
    now: () => clock,
    ttlMs: options.ttlMs ?? 1_000,
    sweepMs: options.sweepMs ?? 0
  })
  made.push(holds)
  return { holds, forwards }
}

describe('the loopback holds', () => {
  it('holds an allowed port with a page lease and a hold id of 16 random bytes', () => {
    const { holds, forwards } = setup()
    const held = holds.hold(3000)
    expect(held.holdId).toMatch(/^[0-9a-f]{32}$/)
    expect(held.ttlMs).toBe(1_000)
    expect(forwards.resolve(held.lease)).toEqual({ port: 3000, mode: 'page' })
  })

  it('refuses a port no page names, with the port, and registers nothing', () => {
    const { holds, forwards } = setup()
    let refused: unknown
    try {
      holds.hold(5000)
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(LoopbackForwardRefusal)
    expect((refused as LoopbackForwardRefusal).port).toBe(5000)
    expect((refused as Error).message).toBe(
      'No tab or group of this server has a page on port 5000.'
    )
    expect(forwards.size()).toBe(0)
  })

  it('reads the allowed ports at each call', () => {
    const { holds } = setup()
    expect(() => holds.hold(5000)).toThrow(LoopbackForwardRefusal)
    allowed.add(5000)
    expect(holds.hold(5000).lease).toMatch(/^[0-9a-f]{32}$/)
  })

  it('shares one lease per port between its holders, and gives each its own hold', () => {
    const { holds, forwards } = setup()
    const one = holds.hold(3000)
    const two = holds.hold(3000)
    const other = holds.hold(4000)
    expect(two.lease).toBe(one.lease)
    expect(two.holdId).not.toBe(one.holdId)
    expect(other.lease).not.toBe(one.lease)
    expect(forwards.size()).toBe(2)
  })

  it('renews a known hold of the same port: same id, same lease, a new time to live', () => {
    const { holds, forwards } = setup()
    const first = holds.hold(3000)
    clock += 900
    const renewed = holds.hold(3000, first.holdId)
    expect(renewed).toEqual(first)
    clock += 900
    // Past the first time to live, within the renewed one.
    expect(holds.hold(3000, first.holdId)).toEqual(first)
    expect(forwards.resolve(first.lease)).toBeDefined()
  })

  it('gives a new hold for an unknown id, an expired one, or one of another port', () => {
    const { holds } = setup()
    const first = holds.hold(3000)
    expect(holds.hold(3000, 'f'.repeat(32)).holdId).not.toBe('f'.repeat(32))
    const elsewhere = holds.hold(4000, first.holdId)
    expect(elsewhere.holdId).not.toBe(first.holdId)
    clock += 1_000
    const after = holds.hold(3000, first.holdId)
    expect(after.holdId).not.toBe(first.holdId)
  })

  it('drops a hold not renewed in time, and the lease with the last hold of its port', () => {
    const { holds, forwards } = setup()
    const held = holds.hold(3000)
    clock += 999
    holds.sweep()
    expect(forwards.resolve(held.lease)).toBeDefined()
    clock += 1
    holds.sweep()
    expect(forwards.resolve(held.lease)).toBeUndefined()
    expect(forwards.size()).toBe(0)
  })

  it('sweeps expiry at each call, not only on the timer', () => {
    const { holds, forwards } = setup()
    const old = holds.hold(3000)
    clock += 1_000
    holds.hold(4000)
    expect(forwards.resolve(old.lease)).toBeUndefined()
  })

  it('keeps the lease while another holder of the port remains, and releases it with the last', () => {
    const { holds, forwards } = setup()
    const one = holds.hold(3000)
    const two = holds.hold(3000)
    holds.release(one.holdId)
    expect(forwards.resolve(one.lease)).toBeDefined()
    holds.release(two.holdId)
    expect(forwards.resolve(one.lease)).toBeUndefined()
    // An unknown or already released hold changes nothing.
    holds.release(two.holdId)
    holds.release('nope')
    expect(forwards.size()).toBe(0)
  })

  it('closes the road of a port no page names any more, at the next sweep, holds and all', () => {
    const { holds, forwards } = setup()
    const held = holds.hold(3000)
    const kept = holds.hold(4000)
    allowed.delete(3000)
    holds.sweep()
    expect(forwards.resolve(held.lease)).toBeUndefined()
    expect(forwards.resolve(kept.lease)).toBeDefined()
    // A renew of the dropped hold is refused while no page names the port.
    expect(() => holds.hold(3000, held.holdId)).toThrow(LoopbackForwardRefusal)
  })

  it('closes every road when the records cannot be read on a sweep', () => {
    const forwards = new ForwardRegistry()
    let readable = true
    const holds = new LoopbackHolds({
      forwards,
      allowed: () => {
        if (!readable) throw new Error('no records')
        return new Set([3000])
      },
      sweepMs: 0
    })
    made.push(holds)
    const held = holds.hold(3000)
    readable = false
    holds.sweep()
    expect(forwards.resolve(held.lease)).toBeUndefined()
    // A hold that cannot read the records says so, and opens nothing.
    expect(() => holds.hold(3000)).toThrow('no records')
    expect(forwards.size()).toBe(0)
  })

  it('sweeps on its own timer', () => {
    vi.useFakeTimers()
    const { holds, forwards } = setup({ sweepMs: 500 })
    const held = holds.hold(3000)
    allowed.delete(3000)
    vi.advanceTimersByTime(500)
    expect(forwards.resolve(held.lease)).toBeUndefined()
  })

  it('lets go of every lease at close', () => {
    const { holds, forwards } = setup({ sweepMs: 500 })
    holds.hold(3000)
    holds.hold(4000)
    holds.closeAll()
    expect(forwards.size()).toBe(0)
  })
})
