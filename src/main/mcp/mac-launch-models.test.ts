import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelOption } from '../../shared/session-model'
import { macLaunchModels } from './mac-launch-models'

const LISTED: ModelOption[] = [
  { id: 'large', label: 'Large' },
  { id: 'small', label: 'Small' }
]
/** A read that lands when the test says. */
const pending = (): { read: Promise<ModelOption[]>; land: (models: ModelOption[]) => void } => {
  let land!: (models: ModelOption[]) => void
  const read = new Promise<ModelOption[]>((resolve) => {
    land = resolve
  })
  return { read, land }
}
const never = new Promise<ModelOption[]>(() => {})

afterEach(() => vi.useRealTimers())

describe("the Mac's own listing of a harness's models", () => {
  it.each([
    ['vibe', 'vibe-chat'],
    ['antigravity', 'antigravity-chat']
  ] as const)(
    "offers %s's Default, then each model its CLI lists, asked of its own adapter",
    async (harness, adapterId) => {
      const asked: string[] = []
      const rows = await macLaunchModels(harness, async (id) => {
        asked.push(id)
        return LISTED
      })
      expect(asked).toEqual([adapterId])
      expect(rows).toEqual([
        { id: null, label: 'Default', family: 'Default' },
        { id: 'large', label: 'Large', family: 'Large' },
        { id: 'small', label: 'Small', family: 'Small' }
      ])
    }
  )

  it.each(['vibe', 'antigravity'] as const)(
    "waits three seconds for %s's list and no longer: in at 2.9 s, unavailable at 3.1 s",
    async (harness) => {
      vi.useFakeTimers()
      const early = pending()
      const inTime = macLaunchModels(harness, () => early.read)
      await vi.advanceTimersByTimeAsync(2_900)
      early.land(LISTED)
      expect(await inTime).toHaveLength(3)

      // A list that never comes: the listing answers all the same.
      let answered: unknown
      void macLaunchModels(harness, () => never).then((rows) => {
        answered = rows
      })
      await vi.advanceTimersByTimeAsync(2_900)
      expect(answered).toBeUndefined()
      await vi.advanceTimersByTimeAsync(200)
      expect(answered).toBe('unavailable')
    }
  )

  it.each(['vibe', 'antigravity'] as const)(
    "says %s's models are unavailable when the read fails or lists nothing",
    async (harness) => {
      expect(await macLaunchModels(harness, () => Promise.reject(new Error('signed out')))).toBe(
        'unavailable'
      )
      expect(await macLaunchModels(harness, async () => [])).toBe('unavailable')
    }
  )

  it("lists Codex's models as its adapter gives them, unavailable when it gives none", async () => {
    expect(await macLaunchModels('codex', async () => LISTED)).toEqual([
      { id: 'large', label: 'Large', family: 'Large' },
      { id: 'small', label: 'Small', family: 'Small' }
    ])
    expect(await macLaunchModels('codex', () => Promise.reject(new Error('no CLI')))).toBe(
      'unavailable'
    )
    expect(await macLaunchModels('codex', async () => [])).toBe('unavailable')
  })

  it("lists Claude's from the table and asks no CLI; a harness with no list of its own gets none", async () => {
    const read = vi.fn(async () => LISTED)
    const claude = await macLaunchModels('claude', read)
    expect(Array.isArray(claude) && claude.length).toBeGreaterThan(0)
    expect(await macLaunchModels('pi', read)).toEqual([])
    expect(await macLaunchModels('opencode', read)).toEqual([])
    expect(read).not.toHaveBeenCalled()
  })
})
