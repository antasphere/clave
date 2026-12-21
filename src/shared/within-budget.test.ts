import { afterEach, describe, expect, it, vi } from 'vitest'
import { cliListWithinBudget, cliListings, withinBudget } from './within-budget'

describe('withinBudget', () => {
  it('answers the value in time', async () => {
    expect(await withinBudget(Promise.resolve('models'), 50, 'unavailable')).toBe('models')
  })
  it('answers the fallback for work too slow, or failed', async () => {
    expect(await withinBudget(new Promise(() => {}), 20, 'unavailable')).toBe('unavailable')
    expect(await withinBudget(Promise.reject(new Error('x')), 50, 'unavailable')).toBe(
      'unavailable'
    )
  })
})

const LIST = [{ id: 'm', label: 'M' }]
const settlesIn = <T>(ms: number, value: T): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms))

describe('cliListWithinBudget: one budget for every road of a listing', () => {
  afterEach(() => vi.useRealTimers())

  for (const harness of ['antigravity', 'vibe'] as const) {
    it(`takes ${harness}'s list in at 2.9 seconds`, async () => {
      vi.useFakeTimers()
      const listed = cliListWithinBudget(harness, settlesIn(2_900, LIST))
      await vi.advanceTimersByTimeAsync(2_900)
      expect(await listed).toEqual(LIST)
    })

    it(`says ${harness}'s list is unavailable at 3.1 seconds, three seconds after the ask`, async () => {
      vi.useFakeTimers()
      let answer: unknown = 'pending'
      void cliListWithinBudget(harness, settlesIn(3_100, LIST)).then((value) => {
        answer = value
      })
      await vi.advanceTimersByTimeAsync(2_999)
      expect(answer).toBe('pending')
      await vi.advanceTimersByTimeAsync(2)
      expect(answer).toBe('unavailable')
    })
  }

  it('says unavailable for a read that fails, an empty list, or no read', async () => {
    expect(await cliListWithinBudget('vibe', Promise.reject(new Error('signed out')))).toBe(
      'unavailable'
    )
    expect(await cliListWithinBudget('vibe', Promise.resolve([]))).toBe('unavailable')
    expect(await cliListWithinBudget('antigravity', undefined)).toBe('unavailable')
  })
})

describe('cliListings: both lists asked before either is waited for', () => {
  it('asks Antigravity and Vibe by their adapter ids, both before either settles', async () => {
    const asked: string[] = []
    const releases: Record<string, (list: typeof LIST) => void> = {}
    const read = vi.fn(
      (adapterId: 'antigravity-chat' | 'vibe-chat') =>
        new Promise<typeof LIST>((resolve) => {
          asked.push(adapterId)
          releases[adapterId] = resolve
        })
    )
    const listings = cliListings(read)
    // Nothing has settled, and both were asked.
    expect(asked.sort()).toEqual(['antigravity-chat', 'vibe-chat'])
    releases['vibe-chat']([{ id: 'v', label: 'V' }])
    releases['antigravity-chat']([{ id: 'g', label: 'G' }])
    expect(await listings.vibe).toEqual([{ id: 'v', label: 'V' }])
    expect(await listings.antigravity).toEqual([{ id: 'g', label: 'G' }])
  })

  it('says unavailable for a harness the read gives nothing for', async () => {
    const listings = cliListings((adapterId) =>
      adapterId === 'vibe-chat' ? Promise.resolve(LIST) : undefined
    )
    expect(await listings.antigravity).toBe('unavailable')
    expect(await listings.vibe).toEqual(LIST)
  })
})
