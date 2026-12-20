import { beforeEach, expect, it, vi } from 'vitest'

const read = vi.hoisted(() => {
  const noop = (): void => undefined
  const fn = { calls: 0, forced: [] as (boolean | undefined)[] }
  Object.assign(globalThis, {
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    window: {
      addEventListener: noop,
      removeEventListener: noop,
      electronAPI: {
        getVibeUsageLimits: async (options?: { force?: boolean }) => {
          fn.calls++
          fn.forced.push(options?.force)
          return { error: 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.' }
        }
      }
    },
    document: { addEventListener: noop, removeEventListener: noop, hidden: false }
  })
  return fn
})
import {
  refreshAllUsage,
  refreshVibeUsageAfterTurn,
  USAGE_PROVIDER_LABELS,
  useVibeUsageStore
} from './usage-store'

const MINUTE = 60_000

beforeEach(() => {
  read.calls = 0
  read.forced = []
  useVibeUsageStore.setState({ status: 'idle', data: null, fetchedAt: null, error: null })
})

it('names the provider Vibe', () => {
  expect(USAGE_PROVIDER_LABELS.vibe).toBe('Vibe')
})

it('reads after a turn with a forced read, and keeps a failed one as a read', async () => {
  refreshVibeUsageAfterTurn()
  await vi.waitFor(() => expect(useVibeUsageStore.getState().status).toBe('error'))
  expect(read.calls).toBe(1)
  expect(read.forced).toEqual([true])
  expect(useVibeUsageStore.getState().error).toContain('Sign in to Vibe')
})

it('starts no read for a turn that ends four minutes after the last one, a failed read included', async () => {
  refreshVibeUsageAfterTurn()
  await vi.waitFor(() => expect(useVibeUsageStore.getState().status).toBe('error'))
  const readAt = useVibeUsageStore.getState().fetchedAt!
  refreshVibeUsageAfterTurn(readAt + 4 * MINUTE)
  await Promise.resolve()
  expect(read.calls).toBe(1)
})

it('reads again for a turn that ends five minutes after the last read', async () => {
  refreshVibeUsageAfterTurn()
  await vi.waitFor(() => expect(useVibeUsageStore.getState().status).toBe('error'))
  const readAt = useVibeUsageStore.getState().fetchedAt!
  refreshVibeUsageAfterTurn(readAt + 5 * MINUTE)
  await vi.waitFor(() => expect(read.calls).toBe(2))
  expect(read.forced).toEqual([true, true])
})

it("reads Vibe again on the Usage page's Refresh only when asked to", async () => {
  await refreshAllUsage([], [], false, false)
  expect(read.calls).toBe(0)
  await refreshAllUsage([], [], false, true)
  expect(read.calls).toBe(1)
  expect(read.forced).toEqual([true])
})
