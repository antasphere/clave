import { describe, expect, it } from 'vitest'
import { isForwardLease } from '@clave/contract/forward'
import { ForwardRegistry } from './registry'

describe('the forward registry', () => {
  it('mints a lease of 32 lowercase hex characters, fresh each time', () => {
    const registry = new ForwardRegistry()
    const one = registry.register(4000)
    const two = registry.register(4000)
    expect(one.lease).toMatch(/^[0-9a-f]{32}$/)
    expect(isForwardLease(one.lease)).toBe(true)
    expect(two.lease).not.toBe(one.lease)
  })
  it('mints a lease with no fixed part: every position varies', () => {
    // A lease is the only name of a forward the server hands out: a part
    // of it that never changes is a part a guess does not have to find.
    const registry = new ForwardRegistry()
    const leases = Array.from({ length: 256 }, () => registry.register(4000).lease)
    expect(new Set(leases).size).toBe(256)
    for (let position = 0; position < 32; position++) {
      const seen = new Set(leases.map((lease) => lease[position]))
      expect(seen.size, `position ${position}`).toBeGreaterThanOrEqual(8)
    }
  })
  it('resolves a lease to its port on loopback, and nothing else', () => {
    const registry = new ForwardRegistry()
    const { lease } = registry.register(4123)
    expect(registry.resolve(lease)).toEqual({ port: 4123, mode: 'preview' })
    expect(registry.resolve('0'.repeat(32))).toBeUndefined()
    expect(registry.size()).toBe(1)
  })
  it('releases once, and a second release changes nothing', () => {
    const registry = new ForwardRegistry()
    const first = registry.register(4001)
    const second = registry.register(4002)
    first.release()
    first.release()
    expect(registry.resolve(first.lease)).toBeUndefined()
    expect(registry.resolve(second.lease)).toEqual({ port: 4002, mode: 'preview' })
    expect(registry.size()).toBe(1)
  })
  it('refuses a port that is not an integer in 1..65535', () => {
    const registry = new ForwardRegistry()
    for (const port of [0, -1, 65536, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => registry.register(port), String(port)).toThrow(/port/)
    expect(registry.size()).toBe(0)
  })
})

describe('a page lease (PRDCT-4500)', () => {
  it('mints the same kind of lease, resolved in page mode', () => {
    const registry = new ForwardRegistry()
    const page = registry.registerPage(3000)
    const preview = registry.register(3000)
    expect(isForwardLease(page.lease)).toBe(true)
    expect(page.lease).not.toBe(preview.lease)
    expect(registry.resolve(page.lease)).toEqual({ port: 3000, mode: 'page' })
    expect(registry.resolve(preview.lease)).toEqual({ port: 3000, mode: 'preview' })
  })
  it('releases only its own entry, once', () => {
    const registry = new ForwardRegistry()
    const page = registry.registerPage(3000)
    const other = registry.registerPage(3000)
    page.release()
    page.release()
    expect(registry.resolve(page.lease)).toBeUndefined()
    expect(registry.resolve(other.lease)).toMatchObject({ port: 3000, mode: 'page' })
    expect(registry.size()).toBe(1)
  })
  it('refuses a port that is not an integer in 1..65535', () => {
    const registry = new ForwardRegistry()
    for (const port of [0, 65536, 2.5, Number.NaN])
      expect(() => registry.registerPage(port), String(port)).toThrow(/port/)
    expect(registry.size()).toBe(0)
  })
})
